# Handoff de cierre — Sesión F

## Seguimiento posterior al despliegue

- La cadena de PR #321–#335 quedó integrada en `main`. CI final 47593315653
  terminó correctamente para `1c9c177c90405b0fdb151d5841e6329840c98d38`;
  Railway publicó ese commit con estado SUCCESS y el sitio respondió HTTP 200.
- La migración de idempotencia falló por un índice ausente; el PR #335 corrigió
  el SQL, se resolvió el intento fallido y se verificó la migración aplicada y el
  índice creado. El arranque volvió a tener sincronización automática desactivada.
- F-8 verificado en Safari con Lolo: producto QA, almacén principal, ubicación
  General y rango 24–30 de noviembre de 2026 muestran cinco movimientos, incluidos
  los del 29 y 30. Con todas las ubicaciones se observaron ocho movimientos.
- F-9: se creó la plantilla `QA Sesion F Variantes`, con dos variantes `QAFVAR-S`
  y `QAFVAR-M`, stock cero, costo 10 y precio 15. Falta comprobar la repetición de
  generación sobre la misma plantilla; la pantalla no muestra esa acción.
- F-6: el único cliente visible, `Cliente QA Enforce`, no mostró deuda ni
  historial desde el 1 de noviembre; sigue pendiente validar un PDF con movimientos.
- F-7: los dos lotes existentes no tienen vencimiento. La recepción QA en
  borrador requiere un flujo que permita introducir lote y vencimiento; la pantalla
  de órdenes actual no envía esos campos al registrar la recepción.
- El proposal y nueve specs originales existen en el commit histórico `503aa0356`
  pero no en la versión actual de este cambio (salvo la spec de nómina). Requieren
  reconciliación con las decisiones posteriores antes de restaurarlos.

Las secciones siguientes describen el estado anterior a la publicación; los gates
de push, merge y despliegue allí mencionados ya fueron ejecutados.

Fecha: 2026-12-05
Rama: `codex/sesion-f-pr-stack` (cadena de PRs)
Base verificada: `origin/main` = `9017305cc5953a88eb7103616038360d69bf215e`

## Estado

F-0 a F-10 quedaron implementadas y verificadas localmente en el worktree de
cierre. La matriz focalizada pasó **367 pruebas en 34 archivos**, más **41
pruebas complementarias** de FIFO/FEFO y putaway; el contrato de aislamiento
pasó **7/7 (0 offenders)**. TypeScript, ESLint focalizado y `prisma validate`
terminaron correctamente. Después de la inspección en Safari se corrigió en la
rama local el límite inclusivo de fecha final del Kardex y se agregó una prueba
de regresión. La revisión visual de producción se completó con el usuario/tenant
Lolo, en modo lectura y sin escrituras contables. La corrección local todavía
requiere publicación y verificación posterior para confirmar su efecto en
producción.

La evidencia y los gates restantes están documentados abajo.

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
| F-8 | CRUD tenant-scoped de ubicaciones, recepción con regla por producto/categoría validada contra almacén y Kardex filtrable. El filtro de fecha final ahora incluye todo el día seleccionado; regresión cubierta localmente. Migración de idempotencia aborta si detecta colisiones previas. |
| F-9 | Plantillas y variantes, aislamiento por tenant, protección de borrado, SKU con reintento e idempotencia aun cuando una generación previa usó sufijos. |
| F-10 | Tests, typecheck, lint, validación Prisma e índice Graphify completados; tareas reconciliadas. |

## Verificación visual en Safari (producción)

- La sesión abierta corresponde a Lolo; el menú de usuario mostró `lolo`.
- F-6: `/busy/contabilidad/analisis-cuenta-cliente` cargó. El PDF de estado de
  cuenta se descargó como
  `estado_cuenta_cmx2lhhse000nmf012g76mh8x_2026-12-05.pdf` (4 KB). Se confirmó
  la descarga, pero no se revisó el contenido del archivo. La pantalla mostró
  el cliente QA seleccionado, sin facturas pendientes y deuda RD$0.00; esto no
  valida saldos con movimientos reales.
- F-7: `/busy/inventario/lotes` mostró dos lotes del producto QA, con
  disponibilidad 1/1 y 10/10, sin fechas de vencimiento. La trazabilidad del
  primer lote abrió y mostró compra de origen, existencia inicial 1,
  disponibilidad 1, asignación 0 y ningún movimiento de venta asociado. Como
  ambos lotes carecen de vencimiento, las alertas de vencimiento no pudieron
  comprobarse con los datos disponibles.
- F-8: `/busy/inventario/kardex` permitió filtrar por tipo Almacén, almacén,
  ubicación hija `General` y producto QA. Con el rango explícito 2026-11-24 a
  2026-11-30, producción mostró 2 movimientos (24 y 27 de noviembre) y omitió
  los movimientos del 29 y 30, confirmando que el límite superior excluía el
  día seleccionado. Tras probar el mismo defecto localmente, `getKardex` se
  corrigió para usar el comienzo del día siguiente como límite exclusivo. La
  prueba nueva y las pruebas focalizadas pasan; el fix sigue sin desplegarse,
  así que su comportamiento en producción debe repetirse después de la
  publicación.
- F-9: `/busy/inventario/variantes` cargó el módulo y el formulario de creación;
  la pantalla indicó que todavía no hay plantillas. No se creó ninguna
  variante en producción.
- No se crearon ni modificaron registros durante esta revisión.

## Commits locales

| Área | Commit |
| --- | --- |
| F-1 | `94e1c9115` — completar conversiones de unidad en compras y POS |
| F-6 API | `842986c4a` — corregir importes del estado de cuenta en API |
| F-6 pruebas | `dd4f7b5e3` — cubrir saldos y monedas del estado de cuenta |
| F-6 PDF | `46301f11a` — generar estado de cuenta PDF por moneda |
| F-7 | `c529dc3b2` — mostrar alertas de lotes con saldo efectivo |
| F-8 ubicaciones | `c30da2a5f` — agregar acciones para ubicaciones avanzadas |
| F-8 pruebas ubicaciones | `b834e0d4e` — cubrir reglas de ubicaciones avanzadas |
| F-8 recepción | `dc360c8da` — aplicar ubicación en recepciones de compra |
| F-8 idempotencia | `8b6bd6b39` — mantener idempotencia de movimientos por evento |
| F-9 lógica | `fc62188b3` — hacer idempotente la generación de variantes |
| F-9 pruebas | `53a216a64` — cubrir colisiones e idempotencia de variantes |
| F-10 | `0bebaa305` — cerrar el handoff y reconciliar tareas |
| F-8 fecha final | `a65ad9949` — incluir el día final en kardex |
| Evidencia UI | Este commit — registrar verificación en Safari y actualizar gates |

## Verificaciones ejecutadas

- `pnpm exec vitest run` con 36 rutas explícitas de F-1 a F-9 y
  `src/lib/__tests__/test-isolation-contract.test.ts`: **34 archivos, 367
  pruebas pasadas**.
- `pnpm exec vitest run src/lib/services/__tests__/fifo-allocation.test.ts
  src/features/inventario/__tests__/lotes.test.ts
  src/features/inventario/__tests__/actions-putaway.test.ts
  src/features/inventario/services/__tests__/putaway.test.ts`: **41/41**.
- Tras detectar el límite exclusivo incorrecto, la regresión pasó de fallar a
  verde. `pnpm exec vitest run src/features/inventario/__tests__/movimientos.test.ts
  src/features/inventario/__tests__/actions-kardex.test.ts
  src/features/inventario/__tests__/kardex-page-client.test.tsx`: **30/30**.
- `pnpm run typecheck`: terminó sin errores después de la corrección del Kardex.
- ESLint focalizado en `movimientos.ts` y `movimientos.test.ts`: sin errores.
- `pnpm exec eslint <archivos TypeScript/TSX cambiados>`: 0 errores; 3 avisos
  preexistentes en `compra-producto-form.tsx` (React Hook Form `watch` y dos
  dependencias de `useMemo`).
- `DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:5432/tcp_validate
  pnpm exec prisma validate`: esquema válido.
- `graphify update .`: actualizado; grafo local reportó 53 882 nodos
  y 90 695 relaciones. No produjo visualización HTML por exceder el límite
  configurado. Reportó 61 archivos de entrada que no generaron nodos; estos no
  impidieron actualizar el grafo.

## Gates previos a integración o despliegue

1. El diff local fue revisado y comprometido; el worktree quedó limpio.
2. Preflight de producción ejecutado el 2026-12-05 mediante consulta de solo
   lectura sobre `StockMoveLine`: **0 grupos duplicados y 0 filas afectadas**
   para la nueva clave de evento (tenant, origen, producto, tipo/ubicación y
   secuencia). La migración `20261205000000_stock_move_location_idempotency`
   conserva la comprobación fail-closed al desplegar.
3. La revisión visual de Lolo quedó documentada arriba. Quedan pendientes para
   una validación funcional de datos: un lote QA con vencimiento para revisar
   alertas y una plantilla de variantes para ejecutar la generación; no se
   añadieron datos de prueba a producción. Tras desplegar la corrección local
   del Kardex, repetir el rango 2026-11-24 a 2026-11-30 y confirmar los cinco
   movimientos, incluidos los del 29 y 30.
4. El cambio queda listo para revisión local. No se hizo push, merge ni despliegue;
   requieren el gate correspondiente.

## Archivos de seguimiento

- `tasks.md`: checklist de F-0 a F-10 reconciliado con lo implementado.
- `design.md`: decisiones de diseño originales; consultar junto con esta nota
  para las diferencias sobre saldo derivado de lotes y filtro por fecha del
  estado de cuenta.
