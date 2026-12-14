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

El outbox `EventoLealtadOutbox` se llena transaccionalmente solo con `CRM_LOYALTY_OUTBOX_ENABLED` explícito, entitlement y cliente identificado. La compra tiene que estar confirmada y pertenecer al tenant activo. Se retienen eventos de hechos persistidos, no se simulan puntos o cupones inexistentes. La reversión fiscal captura el movimiento histórico recién creado con el mismo gate de licencia/flag, en la misma transacción; replay no crea un segundo evento y un rollback descarta ambos:

| Tipo | Referencia | Datos |
|---|---|---|
| `COMPRA_COMPLETADA` | ventaId | totalCentavos neto |
| `puntos_acumulados` | ventaId | puntos reales positivos |
| `puntos_revertidos` | historialId del ajuste | puntos reales negativos |
| `cupon_redimido` | usoId | descuentoCentavos positivo |
| `cashback_acumulado` | historialId de CASHBACK | puntos positivos, recompensaCentavos y moneda |
| `cashback_revertido` | historialId del REVERSO_CASHBACK | puntos negativos y moneda |

Cashback no crea descuento ficticio ni `cupon_redimido` cero; se exige acreditación real y snapshot histórico. Estos eventos son internos y no se entregan.

Identidad canónica `crm-v1-` + SHA256 de JSON [version, tenantId, tipo, referenciaId]. Fecha del cambio de negocio, no de cada intento; antiduplificación por referencia/version/tenant. El envelope interno v1 contiene id, version, tenantId, clienteId, referenciaId, ocurridoEn, tipo y datos acotados. No es payload externo aprobado (D4). No se retienen eventos sin cliente ni se activan triggers por cumpleaños, tier o misión.

## Triggers

El motor valida condiciones conservadoramente. Las acciones de CRUD de configuración tienen RBAC y feature, pero no son botones operativos de esta vista. Configuración activa no implica enviar email, SMS, push, otorgar cupón o puntos. El dispatcher falla cerrado, sin llamadas externas. Los registros históricos ENVIADO deben rotularse como históricos, no como evidencia de nueva entrega.
## Webhooks: simulación local vs entrega externa

`dispatchWebhook` devuelve exitoso=false, intentos=0, error «Entrega externa deshabilitada». No llama fetch ni hace retry real. `createWebhookAction` retorna FEATURE_DISABLED incluso con permiso/feature. No se realiza verificación de destino, registro de credenciales, ni configuración del receptor.

`simularWebhookLealtad` construye cuerpo canónico y HMAC-SHA256 en pruebas, sin URL o transporte. `simularEventoRetenido` valida tenant, identidad v1 y estado RETENIDO, usa una clave pública de fixture y persiste solo estado SIMULADO, simuladoEn y destinoSimulado=SIMULADOR_LOCAL; no cuerpo ni firma. Repetir el mismo evento devuelve sin cambio y conserva la fecha. `simularEventoRetenidoAction` requiere feature webhooks y permiso, y está apagada salvo `CRM_LOYALTY_SIMULATION_ENABLED` explícito; no existe botón en la UI.

El transporte, programación, destinos, política de datos externos, retención/replay y reintentos están pendientes D4. No confundir HMAC local con seguridad de un endpoint real ni publicar una firma/clave de fixture como credencial. No activar flags reales.

## Server Actions de consulta

| Action | Estado |
|---|---|
| `getTriggersAction` | Resumen de configuración, sin payload ni condiciones. |
| `getEjecucionesTriggerAction` | Últimas 20, estado normalizado, fecha de envío solo histórica y error genérico. |
| `getWebhooksAction` | Origen URL sanitizado, eventos y activo; sin ruta, credenciales, parámetros o secreto. entregaHabilitada=false. |
| `getEstadoAutomatizacionAction` | Contadores separados retenidos y simulados; entregaHabilitada=false. |

Los estados RETENIDO y SIMULADO describen procesamiento local, no entrega. El flag de captura y el de simulación son distintos y permanecen desactivados por defecto. La consulta no autoriza envío. Los backups excluyen el outbox operacional hasta decidir replay y retención, sin eliminar datos por documentación.

## Verificación

Pruebas unitarias de identidad/HMAC, fail-closed, estados honestos y tenant; PostgreSQL valida persistencia, rollback y estado de simulación. Ninguna prueba usa red externa, receptores ni credenciales reales. No hay programación ni retry operativo.
