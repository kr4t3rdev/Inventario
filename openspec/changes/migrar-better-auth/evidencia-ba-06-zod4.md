# ba-06: actualización verificable a Zod 4.6.7

Base histórica: `42cb9704b` (paquete y lockfile), con la corrección de
`ba-02` aplicada en el worktree aislado `fix/review-ba-06-zod-20261220`.
La base histórica y el worktree de Better Auth operativo no se editaron.

- RED de aplicación: 131 diagnósticos TypeScript en 60 archivos.
- RED de comportamiento: 12 pruebas fallaron en categorías, contratos y
  tipos de pago. Hubo pérdida de detalles HTTP/400 y errores de validación.
- GREEN de aplicación: `tsc --noEmit` terminó con código 0. Se regeneró el
  cliente Prisma local con el esquema de este corte, sin BD real.
- GREEN focal: se corrigieron cuatro errores de tipos en pruebas (dos
  contextos de ruta, un mock de fecha y una aserción de unión).
  Chequeo de tipos focal aprobado; 231 pruebas en 38 archivos, incluidos
  los contratos Mobile v1 y el inventario AS-03.
- ESLint de los archivos migrados: 0 errores y 17 avisos. La prueba de
  tipos de pago ya no usa `module` como nombre de variable.

Las adaptaciones de Zod repartidas en ba-07–ba-45 se adelantaron
al candidato, con sus pruebas de regresión: detalles de errores mediante
`issues`, mensajes, mapas con claves explícitas y tipos distintos para
formularios de entrada y salida. Se mantuvieron el lockfile de ba-06,
las migraciones y las reglas de CI. No se adelantaron los cambios de
autenticación de ba-46 o los de E2E de ba-47.

Al reconstruir la cadena, evitar duplicar los cambios ya presentes en
este candidato. El alcance es mayor al de un PR normal; no publicar como
un PR único por defecto. La publicación, el despliegue y las validaciones
conjuntas no forman parte de esta corrida.

Referencia: [guía de migración de Zod 4](https://zod.dev/v4/changelog).

## Chequeo global de tipos de pruebas

La comparación con `ba-05` (`4ab3a529b`, Zod 3.25.76) encontró 316
diagnósticos de referencia. El candidato intermedio tenía 329: 14 nuevos
en ediciones parciales de gastos y uno preexistente corregido en el mock
de fecha de deudas. Los demás componentes coincidían por archivo, línea,
columna y código; en 14 ubicaciones el mensaje cambiaba el orden de
campos inferidos, no el motivo del error.

Se corrigieron los 14 nuevos usando el tipo de entrada del esquema sólo
en el límite de la acción de gastos; la validación y normalización de
datos se conservan. Pasaron 54 pruebas de gastos (47 adicionales a las
231 anteriores) y ESLint del esquema. TypeScript de aplicación volvió
a terminar con código 0. El chequeo global de pruebas queda en **315
diagnósticos preexistentes, cero nuevos**; no se registra como aprobado.
