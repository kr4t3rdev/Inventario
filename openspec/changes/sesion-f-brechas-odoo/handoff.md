# Handoff de cierre — Sesión F

Fecha: 2026-12-05
Rama: `codex/sesion-f-cierre-loop`
Base verificada: `origin/main` = `9017305cc5953a88eb7103616038360d69bf215e`

## Estado

F-0 a F-10 quedaron implementadas y verificadas localmente en el worktree de
cierre. La matriz focalizada pasó **367 pruebas en 34 archivos**, más **41
pruebas complementarias** de FIFO/FEFO y putaway; el contrato de aislamiento
pasó **7/7 (0 offenders)**. TypeScript, ESLint focalizado y `prisma validate`
terminaron correctamente. Los seis commits locales de cierre están registrados
y el worktree quedó limpio.

La verificación visual de la sesión de Lolo en Safari sigue pendiente: Safari
estaba abierto, pero sus grupos de pestañas disponibles no incluían Lolo. No se
usó Brave ni se hicieron escrituras contables en producción. Para completar esa
comprobación, abrir la pestaña del tenant Lolo en Safari y confirmar que queda
visible.

## Resumen por fase

| Fase | Estado y evidencia |
| --- | --- |
| F-0 | Plan y tareas reconciliados con la rama actual; se preservan en este cambio OpenSpec. |
| F-1 | Factores de conversión integrados en producción, compras y POS; selectores muestran el factor. Pruebas de unidades, recetas, formularios y precios. |
| F-2 | Devolución de compra con asiento formal, reversa y pantalla de compras. Pruebas de acciones y componente de devolución. |
| F-3 | Perfil 360 y precios de proveedor; pruebas de acciones y página. |
| F-4 | Plantillas recurrentes, adjuntos y selector de empleado; pruebas de gastos y panel. |
| F-5 | Configuración de nómina y vínculo de usuario de empleado; pruebas de acciones, fórmulas y tarjeta. |
| F-6 | Estado de cuenta y PDF con importes por moneda, saldos abiertos basados en deuda persistida e historial filtrado por fecha. Pruebas de acción, página y lectura de factura. |
| F-7 | Lotes, FEFO, trazabilidad y alertas visibles en Kardex con el feature habilitado. La disponibilidad es derivada de asignaciones activas; no se mantiene un segundo saldo ni estado persistido `AGOTADO`. La anulación revierte las asignaciones y recupera disponibilidad. |
| F-8 | CRUD tenant-scoped de ubicaciones, recepción con regla por producto/categoría validada contra almacén y Kardex filtrable. Migración de idempotencia aborta si detecta colisiones previas. |
| F-9 | Plantillas y variantes, aislamiento por tenant, protección de borrado, SKU con reintento e idempotencia aun cuando una generación previa usó sufijos. |
| F-10 | Tests, typecheck, lint, validación Prisma e índice Graphify completados; tareas reconciliadas. |

## Commits locales

| Área | Commit |
| --- | --- |
| F-1 | `452f56fcb` — completar conversiones de unidad en compras y POS |
| F-6 | `1612124a6` — corregir importes por moneda en estado de cuenta |
| F-7 | `44a133e3` — mostrar alertas de lotes con saldo efectivo |
| F-8 | `0331bfdaa` — mantener idempotencia de movimientos por evento |
| F-9 | `0418bed3f` — hacer idempotente la generación de variantes |
| F-10 | Este commit — cerrar el handoff y reconciliar tareas |

## Verificaciones ejecutadas

- `pnpm exec vitest run` con 36 rutas explícitas de F-1 a F-9 y
  `src/lib/__tests__/test-isolation-contract.test.ts`: **34 archivos, 367
  pruebas pasadas**.
- `pnpm exec vitest run src/lib/services/__tests__/fifo-allocation.test.ts
  src/features/inventario/__tests__/lotes.test.ts
  src/features/inventario/__tests__/actions-putaway.test.ts
  src/features/inventario/services/__tests__/putaway.test.ts`: **41/41**.
- `pnpm run typecheck`: terminó sin errores.
- `pnpm exec eslint <archivos TypeScript/TSX cambiados>`: 0 errores; 3 avisos
  preexistentes en `compra-producto-form.tsx` (React Hook Form `watch` y dos
  dependencias de `useMemo`).
- `DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:5432/tcp_validate
  pnpm exec prisma validate`: esquema válido.
- `pnpm exec graphify update .`: actualizado; grafo local reportó 53 873 nodos
  y 90 687 relaciones. No produjo visualización HTML por exceder el límite
  configurado. Reportó 61 archivos de entrada que no generaron nodos; estos no
  impidieron actualizar el grafo.

## Gates previos a integración o despliegue

1. El diff local fue revisado y comprometido; el worktree quedó limpio.
2. Verificar que la tabla de `StockMoveLine` no tenga colisiones con la nueva
   identidad de evento antes de ejecutar la migración
   `20261205000000_stock_move_location_idempotency`. La migración falla de
   forma cerrada ante colisiones.
3. Completar la verificación visual de Lolo en Safari cuando la pestaña vuelva
   a estar disponible.
4. El cambio queda listo para revisión. No se hizo push, merge ni despliegue;
   requieren el gate correspondiente.

## Archivos de seguimiento

- `tasks.md`: checklist de F-0 a F-10 reconciliado con lo implementado.
- `design.md`: decisiones de diseño originales; consultar junto con esta nota
  para las diferencias sobre saldo derivado de lotes y filtro por fecha del
  estado de cuenta.
