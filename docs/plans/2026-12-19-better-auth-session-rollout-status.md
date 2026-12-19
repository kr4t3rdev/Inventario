# Better Auth: estado de cierre

Fecha: 2026-12-19

## Alcance y estado

La política aplicada es acceso de 15 minutos y renovación de 30 días. La sesión
Better Auth conserva la autoridad de identidad y revocación; la licencia
pertenece a cada tenant, no a la identidad global del usuario.

| Área | Estado | Evidencia |
| --- | --- | --- |
| Integración Better Auth y migraciones | Validada en PostgreSQL desechable | `odd/tasks/better-auth-main-integration.md` |
| Acceso/refresh y recuperación web | Implementado y probado localmente | Baseline del 2026-12-18: 264 pruebas de auth, PostgreSQL 4/4, suite 7.065 aprobadas/3 omitidas/2 TODO, build y typecheck aprobados |
| Renovación Expo y compatibilidad móvil | Validada; commit publicado | `tcp-mobile` commit `1fe1523`, 504 pruebas aprobadas |
| Despliegue y pruebas en servidor Linux | El operador confirma que la mayoría pasó | Confirmación del usuario del 2026-12-19; no se repitieron ni se reconstruyeron aquí sus logs |
| Promoción a producción | No realizada en esta tarea | Requiere su propio despliegue y verificación |

## Corrección de aislamiento de licencia

`User.expiresAt` es global, por lo que no debe copiarse desde la licencia de un
tenant ni utilizarse para rechazar el login o refresh de todos los tenants del
usuario. `AuthService.login` resuelve membresía/licencia en el tenant solicitado;
`AuthService.refresh` valida la sesión, el estado global del usuario y el
contexto de tenant; ambas rutas rechazan una licencia tenant ausente o vencida,
sin desactivar al usuario por esa fecha. El middleware también rechaza sesiones
con un tenant cuya licencia no está vigente.

La tabla `UserSession` y la consulta de sesiones legacy del panel de
administración se conservan para revocar sesiones antiguas y dar soporte al
rollout. No son la autoridad de las nuevas sesiones Better Auth. `verify_token`
está marcado deprecated y no tiene consumidores en `src/`.

## Verificación de esta corrección

- RED: los nuevos casos de login y refresh fallaron con `LICENSE_EXPIRED` /
  `USER_INACTIVE` cuando el usuario tenía una fecha residual de otra licencia.
- El caso PostgreSQL añadido comprueba que un refresh no desactiva al usuario
  global cuando conserva esa fecha legacy vencida.
- Login y refresh rechazan una licencia tenant vencida; el middleware rechaza
  solicitudes del tenant sin licencia vigente.
- GREEN: `pnpm exec vitest run src/features/auth/services/__tests__/auth-service.test.ts`
  — 18 pruebas aprobadas.
- `pnpm exec vitest run src/lib/__tests__/auth-middleware.test.ts` — 19 aprobadas.
- Integración PostgreSQL Mobile v1 — 5 aprobadas.
- `pnpm exec vitest run src/features/auth/services src/features/auth/__tests__
  src/lib/__tests__/auth-middleware.test.ts
  src/lib/server-actions/__tests__/get-current-user.test.ts` — 94 aprobadas antes del hardening tenant.
- Suite completa tras la corrección inicial de expiración global — 7.067
  aprobadas, 3 omitidas y 2 TODO; no repetida tras el hardening tenant.
- `pnpm typecheck` — aprobado.
- ESLint sobre los archivos de la corrección — aprobado, sin errores.

La corrección local debe incorporarse al despliegue de staging y validarse allí;
la confirmación anterior del servidor no incluye este cambio nuevo.
