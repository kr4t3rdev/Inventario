# Referencia de API — Server Actions

Contrato de las superficies auditadas del tren, no un inventario de todas las acciones legacy. Las mutaciones y lecturas requieren sesión, tenant activo y gates indicados. Las acciones envueltas en `withAction` retornan `{ success: true, data }` o `{ success: false, error: { message, code? } }`. No son endpoints REST por el solo hecho de tener un export.

## Módulo CRM (CDP y Segmentación)

Archivo: `src/features/crm/actions.ts`

| Action | Entrada | Feature / permiso | Resultado auditado |
|---|---|---|---|
| `getSegmentosDeClienteAction` | `clienteId: string` | `crm-segmentacion` | Lista {id, segmento: {nombre}}, relaciones acotadas al tenant. |
| `buscarDuplicadosAction` | void | `crm-cdp` | Pares {clienteA, clienteB, criteriosMatch, similitud}; IDs/nombres, no contacto. |
| `actualizarPerfilCdpAction` | `ClienteCdpInput` | `crm-cdp` + `operaciones.clientes.gestionar` | {actualizado: true}; modifica solo campos proporcionados; la UI restringe a un campo explícito. |

Gestión de segmentos, segmentación automática y fusión no están expuestas en la vista auditada.

## Módulo Lealtad

Archivo: `src/features/lealtad/actions.ts`

| Action | Entrada | Feature / permiso | Resultado auditado |
|---|---|---|---|
| `getProgramaLealtadAction` | void | `lealtad-programa` | Programa activo canónico o null; tiers activos, sin mutación. |
| `getClienteLealtadAction` | `clienteId: string` | `lealtad-programa` | Saldo, ganados, canjeados, tier actual y nombre/estado del programa. |
| `getHistorialPuntosAction` | `clienteId: string` | `lealtad-programa` | Hasta 50 movimientos, referencia de venta en la reversión; sin clave interna ni referencias libres. |

Acciones de administración, canje y acreditaciones manuales legacy no se exponen en esta UI. Acreditación de compras confirmadas por el servicio transaccional; la reversión D2 del ledger y CDP se ejecuta dentro de la transacción fiscal; no habilita canje.

## Módulo Cupones

Archivo: `src/features/cupones/actions.ts`

| Action | Entrada | Feature / permiso | Resultado auditado |
|---|---|---|---|
| `getCuponesAction` | void | `cupones-promociones` | Cupones activos: código, tipo, valor, vigencia y contadores. |
| `aplicarCuponAction` | `AplicarCuponInput` | `cupones-promociones` + `ventas.venta.registrar` | Solo consulta un uso ya persistido por venta; no reserva ni confirma un cupón nuevo. |

Archivo: `src/features/ventas/actions.ts`

| Action | Entrada | Feature / permiso | Resultado auditado |
|---|---|---|---|
| `cotizarCuponPosAction` | `CreateVentaInput` | `cupones-promociones` + `ventas-pos` + `ventas.venta.registrar` | {total, descuentoCupon, cashbackPuntos?} calculados en servidor; no escribe. |

REST: `POST /api/ventas/punto-venta/ventas` es el registro POS real con `CreateVentaInput`; envía `cuponCodigo` explícito y desglose de cobro, sin confiar en que una cotización anterior reserve el cupo. El backend aplica política estricta/tolerante y reserva atómicamente; facturar exige `ventas-factura`. Para cashback D3, `cashbackPuntosEsperados` entero positivo confirma los puntos cotizados; el server rechaza discrepancia (`CUPON_INVALIDO`), reserva snapshot y no cambia importe. Flag `CRM_CASHBACK_PUNTOS_ENABLED` apagado por defecto; administración/canje no habilitados.

## Módulo Analytics

Archivo: `src/features/cliente-analytics/actions.ts`

| Action | Entrada | Feature / permiso | Resultado auditado |
|---|---|---|---|
| `getSegmentoDistribucionAction` | void | `cliente-analytics` | Lista segmento/conteo RFM. |
| `getCohortesAction` | void | `cliente-analytics` | Cohortes por periodo/canal; TODOS se normaliza a null. Retención 0–100, null no observable. |
| `getTopClientesCLVAction` | {topN?: número, 1–100} | `cliente-analytics` | IDs/nombres y CLV en unidades monetarias. |
| `getClientesChurnRiskAction` | {riesgo?: medio/alto/critico} | `cliente-churn`; página requiere además `cliente-analytics` | Hasta 100 IDs/nombres y probabilidad en [0,1], umbrales .25/.5/.8. |

Sin controles de ejecución o programación en la vista. El endpoint `GET /api/cron/fidelizacion-analytics` exige `CRON_SECRET` en Bearer y responde 503 con `CRM_ANALYTICS_CRON_ENABLED` desactivado; ventana 08:00–10:00 UTC, cursor e historial persistidos, respuesta FUERA_VENTANA sin efectos y alertas agregadas; scheduling real apagado.

## Módulo Automatización

Archivo: `src/features/automatizacion/actions.ts`

| Action | Entrada | Feature / permiso | Resultado auditado |
|---|---|---|---|
| `getTriggersAction` | void | `automatizacion-triggers` + `operaciones.clientes.gestionar` | Configuración resumida, sin payload. |
| `getWebhooksAction` | void | `automatizacion-webhooks` + `operaciones.clientes.gestionar` | Metadatos; solo origen de URL y entregaHabilitada false, sin secreto. |
| `createWebhookAction` | `WebhookLealtadInput` | `automatizacion-webhooks` + `operaciones.clientes.gestionar` | Bloqueada: FEATURE_DISABLED (D4). |

Archivo: `src/features/automatizacion/actions-observabilidad.ts`

| Action | Entrada | Feature / permiso | Resultado auditado |
|---|---|---|---|
| `getEjecucionesTriggerAction` | void | `automatizacion-triggers` + `operaciones.clientes.gestionar` | Hasta 20 ejecuciones; estado normalizado y error genérico, sin payload. |
| `getEstadoAutomatizacionAction` | void | `automatizacion-webhooks` o `automatizacion-triggers` + `operaciones.clientes.gestionar` | {retenidos, simulados, entregaHabilitada: false}. |
| `simularEventoRetenidoAction` | id local | `automatizacion-webhooks` + `operaciones.clientes.gestionar` | Deshabilitada por defecto (`CRM_LOYALTY_SIMULATION_ENABLED`); simulación local, nunca entrega externa. |

CRUD de triggers no expuesto por la vista; configuración, simulación y envío real no equivalen. No existe operación de envío de prueba externa habilitada.

## Módulo Dashboard KPIs

Archivo: `src/features/fidelizacion-dashboard/actions.ts`

| Action | Entrada | Feature / permiso | Resultado auditado |
|---|---|---|---|
| `getRFMDistribucionAction` | void | `fidelizacion-dashboard` | Distribución RFM; la nueva vista usa analytics. |
| `getChurnTrendAction` | void | `fidelizacion-dashboard` | FEATURE_DISABLED: no hay snapshots históricos. |
| `getCLVDistribucionAction` | void | `fidelizacion-dashboard` | Promedio, mínimo, máximo y totalClientes; no buckets. |

La API legacy incluye otros KPIs y lecturas no expuestos por esta vista. No se afirma ejecución ni redención histórica validada.

## Errores y límites

`VALIDATION_ERROR`, `NOT_FOUND`, `PERMISSION_DENIED`, `FEATURE_DISABLED` y `CUPON_INVALIDO` deben tratarse como errores, no como resultados vacíos. Una lectura válida sin registros puede devolver [] o null. D1 implementado; D2–D4 pendientes de implementación; no se usan acciones legacy como atajo para activar funciones bloqueadas.
