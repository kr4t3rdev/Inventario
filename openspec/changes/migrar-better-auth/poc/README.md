# PoC aislada de Better Auth

Este paquete es una prueba ejecutable; no forma parte del runtime de la aplicación. El schema se generó con la CLI oficial `auth@1.7.23` y se adaptó localmente a la forma de identidad TCP. No modificar desde aquí el schema principal.

## Requisitos

- Node 22 y pnpm
- PostgreSQL desechable, exclusivamente para esta PoC
- `DATABASE_URL` apuntando a `tcp_better_auth_test_1794607235` (puerto 5433)
- `BETTER_AUTH_SECRET` sintético de al menos 32 bytes hex

No uses una base compartida o de producción. La suite verifica `current_database()` y aborta si no coincide con el nombre de la base de PoC. Los fixtures usan el prefijo `poc-user-` y se limpian por FK al terminar.

## Ejecutar

```bash
cd openspec/changes/migrar-better-auth/poc
pnpm install --frozen-lockfile
export DATABASE_URL='postgresql://postgres@localhost:5433/tcp_better_auth_test_1794607235'
export BETTER_AUTH_SECRET="$(openssl rand -hex 32)"
pnpm exec prisma validate
pnpm exec prisma generate
pnpm exec prisma db push --accept-data-loss
pnpm typecheck
pnpm test
```

`db push --accept-data-loss` es solo para la base desechable identificada arriba. No usar el comando con la base de la aplicación.

## Evidencia y limitaciones

`tests/auth-compatibility.test.ts` usa el handler HTTP real de Better Auth 1.7.23 y Prisma/PostgreSQL real. Actualmente pasan 15 pruebas: identidad y verificación email, bcrypt correcto/incorrecto/reset, Bearer, expiración y revocación de una/todas las sesiones, membresías, resolución segura del tenant, y rotación/replay de tokens móviles. `mobile-session-bridge.ts` mantiene la sesión Better Auth como autoridad: access token es el token de sesión; refresh aleatorio se persiste solo como SHA-256 en un campo de sesión opcional. La actualización condicional impide que dos refresh concurrentes consuman el mismo token, y cerrar la sesión invalida también el refresh.

Better Auth coloca credenciales en `Account.password`. El adaptador rechaza el esquema cuando `User.password` sigue siendo requerido; el fixture solo funciona luego de hacerlo nullable en este schema de PoC. La app no fue cambiada. Better Auth estándar devuelve un token de sesión, no el par móvil. El puente anterior es solo una prueba aislada; aún no se integra con las rutas Mobile v1, middleware de producción, `resolveTenantContext` ni el sistema de permisos. No cambiar el schema principal ni tratar la PoC como aprobación del cambio funcional. Ver resultados en `../design.md`.
