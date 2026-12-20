# Ronda 1 · Reposiciones de inventario

Base: `origin/main` en `5f7ebdca21317ee3f4a08ddafa2116590b705fce` (incluye #607). Worktree `fix/inventory-r01-restock`.

| Invariante | RED observado en PostgreSQL | GREEN |
| --- | --- | --- |
| #01 Identidad | Cambiar costo/precio en modo automático intentó duplicar el SKU y falló por unicidad. | Se modifica el producto original (100 → 120 unidades). Crear otra instancia sigue siendo una elección explícita; no se cambia ese flujo. |
| #02 Reposición concurrente | Dos solicitudes de +20/+30 leyeron 100 y el saldo general terminó en 130. | Lock por producto/empresa antes de leer saldo y costo, seguido por incremento atómico. Producto y ubicación terminan en 150, costo ponderado en 134 con entradas a 160/230 y el Kardex contiene +20/+30. |
| #03 Reintento | El mismo envío devolvió un gasto nuevo al repetirlo. Una solicitud sin clave también escribía. | UUID obligatorio. La misma clave y el mismo contenido recuperan el recibo original, incluso en paralelo; si cambia el contenido hay conflicto. No genera otro gasto, compra ni movimiento. |

La interfaz conserva la clave del mismo contenido en la pestaña hasta respuesta positiva, incluso al remontar. Guarda solo la huella y la clave; sin almacenamiento, la retiene mientras el formulario está abierto. No se intenta deducir intenciones de solicitudes históricas. Permisos y validación de periodo siguen aplicándose.

Migración aditiva `20261220205000_restock_idempotencia`: tabla de recibos con llave compuesta empresa/UUID, sin backfill. Reclamo de la clave, stock, documentos, Kardex y respuesta se confirman juntos. No modifica asignación FIFO histórica ni emite movimientos retroactivos.

Integración: separar #01–02 y #03 en PRs encadenados menores de 400 líneas; mantener esquema, cambio de formulario y requisito UUID juntos en el segundo. Antes del merge final: ejecutar CI y validar la migración en staging; en Railway, verificar respaldo y aplicar únicamente la migración aprobada antes de publicar el código que la usa. No se tocó producción.
