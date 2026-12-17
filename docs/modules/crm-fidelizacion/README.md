# CRM y Fidelización — Arquitectura

Estado del tren auditado CRM y Fidelización del ERP FinanceMDM. Esta guía describe lo verificado en las ramas del tren, no una activación en producción.

## Superficies disponibles

El grupo **Fidelización** del sidebar aparece con empresa activa y los features/permiso de la página correspondiente. Los features alternativos se evalúan independientemente; tener acceso a una sección no habilita las demás.

| Ruta | Feature requerido (alternativas OR) | Operación verificada |
|---|---|---|
| `/busy/fidelizacion/crm` | `crm-cdp` o `crm-segmentacion` | Consulta de segmentos y duplicados según feature; edición explícita de contacto secundario, email o nacimiento con `operaciones.clientes.gestionar`. |
| `/busy/fidelizacion/lealtad` | `lealtad-programa` o `cupones-promociones` | Consulta de programa activo, saldo, tiers, historial y cupones activos; sin administración ni canjes en la vista. |
| `/busy/fidelizacion/analitica` | `cliente-analytics` | RFM, cohortes y CLV; riesgo actual con `cliente-churn`; serie histórica no disponible. |
| `/busy/fidelizacion/automatizacion` | `automatizacion-triggers` o `automatizacion-webhooks`, más `operaciones.clientes.gestionar` | Consulta de configuración, ejecuciones y estados retenidos/simulados. Entrega externa y destinos deshabilitados. |

El POS acepta un código explícito con cliente y feature de cupones; cotiza sin escribir y confirma el importe neto revalidado en servidor. Las funciones no descritas como operativas son inventario técnico o trabajo pendiente.

## Principios Arquitectónicos

### Tenant Isolation

Las lecturas y mutaciones auditadas requieren tenant activo, scoping de filas y relaciones, además de la licencia y permisos aplicables. No todos los modelos derivados tienen columna `tenantId`; las relaciones también se comprueban.

### Server Actions con `withAction`

Las server actions auditadas usan el wrapper `withAction` de `@/lib/server-actions`. Esto proporciona:

- Autenticación automática
- Manejo de errores estandarizado
- Retorno uniforme: `{ success: true, data }` o `{ success: false, error: { message, code? } }`

### Idempotencia

La acumulación de puntos usa una clave `COMPRA-{ventaId}` única por tenant y serializa el saldo del cliente; no vuelve a acreditar una venta confirmada. D2 conserva los movimientos y revierte el ledger y CDP una sola vez por origen; esto no implica idempotencia universal de nuevas solicitudes de venta.

### Job Nocturno

Los cálculos RFM, CLV, basket y cohortes se almacenan en modelos denormalizados. El endpoint `/api/cron/fidelizacion-analytics` verifica Bearer con `CRON_SECRET` y responde 503 si `CRM_ANALYTICS_CRON_ENABLED` no es true. D4 implementa ventana 08:00–10:00 UTC y cursor equitativo, lease y reintentos observables; la programación y activación reales no están habilitadas.

### API-First

El outbox transaccional registra eventos locales solamente cuando se habilita explícitamente el feature y su flag. El transportador no efectúa entregas externas; HMAC y simulación tienen cobertura de pruebas, no implican un receptor en producción.

## Arquitectura de Datos

```
Venta confirmada → transacción: venta/factura/cobro + cupón/uso + CDP/puntos
                                      └→ outbox local (si se habilita)
Resultados de analytics almacenados → vistas de consulta
```

No se activa sincronización con terceros, scheduling ni delivery en este tren. La titularidad de datos es del tenant autenticado.

## Modelos de Datos

### Modelo Cliente (enriquecido)

El modelo `Cliente` existente se enriqueció con 15 campos nuevos:

| Campo | Tipo | Propósito |
|-------|------|-----------|
| `email` | `String? @unique` | Contacto principal, email marketing |
| `emailSecondary` | `String?` | Contacto secundario |
| `telefonoSecondary` | `String?` | Contacto alternativo |
| `fechaNacimiento` | `DateTime?` | Cumpleaños, promociones de edad |
| `genero` | `String?` | Personalización de recomendaciones |
| `preferenciasComunicacion` | `Json?` | `{ email: true, sms: false, push: true }` |
| `consentimientos` | `Json?` | GDPR/LOPD: `{ marketing: true, analytics: true }` |
| `segmento` | `String?` | "VIP", "Mayorista", "Minorista", "Nuevo" |
| `tags` | `Json?` | Array de tags: `["frecuente", "nuevo", "churn-risk"]` |
| `canalPreferido` | `String?` | "POS", "Web", "App" — denormalizado |
| `ultimaCompra` | `DateTime?` | Denormalizado para RFM |
| `totalComprado` | `Int?` | Denormalizado para RFM (centavos) |
| `cantidadCompras` | `Int?` | Denormalizado para RFM |
| `clv` | `Float?` | Customer Lifetime Value calculado |
| `metadata` | `Json?` | Campos personalizados por tenant |

### Inventario de modelos (no implica funcionalidad visible)

| Modelo | Módulo | Descripción |
|--------|--------|-------------|
| `SegmentoCliente` | CDP | Definición de segmentos con reglas |
| `ClienteSegmento` | CDP | Relación cliente-segmento |
| `ClienteDuplicado` | CDP | Registro de fusiones de duplicados |
| `ProgramaLealtad` | Lealtad | Configuración del programa de lealtad |
| `TierLealtad` | Lealtad | Niveles del programa (Bronce, Plata, Oro, VIP) |
| `HistorialPuntos` | Lealtad | Historial de movimientos de puntos |
| `ClienteLealtad` | Lealtad | Perfil de lealtad del cliente |
| `MisionLealtad` | Lealtad | Misiones y desafíos de gamificación |
| `ProgresoMision` | Lealtad | Progreso del cliente en misiones |
| `ReferidoLealtad` | Lealtad | Tracking de programa de referidos |
| `Cupon` | Cupones | Cupones y promociones |
| `CuponUso` | Cupones | Registro de uso de cupones |
| `CuponABTest` | Cupones | Experimentos A/B de cupones |
| `ClienteAnalytics` | Analytics | Métricas de comportamiento por cliente |
| `BasketAnalysis` | Analytics | Productos que se compran juntos |
| `CohorteAnalytics` | Analytics | Retención por cohorte de adquisición |
| `TriggerAutomatizacion` | Automatización | Triggers de automatización |
| `TriggerEjecucion` | Automatización | Log de ejecuciones de triggers |
| `WebhookLealtad` | Automatización | Configuración de destinos; envío externo deshabilitado |
| `EventoLealtadOutbox` | Automatización | Eventos locales retenidos y simulación verificable |

## Estructura de Módulos

Inventario de archivos, incluidos servicios y acciones legacy que no están habilitados como operaciones de la nueva UI.

```
src/features/
├── crm/                          # CDP y segmentación
│   ├── services/
│   │   ├── segmento-engine.ts    # Motor de segmentación automática
│   │   └── deduplication-service.ts # Detección y fusión de duplicados
│   └── actions.ts                # Server actions para CRM
│
├── lealtad/                      # Loyalty Engine
│   ├── services/
│   │   ├── puntos-calculo.ts     # Reglas puras de cálculo de puntos
│   │   ├── canje-service.ts      # Lógica de canje de puntos
│   │   ├── tier-engine.ts        # Cálculo de tier actual
│   │   ├── mision-engine.ts      # Evaluación de progreso de misiones
│   │   ├── referido-engine.ts   # Tracking de referidos
│   │   └── idempotency-service.ts # Prevención de duplicados
│   ├── actions.ts                # Server actions de lealtad
│   ├── actions-admin.ts          # Server actions CRUD admin
│   └── schemas.ts                # Validación Zod
│
├── cupones/                      # Motor de Cupones
│   ├── services/
│   │   └── cupon-validator.ts    # Validación y aplicación de cupones
│   ├── actions.ts                # Server actions CRUD + checkout
│   └── schemas.ts                # Validación Zod
│
├── cliente-analytics/            # Analytics de Comportamiento
│   ├── services/
│   │   ├── rfm-calculator.ts     # Algoritmo RFM
│   │   ├── clv-calculator.ts     # Customer Lifetime Value
│   │   ├── basket-analyzer.ts    # Market Basket Analysis (Apriori)
│   │   ├── churn-predictor.ts    # Detección de churn
│   │   ├── coorte-analyzer.ts    # Cohort analysis
│   │   └── segmentacion-auto.ts  # Segmentación automática por RFM
│   ├── jobs/
│   │   └── analytics-nightly-job.ts # Job nocturno de actualización
│   └── actions.ts                # Queries de analytics
│
├── automatizacion/               # Automatización y Triggers
│   ├── services/
│   │   ├── trigger-engine.ts     # Motor de evaluación de triggers
│   │   └── webhook-dispatcher.ts # Transporte externo deshabilitado
│   ├── actions.ts                # CRUD de triggers y webhooks
│   └── schemas.ts                # Validación Zod
│
└── fidelizacion-dashboard/       # Dashboard de KPIs
    └── actions.ts                # Queries de KPIs
```

## Integración con Ventas

1. **Cotización** con código explícito: lectura, sin reservar cupo ni persistir venta.
2. **Confirmación**: `PuntoDeVenta.cuponPolitica` estricta rechaza `CUPON_INVALIDO`; tolerante continúa sin descuento cuando no aplica. El servidor recalcula y reserva el cupo atómicamente; un conflicto aborta la transacción.
3. **Compra confirmada**: el uso de cupón, los puntos y CDP sobre el neto se confirman junto con la venta. En un pedido, se acredita al entregar, no al crear; reintentos no duplican la acreditación. Un fallo transaccional revierte los cambios.

D2: reversión de ledger/CDP implementada en el tren de borradores; evento interno retenido detrás del gate; E2E de devolución positiva verificado en Chromium/PostgreSQL desechable y neto cero probado en PostgreSQL. Cashback (D3) implementado detrás del gate explícito y compra/devolución validadas en PG desechable; E2E cashback 4/4 verificado en Chromium/PostgreSQL. D4: cursor de cron y worker de entregas implementados detrás de flags apagados; pruebas PostgreSQL, receptor local y smoke cron desechables verdes. Sin proveedor real de secretos, destinos aprobados, scheduling ni activación de producción. Copy de POS (D1 implementado): permite retirar el código y recalcular el total. No modificar flags de producción.

## Guías de Uso

- [CDP y Segmentación](./cdp.md) — Consulta, edición explícita y límites de segmentación/duplicados
- [Loyalty Engine](./lealtad.md) — Puntos, tiers y operaciones pendientes
- [Motor de Cupones](./cupones.md) — Cupones, cotización POS y reserva
- [Analytics de Comportamiento](./analytics.md) — RFM, CLV, basket analysis y churn
- [Automatización y Triggers](./automatizacion.md) — Observabilidad local y límites de entrega
- [Dashboard de KPIs](./dashboard-kpis.md) — Métricas de fidelización
- [Referencia de API](./api-reference.md) — Server actions disponibles
- [Integración con Ventas](./integracion-ventas.md) — Cómo se integra con el checkout

## Feature Flags

Los 14 features se registran en `FEATURE_REGISTRY` y se distribuyen por plan. Un feature nominal no habilita por sí solo una operación pendiente:

| Feature Key | Label | Plan |
|-------------|-------|------|
| `crm-cdp` | CDP de Clientes | Profesional |
| `crm-segmentacion` | Segmentación Inteligente | Empresarial |
| `lealtad-programa` | Programa de Lealtad | Profesional |
| `lealtad-gamificacion` | Gamificación | Empresarial |
| `lealtad-referidos` | Programa de Referidos | Profesional |
| `cupones-promociones` | Cupones y Promociones | Profesional |
| `cupones-ab-testing` | A/B Testing de Cupones | Empresarial |
| `cliente-analytics` | Analytics de Clientes | Empresarial |
| `cliente-churn` | Predicción de Churn | Empresarial |
| `cliente-retencion` | Retención | Empresarial |
| `cliente-basket` | Basket Analysis | Empresarial |
| `automatizacion-triggers` | Automatización de Triggers | Profesional |
| `automatizacion-webhooks` | Webhooks de Lealtad | Empresarial |
| `fidelizacion-dashboard` | Dashboard de Fidelización | Profesional |

## Migración de Base de Datos

La migración base es `20261113000000_add_crm_cdp_and_fidelizacion`; el tren agrega política de cupón, marcador CDP, outbox, simulación y reconciliación de columnas de arqueo POS. Las pruebas usan una base PostgreSQL desechable. No ejecutar migraciones sobre datos reales como parte de esta guía.

## Testing

Los servicios puros cuentan con tests unitarios:

- `puntos-calculo.test.ts` — Cálculo de puntos y canjes
- `tier-engine.test.ts` — Evaluación de tiers
- `rfm-calculator.test.ts` — Segmentación RFM
- `clv-calculator.test.ts` — Cálculo de CLV
- `basket-analyzer.test.ts` — Market Basket Analysis
- `trigger-engine.test.ts` — Evaluación de triggers
- `webhook-dispatcher.test.ts` — Dispatch de webhooks

Se ejecutan con:

```bash
pnpm test -- src/features/lealtad src/features/cliente-analytics src/features/automatizacion
```

### Verificación del PR final

Para el PR de integración, usa una rama del repositorio con prefijo `feat/crm-train/` y base `main`.
En ese PR, **CRM E2E (PostgreSQL / Chromium)** prueba el resultado de integrar con `main`;
en los PR encadenados conserva el SHA de origen. Cambiar la base del PR también vuelve a evaluar el flujo.
No se filtra por archivos: así un cambio indirecto no deja sin E2E al PR de integración.
Antes de fusionar, confirma que el job se ejecutó y aprobó en el PR final, no solo en los del tren.
Las pruebas siguen usando PostgreSQL y Chromium desechables, sin secretos ni datos de producción.
