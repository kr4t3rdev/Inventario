# Salud administrativa: siguientes evidencias operativas

**Corte local:** consulta de métricas existente cada 60 s únicamente con la pestaña visible; al volver, reconsulta sin solapar lecturas. Caduca la recepción del navegador a 120 s. Esto no es un SLA, ni mide cuándo el servidor adquirió los valores, ni verifica readiness.

El panel consulta también `/api/health` con la misma cadencia visible y sin credenciales. Sólo acepta HTTP/JSON coherentes, muestra fecha propia de la fuente y clasifica antigüedad a 120 s. Una lectura no acreditada no prueba caída; tampoco es supervisión externa.

## Diseño pendiente (sin activar procesos ni alertas)

| Fuente | Evidencia necesaria | Límite |
|---|---|---|
| Proceso: `/api/health` | Estado HTTP, liveness, timestamp y SHA exacto | No acredita PostgreSQL ni dependencias |
| PostgreSQL | Resultado de comprobación de sólo lectura revisada, plazo acotado, origen y fecha | La lectura administrativa no sustituye la comprobación independiente |
| Railway/Vercel | Estado de despliegue para el SHA observado | Éxito del proveedor no demuestra disponibilidad externa |
| Trabajos y backups existentes | Último registro verificable, programa esperado y resultado | No asumir ejecución, restauración ni RPO/RTO |
| Monitor externo, si ya existe | Resultado, fuente y fecha | Sin fuente acreditada: no medido |

Primero identificar contratos ya disponibles y acordar intervalo, plazo, caducidad y responsable por fuente. Mantener `not_checked`, ausencia, fallo, muestra antigua y éxito reciente diferenciados. Reutilizar el contrato puro `classifyTelemetrySample` únicamente cuando exista una muestra con origen/fecha/resultado comprobados; no usar la recepción del navegador como medida externa.

Las alertas requieren una evidencia independiente y durable, supresión de duplicados, recuperación comprobable y un canal existente autorizado. La ausencia o expiración es un estado desconocido, no una caída demostrada. No crear recursos, credenciales, cron, nuevos permisos, detalles públicos, ni automatizar restauraciones. Validar con datos sintéticos y CI antes de diseñar integración operativa.
