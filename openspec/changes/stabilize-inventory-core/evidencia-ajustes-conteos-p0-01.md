# P0-01.3b.5a — Ajustes manuales sobre Prisma 7

Base local 04952246b (módulo mermas). Las invariantes #07–08 previas solo certificaban anulación concurrente y hoja explícita de un ajuste antiguo.

RED PostgreSQL:
- Tres ajustes derivados de merma, vale o conteo se podían anular desde el flujo manual, fuera de la compensación del documento de origen.
- Salida multíhoja de ajuste manual se etiquetaba como un único movimiento General; una entrada en General podía compensarse debitando otra hoja.
- Dos ajustes absolutos con teórico 20 y conteos 18/17 aceptaban ambos deltas obsoletos bajo contienda real de fila.
- Consulta, alta y anulación admitían referencias a PV de otro tenant.

GREEN: se bloquean espejos en servidor/CAS y se oculta su anulación en la UI; nuevas entradas/salidas registran deltas físicos reales (HOJA explícita, PV sin hoja). Reversión valida sumas, origen y costo, afecta cada hoja exacta o revierte todo. Referencias del tenant y reclamo de cantidad física antes de aplicar el delta; saldo ausente inicializa cero de forma única dentro de la misma transacción. Los históricos sin marca mantienen solo el tratamiento legacy; no se certifica General asignado automáticamente.
13/13 PostgreSQL, pruebas unitarias/UI y tipos/lint focalizados. Sin migraciones. No tocar producción. Pendiente carrera entre apertura de conteo y ajuste, y escritores/lectores restantes.

## Corte conteos 01 — referencias y Kardex
- Base: cac22c99f; PostgreSQL 17, base desechable con 239 migraciones.
- RED 1 (3 fallos de aserción): finales duplicados o ajenos eran aceptados; salida agregada -6 aparecía en General aunque dos hojas tenían -3 cada una (reserva de 2 conservada).
- GREEN 1: 8/8 PostgreSQL; cada movimiento registra la hoja efectiva y costo, secuencia CONTEO-<línea>-HOJA-<n>; PV sin hoja. Diferencia no trazable revierte la transacción.
- RED 2 (3 fallos): inicio y conciliación en PV ajeno y producto inexistente sin varianza terminaban exitosamente.
- GREEN 2: 11/11 PostgreSQL; ubicación y referencias de productos validadas en transacción, incluso sin varianza. No se modifica la política del cálculo de varianza.
- 21/21 unitarias/UI, TypeScript focal y ESLint sin errores. Sin migración. Sin certificación retroactiva de Kardex legacy; pendiente apertura concurrente, capturas y movimientos externos durante conteos.

## Corte conteos 02 — apertura concurrente
- Base 4bf00ebae, PostgreSQL 17 desechable (239 migraciones). RED: 3 fallos de comportamiento; dos sesiones con lectura vacía creaban dos conteos de la misma hoja o agregado/hoja, y la apertura secuencial de alcances superpuestos también era aceptada.
- GREEN: consulta de alcance activo y creación de cabecera/líneas dentro de la misma transacción Serializable, P2034 se traduce a CONFLICT recuperable. Agregado excluye cualquier hoja; hoja excluye agregado o misma hoja. Hojas distintas pueden coexistir; cancelación permite abrir de nuevo.
- 14/14 PostgreSQL en dos ejecuciones, 21/21 unitarias/UI, TypeScript focal y ESLint verdes; sin migración. No certifica todavía exclusión con escritores de stock que usan otras transacciones.
- Pendiente: apertura vs ajuste manual y conciliación vs movimientos de venta, incluyendo stock teórico obsoleto y referencias durante capturas.

## Corte conteos 03 — apertura contra ajustes manuales
- Base 3edfb7990; PostgreSQL 17 desechable. RED 3: ajuste tardío tras apertura exitoso; conteo con teórico 10 pese al ajuste a 7; anulación durante conteo activo exitosa.
- GREEN: comprobar conteos activos dentro de transacciones Serializable de alta y anulación. P2034 -> CONFLICT recuperable; si la anulación perdió contra otra, conserva AJUSTE_NO_ANULABLE. CAS de saldo y ubicación/tenant se mantienen.
- Prueba adicional de caracteriza la carrera entre anulación tardía y apertura: ajuste permanece APLICADO, sin compensación Kardex ni cambio en saldo 7.
- 31/31 PostgreSQL (18 conteos + 13 ajustes), 43/43 unitarias/UI, TypeScript focal, ESLint y diff check aprobados. Sin migración; sin datos reales.
- Ventas y restantes escritores no adoptan necesariamente esta garantía; pendiente validar conciliación con stock que cambió durante conteo.

## Corte conteos 04 — conciliación frente a movimientos
- Base e194fb3fd; PostgreSQL 17 desechable. RED 4: venta de 3 desde teórico 10 aceptaba final 7 (doble descuento) o 10 (falsa conformidad); venta y restitución neta cero también aceptadas; venta entre lectura de cabecera y conciliación dejaba ajuste obsoleto.
- GREEN: SELECT parametrizado FOR UPDATE del saldo agregado, en orden estable y sin escrituras de journal; verifica teórico físico (hoja si aplica), movimientos Kardex desde apertura, y reclama cero si falta agregado antes de sumar. Si cambia, CONTEO_OBSOLETO; cabecera/líneas/ajustes/Kardex de conteo se revierten juntos. No impide vender: exige recuento si el snapshot perdió vigencia.
- Evidencia adicional: escritor retenía fila hasta commit (lock observado en pg_stat_activity); conciliación esperó y rechazó; detecta diferencia sin Kardex y permite sobrante legítimo desde saldo ausente. Pruebas del escritor de stock/Kardex utilizado por ventas, no E2E POS completo.
- 38/38 PostgreSQL (25 conteos + 13 ajustes); 43/43 unitarias/UI y 3/3 AS-03; tipos focales y lint verdes. Sin migración. No se certifica ABA legacy sin evidencia Kardex ni un evento backdated; pendiente revisar capturas, desglose legado de hoja e historia.

## Corte conteos 05 — saldos legacy sin desglose
- Base 3dab75c94; PostgreSQL 17 desechable. RED: cuatro fallos de comportamiento: apertura con 10 unidades agregadas y 0/6 detalladas, reserva agregada de 4 sin detalle reservado, y conciliación histórica de hoja con teórico cero que convertía saldo agregado 10 en 13 y registraba ajuste +3. El sobrante legítimo en hoja vacía con las diez unidades trazadas en otra pasó desde RED.
- GREEN: validar por producto la suma física y reservada de todas las hojas contra el agregado del almacén en apertura serializable y conciliación bajo lock del agregado. Si falta evidencia, STOCK_DETALLE_INCONSISTENTE, sin crear documento/movimiento ni asignar existencias legacy. No se atribuye una hoja por defecto ni se altera historial. Conteo agregado conserva su semántica.
- 5/5 regresiones nuevas, 43/43 PostgreSQL, 43/43 unitarias/UI y 3/3 AS-03; TypeScript focal y ESLint verdes. Sin migración, sin datos reales. Pendiente referencias de capturas y diagnóstico histórico; la igualdad de sumas no demuestra procedencia histórica.

## Corte conteos 06 — integridad de capturas
- Base 139699b0d. RED 8: captura con producto inexistente, línea de tenant ajeno o ubicación inexistente avanzaba a CONTEO_1; consulta ocultaba/mostraba ID inválido; segunda pasada sin autor/valor de primera avanzaba a CONTEO_2; valor final reemplazaba una captura inexistente y generaba ajuste de +2 desde saldo 10.
- GREEN: referencia de ubicación y producto bajo tenant de cabecera, rechazo de línea ajena en lectura y mutación, escritura de línea restringida al tenant y una fila exacta; segunda pasada exige valor y autor de primera, conciliación no sustituye una captura faltante. Transacción conserva estado y saldos al fallar. Dos usuarios distintos pueden registrar cero sin revelar la primera captura ni mutar stock antes de conciliar.
- 8/8 RED→GREEN y 1 caracterización positiva adicional; 52/52 PostgreSQL, 43/43 unitarias/UI, 3/3 AS-03, tipos focales y lint verdes, sin migración. No certifica identidad histórica de autores ausentes ni modifica documentos históricos; pendiente diagnóstico de solo lectura.

## Corte conteos 07 — diagnóstico histórico de solo lectura
- Base ec93695d0. RED: dos pruebas de contrato del informe fallaron porque no existían secciones de ajustes manuales y conteos; siete pruebas anteriores permanecieron verdes con fixtures válidos.
- GREEN: 9/9 pruebas SQL en PostgreSQL 17 desechable. Ajustes manuales: 6 documentos, 4 con alertas, 1 movimiento huérfano; separa secuencias legacy, cantidad original, reverso exacto por secuencia/hoja/costo y reverso inesperado. Excluye espejos de otros documentos del total manual.
- Conteos: 10 documentos, 7 con alertas, 1 movimiento huérfano; valida ubicación, referencias de línea, ambas pasadas, autores existentes/distintos, espejo y movimientos vinculados por secuencia de línea. Varianza cero legítima sin movimiento, cancelación sin movimiento y ajuste multíhoja coherente permanecen sin alertas. No demuestra pertenencia histórica del autor ni certifica la verdad física de un Kardex legado.
- El informe conserva aislamiento por empresa, REPEATABLE READ READ ONLY, timeout y máximo 500 documentos por sección con totales completos. Lint y diff check aprobados. Sin migración ni cambios de datos reales. Pendiente ejecutar sobre copia representativa anonimizada, incluida identidad/lotes; nunca reparar automáticamente por resultado del informe.

## Corrección CI #657 y #659 — conflicto al confirmar transacción Prisma 7
- CI 51125561957 y 51125568255: PostgreSQL devolvió DriverAdapterError con cause.kind TransactionWriteConflict y originalCode 40001 durante COMMIT; el CAS e invariantes se mantenían, pero la acción devolvía INTERNAL_ERROR. RED determinista: dos errores de apertura (40001 y 40P01), tres de alta/anulación de ajuste. No se alteraron las pruebas de concurrencia.
- GREEN: clasificador único P2034 o DriverAdapterError de conflicto y SQLSTATE 40001/40P01; no confunde 23505. Anulación vuelve a consultar estado confirmado. 14/14 PG en #657, 31/31 PG en #658, tren final 52/52 PG + 49 unitarias/UI + 3 AS-03 + 9/9 SQL, tipos/lint verdes. Actualización de las ramas encadenadas sin force push ni migraciones.
