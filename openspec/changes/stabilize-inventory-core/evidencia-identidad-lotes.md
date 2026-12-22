# P0-04 — Identidad y procedencia de reposiciones

## Corte identidad 01 — identidad del producto y códigos únicos

Base 3e0913f90 (tren #657–662). `Producto` tiene unicidad por tenant de SKU, código interno y código negocio, todos anulables. SKU nulo no es clave de agrupación. `auto` y `sumar_stock` conservan el ID elegido y su SKU; no se modifica esa política. `nueva_instancia` explícita continúa admitida por el esquema Zod, modelo de restock y el formulario web; no se halló ruta móvil directa de restock en el backend. No se cambia la API ni se elimina el diálogo.

RED PostgreSQL 17: la prueba con código interno real y SKU no nulo falla al confirmar `nueva_instancia` con «Ya existe un registro con estos datos únicos». El helper copiaba el código único del padre. Las dos pruebas del helper revelaban el contrato obsoleto. La prueba normal y SKU nulo pasó desde el inicio (caracterización, no RED). GREEN: la instancia nueva no hereda el código interno; queda nulo, conserva parentesco explícito y puede recibir un identificador propio después. No se inventan SKU ni códigos; la clave idempotente devuelve el mismo hijo y no duplica compra/Kardex. Padre conserva saldo, SKU y código interno. 7/7 PG, 57/57 unitarias/UI, TypeScript focal y lint aprobados. Diff check con CRLF reconocido para preservar el archivo legado. Sin migración.

## Siguiente corte: procedencia técnica de compra de reposición

- En la base desechable, consulta de solo lectura sobre tenants sintéticos r01: 10 compras RESTOCK, 0 con lote del producto. No representa producción. `Lote` carece de FK a `CompraProducto`; el FIFO actual no tiene fuente RESTOCK explícita.
- No copiar `4ff3bcde7` entero: retira `nueva_instancia` y reemplaza una regla de fuentes SQL. El nuevo lote interno debe vincular la compra, tenant y producto, uno por compra; fecha y costo unitario histórico en moneda funcional, sin doble conversión. No implica lote comercial ni vencimiento.
- Próximo corte: esquema aditivo, FK compuesto, exclusión de fuentes incompatibles, preservación estricta de las tres fuentes anteriores y de los controles de factura-recepción. Migración primero en copia desechable con prueba de upgrade; no reconstruir histórico por nombre o SKU nulo.
- Posteriormente: crear lote + consumo FIFO + retorno como recorrido coherente, comprobar reintento, rollback y no descontar disponibilidad dos veces. Revisar anulación de CompraProducto y exclusión de lotes anulados antes de integración. No activar el escritor de lotes nuevo sin consumidor FIFO listo.
