# Diseño: puerta de viabilidad Better Auth

## Decisión confirmada

Las aplicaciones móviles existentes deben seguir funcionando sin actualización. Se preservarán los contratos observables de `src/app/api/mobile/v1/auth/` y `sdks/mobile-v1/`, incluidos Bearer, `x-tenant-id`, respuestas y renovación; la compatibilidad semántica debe demostrarse, no solo la forma JSON.

## Arquitectura elegida para el primer corte

Better Auth será la autoridad única de sesión y revocación; un adaptador mantiene el contrato Mobile v1 y las fachadas públicas. La PoC prototipa un par compatible usando el token de sesión Better Auth como access token y un refresh token aleatorio cuyo hash se guarda en esa misma sesión. Refresh actualiza de forma condicional el token de sesión y el hash del refresh token mediante un único `updateMany`, por lo que el replay concurrente solo puede consumir una vez el token anterior. No se mantiene `UserSession` como espejo.

**Registro histórico (2026-11-14):** la decisión inicial autorizó solo el prototipo aislado. Posteriormente, el usuario autorizó explícitamente implementar por cortes en el worktree `TCP-better-auth-new`; por ello schema, middleware, `AuthService`, rutas y fachadas se modificaron allí. La autorización no incluye despliegue, commit ni push.

## Evidencia ejecutable de la PoC (2026-11-14)

En `poc/` se generó el esquema de Better Auth 1.7.23 con su CLI oficial `auth@1.7.23`, y se adaptó únicamente el schema aislado: `User.id @map("userId")`, datos legacy y relaciones sintéticas. Prisma 6.19.1 valida/genera y PostgreSQL 17.11 desechable `tcp_better_auth_test_1794607235` fue verificada antes de escribir. `pnpm typecheck` y `pnpm test`: pasan; 15/15 tests (incluye identidad, conversión emailVerifiedAt, bcrypt correcto/incorrecto/reset, bloqueo de usuario sin verificar, Bearer, expiración, revocación sesión única/global, tenant por membership activa y pruebas nuevas de rotación/replay móvil). En el worktree también se instaló `better-auth@1.7.23` en el package/lockfile raíz; no se tocó código ni esquema de la app.

**Hallazgos que impiden declarar viabilidad completa:**

- La primera ejecución real falló en el chequeo de esquema: Better Auth detecta que el campo legacy requerido `User.password` es una columna obligatoria que no escribe. Los tests solo pasan al hacer nullable ese campo en la PoC y guardar el hash bcrypt en `Account.password`. Esto implica una migración/cambio de invariantes o una estrategia de escritura que debe diseñarse; no se ha cambiado el esquema de la app.
- `emailVerified` de Better Auth es Boolean; TCP tiene `emailVerifiedAt` DateTime nullable. Un helper PoC traduce timestamp presente a `true` y un test confirma que Better Auth bloquea usuarios sin verificar; falta probar backfill, excepciones de onboarding y estados pendientes del sistema legacy.
- Login/Bearer/Logout estándar no entrega el par Mobile v1 `accessToken`+`refreshToken`. La nueva PoC lo adapta sin crear otra autoridad: el access token es el token de sesión Better Auth y el refresh token es aleatorio, persistido solo como hash en esa sesión. Pruebas confirman rotación, invalidación del access token anterior y un solo éxito ante dos refresh concurrentes. Aún no se ha integrado ni probado con middleware real, sesiones administrativas, permisos, tenant context o SDKs; no es aprobación de compatibilidad móvil.
- La membresía de tenants se conservó; el helper PoC rechaza tenants sin membership activa (incluida una membership desactivada). No prueba todavía enforcement de permisos ni integración con el contexto de tenant real de TCP.

El test de estado inicial (schema `User.password` requerido) es RED; después de hacer nullable solo en la PoC, la suite pasó GREEN para los alcances enumerados. No interpretar el resultado 15/15 como aprobación integral.

La fachada `authenticateUser`, `getCurrentUser` y `withAction` es una candidata a preservar; sus firmas por sí solas no garantizan paridad. `resolveTenantContext` y el registro de permisos deben mantener el aislamiento entre empresas.

## Integración actual (2026-11-15)

La integración funcional parcial está en el worktree autorizado. Conserva `User.userId`, sincroniza credenciales legacy y Better Auth, valida sesiones persistidas en middleware y Server Actions, preserva el contrato Mobile v1 mediante access/session token opaco y refresh aleatorio hasheado con rotación condicional, persiste tenant activo en sesión y revoca sesiones en logout, reset y acciones administrativas. Google authorize/callback enlaza state aleatorio con cookie HttpOnly de corta duración y PKCE S256; el verifier se almacena en cookie HttpOnly callback-scoped, se requiere para intercambiar el código y se elimina junto con state. Exige correo verificado y entrega credenciales solo en cookies HttpOnly (no en query params). Errores de proveedor se registran sin mensaje ni stack para evitar exponer códigos, verifier o secretos. Para usuarios inactivos en mid-onboarding, el callback omite la sesión app y emite `onboarding_token` de 48h, HttpOnly y limitado al path `/api/auth/onboarding`; las APIs exigen el propósito `onboarding` y conservan Bearer como compatibilidad. El token no basta por sí solo: `/onboarding/me` valida que el estado persistido siga dentro del flujo, `type` condiciona la transición a `selecting_user_type`, y `tenant` comprueba usuario worker/inactivo en `selecting_tenant` antes de hacer CAS y upsert de membership en una transacción. `validateCSRF` conserva la validación UUID de `x-request-id`, pero para mutaciones con cookie exige Origin igual al origen de la solicitud; Bearer y lecturas no requieren Origin. Pruebas enfocadas onboarding/CSRF: 40/40; suite unitaria completa: 930 archivos y 6293 tests pasan (1 omitido, 2 TODO); integración onboarding en PostgreSQL desechable: 8/8. `pnpm typecheck`, ESLint focalizado y `git diff --check` pasan. Migraciones aditivas solo se aplicaron y comprobaron en PostgreSQL desechable.

No declarar migración lista: siguen sin demostrarse el recorrido OAuth completo (authorize/state/callback y onboarding), paridad con OpenAPI/SDK móvil, consumidores y helpers legacy, rollback de usuarios/sesiones/enlaces pendientes, concurrencia/revocación completa y revisión de seguridad exhaustiva.

## Preguntas pendientes para cerrar la migración

1. ¿Qué flujos de los helpers legacy de `src/features/auth/api/handlers.ts` siguen alcanzables y cuáles deben retirarse o migrarse? Login/refresh actuales usan `AuthService`, pero aún existen exports JWT no montados.
2. ¿Cómo completar y verificar con Google real el flujo OAuth —incluidos `state`, PKCE, callback, redirect URI y onboarding—?
3. ¿Cómo se comprueba paridad de respuesta/códigos con OpenAPI y SDKs Mobile v1 sin modificarlos?
4. ¿Cómo se ensaya rollback de usuarios, credenciales, sesiones, OAuth y enlaces pendientes sin revivir sesiones revocadas?
5. ¿Qué métricas, umbrales de parada y plan de recuperación gobiernan el despliegue?

Consultar `docs/plans/better-auth-viabilidad-y-migracion.md` para detalles, fuentes y matriz de experimentos. La documentación de proveedor es evidencia preliminar, no prueba de compatibilidad de una versión concreta.

## Seguridad y transporte

El cliente móvil mantiene su interfaz existente; el servidor valida credenciales, sesión, usuario, membresía, permisos y datos de entrada. UI y toasts no cambian en la prueba de viabilidad. El helper `src/lib/api/client.ts` antes decodificaba directamente `refreshToken` como JWT sin verificar sesión persistida ni membership; ahora delega en `getCurrentUser()`, que valida Better Auth, sesión persistida, usuario activo y tenant, evitando mantener otra autoridad. Tests del helper y consumidores pasaron (65/65). `validateCSRF` ya no atribuye protección a un UUID: en mutaciones con `onboarding_token` cookie compara el Origin recibido contra el origen de la solicitud; las APIs mantienen Bearer legacy y lecturas cookie sin requisito de Origin. Pruebas cubren Origin ausente, cruzado y same-origin. Revisar exhaustivamente los JWT de onboarding, límites de proxy/origen y las rutas tenant-scoped adicionales sigue formando parte de la revisión integral de seguridad.

## Puertas

### Sesiones limitadas de onboarding

Las sesiones creadas durante onboarding se identifican con el valor reservado
`__tcp:onboarding-only__` en `Session.activeTenantId`. Los IDs de tenant se generan
como CUID; una colisión con el valor reservado se rechaza por seguridad. Estas sesiones
no autorizan operaciones normales, refresh ni cambios de empresa, incluso después de
aprobar o reactivar el usuario y aunque se envíe `x-tenant-id`. Tras la aprobación se
requiere iniciar sesión nuevamente. El contrato Mobile v1 conserva su respuesta actual:
expone el estado del usuario y el par de tokens, pero no devuelve el token específico de
onboarding; no se afirma compatibilidad completa del flujo móvil de onboarding.

Las sesiones emitidas antes de incorporar el marcador no pueden distinguirse de las
sesiones normales una vez aprobado el usuario. Antes de habilitar este candidato en un
entorno con sesiones existentes, debe planificarse y autorizarse por separado una
revocación de las sesiones Better Auth anteriores al corte y el reingreso de usuarios;
no se ha ejecutado esta operación. El estado de usuario pendiente y el desactivado no
tienen un discriminador independiente para restringir el token de onboarding.

La autoridad de sesión ya fue elegida y la integración parcial está implementada en el worktree autorizado. No desplegar ni contraer compatibilidad legacy hasta cerrar impacto, contrato, seguridad y rollback ensayado; un flag por sí solo no constituye rollback.
