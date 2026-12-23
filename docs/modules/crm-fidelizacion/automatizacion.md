# Automatización y Triggers

Estado auditado: outbox y simulación locales; D4 agrega ingeniería de entrega bajo gate, sin destino, credencial, worker programado ni entrega de producción habilitados.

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

`dispatchWebhook` devuelve exitoso=false, intentos=0, error «Entrega externa deshabilitada». No llama fetch ni hace retry real. `createWebhookAction` retorna FEATURE_DISABLED incluso con permiso/feature. El dispatcher y CRUD legacy no realizan entrega ni configuran receptor. D4 no reutiliza esas URLs ni secretos.

`simularWebhookLealtad` construye cuerpo canónico y HMAC-SHA256 en pruebas, sin URL o transporte. `simularEventoRetenido` valida tenant, identidad v1 y estado RETENIDO, usa una clave pública de fixture y persiste solo estado SIMULADO, simuladoEn y destinoSimulado=SIMULADOR_LOCAL; no cuerpo ni firma. Repetir el mismo evento devuelve sin cambio y conserva la fecha. Simular y encolar toman el mismo lock transaccional del evento; no se permite simular un evento que ya tenga cualquier entrega registrada, y un evento simulado nunca se convierte en entrega real. `simularEventoRetenidoAction` requiere feature webhooks y permiso, y está apagada salvo `CRM_LOYALTY_SIMULATION_ENABLED` explícito; no existe botón en la UI.

### D4: contrato y cola de entregas, desactivados por defecto

- `proyectarEventoExterno` valida el evento interno y crea envelope v1 con id estable, versión, tipo, fecha, referencia hash opaca y datos tipados mínimos; no tenantId, clienteId, PII, payload libre ni secreto. Compra/cupón usan centavos CUP; cashback conserva moneda histórica. El evento interno no es el cuerpo externo.
- `DestinoWebhookCrm` exige tenant, aprobación explícita previa al hecho, eventos, HTTPS y secretRef; activo=false por defecto. No migrar destino ni secreto legacy. `EntregaWebhookCrm` tiene identidad única tenant/destino/evento y clave opaca estable; estados PENDIENTE, EN_PROCESO, ENVIADO, REINTENTO y FALLO_TERMINAL, independientes de RETENIDO/SIMULADO. Una captura nueva puede encolar atómicamente solo con `CRM_LOYALTY_DELIVERY_ENABLED=true` y licencia vigente de webhooks, no mero trigger. Replay del evento original no retroalimenta.
- `procesarEntregaCrm` reclama por FIFO de destino en transacción breve, lease de 30s, recupera expirados, máximo 6 intentos; CAS token/intento vigente para confirmar. Revalida licencia/destino/evento antes y después de resolver secreto scoped (máx 5s), usa reloj PG y exige margen de envío. El proveedor de secretos se inyecta, ninguno real configurado. No hay invocador/scheduler real.
- Firma HMAC-SHA256 sobre timestamp Unix de envío, punto ASCII y bytes exactos, tolerancia 5 minutos, secreto de al menos 32 bytes gestionado externamente. Header de idempotencia estable por destino/evento. TLS HTTPS puerto 443, hostname DNS y resolución única fijada, bloqueo de IP literal, redes no públicas y respuestas DNS mixtas, sin redirect, credenciales embebidas ni query; timeout total 10s. Solo 2xx confirma, 408/429/5xx/red reintenta; demás códigos terminal. Backoff 1/5/30m, 2/12h con jitter y Retry-After acotado a 12h.
- Operador de plataforma: revisar entregas confirmadas después de 30 días y fallos terminales después de 90 días; UI cuenta candidatos separados. No purgar pendientes, reenvío manual ni restaurar entregas/destinos desde backup por defecto. No persiste cuerpo/respuesta/secreto.
- Prueba PG local guardada con receptor HTTP exclusivamente loopback: HMAC, idempotencia de efecto pese a 503, 204 posterior, 422 terminal, timeout fixture, rollback y aislamiento. Transporte TLS se prueba con mocks DNS/socket, sin destinos reales. Activar proveedor/schedule/secret/destino en ambiente separado requiere aprobación específica; no confundir fixture con entrega real.

## Server Actions de consulta

| Action | Estado |
|---|---|
| `getTriggersAction` | Resumen de configuración, sin payload ni condiciones. |
| `getEjecucionesTriggerAction` | Últimas 20, estado normalizado, fecha de envío solo histórica y error genérico. |
| `getWebhooksAction` | Origen URL sanitizado, eventos y activo; sin ruta, credenciales, parámetros o secreto. entregaHabilitada=false. |
| `getEstadoAutomatizacionAction` | Contadores separados retenidos/simulados y, con permiso webhooks, estados de entregas y candidatos de 30/90 días para revisión; entregaHabilitada=false mientras no exista activación real. |

Los estados RETENIDO y SIMULADO describen procesamiento local, no entrega. El flag de captura y el de simulación son distintos y permanecen desactivados por defecto. La consulta no autoriza envío. Los backups excluyen el outbox operacional hasta decidir replay y retención, sin eliminar datos por documentación.

## Verificación

Pruebas unitarias de identidad/HMAC, fail-closed, estados honestos y tenant; PostgreSQL valida persistencia, rollback y estado de simulación. Ninguna prueba usa red externa, receptores ni credenciales reales. No hay programación, proveedor secreto real, credenciales ni receptor de producción. La política de retry y el worker se validaron en fixture desechable.
