/**
 * @description Inventario cerrado de raw SQL en producción (AS-03). El conteo
 * incluye cada referencia a $queryRaw/$executeRaw y sus variantes Unsafe; así,
 * agregar una llamada incluso dentro de un archivo permitido rompe CI hasta
 * revisar y actualizar explícitamente esta lista.
 * @module src/lib/db/raw-sql-allowlist
 */
export interface RawSqlAllowlistEntry {
  file: string;
  occurrences: number;
  reason: string;
  tenantGuarantee: string;
}

/**
 * @description Inventario verificado contra el árbol de producción.
 */
export const RAW_SQL_ALLOWLIST: readonly RawSqlAllowlistEntry[] = [
  {
    file: 'src/features/empleados/employee-lifecycle.ts',
    occurrences: 1,
    reason: 'Lock de la ficha antes de comprobar historial; evita perder referencias creadas concurrentemente al borrar.',
    tenantGuarantee: 'SELECT FOR UPDATE parametrizado por empleadoId y tenantId autenticado.',
  },
  {
    file: 'src/features/pago-salario/payroll-mutation-guard.ts',
    occurrences: 1,
    reason: 'Lock de documento de nómina posterior al lock contable, común a edición y reversión web/API.',
    tenantGuarantee: 'WHERE incluye pgId y tenantId autenticado.',
  },
  {
    file: 'src/features/turnos-pos/shift-lock.ts',
    occurrences: 1,
    reason: 'Serializa las mutaciones y el cierre del turno con un lock de fila.',
    tenantGuarantee: 'Identidad del turno y tenant autenticado parametrizados en la cláusula WHERE.',
  },
  {
    file: 'src/lib/services/inventory-product-lock.ts',
    occurrences: 1,
    reason: 'Serializa escritores de stock y asignaciones FIFO en orden estable.',
    tenantGuarantee: 'Cada lock filtra tenant autenticado e identidad de producto parametrizados.',
  },
  {
    file: 'src/lib/services/fifo-allocation.ts',
    occurrences: 1,
    reason: 'Lock de lotes RESTOCK en orden estable antes de sumar asignaciones FIFO vigentes.',
    tenantGuarantee: 'SQL parametrizado por tenant y producto; compra y lote unidos por identidad compuesta.',
  },
  {
    file: 'prisma/seed/backfill-tipos-pago-tenant.ts',
    occurrences: 1,
    reason: 'Lee TipoPago legacy sin tenantId antes de completar su backfill.',
    tenantGuarantee: 'Script offline; resuelve tenantId desde reconciliaciones o el primer tenant antes de actualizar.',
  },
  {
    file: 'prisma/seed/run-seed.js',
    occurrences: 1,
    reason: 'Ejecuta SQL de seed como operación administrativa offline.',
    tenantGuarantee: 'Solo seed; no procesa input ni requests de tenants.',
  },
  {
    file: 'scripts/backfill-ean13-segments.ts',
    occurrences: 3,
    reason: 'Inspección de columnas, lectura legacy y backfill EAN-13.',
    tenantGuarantee: 'Script administrativo offline; preserva tenantId de cada producto.',
  },
  {
    file: 'scripts/cleanup-ean13-test-tenants.ts',
    occurrences: 3,
    reason: 'Limpieza dinámica de tablas para tenants de prueba.',
    tenantGuarantee: 'Selecciona explícitamente tenantId de tenants marcados para prueba.',
  },
  {
    file: 'scripts/seed-e2e-user.ts',
    occurrences: 1,
    reason: 'Verifica la identidad real de PostgreSQL antes de crear documentos sintéticos del E2E temporal.',
    tenantGuarantee: 'Una lectura de current_database/current_user/puerto, sin datos de negocio. Guard desechable existente y comparación de identidad obligatoria; fixtures limitadas al nuevo tenant E2E de la misma transacción.',
  },
  {
    file: 'scripts/crm-e2e-snapshot.ts',
    occurrences: 1,
    reason: 'Comprueba identidad de la base desechable antes de leer fixtures CRM de E2E.',
    tenantGuarantee: 'Solo lee current_database/current_user/puerto; guard exige base local desechable, fixture CRM opt-in y tenant e2e explícito; todas las lecturas de negocio filtran tenantId.',
  },
  {
    file: 'scripts/fix-mi-empresa-sequence.mjs',
    occurrences: 2,
    reason: 'Reparación administrativa de secuencia y detección de duplicados.',
    tenantGuarantee: 'Script offline revisado por operador, no expuesto a requests.',
  },
  {
    file: 'scripts/validate-tenant-migration.ts',
    occurrences: 1,
    reason: 'Audita duplicados antes/después de migraciones tenant.',
    tenantGuarantee: 'Solo lectura administrativa agrupada explícitamente por tenantId.',
  },
  {
    file: 'scripts/ops/seed-ct1-gate-test-actors.ts',
    occurrences: 1,
    reason: 'Comprueba la identidad de la base local antes de sembrar usuarios sintéticos.',
    tenantGuarantee: 'Lee solo current_database/current_user/puerto; '
      + 'el guard exige loopback y tcp_test_* exacta.',
  },
  {
    file: 'src/app/api/contabilidad/reconciliacion/ventas/route.ts',
    occurrences: 5,
    reason: 'Paginación agregada y locks FOR UPDATE de ventas/cuentas.',
    tenantGuarantee: 'Queries parametrizadas incluyen tenantId resuelto por autenticación.',
  },
  {
    file: 'src/features/crm/actions.ts',
    occurrences: 2,
    reason: 'Serializa consentimientos y auditoría; FOR UPDATE bloquea nuevas FK antes de verificar evidencia para una fusión.',
    tenantGuarantee: 'SELECT parametrizado por clienteId y tenantId de requireTenant.',
  },
  {
    file: 'src/features/crm/services/cdp-perfil-service.ts',
    occurrences: 1,
    reason: 'Incremento atómico de contadores CDP nullable desde una compra reclamada.',
    tenantGuarantee: 'UPDATE parametrizado por clienteId y tenantId de la venta confirmada.',
  },
  {
    file: 'src/features/crm/services/cdp-reversion-service.ts',
    occurrences: 1,
    reason: 'Serializa la reversión acumulativa de una venta contabilizada antes del lock de cliente.',
    tenantGuarantee: 'SELECT FOR UPDATE parametrizado por ventaId y tenantId del flujo fiscal.',
  },
  {
    file: 'src/features/compras-servicios/actions.ts',
    occurrences: 2,
    reason: 'Locks FOR UPDATE para serializar aumentos de obligaciones y eliminación/reversión.',
    tenantGuarantee: 'Cada WHERE incluye compraServicioId y tenantId obtenido con requireTenant.',
  },
  {
    file: 'src/features/compras-productos/actions.ts',
    occurrences: 1,
    reason: 'Lock FOR UPDATE del producto antes de resolver unidad/factor y crear compra directa.',
    tenantGuarantee: 'El lock filtra por productoId y tenantId de requireTenant antes de leer conversiones.',
  },
  {
    file: 'src/features/contabilidad/actions-cuentas-bancarias.ts',
    occurrences: 1,
    reason: 'Comprueba la existencia de un expediente antes de permitir cambios bancarios con evidencia histórica.',
    tenantGuarantee: 'Query SQL parametrizada por tenantId autenticado y cuentaId previamente validada en ese tenant.',
  },
  {
    file: 'src/features/contabilidad/actions-reconciliacion.ts',
    occurrences: 4,
    reason: 'Agregados de saldos y locks FOR UPDATE transaccionales.',
    tenantGuarantee: 'CTE/whereParts y locks incluyen tenantId de requireTenant.',
  },
  {
    file: 'src/features/contabilidad/api/exchange-handlers.ts',
    occurrences: 1,
    reason: 'Health check SELECT 1 sin acceso a tablas de negocio.',
    tenantGuarantee: 'Query constante sin filas tenant ni datos de usuario.',
  },
  {
    file: 'src/features/contabilidad/services/accounting-reconciliation-service.ts',
    occurrences: 9,
    reason: 'Preflight de evidencia FX paginado común a web y móvil, agregados paginados y locks de venta/documento y de cuenta/tipo de pago activos para reconciliación.',
    tenantGuarantee: 'SQL parametrizado por tenantId; locks de cuenta/tipo de pago y venta contienen tenantId; lock de documento contiene ventaServicioId explícito.',
  },
  {
    file: 'src/features/contabilidad/services/accounting-reports-service.ts',
    occurrences: 1,
    reason: 'Referencia guardada ($queryRaw como capacidad) para ejecutar el read model SQL de reportes.',
    tenantGuarantee: 'El builder exige tenantId no vacío y lo parametriza en cada rama; la llamada se omite si el cliente no expone $queryRaw.',
  },
  {
    file: 'src/features/contabilidad/services/accounting-tenant-lock-service.ts',
    occurrences: 2,
    reason: 'Advisory locks transaccionales por tenant y por solicitud de apertura.',
    tenantGuarantee: 'Las claves combinan el tenantId autenticado con el tenantId y solicitudId verificados; no leen datos.',
  },
  {
    file: 'src/features/contabilidad/services/accounting-period-version-lock.ts',
    occurrences: 3,
    reason: 'Bloquea y avanza la versión de períodos dentro de la transacción contable.',
    tenantGuarantee: 'Todas las consultas parametrizan tenantId autenticado y se ejecutan en su transacción scoped.',
  },
  {
    file: 'src/features/contabilidad/services/historical-bank-draft-service.ts',
    occurrences: 1,
    reason: 'Registra el borrador inmutable de evidencia bancaria histórica.',
    tenantGuarantee: 'El INSERT parametriza tenantId autenticado, período, cuenta y cuenta contable validados en la transacción scoped.',
  },
  {
    file: 'src/features/contabilidad/services/financial-auxiliary-checkpoint-service.ts',
    occurrences: 2,
    reason: 'Captura timestamps consistentes de inicio/fin de checkpoint.',
    tenantGuarantee: 'Queries de reloj sin tablas; la transacción contenedora está scoped.',
  },
  {
    file: 'src/features/contabilidad/services/reconciliation-stats-service.ts',
    occurrences: 1,
    reason: 'Conteo agregado de ventas pendientes.',
    tenantGuarantee: 'buildPendingSalesCountQuery recibe tenantId obligatorio y parametrizado.',
  },
  {
    file: 'src/features/cliente-analytics/jobs/analytics-cursor-lease.ts',
    occurrences: 1,
    reason: 'Serializar admisión y recuperación del cursor por empresa mediante lock transaccional.',
    tenantGuarantee: 'WHERE parametriza tenantId y servicio comprueba contexto tenant antes del lock.',
  },
  {
    file: 'src/features/automatizacion/services/webhook-worker.ts',
    occurrences: 1,
    reason: 'Reloj de PostgreSQL para lease y firma sin depender de desfase entre workers.',
    tenantGuarantee: 'Consulta clock_timestamp sin tablas; transacción y operaciones restantes dentro del tenant.',
  },
  {
    file: 'src/features/automatizacion/services/outbox-evento-lock.ts',
    occurrences: 1,
    reason: 'Serializa encolado y simulación del mismo evento.',
    tenantGuarantee: 'Comprueba contexto tenant; WHERE parametriza tenantId e ID del evento dentro de la transacción.',
  },
  {
    file: 'src/features/automatizacion/services/webhook-lease.ts',
    occurrences: 1,
    reason: 'Lease de entrega con FOR UPDATE SKIP LOCKED y FIFO por destino.',
    tenantGuarantee: 'WHERE parametriza tenantId; subconsulta anterior compara tenantId y destinoId al candidato, mismo contexto.',
  },
  {
    file: 'src/features/cupones/services/cupon-reserva.ts',
    occurrences: 3,
    reason: 'Locks FOR UPDATE de Venta y Cupon y FOR SHARE del programa activo para fijar conversión de cashback.',
    tenantGuarantee: 'Los tres WHERE parametrizan tenantId; venta y cupón además por ID, programa canónico activo por tenant. Se valida cliente, vigencia y conversión antes del canje.',
  },
  {
    file: 'src/features/empleados/payroll-reversal.ts',
    occurrences: 2,
    reason: 'Locks de cuentas y cuentas por pagar para reversión atómica.',
    tenantGuarantee: 'Cuenta bancaria filtra tenantId; CxP se valida scoped inmediatamente en la transacción.',
  },
  {
    file: 'src/features/ficha-costo/actions-ventas.ts',
    occurrences: 1,
    reason: 'Agregado de costo FIFO para ventas.',
    tenantGuarantee: 'baseWhere y joins parten de venta/producto previamente scoped al tenant.',
  },
  {
    file: 'src/features/inventario/actions-conteos.ts',
    occurrences: 1,
    reason: 'Lee y bloquea saldos físicos para impedir conciliar un teórico obsoleto sin emitir escrituras de stock.',
    tenantGuarantee: 'SELECT parametrizado por tenantId autenticado, tipo y ubicación previamente validados.',
  },
  {
    file: 'src/features/gastosDE/actions.ts',
    occurrences: 4,
    reason: 'Detección de capacidad mock y locks FOR UPDATE en borrados.',
    tenantGuarantee: 'Locks incluyen tenantId; lecturas posteriores validan tenantId antes de mutar.',
  },
  {
    file: 'src/features/lealtad/services/cashback-ledger-service.ts',
    occurrences: 1,
    reason: 'Lock FOR UPDATE de venta antes de acreditar cashback independiente.',
    tenantGuarantee: 'WHERE parametriza ventaId y tenantId; comprueba cliente y estado confirmado, después lockClienteLedger scoped.',
  },
  {
    file: 'src/features/lealtad/services/lealtad-ledger-service.ts',
    occurrences: 2,
    reason: 'Lock FOR UPDATE de Venta confirmada y FOR NO KEY UPDATE de Cliente para serializar el ledger sin bloquear sus FK.',
    tenantGuarantee: 'Ambos WHERE parametrizan tenantId e ID; se comprueba propietario de la venta antes del movimiento.',
  },
  {
    file: 'src/features/lealtad/services/reversion-ledger.ts',
    occurrences: 1,
    reason: 'Lock FOR UPDATE de la venta para serializar reversiones acumuladas antes del lock de cliente.',
    tenantGuarantee: 'WHERE parametriza tenantId y ventaId; las devoluciones y crédito original se verifican en el mismo tenant.',
  },
  {
    file: 'src/features/mermas/actions.ts',
    occurrences: 1,
    reason: 'Agregado mensual de mermas.',
    tenantGuarantee: 'WHERE incluye tenantId de requireTenant y fecha parametrizados.',
  },
  {
    file: 'src/features/ventas/services/venta-lifecycle-service.ts',
    occurrences: 1,
    reason: 'Lock transaccional para proteger la transición de estado de una venta.',
    tenantGuarantee: 'La venta fue resuelta con tenantId autenticado antes del lock.',
  },
  {
    file: 'src/features/ventas/services/devolucion-venta-service.ts',
    occurrences: 1,
    reason: 'Lock FOR UPDATE de la venta durante una devolución para evitar carreras de stock y saldo.',
    tenantGuarantee: 'La venta se resuelve con tenantId autenticado antes de ejecutar el lock parametrizado.',
  },
  {
    file: 'src/lib/admin/userMetrics.ts',
    occurrences: 4,
    reason: 'Métricas administrativas cross-tenant con CTEs dinámicos.',
    tenantGuarantee: 'Solo admin; tenantId validado a formato cuid antes de interpolar y cada query usa EXISTS sobre tenant_memberships.',
  },
  {
    file: 'src/lib/services/pago-gastos-workflow.ts',
    occurrences: 3,
    reason: 'Locks FOR UPDATE sobre fuentes, CxP y cuentas bancarias.',
    tenantGuarantee: 'SQL parametrizado incluye tenantId en cada tabla tenant-scoped.',
  },
  {
    file: 'src/features/contabilidad-formal/services/formal-financial-report-service.ts',
    occurrences: 1,
    reason: 'Verifica el nivel de aislamiento de la transacción antes de construir el reporte formal.',
    tenantGuarantee: 'Solo consulta current_setting; no accede a tablas ni filas de tenants. '
      + 'El reporte posterior exige tenantId y periodoId parametrizados.',
  },
  {
    file: 'src/features/contabilidad-formal/services/reversal-service.ts',
    occurrences: 1,
    reason: 'Lock pesimista FOR UPDATE del asiento que se va a revertir, para que dos anulaciones concurrentes no generen dos contraasientos.',
    tenantGuarantee: 'La consulta es parametrizada e incluye tenantId del contexto de la reversión, que ya viene del writer autenticado.',
  },
  {
    file: 'src/features/contabilidad-formal/services/shadow-outbox.ts',
    occurrences: 2,
    reason: 'Lectura de métricas y selección bloqueante de eventos del outbox mediante SQL etiquetado.',
    tenantGuarantee: 'Las métricas y el consumidor exigen tenantId no vacío y lo enlazan como parámetro en cada consulta; el consumidor solo procesa ese tenant.',
  },
  {
    file: 'src/features/contabilidad-formal/services/shadow-savepoint.ts',
    occurrences: 3,
    reason: 'SAVEPOINT, ROLLBACK TO y RELEASE con identificador SQL literal fijo para aislar intento shadow.',
    tenantGuarantee: 'No accede a tablas ni acepta identificadores o SQL dinámico; opera solo sobre el TransactionClient de un writer tenant-scoped.',
  },
  {
    file: 'src/features/contabilidad-formal/services/replay-backfill-service.ts',
    occurrences: 4,
    reason: 'Lock advisory transaccional del periodo para que dos ejecuciones del replay no compitan, y savepoint con identificador literal fijo para aislar las contabilizaciones y conservar el resultado FAILED.',
    tenantGuarantee: 'El lock parametrizado combina el tenantId y el periodoId del preflight aprobado; el savepoint no accede a tablas ni acepta SQL dinámico y opera sobre el TransactionClient de un writer tenant-scoped.',
  },
  {
    file: 'src/features/unidades/actions.ts',
    occurrences: 2,
    reason: 'Bloquea primero la unidad tenant-scoped para serializar cambios de dimensión y consulta solo indicadores booleanos de referencias globales de productos.',
    tenantGuarantee: 'El lock filtra por unidad y tenant autenticados; la comprobación global usa el ID único de unidad y distingue referencias ajenas con tenantId IS DISTINCT FROM sin devolver filas ni IDs.',
  },
  {
    file: 'src/features/productos/actions-restock.ts',
    occurrences: 1,
    reason: 'Serializa reposiciones y compras antes de leer stock y precios.',
    tenantGuarantee: 'Lock parametrizado por productoId y tenantId resuelto con requireTenant.',
  },
  {
    file: 'src/features/productos/services/restock-reversal-eligibility.ts',
    occurrences: 4,
    reason: 'Bloquea producto, compra, lote, gasto, deuda y saldos físicos antes de verificar elegibilidad de compensación RESTOCK.',
    tenantGuarantee: 'Todos los locks parametrizan tenantId y producto/compra; los joins verifican identidad tenant-scoped y la función no se expone como acción.',
  },
  {
    file: 'src/features/productos/actions-unidad-conversiones.ts',
    occurrences: 1,
    reason: 'Lock FOR UPDATE del producto antes de leer o mutar conversiones para evitar carreras con cambios de unidad base.',
    tenantGuarantee: 'La consulta parametrizada filtra por productoId y tenantId obtenido con requireTenant.',
  },
  {
    file: 'src/features/venta-servicios/actions.ts',
    occurrences: 1,
    reason: 'Lock advisory transaccional para serializar la clave idempotente de venta de servicios.',
    tenantGuarantee: 'SQL tagged parametriza JSON.stringify([tenantId, key]); tenantId proviene del usuario autenticado de la Server Action.',
  },
  {
    file: 'src/features/crm/services/credito-enforcement.ts',
    occurrences: 1,
    reason: 'Lock advisory transaccional del crédito del cliente: serializa toda evaluación/edición del tope entre writers concurrentes.',
    tenantGuarantee: 'SQL tagged parametriza JSON.stringify con ["credito", tenantId, clienteId]; ambos valores provienen del usuario autenticado y su tenant.',
  },
  {
    file: 'scripts/alertas-vencimiento-contratos.ts',
    occurrences: 1,
    reason: 'Lock advisory transaccional del cron de alertas: dos ejecuciones superpuestas no duplican las alertas del mismo día.',
    tenantGuarantee: 'SQL tagged parametriza JSON.stringify con ["contratos", "alertas-vencimiento"]; es un lock global del job (sin datos de tenant) tomado por un script de cron con PrismaClient directo.',
  },
  {
    file: 'src/features/ventas/services/sale-mutation-lock.ts',
    occurrences: 1,
    reason: 'Advisory lock transaccional por venta antes de los locks de turno, inventario o contabilidad.',
    tenantGuarantee: 'SQL tagged parametriza JSON.stringify con ["venta-mutation", tenantId, ventaId]; la venta se vuelve a validar dentro de la transacción.',
  },
  {
    file: 'src/features/ofertas/lib/oferta-lock.ts',
    occurrences: 1,
    reason: 'Lock advisory transaccional por oferta: serializa la edición de ítems con la facturación y la conversión a pedido para que el snapshot de la venta coincida con el contenido persistido.',
    tenantGuarantee: 'SQL tagged parametriza JSON.stringify con ["oferta", tenantId, ofertaId]; ambos valores provienen del usuario autenticado y su tenant.',
  },
  {
    file: 'src/features/compras-productos/devoluciones.ts',
    occurrences: 5,
    reason: 'Locks FOR UPDATE para serializar numeración/reservas y completar o anular devoluciones a proveedores.',
    tenantGuarantee: 'Cada query parametrizada filtra por tenantId; los IDs de devolución y CxP se resuelven dentro del mismo tenant.',
  },
  {
    file: 'src/features/cliente-analytics/jobs/analytics-nightly-job.ts',
    occurrences: 5,
    reason: 'Lock transaccional de analytics y savepoint literal para aislar etapas y conservar resultados confirmados.',
    tenantGuarantee: 'Lock parametriza namespace y tenantId explícito; todas las consultas de datos usan el mismo tx y tenant.',
  },
  {
    file: 'src/features/fidelizacion-dashboard/actions.ts',
    occurrences: 1,
    reason: 'Redención por mes UTC y tipo de movimiento, agregada en PostgreSQL.',
    tenantGuarantee: 'Filtra el ledger por tenantId autenticado y exige cliente y programa del mismo tenant.',
  },
  {
    file: 'src/features/contabilidad/services/initial-subledger-settlement-writer.ts',
    occurrences: 3,
    reason: 'Locks FOR UPDATE para serializar el cobro/pago de CxC/CxP iniciales: bloquean la cuenta, la cuenta bancaria y la CxC/CxP antes de leer y actualizar.',
    tenantGuarantee: 'Cada query parametrizada filtra por tenantId del usuario autenticado y por el id de la fila del mismo tenant.',
  },
  {
    file: 'src/features/contabilidad/services/bank-ledger-coverage.ts',
    occurrences: 1,
    reason: 'Correlaciona movimientos bancarios auditados con transacciones de asientos del mayor.',
    tenantGuarantee: 'El query exige tenantId y limita por IDs de asiento ya resueltos en el mismo tenant.',
  },
  {
    file: 'src/features/contabilidad/services/verified-bank-balance-at-cutoff.ts',
    occurrences: 1,
    reason: 'Reconstruye el saldo bancario a corte desde la auditoría bancaria y el libro mayor.',
    tenantGuarantee: 'Las consultas parametrizan tenantId, cuentaId y el corte, y solo usan fuentes del tenant.',
  },
  {
    file: 'src/features/contabilidad/services/verified-inventory-quantities-at-cutoff.ts',
    occurrences: 1,
    reason: 'Reconstruye cantidades de inventario a corte desde auditorías físicas y Kardex.',
    tenantGuarantee: 'Las consultas incluyen tenantId y limitan productos/ubicaciones a la solicitud autenticada.',
  },
  {
    file: 'src/features/auth/services/credential-lock.ts',
    occurrences: 1,
    reason: 'Toma un advisory lock transaccional para serializar cambios de credenciales por usuario.',
    tenantGuarantee: 'La consulta parametrizada solo adquiere un lock derivado del userId; no lee ni modifica filas.',
  },
] as const;
