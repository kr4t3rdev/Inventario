# Matriz P0-01.3b.3 — Traslados y reservas

Base `d03a86fe7` (#643), Prisma 7.10.1. Esta matriz distingue inspección de código y evidencia PostgreSQL; conserva la semántica existente de mover al recibir y no convierte una transferencia pendiente en reserva automáticamente.

| Entrada | Estado y permisos localizados | Físico/reserva | Kardex y control | Evidencia/pendiente |
|---|---|---|---|---|
| Web `createTransferenciaAction` | PENDIENTE o COMPLETADA; tenant y producto/origen/destino; guard gestión añadido en 3b.i | Almacén/PV leen StockUbicacion.cantidadDisponible; solo COMPLETADA mueve | Transacción, correlativo único, SALIDA/ENTRADA | Matriz cuatro topologías y SKU repetido validados |
| Web `aprobarTransferenciaAction` | PENDIENTE→APROBADA, permiso aprobar | No reserva ni mueve | CAS del estado | Caracterización pendiente: confirmar si negocio requiere reservar |
| Web `despacharTransferenciaAction` | APROBADA→EN_TRANSITO, gestión | No reserva ni mueve | CAS del estado | Caracterización pendiente |
| Web `completarTransferenciaAction` | APROBADA/EN_TRANSITO/PARCIAL→PARCIAL/COMPLETADA, gestión | Débito de disponible; incremento destino; conserva reserva | CAS datos/version, clave de recepción, SALIDA/ENTRADA por entrega | R02 #06 + prueba real 17 reservadas de 20: recibir 4 rechaza, 3 acepta |
| Web `updateTransferenciaAction` | No EN_TRANSITO/PARCIAL; guard gestión añadido en 3b.i | Reversa y reaplica si COMPLETADA | CAS de datos previos, compensación y nueva versión | R02 #04; relaciones nuevas verificadas en 3b.i; pendientes referencias históricas y hojas/costos al cambiar SKU |
| Web `deleteTransferenciaAction` | Soft-delete idempotente; guard gestión añadido en 3b.i | Revierte cantidad movida (total/recibida); disponible estricto | CAS completo + compensación histórica | R02 #05; falta certificar reversión por hoja |
| Móvil legado `DELETE /api/mobile/transfers/[id]` | Soft-delete idempotente, tenant; sin guard gestión explícito | Idéntico delta a web; reserva bloquea reversión | **Corregido:** CAS de producto/cantidad/ubicaciones y 409 para conflictos de stock | R03b.3a RED/GREEN real; permiso corregido en 3b.i; pendiente compensación exacta por hoja |
| Móvil v1 `GET /api/mobile/v1/transferencias{,/id}`; legado GET | Lectura por tenant; sin escritura | Documento, no disponibilidad | Sin Kardex | Lecturas con relaciones verificadas en 3b.v; comparar proyección de recepción parcial y autorización |
| `upsertStockUbicacion` | Helper usado por web/móvil | StockUbicacion agregado, StockUbicacionDetalle hoja; debita disponible atómicamente, mantiene reserva sin delta explícito | Transacción del llamador; reserva explícita requiere caracterización separada | Caso saldo origen/destino + detalle y reserva comprobado; resto de escritores no certificado |

### Cobertura por topología
- Almacén→almacén: comprobado R02 y casos nuevos. Dos ubicaciones, una hoja por almacén. No generalizar a reversión multíhoja.
- Almacén→PV, PV→almacén, PV→PV: comprobados saldo inicial operativo con reservas, traslado directo, recepción parcial y reversión. Fixtures sin historia de traslados permiten aislar la discrepancia PV; no certifican ventas ni FIFO.
- Recepción pendiente/aprobada/ tránsito no afecta saldo ni reserva por diseño actual. No introducir apartados de mercancía ni cambiar el momento de movimiento sin decisión explícita.

### R03b.3a: evidencia RED → GREEN
- PostgreSQL descartable, barrera de bloqueo de fila real: traslado completado 5, edición web a 7 gana, DELETE móvil obsoleto devuelve 200 y deja origen/destino 18/12 en vez de 13/17; rompe paridad con Kardex. Después de corregir: DELETE obsoleto 409, 13/17 y 6 movimientos; nuevo DELETE válido 20/10.
- Destino 15 unidades, 12 reservadas, 3 disponibles; cancelación de 5 revierte transacción pero devuelve 500. GREEN 409, documento COMPLETADA, 15/15, dos movimientos, reserva intacta.
- Caracterización adicional sin fabricar RED: recibir 4 con 3 disponibles rechaza sin movimientos; recibir 3 deja 17/13, reservas 17/2, disponibles 0/11, hoja igual a agregado; cancelar parcial móvil vuelve a 20/10, reservas 17/2, cuatro movimientos firmados.
- 6/6 PostgreSQL y 90/90 unitarias focalizadas; sin cambio de esquema ni estado de negocio. No se hicieron escrituras en producción. Revertir cambio de ruta para rollback.

### 3b.i — Permisos y relaciones (base a0c3bc9b5 / #644)
- RED real: cuatro operaciones sin permiso (crear, editar, cancelar web y cancelar móvil) aceptadas, edición de pendiente con almacén ajeno aceptada y edición origen=destino aceptada. Seis fallos de comportamiento; seis pruebas previas pasan.
- GREEN: permiso `inventario.transferencias.gestionar` en las cuatro entradas antes de mutar; HTTP 403 para móvil; nuevas referencias de producto/almacén/PV verificadas por tenant; origen distinto de destino. Se conserva el permiso de jefatura para aprobar/rechazar.
- 13/13 PostgreSQL incluyendo usuario no administrador con permiso y rechazo de tres tipos de referencia ajena; 90/90 unitarias, notificaciones simuladas, sin migración ni escrituras en producción.
- No se certifican referencias preexistentes malformadas ni consumidores de lectura. Revertir corte como rollback.

### 3b.ii — Disponible PV y cuatro topologías (base 9676cf0f0 / #645)
- RED real: PV con físico 20, reservado 5, disponible 15, sin transferencias históricas rechaza traslado de 4 a almacén o PV; además proyección de entrada 20 con reserva 18 y disponible 2 acepta PENDIENTE de 3. Tres fallos; 15 pruebas previas/caracterizaciones verdes.
- GREEN: ambos orígenes consultan la misma fuente `StockUbicacion.cantidadDisponible` por tenant/producto/ubicación; no se inventa registro faltante ni se recurre a la historia de ventas/traslados. La mutación ya usa el guard de disponibilidad en su transacción. No es cutover de otros lectores ni alteración de la política de no reservar en PENDIENTE.
- Las cuatro topologías conservan saldo 20/10 y reservas 5/2: traslado de 4 → 16/14; cancelación web devuelve 20/10. Repetido con recepción parcial y cancelación móvil. Cada recorrido conserva Kardex firmado [-4,-4,4,4]. 18/18 PostgreSQL y 100/100 unitarias (incluidos 12 cálculos históricos independientes). Sin migraciones ni escrituras productivas.
- Los escenarios de PV inicial se prueban con saldos sintéticos válidos, no con datos históricos de producción.

### 3b.iii — SKU repetido (base 531f81977 / #646 integrado)
- RED PostgreSQL: físico 20, reservado 15, disponible 5. Una única solicitud PENDIENTE [3,3] del mismo producto crea dos documentos pese a exceder disponible; reproducido en almacén y PV. Dos fallos, 18 regresiones verdes.
- GREEN: se totaliza por producto para validar admisibilidad, conservando cada línea/documento y el guard atómico del débito. [3,3] pendiente o completada rechaza con cero documentos nuevos/movimientos; [2,3] completa dos documentos, cuatro movimientos [-3,-2,2,3], saldo 15, reserva 15, disponible 0.
- 20/20 PostgreSQL, 100/100 unitarias, tipos y lint verdes. No se reserva stock para solicitudes pendientes ni se garantiza disponibilidad entre solicitudes distintas; la recepción protege el disponible. Sin migración ni escrituras productivas.

### 3b.iv — Referencias históricas (base cfde0bb18 / #647)
- RED PostgreSQL: documento existente con destino PV de otro tenant admite recepción; completado con origen PV ajeno admite edición y cancelaciones web/móvil. Cuatro fallos reproducidos con datos sintéticos (20 regresiones previas verdes); no implica que existan casos en producción.
- GREEN: tras CAS, guard transaccional verifica producto y ambos extremos dentro del tenant, exactamente un tipo de ubicación por extremo y origen distinto de destino. Edición valida nuevo documento y anterior si va a compensar stock; recepción y reversión validan original. NOT_FOUND/HTTP404 con rollback completo. Cancelación sin movimiento e idempotencia se conservan.
- 25/25 PostgreSQL (incluida caracterización extremos ambiguos), 100/100 unitarias; documento, saldos y Kardex intactos, sin crear stock asociado al PV ajeno. Un fixture unitario antiguo semánticamente inválido (sin destino) se hizo válido; sin debilitar asserts. Sin migraciones ni escrituras productivas.
- No se repara información heredada automáticamente ni se certifican las lecturas. La anulación por hoja exacta permanece pendiente.

### 3b.v — Protección de las lecturas (base 49ef16e19 / #648)
- RED real tras corregir fixture requerido: seis aserciones de lista/detalle web, móvil legado y móvil v1 aceptan documentos con producto o PV ajeno/extremos ambiguos. Contexto tenant real simulado en PostgreSQL descartable; 25 regresiones anteriores verdes.
- GREEN: filtro compartido en las seis entradas, antes de consultar/paginar/contar: producto del tenant, exactamente un extremo por lado y sus relaciones del tenant, sin eliminados. Detalle inválido no encontrado, lista excluye filas y total/página de tamaño 1 coherentes, no expone nombres/IDs sintéticos ajenos. No se altera formato, permiso ni autoridad de saldo.
- 31/31 PostgreSQL y 100/100 unitarias; sin migración o escrituras productivas. No certifica agregados del dashboard, consumidores distintos, estado histórico completo, self-loop legado ni reversión por hoja. No repara documentos inválidos.

### Corte 1.3b.3b.vi.a — movimientos y reversión por hoja
- RED PostgreSQL: cancelación web/móvil conservaba agregado [20,10] pero hojas [15,5,5,5] en vez de [10,10,10,0]; móvil devolvía 200 con reserva de la hoja exacta. Alta multíhoja registraba una salida agregada; recepción parcial tampoco registraba la traza.
- GREEN: alta y primeras recepciones registran deltas reales por hoja en la misma transacción (secuencia HOJA explícita; PV sin hoja). Reversión verifica producto/extremos, sumas y trazas activas, compensa cantidades/costos originales; edición conserva el extremo no modificado. Reserva/hoja inválida causa rollback.
- Una línea antigua con etiqueta General no acredita la hoja realmente debitada. Traslados/recepciones previos sin marca conservan el flujo legacy y no se certifican; no se inventa una asignación ni se cambia historia.
- Validación focalizada PostgreSQL y unitarias; el informe representativo de discrepancias históricas sigue pendiente. No hay migración.

### Corte 1.3b.3b.vi.b.i — informe histórico
- El reporte `scripts/ops/inventory-reconciliation.sql` incorpora traslados por tenant, incluyendo cancelados y referencias inválidas; movimientos huérfanos, saldo activo esperado de cada extremo, trazas antiguas o inválidas y reversos por secuencia/producto/ubicación/hoja/cantidad/costo. No asume historia por saldo neto cero.
- RED: faltaba la sección de traslados. GREEN: 6/6 pruebas sobre PostgreSQL 17 desechable; ocho traslados sintéticos (cuatro sin alertas, cuatro con señales), dos movimientos sin documento y tenant ajeno/ausente aislados. Vales: ocho sintéticos (dos sin alertas, seis con señales), un huérfano. Retiene REPEATABLE READ READ ONLY, timeout, límite 500 y totales completos.
- La cobertura histórica global continúa sin certificarse. Una cancelación sin evidencia puede ser una cancelación previa a recepción; se informa como indeterminada, no como pérdida probada. No se encontraron copias anonimizadas representativas en QA local; los fixtures sintéticos no las sustituyen.

Siguiente corte: evaluación sobre una copia representativa anonimizada y matriz de escritores restantes. No cerrar P0-01.3b hasta completar los escritores restantes, copia anonimizada y aprobación de autoridad.
