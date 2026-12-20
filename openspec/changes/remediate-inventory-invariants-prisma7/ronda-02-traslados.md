# Ronda 2 · Traslados de inventario

Base: `origin/main` en `b8305c899f4d4ff338ea7d0769968b3296311ee7`. Rama aislada `fix/inventory-r02-transfers`.

| Invariante | RED existente | Corrección y comprobación |
| --- | --- | --- |
| #04 Edición concurrente | La acción admitía una edición desde una lectura ya obsoleta. | La edición reclama la fila por empresa, identidad, estado y valores observados. En PostgreSQL, de 5 a 6 y 7 solo gana la primera; documento 6, saldos 14/16 y seis asientos incluyendo dos compensaciones. |
| #05 Edición vs. cancelación | La edición posterior a cancelación podía mover stock desde una lectura vieja. | Cancelación valida la misma identidad operativa al aplicarse; la edición obsoleta devuelve conflicto. Con cancelación primero, PostgreSQL conserva documento cancelado y saldos 20/10. |
| #06 Reintento de recepción | Repetir 4 y luego usar la misma intención con 2 elevaba la recepción de 4 a 10. | Clave UUID, cantidad solicitada y resultado en la misma transacción que saldo y Kardex. En PostgreSQL, dos recepciones simultáneas con clave idéntica dejan cuatro unidades y un par de asientos. Reutilizarla con otra cantidad devuelve conflicto; una entrega legítima usa otra clave. |

La interfaz reserva la clave en el navegador hasta una respuesta positiva. El contrato exige clave para cantidades explícitas; el camino legacy sin cantidad solo puede recibir todo el pendiente y no puede repetir el movimiento tras completarse.

Migración aditiva: `20261220184000_transferencia_recepciones_idempotentes`, columna JSONB nullable, sin backfill. No supone intención histórica. Antes de integrar, validar la migración contra el esquema vigente en staging y planear su aplicación antes del despliegue en Railway. No se modificó producción.
