# Reintentos de ventas móviles

`POST /api/mobile/v1/sales/create` acepta el encabezado opcional `Idempotency-Key`
con un UUID. Sin él, cada solicitud puede crear una venta nueva. Aplicar primero
la migración `20261226000000_venta_movil_recibo` y desplegar en todas las
instancias antes de activar reintentos en clientes.

1. Al autorizar el envío, guardar de forma duradera el UUID y el cuerpo JSON.
   Los borradores editables no se envían.
2. Si se pierde la respuesta, reutilizar la misma clave, empresa, usuario y
   contenido. El orden de las propiedades no importa; el de los ítems sí.
3. Un envío ya confirmado devuelve la venta actual con el mismo `ventaId`.
   El recibo se escribe en la transacción de inventario. No caduca automáticamente.
4. Una clave inválida devuelve 400. Un 409 `IDEMPOTENCY_CONFLICT` indica otro
   contenido y `IDEMPOTENCY_UNAVAILABLE` una venta que ya no está disponible.
   Detener los reintentos y revisar la operación sin generar otra clave.
5. Ante `PRICE_MISMATCH` o `STOCK_INSUFICIENTE`, conservar el original para
   revisión. Antes de autorizar una corrección, resolver cualquier envío incierto.
