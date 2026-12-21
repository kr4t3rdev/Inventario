# Autenticación operativa sobre Zod 4

Base de trabajo: `review/ba-47-e2e-seguro-20261220` en `dfa2a3928`.
Se adaptó la implementación previa de `90ca1047f` al esquema Prisma 7 y al
worktree de Zod 4, sin copiar su lockfile, Docker ni ajustes de otros cortes.

## Qué determina una sesión válida

- El login por contraseña usa `betterAuth(...).api.signInEmail` con el adaptador
  Prisma. El usuario conserva su identidad de aplicación y la sesión vive en
  PostgreSQL. La aplicación no emite un JWT de acceso para el nuevo login.
- Web, API móvil, rutas protegidas y Server Actions verifican la sesión y el
  acceso persistido. Se conserva el formato de respuesta móvil; los clientes
  deben tratar el contenido del token como opaco.
- Acceso de 15 minutos y ventana renovable de 30 días con vencimientos separados.
  Better Auth no extiende por sí solo el acceso. Renovación, cierre y cambios de
  empresa se aplican a la sesión correspondiente.
- JWT queda acotado a flujos con propósito, como onboarding y recuperación.
  Los JWT de sesión anteriores no se convierten automáticamente en sesiones
  nuevas. Antes del corte, validar el reingreso de web y clientes nativos.
- OAuth conserva el flujo Google de la app y emite una sesión persistida.
  No se da por validado un login real con Google hasta probarlo en staging.

## Validación y límites

- RED real en PostgreSQL 17: el login válido de la base dfa2a3928 no persistía
  ninguna fila en Session para el token emitido.
- GREEN en PostgreSQL 17: la misma entrada entrega un token opaco y la fila
  corresponde al usuario autenticado. Se conservan pruebas para renovación web,
  consumo único de refresh, logout móvil, revocación administrativa, onboarding
  y cambio de empresa.
- La migración `20261218000001_session_refresh_expiry` se aplicó solo en una
  base desechable. No se ejecutó sobre producción.
- Antes de integrar: validar el candidato final con #610–612 sobre la misma
  revisión, comprobar configuración y migraciones en staging, y probar la
  renovación multipestaña en navegador real, clientes nativos y Google. Los seis hallazgos de los cortes anteriores
  se gestionan por separado.

### Evidencia adicional de este corte

- Suite completa de PostgreSQL: 94 archivos aprobados, 469 pruebas aprobadas y
  una omitida. Incluye dos inicios simultáneos con credenciales sintéticas:
  sesiones distintas, dos refresh distintos y vencimiento de acceso anterior
  al vencimiento de refresh. No se usaron datos de producción.
- 270/270 unitarias focalizadas (267 de autenticación y 3 del cliente API). También 27/27 de OpenAPI/SDK móvil y 6/6
  para control de SQL y coordinación de sesión del navegador (3 de estas
  últimas pruebas ya están incluidas en las unitarias focalizadas).
- TypeScript global de pruebas: el proceso agotó los 4 GB asignados de heap;
  no se declara aprobado. El chequeo focalizado de los 32 archivos de pruebas
  modificados de este corte pasó sin errores.
- TypeScript de aplicación: sin errores. Prisma 7.10.1 aplicó las 238
  migraciones sobre una segunda base PostgreSQL creada desde cero.
- Chromium 1/1: login HTTP real, entrada en Ventas y recarga con la sesión
  persistida. El teardown normal se niega a borrar fixtures por diseño;
  en la repetición del smoke se usó un PostgreSQL dedicado, eliminado y
  detenido al finalizar, sin cambiar el teardown del repositorio.
- Revisar tooling operativo antes del despliegue: algunos scripts de
  producción históricos aún crean JWT de sesión. No se ejecutaron ni se
  consideran una vía de autenticación válida después del corte.
