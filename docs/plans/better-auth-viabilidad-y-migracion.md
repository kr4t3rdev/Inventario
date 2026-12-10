# Better Auth: viabilidad y plan de migración

- **Estado:** borrador actualizado con PoC parcial; no autoriza una migración de la app ni un despliegue.
- **Base de implementación aislada:** `origin/main` = `75544b34e`, worktree `/Users/arturo/Documents/Proyecto Inventario/TCP-better-auth-new`, rama `feature/better-auth-migration`. El worktree anterior de auditoría se preserva.
- **Decisión confirmada:** las aplicaciones móviles existentes deben seguir funcionando sin actualización.

## Objetivo y límites

Evaluar Better Auth sin debilitar el aislamiento entre empresas ni alterar los contratos públicos existentes. La primera entrega es una prueba de viabilidad reproducible, no una migración de producción.

- No usar datos reales, credenciales reales ni una base de datos existente para las pruebas.
- No ejecutar scripts operativos de producción ni pruebas destructivas sobre entornos compartidos.
- Coordinar antes de modificar `prisma/schema.prisma`, auth/authz compartido o `src/proxy.ts`.
- No cambiar archivos de contabilidad reservados por otra sesión.
- No asumir que el esquema o los cambios sin confirmar del checkout compartido están presentes en este worktree.

## Hechos y preguntas abiertas

| Tema | Evidencia | Consecuencia |
| --- | --- | --- |
| Identidad | `User.userId`, `User.password` y `User.emailVerifiedAt` son propios. | Hay que demostrar el mapeo y conservar IDs y relaciones. |
| Credenciales | Better Auth documenta hashes `scrypt` por defecto y contraseñas en cuentas de proveedor `credential`; permite personalizar hash y verificación. | No se pueden trasladar hashes bcrypt solo cambiando el nombre de una columna; probar lectura, nuevas cuentas y actualización de contraseña. |
| Sesiones | `UserSession` actual almacena access tokens; Better Auth documenta un token de sesión y su propia tabla. | El formato y la revocación necesitan un adaptador demostrado, no una tabla espejo asumida como segura. |
| Móvil | Login y refresh retornan `accessToken` y `refreshToken`, cada uno con `token` y `expiresInSeconds`; las peticiones protegidas usan Bearer. | Conservar rutas, cuerpos, respuestas y comportamiento observable para clientes instalados. |
| Tenant | `resolveTenantContext` comprueba membresía y resuelve permisos y licencia. | La identidad no puede otorgar por sí sola acceso a una empresa. |
| Prisma | El proyecto base usa Prisma 6; la guía de Better Auth indica que en Prisma 6 el driver adapter es opcional. | Probar la combinación de versiones fijadas; no incorporar la migración a Prisma 7 en este trabajo. |

La documentación consultada describe capacidades actuales, no demuestra compatibilidad por sí sola. **PoC ejecutada:** Better Auth `1.7.23`, CLI oficial `auth@1.7.23`, Prisma/@prisma/client `6.19.1`, bcryptjs `3.0.3`, Vitest `3.2.4`, PostgreSQL `17.11`; 13 tests GREEN en esquema aislado. La dependencia `better-auth@1.7.23` también está agregada al package/lockfile raíz del worktree. La suite no demuestra compatibilidad total. Resultados detallados en `openspec/changes/migrar-better-auth/design.md` y `poc/tests/auth-compatibility.test.ts`.

El paquete CLI `@better-auth/cli@1.4.21` está deprecado y no se debe usar: cargaba Better Auth 1.4.21 y fallaba por incompatibilidad de `better-call`. El paquete de CLI actualmente publicado como `auth@1.7.23` generó el esquema canónico; luego el schema PoC fue adaptado al ID/columnas legacy. La versión CLI no se incorpora al runtime de la app.

### Resultado actual de la prueba

- Node `v22.23.4`; PostgreSQL local `17.11` en puerto 5433, DB `tcp_better_auth_test_1794607235`. `current_database()` fue comprobada antes de los inserts.
- Schema canónico Better Auth generado en PoC, mapeado para `User.id @map("userId")`; sin edición de `prisma/schema.prisma` de la app.
- `prisma validate`, `prisma generate`, `pnpm typecheck` y `pnpm test` pasan; 13/13 tests cubren mapeo emailVerifiedAt, bcrypt y reset, identidad, Bearer, expiración/revocación, memberships, helper tenant de sesión vigente/membership activa y falta del refresh móvil.
- Bloqueador de esquema descubierto: con `User.password` requerido, el chequeo runtime de Better Auth aborta (columna obligatoria que Better Auth no escribe). Para probar login de cuentas existentes, se hizo nullable el campo solo en el schema PoC y el hash se colocó en `Account.password`; no se migró ni alteró el schema principal.
- La PoC mapea `emailVerifiedAt != null` a Better Auth `emailVerified` y un test confirma rechazo de usuarios no verificados. Sigue pendiente backfill y compatibilidad con todos los estados de onboarding.
- PoC no implementa/valida Mobile v1 completo: Better Auth entrega un `token` de sesión, no el par access/refresh actual; helper aislado prueba resolución de `x-tenant-id` por membership activa pero no integra `resolveTenantContext`/permisos. Faltan refresh/replay/concurrencia, cambio de contraseña y OAuth/onboarding.
- **Decisión:** no pasar a migración de la app. Seguir completando las pruebas y comparar un adaptador/wrapper con autoridad única de sesión; si requiere cambiar móvil, marcar incompatible hasta una prueba demostrable o aprobación explícita del usuario.

**Historial de preparación (superado):** las primeras instalaciones npm/pnpm agotaron el tiempo y se evaluó la conectividad al registro. Posteriormente se fijaron dependencias y lockfile de la PoC; PostgreSQL desechable fue creado y verificado; `pnpm install --frozen-lockfile`, generación Prisma y suite de pruebas se completaron. No reutilizar los estados de bloqueo antiguos como estado actual.

Fuentes: [contraseñas](https://www.better-auth.com/docs/authentication/email-password), [sesiones](https://www.better-auth.com/docs/concepts/session-management), [esquema](https://www.better-auth.com/docs/concepts/database), [adaptador Prisma](https://www.better-auth.com/docs/adapters/prisma).

## Invariantes de aceptación

1. **Identidad y contraseñas:** los IDs existentes y relaciones de tenant no cambian; un hash bcrypt existente se verifica sin conocer la contraseña original; altas y cambios de contraseña siguen funcionando.
2. **Contrato móvil:** las rutas y formas JSON actuales, códigos de error relevantes, Bearer y `x-tenant-id` siguen siendo utilizables por clientes existentes. El formato no basta: probar renovación, expiración y revocación.
3. **Autorización:** cada petición vuelve a comprobar usuario, membresía activa, rol, permisos y contexto de tenant según corresponda. Una credencial válida no concede acceso a otro tenant.
4. **Sesiones:** existe una sola autoridad de revocación por fase; revocar o desactivar una cuenta no debe poder evadirse con refresh ni con un fallback legacy.
5. **Seguridad:** no colocar tokens en URL; protección OAuth y CSRF comprobable; secretos fuera del repositorio y sin valores reales en fixtures.
6. **Operación:** preservar visibilidad y revocación administrativa, auditoría y última actividad, o documentar un reemplazo verificado.

## Fase 0 — Prueba de viabilidad aislada

### Preparación

- Fijar versiones de Better Auth, adaptador, Node y Prisma, y registrar el lockfile de la prueba.
- Usar fixtures sintéticas y una base de datos desechable aislada. Comprobar explícitamente identidad y destino de la base antes de cualquier escritura; detenerse si no se puede demostrar el aislamiento.
- Preparar un esquema reducido que modele `User`, membresías y credenciales sin alterar el esquema de la aplicación. No ejecutar generadores de esquema sobre el checkout principal.

### Experimentos y criterios de salida

| Experimento | Aprobado cuando | Evidencia |
| --- | --- | --- |
| Mapeo de usuario | Se conservan ID, email, estado de verificación y relaciones; se identifican incompatibilidades de tipos y campos requeridos. | Test de integración y consulta sobre fixtures sintéticas. |
| Bcrypt | Login con hashes existentes, creación y cambio de contraseña pasan; las credenciales erróneas se rechazan. | Tests de integración con datos sintéticos. |
| Sesión web | Login, cookie, expiración, logout y revocación funcionan sin aceptar una sesión revocada por otro camino. | Tests HTTP e integración. |
| Mobile v1 | Cliente existente realiza login, Bearer, refresh y logout con contratos y códigos acordados. | Test de contrato y flujo con SDK generado. |
| Aislamiento tenant | Membresía retirada, tenant incorrecto y cambio de tenant fallan o funcionan según el contrato, sin fuga entre empresas. | Tests negativos y positivos con dos tenants sintéticos. |
| Rotación | Un refresh revocado o reutilizado se rechaza; refresh concurrente tiene un resultado definido y seguro. | Tests de replay y concurrencia. |

**Puerta de decisión:** si algún experimento falla, documentar la limitación y alternativas; no implementar un fallback inseguro ni afirmar compatibilidad. El paso a la implementación requiere revisión del diseño y aprobación.

## Opciones de arquitectura a comparar

- **Adaptador de compatibilidad:** Better Auth gobierna la identidad y sesión; una capa mantiene los contratos actuales. Debe demostrarse cómo el par móvil se vincula a la misma sesión y cómo se revoca.
- **Transición híbrida acotada:** mantener temporalmente el protocolo JWT existente detrás de una autoridad de sesión común. Requiere una ventana de retirada, controles contra downgrade y pruebas de revocación cruzada.
- **Cambio de contrato móvil:** no cumple el requisito confirmado y se descarta salvo autorización posterior explícita.

La elección queda pendiente de los experimentos; no se presupone que `UserSession` deba ser un espejo.

## Fases posteriores sujetas a aprobación

1. **Diseño detallado:** autoridad de sesión, transporte móvil, política multidispositivo, mapeo de credenciales y OAuth, además de incompatibilidades observadas.
2. **Migración aditiva:** esquema y datos con reconciliación de usuarios, credenciales y cuentas; conservar compatibilidad con la versión anterior durante la ventana acordada.
3. **Cortes pequeños:** probar identidad, sesión, onboarding, OAuth y móvil con criterios separados. Integrar admin y herramientas operativas sin alterar contratos sin acuerdo.
4. **Despliegue gradual y rollback ensayado:** definir destino de sesiones y enlaces pendientes, métricas, umbrales de parada y recuperación de datos posteriores al cambio.
5. **Retirada legacy:** solo cuando las métricas y la ventana de compatibilidad confirmen que ya no hay clientes o credenciales dependientes.

## Riesgos actuales que necesitan verificación específica

- El refresh actual busca alguna sesión activa del usuario sin asociar el `refreshId` a una sesión concreta: probar replay y revocación.
- `src/lib/api/client.ts` verifica el refresh JWT sin consultar allí sesión, usuario ni membresía: revisar también las comprobaciones posteriores de cada consumidor.
- El callback de Google pone tokens en la URL y el authorize inspeccionado no establece `state` explícitamente: verificar el flujo completo y sus defensas.
- El UUID de `x-request-id` no es por sí solo prueba de protección CSRF completa.

Estos hallazgos son distintos de la viabilidad de Better Auth; determinar correcciones, prioridad y despliegue con pruebas antes de cambiar comportamiento.
