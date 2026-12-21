# Design — Cierre de brechas de inventario

## Línea base y estrategia de integración

Base vigente del análisis: `f7f62dc3` (Prisma 7). Consultar el [resumen comparativo](resumen-comparativo.md)
para la divergencia de worktrees y la evidencia por P0. La tabla siguiente
conserva la auditoría previa; no describe el estado desplegado actual.

No sustituir #608–609 por la implementación local de Prisma 6 ni crear una
segunda tabla de recibos. El lote técnico y el reparto de fracciones de centavo
son propuestas distintas y se validarán en cortes independientes desde main.
La política actual de `nueva_instancia` se conserva hasta acordar su cambio y
verificar clientes; el lote técnico por sí solo no obliga a retirarla.

## Evidencia histórica en 096a573e3

| P0 | Evidencia | Decisión |
| --- | --- | --- |
| 04 | `src/lib/restock-utils.ts:266-311` y `src/features/productos/actions-restock.ts:149-156`: el modo automático puede crear otro producto por precio. | Separar adquisición de variante. |
| 03 | `restock-utils.ts:428` y `actions-restock.ts:108-136,260-289`: saldo absoluto calculado antes de la transacción frente a un incremento por ubicación. | Probar la carrera; eliminar el cálculo obsoleto. |
| 01 | `src/lib/services/stock-ubicacion-service.ts:77-90,426` y `src/features/inventario/movimientos.ts:184`: débito condicional y Kardex por origen. | Verificar cobertura; no se observó registro explícito de Kardex en restock. Revisar efectos indirectos antes de añadirlo. |
| 02 | `src/features/ventas/services/venta-mutation-service.ts:548-698`: transacción, líneas y efectos salvo pedido. `venta-read-service.ts:24` incluye líneas. | Certificar el recorrido actual desde `createVentaAction`, no las rutas antiguas. |

## Identidad y adquisición

Reutilizar `ProductoPlantilla`, `Producto`, `Lote` y `PurchaseAllocation`.
La unicidad de SKU por empresa no cubre SKU nulos. Identificar por producto
vendible dentro del tenant; resolver faltantes y conflictos antes de exportar.
Revisar `auto`, `sumar_stock` y `nueva_instancia` con sus clientes. Un cambio
económico genera una entrada vinculada al documento, no una variante. Definir
cuándo corresponde un lote físico y cómo se enlaza con FIFO sin duplicar costos.
Una variante distinta requiere alta explícita y SKU propio. Mantener un mapeo
revisado de identificadores anteriores, sin reasignar ventas por similitud.

## Autoridad del stock

Evaluar `StockUbicacion` como autoridad por empresa, producto y ubicación; no cambiar la fuente antes de la conciliación en sombra.
El detalle por hoja desglosa el agregado; no se suma de nuevo. Documentar si
`Producto.stock` representa almacén, total o compatibilidad antes de cambiarlo.
Eliminar escrituras absolutas obsoletas; si se mantiene una proyección, actualizarla
en la misma transacción. Verificar también `stock-ubicacion-queries.ts` y
`src/lib/mobile-sync/product-sync-service.ts:83-92`.

Conciliar en la misma unidad y fecha de corte: físico final = apertura + entradas
− salidas + reversos con signo. Disponible = físico − reservado. Una reserva
no es una salida física. Los traslados tienen dos efectos opuestos. Conservar
`StockMoveLine` como historial inmutable con correcciones compensatorias.

## Transacciones y ventas

Validar tenant y permisos antes de consultar o devolver resultados previos.
Reutilizar débitos condicionales e incrementos atómicos. Ordenar bloqueos por
empresa, producto y ubicación, sin alterar el orden visible de líneas. Reintentar
solo conflictos transitorios con límite, sin llamadas externas en la transacción.
Persistir clave por tenant y operación, huella del contenido y resultado junto
con los efectos. La unicidad del movimiento no deduplica una solicitud nueva.

Verificar ventas, pedidos y facturación de ofertas por separado. Conservar
precio, conversión de unidad y costo histórico verificable por asignación FIFO
o evidencia equivalente. Conciliar ajustes, moneda, descuentos e impuestos
según contrato. No sumar cabecera y líneas ni recalcular con costos actuales.

## Transición y reversión

Aplicar únicamente extensiones justificadas. Ensayar reconstrucción idempotente
en copia anonimizada, marcar faltantes y comparar saldos, costos y documentos
en paralelo. Una sola autoridad; cualquier escritura doble debe ser transaccional.
Bloquear la activación ante diferencias no aprobadas. Probar desactivación por
bandera y recuperación conservando operaciones e históricos antes del cambio.
