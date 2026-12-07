# Reconciliación de specs históricas — Sesión F

Fecha: 2026-12-06
Fuente histórica: commit `503aa0356`
Estado actual: las nueve fases funcionales constan en `tasks.md`; la spec de
nómina es la única spec histórica que permanece en el árbol. Esta nota conserva
la relación y las decisiones posteriores sin restaurar requisitos históricos
como si todavía fueran la especificación vigente.

| Fase | Spec histórica | Reconciliación con el cierre actual |
| --- | --- | --- |
| F-1 | `unidades-conversion` | Implementada en tareas 1.1–1.14. Las cantidades se persisten en unidad de stock; los factores del tenant aplican y los símbolos legacy mantienen fallback. |
| F-2 | `devoluciones-compra` | Implementada en tareas F-2. La devolución mantiene origen, kardex y evento contable; la anulación y sus límites constan en las tareas actuales. |
| F-3 | `proveedor-360-pricelist` | Implementada en tareas F-3: datos de proveedor, precios de compra y detalle 360. |
| F-4 | `gastos-recurrentes-adjuntos` | Implementada en tareas F-4. La generación es idempotente por período; usa el almacenamiento existente y vincula el empleado del viático. |
| F-5 | `nomina-config` | Implementada en tareas F-5 y conservada como la única spec en el árbol. La configuración del tenant alimenta horas extra; el perfil aporta salario base. |
| F-6 | `estado-cuenta-cliente` | Action y PDF implementados (tareas F-6). El PDF QA descargado el 2026-12-05 contiene encabezado y firma, sin cargos, pagos ni importes; no prueba el caso con movimientos. |
| F-7 | `lotes-fefo` | Lotes, asignación FEFO y alertas implementados (tareas F-7). La spec original pedía persistir `cantidadDisponible`; la decisión actual la deriva de entradas y asignaciones activas para evitar saldos duplicados. En Safari hay dos lotes, saldo 1/1 y 10/10, ambos sin vencimiento; no se puede comprobar una alerta real. |
| F-8 | `ubicaciones-nivel1` | Implementada en tareas F-8. La spec pedía ubicación default por producto+almacén; las tareas actuales describen resolver la regla por producto o categoría y validar una ubicación hoja del mismo almacén. El límite final se corrigió para incluir el día elegido; el handoff registra cinco movimientos tras repetir el rango en Safari. |
| F-9 | `variantes` | Generación, aislamiento e idempotencia implementados en tareas F-9. Pruebas locales pasan. Safari muestra la plantilla `QA Sesion F Variantes` con `QAFVAR-S` y `QAFVAR-M`, stock 0; la pantalla no ofrece regeneración sobre plantilla existente, por lo que el segundo disparo no se verificó en producción. |

El proposal, `design.md` y las ocho specs fuera de nómina siguen disponibles en
el commit `503aa0356`; el historial Git conserva la fuente original. La
decisión actual es dar seguimiento a estos requisitos mediante `tasks.md`, sus
pruebas y el handoff con evidencia posterior. No se restaura el proposal como
vigente porque su plan de ejecución y varias decisiones operativas preceden a
la cadena de PRs y las verificaciones descritas en el handoff.

Verificación adicional del 2026-12-06: 9 archivos focalizados de F-6/F-7/F-9,
56/56 pruebas pasaron mediante `pnpm exec vitest run`:

- `src/features/contabilidad/__tests__/estado-cuenta-cliente.test.ts`
- `src/features/inventario/__tests__/alertas-vencimiento.test.ts`
- `src/features/inventario/__tests__/actions-alertas.test.ts`
- `src/features/inventario/__tests__/alertas-vencimiento-badge.test.tsx`
- `src/features/inventario/__tests__/alertas-vencimiento-migration-contract.test.ts`
- `src/features/productos/__tests__/actions-variantes.test.ts`
- `src/features/productos/__tests__/variantes-migration-contract.test.ts`
- `src/features/productos/components/variantes-matrix.test.tsx`
- `src/features/productos/services/__tests__/variantes.test.ts`

Esto verifica lógica y contratos locales; no sustituye las pruebas visuales
con datos reales pendientes.
