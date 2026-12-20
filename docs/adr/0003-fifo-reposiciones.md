# 0003. Costos FIFO de reposiciones

Estado: aceptado.

La reposición aumenta el saldo del producto elegido por empresa e ID. Un SKU nulo
no identifica ni agrupa artículos. Los cambios de precio no crean variantes.
`auto` y `sumar_stock` usan el mismo producto; `nueva_instancia` solo permite recuperar
una respuesta confirmada con la misma empresa, clave y huella.

Cada compra de reposición genera un lote interno único, incluso si el producto no exige
lote comercial. Su código técnico no implica trazabilidad del fabricante ni vencimiento.
La entrada conserva fecha y costo unitario en la moneda funcional de la política contable.
El formulario ya convierte el costo; la divisa de pago no vuelve a convertirlo en FIFO.
Sin política se revierte la transacción. No se genera una factura adicional.

FIFO ordena el lote junto a las demás entradas y bloquea los lotes antes de sumar las
asignaciones. El disponible para FIFO descuenta las asignaciones vigentes una sola vez.
Una devolución reduce o elimina la asignación y conserva la evidencia de la porción restante.

La migración no reconstruye entradas anteriores. Para ensayar una revisión por empresa,
ejecutar `previsualizarFragmentacion(tx, tenantId)` y revisar los productos con padre y
compras `RESTOCK` sin lote. Repetir con una lista de `{ origenId, destinoId, compraId }`
respaldada por la compra y el vínculo de origen. La consulta muestra saldo y referencias
históricas, excluye variantes explícitas del mapeo y no modifica ventas ni inventario.
Los registros sin vínculo de padre requieren evidencia externa; el nombre no es evidencia.
