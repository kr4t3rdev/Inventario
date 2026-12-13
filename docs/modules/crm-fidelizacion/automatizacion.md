# Automatización y Triggers

Estado auditado de automatización: observabilidad local, outbox y simulación sin entrega externa.

## Visión General

La vista `/busy/fidelizacion/automatizacion` requiere tenant, permiso `operaciones.clientes.gestionar` y feature `automatizacion-triggers` o `automatizacion-webhooks`. Consulta configuración y observabilidad; no ofrece crear destino, enviar mensajes, programar workers ni ejecutar trigger. Un registro activo no implica ejecución.

## Modelo de Datos

Inventario de configuración legacy, no contrato de entrega.

### Trigger de Automatización

```prisma
model TriggerAutomatizacion {
  triggerId           String   @id @default(cuid())
  tenantId            String
  nombre              String   // "Cumpleaños", "Post-Compra", "Churn Risk"
  evento              String   // Tipo de evento que dispara el trigger
  condiciones         Json     // { minimoGasto: 1000, segmento: "VIP" }
  accion              String   // "EMAIL", "SMS", "PUSH", "CUPON", "PUNTOS_BONUS"
  payload             Json     // { templateId, cuponId, puntos, mensaje }
  canal               String   // "EMAIL", "SMS", "PUSH"
  delayMinutos        Int      @default(0) // Delay antes de enviar
  activo              Boolean  @default(true)
  vecesMaximo         Int?     // Límite de disparos por cliente
  createdAt           DateTime @default(now())
  updatedAt           DateTime @updatedAt
  ejecuciones         TriggerEjecucion[]
}
```

### Ejecución de Trigger

```prisma
model TriggerEjecucion {
  ejecucionId         String   @id @default(cuid())
  tenantId            String
  triggerId           String
  clienteId           String
  eventoData          Json     // Datos del evento que disparó
  estado              String   // "PENDIENTE", "ENVIADO", "FALLIDO"
  enviadoEn           DateTime?
  error               String?
  trigger             TriggerAutomatizacion @relation(fields: [triggerId], references: [triggerId])
}
```

### Webhook de Lealtad

```prisma
model WebhookLealtad {
  webhookId           String   @id @default(cuid())
  tenantId            String
  url                 String   // URL del endpoint
  eventos             String[] // ["puntos_acumulados", "tier_cambiado", "cupon_redimido"]
  secreto             String   // HMAC secret para verificar
  activo              Boolean  @default(true)
  ultimoEstado        String?  // "200", "404", "error"
  createdAt           DateTime @default(now())
  updatedAt           DateTime @updatedAt
}
```

## Eventos internos v1

El outbox `EventoLealtadOutbox` se llena transaccionalmente solo con `CRM_LOYALTY_OUTBOX_ENABLED` explícito, entitlement y cliente identificado. La compra tiene que estar confirmada y pertenecer al tenant activo. Se retienen eventos de hechos persistidos, no se simulan puntos o cupones inexistentes:

| Tipo | Referencia | Datos |
|---|---|---|
| `COMPRA_COMPLETADA` | ventaId | totalCentavos neto |
| `puntos_acumulados` | ventaId | puntos reales positivos |
| `cupon_redimido` | usoId | descuentoCentavos positivo |

Identidad canónica `crm-v1-` + SHA256 de JSON [version, tenantId, tipo, referenciaId]. Fecha del cambio de negocio, no de cada intento; antiduplificación por referencia/version/tenant. El envelope interno v1 contiene id, version, tenantId, clienteId, referenciaId, ocurridoEn, tipo y datos acotados. No es payload externo aprobado (D4). No se retienen eventos sin cliente ni se activan triggers por cumpleaños, tier o misión.

## Triggers

El motor valida condiciones conservadoramente. Las acciones de CRUD de configuración tienen RBAC y feature, pero no son botones operativos de esta vista. Configuración activa no implica enviar email, SMS, push, otorgar cupón o puntos. El dispatcher falla cerrado, sin llamadas externas. Los registros históricos ENVIADO deben rotularse como históricos, no como evidencia de nueva entrega.
## Webhooks

El servicio `webhook-dispatcher.ts` envía eventos a endpoints externos con verificación HMAC.

### API

```typescript
// Envía un webhook a todos los endpoints registrados para un evento
export async function dispatchWebhook(params: {
  tenantId: string;
  evento: string;
  payload: Record<string, unknown>;
}): Promise<{ enviados: number; fallidos: number }>

// Verifica la firma HMAC de un webhook recibido
export function verificarHMAC(params: {
  payload: string;
  signature: string;
  secreto: string;
}): boolean
```

### Ejemplo: Crear webhook

```typescript
const result = await createWebhookAction({
  url: 'https://mi-app.com/webhooks/tcp-lealtad',
  eventos: ['puntos_acumulados', 'tier_cambiado', 'cupon_redimido'],
  secreto: 'whk_secret_abc123',
});
```

### Formato del webhook

```json
{
  "evento": "puntos_acumulados",
  "tenantId": "tenant123",
  "clienteId": "cliente456",
  "datos": {
    "puntos": 500,
    "tipo": "COMPRA",
    "saldoAcumulado": 2500,
    "ventaId": "venta789"
  },
  "timestamp": "2026-11-14T03:00:00.000Z"
}
```

### Verificación HMAC

```typescript
import { verificarHMAC } from '@/features/automatizacion/services/webhook-dispatcher';

// En el endpoint que recibe el webhook:
const signature = request.headers['x-tcp-signature'];
const payload = await request.text();
const valido = verificarHMAC({
  payload,
  signature,
  secreto: 'whk_secret_abc123',
});

if (!valido) {
  return new Response('Firma inválida', { status: 401 });
}
```

### Retry

El dispatcher intenta enviar el webhook hasta 3 veces con backoff exponencial:

1. Intento 1: Inmediato
2. Intento 2: 5 segundos después
3. Intento 3: 30 segundos después

Si todos fallan, se registra el error en `WebhookLealtad.ultimoEstado`.

## Server Actions

| Action | Descripción |
|--------|-------------|
| `getTriggersAction` | Lista triggers activos del tenant |
| `createTriggerAction` | Crea un nuevo trigger |
| `updateTriggerAction` | Actualiza un trigger |
| `deleteTriggerAction` | Elimina un trigger |
| `toggleTriggerAction` | Activa/desactiva un trigger |
| `getTriggerEjecucionesAction` | Log de ejecuciones de un trigger |
| `getWebhooksAction` | Lista webhooks del tenant |
| `createWebhookAction` | Crea un nuevo webhook |
| `updateWebhookAction` | Actualiza un webhook |
| `deleteWebhookAction` | Elimina un webhook |
| `testWebhookAction` | Envía un webhook de prueba |

## Consideraciones

- **Tenant isolation**: Todos los queries filtran por `tenantId`
- **Idempotencia**: Los triggers verifican `vecesMaximo` para no spamear al cliente
- **Delay**: Los triggers con `delayMinutos > 0` requieren un worker para ejecutar en el momento correcto
- **HMAC**: Siempre verificar la firma HMAC en los endpoints que reciben webhooks
- **Retry**: El dispatcher reintent automáticamente hasta 3 veces antes de marcar como fallido
