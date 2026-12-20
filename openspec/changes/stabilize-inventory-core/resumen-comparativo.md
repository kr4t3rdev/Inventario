# Resumen comparativo — Inventario TLA-ts y OpenSpec P0

Corte: 20 de diciembre de 2026. Comparación local de código y documentación; no es una conciliación de datos ni una reproducción de incidentes de producción.

## Fuentes y divergencias

| Fuente | Evidencia | Uso |
| --- | --- | --- |
| Producción y `origin/main` auditado | `f7f62dc3eec74cb60b027b2a6c35f331df93f7d7`, Prisma 7.10.1; CI de main 10/10 y revisión activa en Railway con HTTP 200 verificados anteriormente. | Base de todos los siguientes cortes. |
| Tren TLA-ts | `inventory-invariants-prisma7` conserva actualmente la ronda 5; los worktrees R01 son `inventory-r01-stock` (`9778f0b12`) y `inventory-r01-restock` (`f914e7988`). El último tiene exactamente el mismo árbol Git que `f7f62dc3`, aunque el squash cambia la ascendencia. | Evaluar el tren completo por los PR #594–609 integrados, no por el nombre de un worktree. |
| Worktree OpenSpec en Server | `fix/inventory-core-restock-p0-server` en `1711f4699`, Prisma 6.19.0. Base común `096a573e3`; 34 commits exclusivos de main y 12 de esta rama. Cambios de la rama: 152 archivos, +4.674/−1.340; 43 rutas tocadas por ambos lados (no equivale a 43 conflictos). | Fuente de casos de prueba y diseños candidatos. No fusionar, rebasar ni portar en bloque. |
| Worktree OpenSpec en disco local | `fix/inventory-core-restock-p0` en `81c456780`; 34 commits exclusivos de main y 2 de esta rama. Solo RED/GREEN inicial de identidad. | Referencia histórica. No representa el avance de la rama Server. |

El plan exacto en la Mac ya difería del publicado: reutiliza `StockUbicacion`, `StockMoveLine`, `VentaItem`, `ProductoPlantilla`, `Lote` y `PurchaseAllocation`. No propone crear sistemas paralelos. Esta revisión conserva los requisitos de la spec y actualiza el orden, el estado y la evidencia.

## Cuatro P0, con límite de la evidencia

| P0 | En main / desplegado | Rama Server y trabajo que queda |
| --- | --- | --- |
| **01 · Saldo y Kardex** | #608 sincroniza incremento legado, ubicación y Kardex en su transacción de reposición. #602–607 corrigen rutas concretas de recepciones, ajustes, conteos y traslados; #599–601 cubren producción y compra. La existencia de `Producto.stock`, `StockUbicacion`, detalle y Kardex no demuestra que todos tengan la misma semántica. | `9da40e220` duplica el objetivo de Kardex de reposición; `1711f4699` trata **valoración**, no elimina la doble fuente de saldo. Sigue abierta la matriz de escritores/lectores, conciliación por corte (físico ≠ disponible; el detalle no se suma al agregado), reservas, aperturas, reportes/móvil, discrepancias y rollback. |
| **02 · Venta completa** | La [acción de venta](https://github.com/kr4t3rdev/Inventario/blob/f7f62dc3eec74cb60b027b2a6c35f331df93f7d7/src/features/ventas/services/venta-mutation-service.ts#L609-L687) guarda cabecera, `items` y efectos de una venta efectiva en la misma transacción; [la lectura](https://github.com/kr4t3rdev/Inventario/blob/f7f62dc3eec74cb60b027b2a6c35f331df93f7d7/src/features/ventas/services/venta-read-service.ts#L24-L48) incluye líneas y asignaciones. No volver a implementar el defecto histórico. #594–597 y #605 refuerzan unidad, trazabilidad, devolución y sus reintentos. | La rama agrega recorridos de asignación de lote de reposición y valorizado histórico, incluido corte anterior a una devolución. Certificar dos SKU, rollback de la segunda línea, POS/pedido/oferta/móvil por separado, factura y reporte sin doble conteo. Inventariar ventas históricas incompletas sin inventar líneas ni costear con precios actuales. |
| **03 · Concurrencia e idempotencia** | #608 usa `FOR NO KEY UPDATE` por tenant/producto y relectura antes del promedio e incremento; prueba +20 y +30 sobre 100 → 150 en ambos saldos y dos entradas. #609 usa UUID obligatorio, unicidad compuesta, huella y recibo en la misma transacción; valida permisos antes de recuperar el recibo y no duplica efectos. Cinco pruebas PostgreSQL de reposición verificadas durante la ronda; también hay casos de carreras específicas en otras rondas. | `91df623c1`, `9da40e220` y `5353f1d98` solapan lo anterior. Server usa clave opcional para reposición ordinaria, bloqueo consultivo y otra tabla: no sustituir el contrato de #609. Rescatar pruebas de rollback contable/pago, aislamiento de la misma clave entre empresas y revocación de permisos; luego cubrir carreras entre distintos escritores y orden global de bloqueos. |
| **04 · SKU y procedencia** | #608 conserva ID/SKU en reposición normal aunque cambien precio o costo. Mantiene `nueva_instancia` explícita. Crea `CompraProducto` y Kardex, pero esa ruta no contiene alta explícita de un lote de reposición enlazado a FIFO. #595, #596, #598 y #601 protegen unidad, origen, valoración y lotes en casos específicos. | `4ff3bcde7` aporta lote interno por compra, enlace FK a compra y asignación FIFO/devolución, ADR y vista previa de fragmentación con evidencia; deshabilita **nuevas** operaciones `nueva_instancia`, salvo reproducir un recibo previo. Es un cambio de contrato, no una consecuencia obligatoria del lote. Pendientes: probar la procedencia sobre Prisma 7, política de SKU nulo, mapeo histórico, compatibilidad y decisión explícita de producto para ese modo. |

## Cobertura del tren, sin extrapolar

| Ronda / invariantes | PR | Solapamiento con el plan |
| --- | --- | --- |
| 1 · 01–03 | #608–609 | SKU en reposición normal, incremento concurrente, Kardex y recibo único. |
| 2 · 04–06 | #607 | Edición/cancelación de traslado y reintento de recepción. |
| 3 · 07–12 | #603–606 | Reversos de ajuste por ubicación, conteo concurrente, reintento de devolución y cancelación de producción. |
| 4 · 13–15 | #602 | Identidad de recepción de OC, reintento y orden del cursor móvil. |
| 5 · 16–18 | #601 | Estado de pago, coste promedio concurrente y baja de lotes anulados. |
| 6 · 19–23 | #599–600 | Cierre/cancelación de producción, rendimiento, merma y rollback contable. |
| 7 · 24–26 | #598 | Recepción parcial, factura anulada y coste de compras/recepciones. |
| 8 · 27–28 | #597 | Redondeo de devolución por tramos y recibo concurrido. |
| 9 · 29–31 | #596 | Cobertura FIFO, orden cronológico y conservación de procedencia. |
| 10 · 32–34 | #594–595 | Unidad base con historial y notación decimal; no certifica redondeo monetario transversal. |

## Orden y riesgos de portabilidad

1. **Conciliar primero (P0-01), sin escrituras**: catálogo de rutas e informe por tenant, SKU, unidad base, ubicación y corte. Distinguir saldo legado vs proyección, reservas, huecos de apertura, Kardex y FIFO. Base PostgreSQL aislada y copia representativa anonimizada cuando se autorice; ningún ajuste automático.
2. **No incorporar `20261219000000_restock_idempotency`**. Crea `restock_idempotencias` con ID propio y FK `RESTRICT`; producción ya tiene `RestockIdempotencia`, PK compuesta y FK `CASCADE` de #609. Son contratos distintos. Conservar también UUID obligatorio, huella y recuperación de clave del formulario de main; no perder el control de respaldo ni abrir una segunda tabla.
3. **Portar solo la propuesta de procedencia** de `4ff3bcde7`, empezando por caracterización y migración nueva y aditiva sobre Prisma 7. Su migración sustituye la regla de procedencia de `purchase_allocations`: comprobar el contrato vigente de #596 antes de extenderlo. Una reposición → un lote interno vinculado a la compra; no crear otra fuente FIFO ni duplicar disponibilidad o coste. Probar venta, devolución parcial/total, anulación, cierre de la ventana temporal e históricos ambiguos. No aplicar SQL de la rama tal cual.
4. **Tratar precisión como corte separado**: `23d4e79c3` pasa columnas de compra y Kardex a `DOUBLE PRECISION`; `1711f4699` agrega cambios `DECIMAL` y reparte residuos de redondeo en hasta dos líneas. Antes de portar, comprobar unidad y moneda de cada campo, modo de redondeo, suma de centavos incluyendo devoluciones y consistencia entre Kardex/contabilidad/reportes. Distinguir «un efecto por operación» de «una fila física por operación» sin romper secuencias, reversos e idempotencia. No reusar las cuatro migraciones de precisión/FIFO de la rama: diseñar SQL nuevo y medir locks, impacto y reversión en copia.
5. **Integrar solo cortes que pasen TDD y los gates**: las suites de la rama Server son evidencia de alcance del código, no fueron reejecutadas en esta revisión ni prueban Prisma 7. No se tocó esquema, datos, ramas ni producción. El marketplace permanece bloqueado.
