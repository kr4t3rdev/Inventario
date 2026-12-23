# Analytics de Comportamiento de Compra

RFM, CLV, Basket Analysis, Churn Prediction y Cohort Analysis para entender el comportamiento de los clientes.

## Visión General

El módulo de analytics proporciona métricas avanzadas sobre el comportamiento de compra de los clientes. Los servicios calculan y almacenan resultados por tenant; la página auditada consulta los snapshots existentes. El endpoint de cron y cursor D4 están implementados, desactivados por defecto y sin scheduling real habilitado.

## Modelo de Datos

### Cliente Analytics

```prisma
model ClienteAnalytics {
  analyticsId          String   @id @default(cuid())
  tenantId             String
  clienteId            String   @unique
  // RFM
  ultimaCompra         DateTime?
  diasDesdeUltima      Int?
  totalCompras         Int      @default(0)
  totalGastado         Int      @default(0)     // Centavos
  ticketPromedio       Int?     // Centavos
  // Segmentación automática
  segmentoRfm          String?  // "Champion", "Loyal", "At Risk", "Lost", "New", "Regular"
  scoreLealtad         Int?     // 1-100
  // CLV
  clv                  Float?   // Valor histórico estimado, en unidades monetarias
  clvProyectado        Float?   // Proyección a 12 meses, en unidades monetarias
  // Categorías preferidas
  categoriasFrecuentes Json?   // [{ categoriaId, count, porcentaje }]
  productosFrecuentes  Json?   // [{ productoId, count, porcentaje }]
  // Canales
  canalPreferido       String?  // "POS", "Web", "App"
  // Churn
  probabilidadChurn    Float?   // 0-1
  senalesChurn         Json?    // [{ senal, severidad }]
  // Cohorte
  cohorteAdquisicion   String?  // "2026-Q1", "2026-Q2"
  diasHastaSegunda     Int?
  // KPIs
  repeatPurchaseRate   Float?
  redemptionRate       Float?
  updatedAt            DateTime @updatedAt
}
```

### Basket Analysis

```prisma
model BasketAnalysis {
  basketId            String   @id @default(cuid())
  tenantId            String
  productoA           String
  productoB           String
  coocurrencias       Int      @default(0)
  soporte             Float    // Support
  confianza           Float    // Confidence
  levantamiento       Float    // Lift
  updatedAt           DateTime @updatedAt
  @@unique([tenantId, productoA, productoB])
}
```

### Cohorte Analytics

```prisma
model CohorteAnalytics {
  cohorteId           String   @id @default(cuid())
  tenantId            String
  periodo             String   // "2026-Q1", "2026-01"
  canalAdquisicion    String?
  totalClientes       Int      @default(0)
  retencionMes1       Float?   // Porcentaje 0–100; null no observable
  retencionMes2       Float?   // Porcentaje 0–100; null no observable
  retencionMes3       Float?   // Porcentaje 0–100; null no observable
  ltvPromedio         Float?
  aovPromedio         Float?
  diasHastaSegunda    Float?
  churnRate           Float?
  createdAt           DateTime @default(now())
  updatedAt           DateTime @updatedAt
  @@unique([tenantId, periodo, canalAdquisicion])
}
```

## RFM y base de compras efectiva

`cargarHistorialCompras` toma compras ENTREGADA/FACTURADA no eliminadas, fecha de confirmación (fecha de creación para compras legacy sin fecha de costo) y devoluciones REGISTRADA del mismo tenant hasta fecha de referencia. Una devolución parcial reduce neto y una total o que agota todas las líneas remueve la compra efectiva. La métrica de compras no contabiliza transporte retenido de una compra agotada; el agregado monetario CDP conserva lo efectivamente no reembolsado. No concede ni revierte puntos/CDP: D2 se contabiliza en el writer fiscal; analytics deriva netos directamente de ventas y devoluciones, sin volver a restar los marcadores CDP. No sumar pedidos/ventas anuladas.

- Recencia: días desde la última compra efectiva; frecuencia: cantidad de compras efectivas; monetario: suma neta en centavos. Ticket promedio también en centavos.
- `calcularSegmentoRFM` aplica en orden Champion (≤30 días, ≥5 compras, ≥50000 centavos), Loyal (≤60 días/≥3), Lost (>180 días), At Risk (>90 días/≥2), New (1 compra/≤30 días), Regular (resto).
- Sin historial efectivo se limpian las métricas derivadas y no se fabrica un segmento o CLV.
- La vista muestra distribución por conteo, no ejecuta promociones.

## CLV

`calcularCLV` calcula histórico = total gastado × margen; proyección a 12 meses = ticket × frecuencia anual × margen; modelo de vida total aplica decaimiento. El job usa margen fijo del 25% y vida esperada de 3 años (supuestos, no margen contable observado).

Los cálculos internos operan en centavos; el snapshot persiste CLV histórico y proyectado en **unidades monetarias** (divide una sola vez por 100). La vista muestra histórico estimado, top 10, no proyección como resultado real. Sin estimación, no se sustituye por cero.

## Basket Analysis

`analizarCesta` calcula pares a partir de compras efectivas confirmadas de últimos 90 días por fecha de entrega (costoVentaFecha, con fallback createdAt solo si es NULL), descartando productos de otros tenants, devoluciones registradas que cubran toda la línea y ventas íntegramente reembolsadas. Las parciales que dejan cantidad positiva conservan el producto. Soporte = coocurrencias / ventas consideradas; confianza = coocurrencias / compras de antecedente; lift = confianza / soporte del consecuente. El job reemplaza foto completa en una transacción; no deja pares obsoletos o una foto parcial si falla. La vista no ofrece sugerencias de cross-sell ni ejecución de promociones. La cesta no recalcula dinero ni modifica la evidencia de inventario; mide productos que permanecen en compras efectivas.

## Riesgo actual de abandono

`predecirChurn` suma pesos de señales y acota a 1. Es una estimación heurística; no tasa observada ni modelo validado de riesgo futuro. Los niveles son bajo <.25, medio ≥.25, alto ≥.5 y crítico ≥.8. La UI consulta con feature `cliente-churn` solo estimaciones persistidas, hasta 100 registros ≥25%; no ofrece una serie histórica. `getChurnTrendAction` devuelve FEATURE_DISABLED.

## Cohortes

Agrupación por adquisición; el job guarda canal `TODOS` (se lee null como todos los canales), nunca infiere adquisición a partir de preferido. `calcularRetencion` divide clientes con al menos una compra en el mes UTC observado entre miembros cuyo mes objetivo completo ya transcurrió. Resultado 0–100: null si ningún miembro es observable, 0 si observable sin compras. El job rellena LTV/AOV de cohortes en unidades monetarias; UI visible solo total y meses 1–3. Se reemplaza el snapshot dentro de la transacción.

## Ejecución y scheduling

`ejecutarJobAnalyticsNocturno` valida contexto tenant, lock advisory transaccional por empresa y savepoints por etapa. Contadores reportan únicamente efectos confirmados y ocupación/fallos, no estimaciones. El cron `GET /api/cron/fidelizacion-analytics` exige Bearer con `CRON_SECRET`; sin `CRM_ANALYTICS_CRON_ENABLED=true` retorna 503. Selecciona licencias vigentes y efectivas y las revalida al reclamar. Scheduling D4 no habilitado; no ejecutar ni configurar como parte de esta guía.

D4: responsable técnico operador de plataforma. Ventana diaria **08:00–10:00 UTC**, inicio inclusive y fin exclusivo, fuera devuelve 200 FUERA_VENTANA sin consultar licencias ni escribir. Dentro, admisión máxima de 10 candidatos y presupuesto 25s; job por tenant bloqueado transaccionalmente, máximo 32s. `AnalyticsCronCursor` persiste última admisión y prioriza nunca admitidos y más antiguos; éxito por jornada no se repite y las omisiones permanecen elegibles. Lease 45s por empresa, recuperación de expiración, máximo 3 intentos/jornada, retry 1m/5m dentro de ventana. `AnalyticsCronEjecucion` conserva intento/estado/fechas y contadores confirmados sin PII ni errores SQL. CAS impide finalizar lease viejo; `alertaPendiente` tras fallo repetido/agotado se resuelve con éxito. La respuesta y log estructurado sólo informan cantidad de alertas al operador, sin envío real ni secretos.

Smoke PostgreSQL desechable con horario sintético, licencia vigente/denegada/vencida, flag off, repetición sin nueva ejecución, ventana cerrada y pruebas de concurrencia/lease/retry. No modificar schedule de Vercel/Railway ni cron real; validación staging y habilitación necesitan aprobación separada.

## Server Actions de la vista auditada

- `getSegmentoDistribucionAction`: distribución RFM por conteos.
- `getTopClientesCLVAction`: CLV histórico de hasta 100 clientes, UI usa 10.
- `getCohortesAction`: snapshots agregados de cohortes.
- `getClientesChurnRiskAction`: estimaciones registradas con feature de churn.

Las lecturas se ajustan al tenant y feature correspondiente; la página requiere `cliente-analytics`. Los servicios de cálculo y demás acciones no implican controles de ejecución ni métricas visibles.

### Ejecución manual

Requiere la funcionalidad de analítica activa y el permiso `operaciones.analitica.ejecutar`.
La pausa de cinco minutos se aplica por empresa desde la admisión, incluso si el cálculo falla.
El registro guarda actor, empresa, estado y etapas, sin detalles internos ni datos de clientes.
Si el proceso se interrumpe antes de cerrar el registro, queda como iniciado, no como exitoso.
El cron conserva su propia política. La consulta de cesta devuelve 20 pares por defecto, hasta 100.
La prueba sintética cubre 500 clientes, 3.000 ventas y 12.000 líneas; no es una garantía para volúmenes mayores.

### Prueba de volumen R10 (local, bajo demanda)

Con las migraciones aplicadas en un PostgreSQL **desechable y local**, exporta
`ALLOW_DISPOSABLE_TEST_DB=1` y `DATABASE_URL`, `DATABASE_URL_TEST` y `DIRECT_URL`
con la misma URL de loopback y una base cuyo nombre empiece por `tcp_test_`.
No uses credenciales ni bases de staging o producción. Ejecuta:

```sh
CRM_ANALYTICS_VOLUME_TEST=1 pnpm exec vitest run --config vitest.integration.config.mjs \
  src/features/cliente-analytics/__integration__/analytics-basket-postgres.test.ts -t 'R10:'
```

Carga sintética: 5.000 clientes, 30.000 ventas, 120.000 líneas y 64 productos.
La prueba mide el cálculo inicial y el recálculo de la misma empresa, sin
contar la preparación ni la limpieza de datos. Exige menos de 30 s por
ejecución, las cinco etapas correctas y volúmenes persistidos exactos.
No activa el cron, no corre por defecto en CI y no establece un SLA.
