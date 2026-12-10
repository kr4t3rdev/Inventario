# Propuesta: evaluar migración a Better Auth

## Propósito

Evaluar una migración gradual del sistema de autenticación propio a Better Auth sin romper aplicaciones móviles existentes ni debilitar la autorización multi-tenant. La primera entrega es una prueba de viabilidad; la arquitectura y la migración quedan pendientes de sus resultados y revisión.

## Estado de continuación

- **Worktree NUEVO:** `/Users/arturo/Documents/Proyecto Inventario/TCP-better-auth-new`.
- **Rama:** `feature/better-auth-migration`; base: `origin/main` (75544b34e).
- **Base del análisis original:** `4b7c4b7c6c9ad3d6c773de603bd8e45fc6433e1b` (4b7c4b7c).
- **Material de análisis y diseño:** `docs/plans/better-auth-viabilidad-y-migracion.md`.
- **Estado actual:** Worktree creado, base PostgreSQL desechable operativa (puerto 5433). Archivos de PoC copiados y actualizados a Better Auth 1.7.23. Intentos de `pnpm install` fallaron por conectividad; persistir con lockfiles offline cuando la red lo permita.
- **Base de PostgreSQL:** `tcp_better_auth_test_1794607235` en puerto 5433. Archivo `.env.test-db` con credenciales.
- **Estos archivos y documentos no están confirmados en Git**; conservarlos. No hacer commit o push sin autorización.

## Alcance y límites

Identidad, sesión, refresh, onboarding, OAuth, reset de contraseña, permisos y contexto de empresa, API móvil, SDKs, panel administrativo y scripts que crean sesiones. La prueba usará solo datos sintéticos y una base desechable cuya identidad se verifique antes de cualquier escritura.

No modificar contabilidad reservada por otra sesión; coordinar previamente cambios en auth/authz compartido, `prisma/schema.prisma` y `src/proxy.ts`. No leer archivos `.env` restringidos ni ejecutar scripts de producción. Los cambios sin confirmar del checkout principal no forman parte automáticamente de este worktree.

## Riesgo y rollback

Un fallo puede invalidar sesiones o permitir acceso indebido. La prueba de concepto no toca producción. La migración futura requiere un plan expand–migrate–contract, reconciliación de datos, una única autoridad de revocación y rollback probado antes de cualquier despliegue. Un flag por sí solo no constituye rollback.