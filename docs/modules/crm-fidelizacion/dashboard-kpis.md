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

- `getFidelizacionKPIsAction`: sin parámetros de periodo. Devuelve repeatPurchaseRate, churnRate (inactividad), redemptionRate, breakage (diferencia histórica entre puntos acreditados y canjeados; no es saldo ni puntos expirados), clvPromedio, aovPromedio, totalClientes y clientesConLealtad; no se usa en la vista auditada.
- `getRFMDistribucionAction`: usa la misma lectura validada RFM.
- `getTierDistribucionAction`: agrupa niveles de perfiles del tenant; no se presenta en la vista auditada.
- NPS, distribución de tiers y benchmarks de redención no son KPIs visibles del nuevo módulo.

- `getCLVDistribucionAction`: mínimo, máximo, promedio y cantidad de estimaciones; no divide en buckets y no está expuesta aquí.
- `getRedemptionTrendAction`: consulta legacy de hasta seis meses calendario (UTC). Cuenta solo débitos de tipo CANJE y acreditaciones válidas; no trata reversos, expiraciones ni ajustes negativos como canjes. No habilita canje operativo ni se expone en esta vista.
- `getChurnTrendAction`: deshabilitada por ausencia de snapshots históricos.

## Unidades y límites

- CLV: unidades monetarias. Ticket promedio y monetario RFM: centavos.
- Retención de cohortes: porcentaje 0–100, null si el mes aún no es observable.
- Probabilidad de abandono actual: ratio 0–1; no equivale a una tasa real de pérdida.
- No se presentan NPS, AOV, tasa de recompra, breakage, redención o benchmark como widgets auditados. No se ejecutan jobs ni se programa cron desde esta vista.

Las pruebas de componentes y lecturas PostgreSQL del tren comprueban aislamiento, estados sin datos, unidades y formato de cohortes. Los scripts de cron permanecen desactivados por defecto.
