# Handoff de cierre — Sesión F

## Verificación final posterior a PR #354 — 2026-12-07

- PR #354 quedó integrada en `main` como `466ce9f3`; su CI de `main`
  (`47862317302`) terminó en verde. Railway deployment
  `dec3a886-ddd3-4cdb-8b17-b1da4d54682a` terminó `SUCCESS` y `/api/health`
  confirmó el mismo SHA saludable.
- La revisión posterior en Safari, tenant Lolo, confirmó que la orden de compra
  QA continúa en `BORRADOR` y la recepción en `0/1`; no se registró inventario.
  La pantalla de cuentas muestra 99.899 CUP actuales, sin demostrar el saldo al
  30/11/2026 ni reemplazar un extracto independiente y conciliación completa.
- F-6 y F-7 requieren movimientos de producción que debe ejecutar el usuario;
  F-9 quedó repetida y verificada. El cierre global sigue abierto hasta recibir
  el respaldo bancario del corte y validar funcionalmente F-6 y F-7.

## Actualización de cierre y despliegues — 2026-12-07

- PR #350 y PR #351 quedaron integradas en `main` (37 y 17 inserciones,
  respectivamente; cada PR tuvo menos de 200 líneas modificadas). CI de PR y de
  `main` quedó verde después de cada merge. Railway terminó `SUCCESS` para
  `011b7bb9` y `82f71c8b`; `/api/health` reportó `82f71c8b` saludable.
- F-8 se repitió en Safari contra producción con el producto QA y el rango
  2026-11-24 a 2026-11-30. El Kardex mostró 8 movimientos: compra y devolución
  del 24/27, compra y transferencia del 29, y venta y dos líneas de transferencia
  del 30. Queda verificado que el filtro incluye el día final. El total de ocho
  corresponde a todas las ubicaciones; en la consulta anterior, `General` mostró
  cinco.
- F-9 quedó verificado en la segunda plantilla QA: al reenviar y recargar,
  persistió una plantilla con sus tres variantes S/M/L, sin duplicados. Los tres
  productos QA tienen precio, costo e inventario en cero.
- F-6 sigue sin movimientos de factura/pago en el cliente QA y F-7 no tiene lote
  con vencimiento. La prueba pendiente exige generar una factura/pago y confirmar
  una recepción QA; ambas escrituras afectan datos de producción y debe ejecutarlas
  el usuario desde Safari antes de verificar el desglose y la alerta FEFO.
- PR #353 agregó al formulario de recepción el código de lote y su vencimiento
  cuando el tenant tiene `lotes-series`. Sus 57 líneas quedaron integradas como
  `245c3799`; CI de PR y CI de `main` (47854814101) terminaron verdes. Railway
  desplegó `e2b6fa10` con `SUCCESS` y `/api/health` confirmó el SHA `245c3799`.
- En Safari, Lolo aún muestra la orden QA como `BORRADOR` y la recepción previa
  como 0/1. No se confirmó la orden ni se recibió inventario. Falta que el usuario
  complete la recepción con lote/vencimiento y luego verificar lote, saldo y alerta
  FEFO en producción.
- La continuidad bancaria sigue sin certificación histórica. Las búsquedas en
  Drive no localizaron extracto ni respaldo independiente con fecha de corte
  30/11/2026; el respaldo disponible es del 5/12 y no basta para una conciliación
  completa al corte. No se hicieron escrituras de banco, contabilidad ni períodos.

## Actualización de continuidad y despliegues — 2026-12-07

- La cadena de PRs #343–#348 está integrada en `main`; cada PR quedó bajo 200
  líneas y su CI fue verde. CI de `main` también quedó verde después de cada
  merge. La última integración es `0bebc254` (PR #348).
- Railway desplegó con `SUCCESS` las seis integraciones; el último deployment
  (`fae79f35`) sirve `0bebc254` y `/api/health` respondió HTTP 200.
- PR #344 agregó el esquema del expediente. El primer arranque se detuvo porque
  la migración no estaba aplicada; tras prevalidar cero cuentas duplicadas se
  aplicó por túnel privado `20261206000000_expediente_recuperacion_bancaria`,
  se confirmó el estado Prisma al día y se redesplegó `main` con éxito. Es una
  migración de estructura; no reconstruye ni modifica saldos de negocio.
- PRs #345–#348 publicaron huellas de evidencia, el registro de borrador y sus
  pruebas. El servicio solo guarda una declaración en `PENDIENTE`; aún no hay
  action/ruta de usuario para aprobación, revocación o consumo por apertura.
  No se creó ningún expediente en producción, no se insertaron movimientos ni
  asientos, y diciembre sigue sin abrir.
- Se repitió la búsqueda en Drive para un extracto o respaldo independiente
  fechado al 30/11/2026; no se encontró. El dump disponible es del 5/12 y
  continúa sin certificar integridad al corte. Se conserva 99.899 CUP solo
  como saldo respaldado por las fuentes disponibles, no como saldo histórico
  certificado.
- F-6 y F-7 continúan pendientes de pruebas funcionales con datos apropiados:
  estado de cuenta con cargos/pagos persistidos y lote con vencimiento próximo y
  existencia. F-9 ya pasó la repetición de generación con verificación persistida
  de idempotencia, detallada en la actualización de cierre superior.

## Actualización de cierre — 2026-12-06

- Se reconcilió el proposal y las nueve specs de `503aa0356` con F-1…F-9 en
  [`reconciliacion-specs-historicas.md`](reconciliacion-specs-historicas.md).
  El proposal y ocho specs no se restauraron como actuales porque preceden a
  decisiones posteriores; sus requisitos se enlazan a las tareas y evidencia
  de cada fase.
- Se inspeccionó el PDF de `Cliente QA Enforce` descargado en
  `/Users/arturo/Downloads/estado_cuenta_cmx2lhhse000nmf012g76mh8x_2026-12-05.pdf`:
  tiene encabezado y firma, pero no cargos, pagos ni importes detallados. El
  formato está comprobado; el caso con movimientos sigue pendiente.
- Repetición local de suites F-6/F-7/F-9: **9 archivos, 56/56 pruebas verdes**.
  No demuestra interacciones de producción que dependen de un cliente con
  deuda, lote con vencimiento o generación real de variantes.
- Nueva inspección visual de Safari (Lolo, solo lectura): `/busy/inventario/lotes`
  muestra dos lotes del producto QA, con vencimiento `—` y saldo disponible
  1/1 y 10/10; no hay dato para validar la alerta. `/busy/inventario/variantes`
  muestra `QA Sesion F Variantes`, dos variantes `QAFVAR-S`/`QAFVAR-M` y stock
  0. La UI no presenta una acción para regenerar la plantilla existente.
- Chequeo del worktree: `tsc --noEmit` terminó con código 0, ESLint focalizado
  sin errores y `git diff --check` limpio. La revisión independiente no encontró
  riesgos críticos/altos en las rutas modificadas de transferencias; el
  prototipo histórico está limitado a una declaración pendiente y sigue sin
  revisión de ciclo de aprobación/consumo.
- La investigación bancaria está en
  [`recuperacion-bancaria-historica.md`](recuperacion-bancaria-historica.md).
  El respaldo verificado es posterior al corte; se conserva 99.899 CUP como
  cifra respaldada por los datos disponibles, sin certificar completitud al
  30/11. Diciembre no se abrió y producción no recibió escrituras.
- La rama local `codex/sesion-f-continuidad-ui` conserva cambios sin commit de
  resguardo de transferencias y documentación/prototipos de expediente. La
  migración y el servicio de borrador ya están publicados, pero no existe el
  ciclo de aprobación/consumo ni la integración con la apertura. El cierre
  funcional global permanece pendiente hasta completar evidencia bancaria y
  las pruebas de F-6/F-7/F-9 en datos apropiados.

El checklist 10.5 continúa abierto. No se marca F-6/F-7/F-9 como verificados
funcionalmente en producción ni se afirma integridad del saldo histórico.

## Seguimiento posterior al despliegue

- La cadena de PR #321–#335 quedó integrada en `main`. CI final 47593315653
  terminó correctamente para `1c9c177c90405b0fdb151d5841e6329840c98d38`;
  Railway publicó ese commit con estado SUCCESS y el sitio respondió HTTP 200.
- La migración de idempotencia falló por un índice ausente; el PR #335 corrigió
  el SQL, se resolvió el intento fallido y se verificó la migración aplicada y el
  índice creado. El arranque volvió a tener sincronización automática desactivada.
- F-8 verificado en Safari con Lolo: producto QA, almacén principal, ubicación
  General y rango 24–30 de noviembre de 2026 mostraron cinco movimientos,
  incluidos los del 29 y 30. En la repetición final, con todas las ubicaciones,
  se observaron ocho movimientos.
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
- F-6: `/busy/contabilidad/analisis-cuenta-cliente` cargó. El cliente
  `Cliente QA Enforce` no tiene facturas pendientes; deuda y vencidos muestran
  0 CUP. La pestaña Historial de Facturas está vacía. No hay pagos ni
  movimientos que permitan verificar el desglose funcional con actividad
  real. Los PDF locales del 2026-12-02 y 2026-12-05 son estados de cuenta de
  cliente, no extractos bancarios ni respaldos independientes del saldo al
  30/11.
- F-7: `/busy/inventario/lotes` mostró dos lotes del producto QA, con
  disponibilidad 1/1 y 10/10, sin fechas de vencimiento. La trazabilidad del
  primer lote abrió y mostró compra de origen, existencia inicial 1,
  disponibilidad 1, asignación 0 y ningún movimiento de venta asociado. En
  Recepciones existe un borrador QA de 1 unidad (0/1, total 10) y otra
  recepción recibida de 10 unidades (10/10, total 100). Ninguno produjo un
  lote con vencimiento visible. No se confirmó el borrador: esa acción recibe
  inventario y requiere el usuario en el control para completar una prueba
  operativa en producción.
- F-8: `/busy/inventario/kardex` permitió filtrar por tipo Almacén, almacén,
  ubicación hija `General` y producto QA. Con el rango explícito 2026-11-24 a
  2026-11-30, producción mostró 2 movimientos (24 y 27 de noviembre) y omitió
  los movimientos del 29 y 30, confirmando que el límite superior excluía el
  día seleccionado. Tras probar el mismo defecto localmente, `getKardex` se
  corrigió para usar el comienzo del día siguiente como límite exclusivo. La
  prueba nueva y las pruebas focalizadas pasan; el fix sigue sin desplegarse,
  así que su comportamiento en producción debe repetirse después de la
  publicación.
- F-9: se repitió la generación con la plantilla QA
  `QA Sesion F Repeticion 20261207`, producto `QA F9 Repeticion 20261207` y
  prefijo `QAF9R20261207`. Creó variantes S/M/L con precio, costo y stock cero.
  El segundo envío mostró temporalmente una fila duplicada, pero al recargar
  solo quedó una plantilla persistida y los mismos tres productos; no se
  duplicaron variantes.
- Esta pasada creó una plantilla y tres productos QA sin saldo ni costo. No se
  hicieron escrituras contables, bancarias ni de períodos.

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
| Evidencia UI | PR #350 — registrar verificación final en Safari y actualizar gates |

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
3. Las PR #344–#349 se integraron a `main`; la CI de integración quedó verde y
   Railway desplegó `d01c7ff4064dd8b28205c008ba0c45e40da35c7e` con estado
   `SUCCESS`. `/api/health` respondió HTTP 200 y reportó ese SHA.
4. F-6 sigue sin validar el desglose con movimientos funcionales y F-7 sigue sin
   un lote con vencimiento. Para obtener esos datos se requiere completar una
   factura/pago QA y confirmar una recepción QA; el usuario debe ejecutar esas
   escrituras desde Safari. F-8 ya se repitió en producción y mostró el día final.
   La repetición de F-9 confirmó persistencia idempotente tras recargar.

## Archivos de seguimiento

- `tasks.md`: checklist de F-0 a F-10 reconciliado con lo implementado.
- `design.md`: decisiones de diseño originales; consultar junto con esta nota
  para las diferencias sobre saldo derivado de lotes y filtro por fecha del
  estado de cuenta.
