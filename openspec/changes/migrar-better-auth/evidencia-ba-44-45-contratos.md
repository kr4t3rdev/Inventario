# ba-44 y ba-45: contratos y controles de la cadena Zod 4

Candidato local: `fix/review-ba-06-zod-20261220`, con el arreglo de ba-02
y las adaptaciones de Zod adelantadas. Referencia de comportamiento:
ba-05 (`4ab3a529b`, Zod 3.25.76). No hubo acceso a una BD real.

## ba-44: API de RR. HH.

- Las ocho pruebas reforzadas pasan en Zod 3 y en el candidato Zod 4:
  siete operaciones (nómina, vacaciones y horarios) y una respuesta que
  reúne tres campos inválidos.
- Conservan estado 400, estructura de respuesta, rutas de campo y
  mensajes personalizados; no se accede a Prisma con datos inválidos.
  No se promete igualdad byte a byte de los mensajes o códigos internos
  generados por Zod para validaciones genéricas.
- Con Zod 4 y los tres manejadores previos a ba-44 (`084c310e0`),
  los ocho casos fallan por falta de `details`. El código fuente ya se
  había corregido en ba-06; el cambio nuevo es cobertura de contrato.

## ba-45: contratos, SQL y lint

- Los siete casos de contratos pasan en ambas versiones, incluidas las
  reglas de proveedor/cliente por tipo de contrato y el detalle HTTP 400.
- En `edb92e336` se reprodujeron el fallo AS-03 por la entrada SQL
  obsoleta de ba-02 y el error de lint por el nombre `module` en la
  prueba de tipos de pago de ba-13. No eran errores nuevos de contratos.
- En la copia histórica, al aplicar ambas correcciones, AS-03 pasa 3/3
  y el lint focal pasa. En el candidato integrado local pasan 26 pruebas
  en 7 archivos; TypeScript y lint focales pasan. No se alteró el control.
- Antes de reconstruir la cadena, conservar la cobertura y no duplicar
  los arreglos ya adelantados. Los cortes históricos no se reescribieron.
