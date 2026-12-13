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
| `getHistorialPuntosAction` | `clienteId: string` | `lealtad-programa` | Hasta 50 movimientos, sin clave interna. |

Acciones de administración, canje y acreditaciones manuales legacy no se exponen en esta UI. Acreditación de compras confirmadas por el servicio transaccional; devolución/reversión D2 no habilitada.

## Módulo Cupones

Archivo: `src/features/cupones/actions.ts`

| Action | Entrada | Feature / permiso | Resultado auditado |
|---|---|---|---|
| `getCuponesAction` | void | `cupones-promociones` | Cupones activos: código, tipo, valor, vigencia y contadores. |
| `aplicarCuponAction` | `AplicarCuponInput` | `cupones-promociones` + `ventas.venta.registrar` | Solo consulta un uso ya persistido por venta; no reserva ni confirma un cupón nuevo. |

Archivo: `src/features/ventas/actions.ts`

| Action | Entrada | Feature / permiso | Resultado auditado |
|---|---|---|---|
| `cotizarCuponPosAction` | `CreateVentaInput` | `cupones-promociones` + `ventas-pos` + `ventas.venta.registrar` | {total, descuentoCupon} calculados en servidor; no escribe. |

REST: `POST /api/ventas/punto-venta/ventas` es el registro POS real con `CreateVentaInput`; envía `cuponCodigo` explícito y desglose de cobro, sin confiar en que una cotización anterior reserve el cupo. El backend aplica política estricta/tolerante y reserva atómicamente; facturar exige `ventas-factura`. Admin de cupones y cashback D3 no habilitados en la vista.

## Módulo Analytics

Archivo: `src/features/cliente-analytics/actions.ts`

| Action | Parámetros | Retorno | Descripción |
|--------|-----------|---------|-------------|
| `getClienteAnalyticsAction` | `{ clienteId }` | `{ analytics: ClienteAnalytics }` | Obtiene analytics de un cliente |
| `getRFMDistributionAction` | `?` | `{ distribution: Record<string, { count, percentage }> }` | Distribución por segmento RFM |
| `getTopClientesAction` | `{ limit?: number }` | `{ clientes: Array<{ clienteId, nombre, clv }> }` | Top N clientes por CLV |
| `getBasketRulesAction` | `{ minLevantamiento?: number }` | `{ reglas: BasketRule[] }` | Reglas de basket analysis |
| `getChurnRiskAction` | `{ probabilidadMin?: number }` | `{ clientes: Array<{ clienteId, probabilidadChurn, senales }> }` | Clientes en riesgo de churn |
| `getCohortesAction` | `{ periodos?: string[] }` | `{ cohortes: CohorteAnalytics[] }` | Analytics por cohorte |

---

## Módulo Automatización

Archivo: `src/features/automatizacion/actions.ts`

| Action | Parámetros | Retorno | Descripción |
|--------|-----------|---------|-------------|
| `getTriggersAction` | `{ activo?: boolean }` | `{ triggers: TriggerAutomatizacion[] }` | Lista triggers del tenant |
| `createTriggerAction` | `{ nombre, evento, condiciones, accion, payload, canal, delayMinutos?, vecesMaximo? }` | `{ trigger: TriggerAutomatizacion }` | Crea un nuevo trigger |
| `updateTriggerAction` | `{ triggerId, ...datos }` | `{ trigger: TriggerAutomatizacion }` | Actualiza un trigger |
| `deleteTriggerAction` | `{ triggerId }` | `{ eliminado: true }` | Elimina un trigger |
| `toggleTriggerAction` | `{ triggerId, activo }` | `{ trigger: TriggerAutomatizacion }` | Activa/desactiva un trigger |
| `getTriggerEjecucionesAction` | `{ triggerId, limite?: number }` | `{ ejecuciones: TriggerEjecucion[] }` | Log de ejecuciones de un trigger |
| `getWebhooksAction` | `?` | `{ webhooks: WebhookLealtad[] }` | Lista webhooks del tenant |
| `createWebhookAction` | `{ url, eventos, secreto }` | `{ webhook: WebhookLealtad }` | Crea un nuevo webhook |
| `updateWebhookAction` | `{ webhookId, ...datos }` | `{ webhook: WebhookLealtad }` | Actualiza un webhook |
| `deleteWebhookAction` | `{ webhookId }` | `{ eliminado: true }` | Elimina un webhook |
| `testWebhookAction` | `{ webhookId }` | `{ exito: boolean; respuesta?: string }` | Envía un webhook de prueba |

---

## Módulo Dashboard KPIs

Archivo: `src/features/fidelizacion-dashboard/actions.ts`

| Action | Parámetros | Retorno | Descripción |
|--------|-----------|---------|-------------|
| `getFidelizacionKPIsAction` | `{ periodo? }` | `{ repeatPurchaseRate, clvPromedio, aov, redemptionRate, breakage, churnRate, ... }` | KPIs generales de fidelización |
| `getRFMDistributionAction` | `?` | `{ distribution: Record<string, { count, percentage }> }` | Distribución por segmento RFM |
| `getTierDistributionAction` | `?` | `{ tiers: Array<{ nombre, count, percentage }> }` | Distribución de tiers |
| `getChurnTrendAction` | `{ periodos?: number }` | `{ trend: Array<{ mes, churnRate, clientesPerdidos }> }` | Tendencia de churn |
| `getCLVDistributionAction` | `?` | `{ buckets: Array<{ rango, count, label }> }` | Distribución de CLV |
| `getRedemptionTrendAction` | `{ periodos?: number }` | `{ trend: Array<{ mes, puntosEmitidos, puntosCanjeados, rate }> }` | Tendencia de redención |

---

## Errores Comunes

| Código de Error | Descripción | Solución |
|----------------|-------------|----------|
| `CUPON_INVALIDO` | El cupón no cumple las reglas de validación | Verificar fechas, límites y condiciones del cupón |
| `CUPON_NO_ENCONTRADO` | El código de cupón no existe o no está activo | Verificar que el código sea correcto y el cupón esté activo |
| `SALDO_INSUFICIENTE` | El cliente no tiene suficientes puntos para el canje | Verificar el saldo de puntos del cliente |
| `PROGRAMA_NO_ACTIVO` | No hay programa de lealtad activo | Crear o activar un programa de lealtad |
| `DUPLICATE` | Ya existe un registro con ese identificador | Verificar unicidad del código o nombre |
| `NOT_FOUND` | El recurso no existe | Verificar el ID del recurso |
| `PERMISSION_DENIED` | El usuario no tiene permiso para la operación | Verificar los permisos del usuario |

---

## Ejemplo de Uso en Componente React

```typescript
'use client';

import { useState } from 'react';
import { createCuponAction } from '@/features/cupones/actions';

export function CrearCuponForm() {
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (data: any) => {
    setIsSubmitting(true);
    setError(null);

    try {
      const result = await createCuponAction(data);

      if (!result.success) {
        throw new Error(result.error?.message || 'Error al crear el cupón');
      }

      // Éxito: recargar datos o mostrar notificación
      console.log('Cupón creado:', result.data.cupon.codigo);
    } catch (err) {
      setError(err.message);
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <form onSubmit={handleSubmit}>
      {/* Campos del formulario */}
      {error && <p className="text-red-500">{error}</p>}
      <button type="submit" disabled={isSubmitting}>
        {isSubmitting ? 'Creando...' : 'Crear Cupón'}
      </button>
    </form>
  );
}
```
