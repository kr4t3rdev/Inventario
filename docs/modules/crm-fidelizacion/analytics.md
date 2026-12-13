# Analytics de Comportamiento de Compra

RFM, CLV, Basket Analysis, Churn Prediction y Cohort Analysis para entender el comportamiento de los clientes.

## Visión General

El módulo de analytics proporciona métricas avanzadas sobre el comportamiento de compra de los clientes. Los servicios calculan y almacenan resultados por tenant; la página auditada consulta los snapshots existentes. El endpoint de cron está construido pero desactivado por defecto y no tiene scheduling habilitado en el tren.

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

`cargarHistorialCompras` toma compras ENTREGADA/FACTURADA no eliminadas, fecha de confirmación (fecha de creación para compras legacy sin fecha de costo) y devoluciones REGISTRADA del mismo tenant hasta fecha de referencia. Una devolución parcial reduce neto y una total remueve la compra efectiva. No concede ni revierte puntos/CDP (D2 sigue pendiente). No sumar pedidos/ventas anuladas.

- Recencia: días desde la última compra efectiva; frecuencia: cantidad de compras efectivas; monetario: suma neta en centavos. Ticket promedio también en centavos.
- `calcularSegmentoRFM` aplica en orden Champion (≤30 días, ≥5 compras, ≥50000 centavos), Loyal (≤60 días/≥3), Lost (>180 días), At Risk (>90 días/≥2), New (1 compra/≤30 días), Regular (resto).
- Sin historial efectivo se limpian las métricas derivadas y no se fabrica un segmento o CLV.
- La vista muestra distribución por conteo, no ejecuta promociones.

## CLV

`calcularCLV` calcula histórico = total gastado × margen; proyección a 12 meses = ticket × frecuencia anual × margen; modelo de vida total aplica decaimiento. El job usa margen fijo del 25% y vida esperada de 3 años (supuestos, no margen contable observado).

Los cálculos internos operan en centavos; el snapshot persiste CLV histórico y proyectado en **unidades monetarias** (divide una sola vez por 100). La vista muestra histórico estimado, top 10, no proyección como resultado real. Sin estimación, no se sustituye por cero.

## Basket Analysis

`analizarCesta` calcula pares a partir de compras confirmadas de últimos 90 días por fecha de creación, descartando productos de otros tenants. Soporte = coocurrencias / ventas consideradas; confianza = coocurrencias / compras de antecedente; lift = confianza / soporte del consecuente. El job reemplaza foto completa en una transacción; no deja pares obsoletos o una foto parcial si falla. La vista no ofrece sugerencias de cross-sell ni ejecución de promociones. No atribuir a basket las reversiones netas de RFM/cohortes.

## Churn Prediction

Detecta señales de abandono basándose en patrones de comportamiento.

### Señales de Churn

| Señal | Severidad | Descripción |
|-------|-----------|-------------|
| `disminucion_frecuencia` | Alta | Las compras se han espaciado significativamente |
| `aov_en_caída` | Media | El ticket promedio está disminuyendo |
| `sin_compra_90_dias` | Alta | No ha comprado en 90 días |
| `sin_compra_60_dias` | Media | No ha comprado en 60 días |
| `puntos_no_canjeados` | Baja | Tiene puntos pero no los usa |
| `tier_degradado` | Media | Bajó de tier en el último periodo |

### Servicio

```typescript
export function detectarSenalesChurn(params: {
  cliente: any;
  ventasRecientes: any[];
  analytics: ClienteAnalytics;
  diasActual: number;
}): {
  probabilidadChurn: number;  // 0-1
  senales: { senal: string; severidad: string }[];
}
```

## Cohort Analysis

Analiza la retención de clientes por cohorte de adquisición.

### Servicio

```typescript
export function calcularCohortes(params: {
  clientes: any[];
  ventas: any[];
  periodos: string[]; // ["2026-Q1", "2026-Q2", ...]
}): CohorteAnalytics[]
```

## Job Nocturno

El job `analytics-nightly-job.ts` se ejecuta diariamente para:

1. Actualizar RFM de todos los clientes activos
2. Calcular CLV y proyección
3. Ejecutar basket analysis incremental
4. Actualizar cohortes
5. Detectar señales de churn
6. Actualizar segmentación automática

### Ejecución

```typescript
import { analyticsNightlyJob } from '@/features/cliente-analytics/jobs/analytics-nightly-job';

// Ejecutar manualmente
await analyticsNightlyJob({ tenantId: 'tenant123' });

// O configurar como cron job
// 0 2 * * *  (2:00 AM diario)
```

## Server Actions

| Action | Descripción |
|--------|-------------|
| `getClienteAnalyticsAction` | Obtiene analytics de un cliente |
| `getRFMDistributionAction` | Distribución de clientes por segmento RFM |
| `getTopClientesAction` | Top N clientes por CLV |
| `getBasketRulesAction` | Reglas de basket analysis |
| `getChurnRiskAction` | Clientes en riesgo de churn |
| `getCohortesAction` | Analytics por cohorte |

## Consideraciones

- **Performance**: Los cálculos son pesados; siempre usar el job nocturno, no calcular en tiempo real
- **Denormalización**: Los resultados se almacenan en `ClienteAnalytics` para consultas rápidas
- **Tenant isolation**: Todos los queries filtran por `tenantId`
- **Frecuencia**: El job nocturno es suficiente para la mayoría de casos; no ejecutar más de una vez al día
