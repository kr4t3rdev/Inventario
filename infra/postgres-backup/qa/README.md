# Ensayo sintético de retención (no activo)

Ejecutar `node --test infra/postgres-backup/qa/test-retention-preview.mjs` desde la raíz.
El catálogo artificial usa IDs qa- y pruebas ficticias; no consulta almacenamiento,
archivos, red, credenciales ni datos reales. No se conecta a ningún ejecutor.
La ventana propuesta es UTC de 30 días inclusiva; conserva la última copia verificada
de cada plan de origen dentro de su alcance y las verificadas protegidas. Una copia antigua solo permite revisión
humana; evidencia incompleta bloquea decisiones. No produce órdenes de borrado.
El plan de origen y su alcance requieren evidencia explícita y sintética; si falta o
no corresponde al registro, se bloquea la revisión del alcance afectado. No es metadata
durable real ni acredita pertenencia a un plan operativo.

El alcance de empresa exige tenantId explícito y el global usa qa-all, marcadores
ficticios que no certifican el modelo de identidad ni la recuperación selectiva real.
No acredita recuperación integral, RPO/RTO, custodia de claves, seguridad o retención operativa.

La correspondencia global ejecuta `node --test infra/postgres-backup/qa/test-global-correspondence.mjs`.
Compara exclusivamente 21 filas artificiales en memoria, con valores y relaciones exactos.
No consume datos de una restauración: el verificador operativo no ofrece evidencia de
las filas recuperadas. La recuperación global física y por alcance sigue sin certificarse.
