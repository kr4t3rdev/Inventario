# Dashboard de KPIs de Fidelización

## Vista auditada de analítica

Ruta `/busy/fidelizacion/analitica` con tenant activo y `cliente-analytics`. La vista lee resultados ya calculados. Cada consulta informa error y estado vacío; no hay botón de ejecución ni programación de cálculos.

| Rótulo visible | Lectura real | Interpretación |
|---|---|---|
| **Distribución RFM** | `getSegmentoDistribucionAction` | Conteo por segmento RFM, no porcentaje calculado en la UI. |
| **Cohortes** | `getCohortesAction` | Periodo, canal (todos si agregado), total de clientes y retención de meses 1–3. La retención ya está en porcentaje 0–100; 0 es dato observado, null es «Sin dato observable». |
| **CLV histórico** | `getTopClientesCLVAction` | Hasta 10 clientes con estimación calculada en unidades monetarias. No dividir otra vez por 100. |
| **Riesgo estimado de abandono** | `getClientesChurnRiskAction` | Con `cliente-churn`, hasta 100 clientes con probabilidad registrada ≥25%. Ratio 0–1 se presenta ×100 como porcentaje, no es una tasa de abandono observada. |

La tendencia histórica de abandono no existe: `getChurnTrendAction` responde `FEATURE_DISABLED`. No usar updatedAt como serie temporal.

## Acciones legacy, no expuestas por la vista auditada

El feature `fidelizacion-dashboard` controla las acciones históricas del archivo `src/features/fidelizacion-dashboard/actions.ts`. No deben interpretarse como widgets activos, ni como una serie histórica verificada. No se habilita canje por la existencia de estos métodos.

- `getFidelizacionKPIsAction`: sin parámetros de periodo. Devuelve repeatPurchaseRate, churnRate (inactividad), redemptionRate, breakage (puntos), clvPromedio, aovPromedio, totalClientes y clientesConLealtad; no se usa en la vista auditada.
- `getRFMDistribucionAction`: usa la misma lectura validada RFM.
- `getTierDistribucionAction`: consulta legacy, no fomenta ejecutar SQL desde la UI.
- NPS, distribución de tiers y benchmarks de redención no son KPIs visibles del nuevo módulo.

### Distribución de CLV

```typescript
import { getCLVDistributionAction } from '@/features/fidelizacion-dashboard/actions';

const result = await getCLVDistributionAction();

// Resultado:
// {
//   buckets: [
//     { rango: '0-50000', count: 400, label: '$0 - $500' },
//     { rango: '50000-150000', count: 350, label: '$500 - $1,500' },
//     { rango: '150000-500000', count: 250, label: '$1,500 - $5,000' },
//     { rango: '500000+', count: 200, label: '$5,000+' },
//   ]
// }
```

### Tendencia de Redención

```typescript
import { getRedemptionTrendAction } from '@/features/fidelizacion-dashboard/actions';

const result = await getRedemptionTrendAction({
  periodos: 12, // Últimos 12 meses
});

// Resultado:
// {
//   trend: [
//     { mes: '2026-01', puntosEmitidos: 300000, puntosCanjeados: 75000, rate: 0.25 },
//     { mes: '2026-02', puntosEmitidos: 320000, puntosCanjeados: 80000, rate: 0.25 },
//     // ...
//   ]
// }
```

## Cómo Integrar en Dashboards

### Ejemplo: Componente de KPI Cards

```typescript
'use client';

import { useEffect, useState } from 'react';
import { getFidelizacionKPIsAction } from '@/features/fidelizacion-dashboard/actions';

export function FidelizacionKPIs() {
  const [kpis, setKpis] = useState(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    getFidelizacionKPIsAction({ periodo: 'ultimo_mes' })
      .then((r) => {
        if (r.success) setKpis(r.data);
        setLoading(false);
      })
      .catch(() => setLoading(false));
  }, []);

  if (loading) return <p>Cargando KPIs...</p>;

  return (
    <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
      <KPICard title="Repeat Purchase Rate" value={`${(kpis.repeatPurchaseRate * 100).toFixed(1)}%`} />
      <KPICard title="CLV Promedio" value={`$${(kpis.clvPromedio / 100).toFixed(2)}`} />
      <KPICard title="AOV" value={`$${(kpis.aov / 100).toFixed(2)}`} />
      <KPICard title="Churn Rate" value={`${(kpis.churnRate * 100).toFixed(1)}%`} />
    </div>
  );
}
```

### Ejemplo: Gráfico de Distribución RFM

```typescript
import { getRFMDistributionAction } from '@/features/fidelizacion-dashboard/actions';

export function RFMDistributionChart() {
  const [data, setData] = useState(null);

  useEffect(() => {
    getRFMDistributionAction()
      .then((r) => { if (r.success) setData(r.data); });
  }, []);

  // Usar con biblioteca de gráficos (Chart.js, Recharts, etc.)
  // data = { Champion: { count, percentage }, Loyal: { count, percentage }, ... }
}
```

## Benchmarks de Referencia

| KPI | Bueno | Excelente |
|-----|-------|-----------|
| Repeat Purchase Rate | > 30% | > 50% |
| Redemption Rate | 20-30% | 30-40% |
| Breakage | 60-80% | < 60% |
| Churn Rate | < 10% | < 5% |
| CLV/AOV Ratio | > 3x | > 5x |

## Consideraciones

- **Performance**: Las queries están optimizadas con índices en `tenantId`, `segmentoRfm` y `cohorteAdquisicion`
- **Caché**: Considerar cachear los resultados por 1-4 horas para dashboards de alta frecuencia
- **Tenant isolation**: Todas las queries filtran por `tenantId` automáticamente
- **Periodos**: Los periodos soportados son: `ultima_semana`, `ultimo_mes`, `ultimo_trimestre`, `ultimo_anio`
