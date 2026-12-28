# Plan maestro de Administración global

## Alcance y estado

Plan propuesto para mejorar la interfaz de administración global del sistema. La primera implementación de presentación UI está preparada; consultar el resumen de validación para distinguir cambios verificados de fases pendientes. El plan abarca ADM-01 Finanzas Globales, ADM-02 Salud y alertas, ADM-03 Planes y programación y ADM-04 Salvas y recuperación.

La referencia de OpenSpec está en `openspec/changes/administracion/plan-maestro.md`. La propuesta general está en `openspec/changes/administracion/proposal.md`. El resumen de validación de la primera tanda se mantiene en `resumen-implementacion-20261225.md`. Se conservan los identificadores FIN-01 a FIN-11 y BK-01 a BK-12 del diagnóstico, y ADM-0001 a ADM-0010 de la fase 0.

El diagnóstico disponible procede de una revisión estática. Los hallazgos requieren contrastarse con el código vigente. La recuperación y el estado de producción siguen sin certificarse con esa evidencia.

## Fases y checklist

### Fase 0 — Diagnóstico de solo lectura

- [ ] ADM-0001 Revisar servicios, réplicas, volúmenes y despliegues de Railway.
- [ ] ADM-0002 Identificar errores de copias y la etapa del último fallo en registros sanitizados.
- [ ] ADM-0003 Cruzar planes y ejecuciones para identificar trabajos vencidos, omitidos, fallidos o bloqueados.
- [ ] ADM-0004 Contrastar registros con objetos existentes, tamaño, fecha y evidencia de recuperación.
- [ ] ADM-0005 Verificar configuración e historial del cron, frecuencia, autorización y zona horaria. Evitar invocar el GET del cron durante el diagnóstico.
- [ ] ADM-0006 Confirmar destino persistente y disponibilidad tras reemplazar una instancia.
- [ ] ADM-0007 Conciliar un período por empresa y moneda contra documentos, cobros y licencias.
- [ ] ADM-0008 Inventariar unidades, monedas, tasas, estados y fechas de cada entidad.
- [ ] ADM-0009 Catalogar automatizaciones, responsables, periodicidad y última ejecución.
- [ ] ADM-0010 Registrar métricas disponibles, permisos, fuentes ausentes y antigüedad.

La salida identifica la última copia cuya restauración esté demostrada. Si falta evidencia, la recuperación se declara desconocida. Registrar por separado fallos reproducidos, riesgos y datos no disponibles.

### Fase 1 — Recuperar backups (P0)

- [ ] Corregir creación, edición, pausa y reactivación de planes. Conservar el formulario y sus datos ante errores.
- [ ] Distinguir lista vacía, consulta fallida y acceso denegado en planes, empresas y copias.
- [ ] Verificar permisos de administrador, propietario inactivo y aislamiento entre empresas.
- [ ] Validar ejecución manual y programada, almacenamiento persistente y descarga.
- [ ] Detectar trabajos interrumpidos y mostrar causa y última etapa completada.
- [ ] Restaurar una copia en un entorno aislado y comprobar esquema, conteos y saldos.

La aceptación requiere errores visibles que permitan reintentar, una sola ejecución por período vencido y una copia descargable y recuperable tras reiniciar el servicio.

### Fase 2 — Fortalecer la recuperación (P0)

- [ ] Persistir trabajos con reserva atómica, latido, plazo y reintentos limitados.
- [ ] Evaluar `pg_dump` y `pg_restore` para copias globales y exportación selectiva por empresa.
- [ ] Procesar por flujo, medir memoria y asegurar una instantánea coherente.
- [ ] Incorporar destino externo, cifrado, comprobación de integridad y retención por plan.
- [ ] Probar restauraciones aisladas periódicamente y documentar RPO y RTO observados.

La aceptación requiere impedir duplicados entre ejecutores concurrentes, recuperar trabajos interrumpidos y excluir copias corruptas de las válidas. La retención debe respetar copias protegidas y otros planes. Una exportación individual debe contener solo datos de su empresa.

### Fase 3 — Salud operativa esencial (P0)

- [ ] Separar disponibilidad del proceso, preparación de dependencias y medición externa.
- [ ] Integrar señales de PostgreSQL, Railway, autenticación, errores, latencias, cron y backups.
- [ ] Registrar muestras históricas con fuente y hora. Detectar telemetría vencida y ejecuciones omitidas.
- [ ] Agrupar incidentes y registrar avisos de recuperación.
- [ ] Mantener las estadísticas de uso y revisar sus consumidores antes de cambiar contratos.

La aceptación requiere distinguir servicio caído, telemetría vencida y tarea omitida. Cada caso muestra estado, impacto, fuente, hora y acción sugerida. La caída total debe detectarse desde fuera del servicio.

### Fase 4 — Finanzas Globales (P1)

- [ ] Definir fórmula, unidad, moneda, estado, fecha y fuente de cada indicador.
- [ ] Separar ingresos SaaS, facturación, ventas y cobros reales. Una licencia activa por sí sola no acredita un pago.
- [ ] Revisar FIN-01 a FIN-11, incluidos moneda, estados, eliminaciones lógicas, demos, límites históricos, períodos, zona horaria, pagos y unidades monetarias.
- [ ] Sustituir históricos truncados por agregaciones completas. Permitir períodos y comparaciones equivalentes.
- [ ] Añadir filtros por empresa, plan, moneda y estado, con detalle autorizado y auditado.

La aceptación requiere conciliación documentada con varias monedas, pagos parciales, anulaciones, demos, límites de día y más de 10.000 operaciones. Un cobro sin evidencia figura como desconocido. Sin tasa válida, se presentan importes separados.

### Fase 5 — Integridad de negocio (P1)

- [ ] Programar controles de inventario, ventas, contabilidad, producción y aislamiento multiempresa.
- [ ] Registrar regla, período, empresa, documentos afectados, severidad y evolución.
- [ ] Detectar diferencias entre inventario y Kardex, ventas y reversiones, asientos y cartera, producción y referencias cruzadas.
- [ ] Evitar modificaciones automáticas y consultas masivas al abrir el panel.

La aceptación requiere detectar casos conocidos sin modificar registros ni exponer información entre empresas. Los hallazgos críticos se elevan a P0.

### Fase 6 — Observabilidad avanzada (P2)

- [ ] Medir rendimiento por módulo, capacidad, recursos, coste y previsión de agotamiento.
- [ ] Relacionar regresiones con despliegues, migraciones y dependencias externas.
- [ ] Incorporar informes, canales de alerta, escalamiento y silencios de mantenimiento.

La aceptación requiere demostrar un incidente agrupado desde su detección hasta la recuperación, sin avisos duplicados ni datos sensibles.

## Áreas de la interfaz

| Área | Vistas y datos previstos |
| --- | --- |
| ADM-01 Finanzas Globales | Plataforma SaaS, actividad de clientes, detalle por empresa y conciliación. Mostrar períodos, monedas, estados y documentos de respaldo. |
| ADM-02 Salud y alertas | Resumen, infraestructura, base de datos, rendimiento, seguridad, integridad, automatizaciones, recuperación, incidentes y despliegues. |
| ADM-03 Planes y programación | Alcance global o por empresa, responsable, horario, zona horaria, próximas cinco ejecuciones, retención, reintentos y estado de cada plan. |
| ADM-04 Salvas y recuperación | Resumen, copias, almacenamiento, restauraciones y ejecuciones. Mostrar identificador, origen, fechas, tamaño, destino, integridad y última restauración probada. |

### Criterios comunes de UI

- Mostrar estado claro, fuente y hora de la última muestra junto a cada indicador.
- Distinguir error, acceso denegado, dato ausente o vencido y resultado vacío. Una medición ausente no equivale a cero ni acredita salud.
- Mostrar impacto y siguiente acción útil. Habilitar detalle solo con autorización y auditoría.
- Separar ámbito global y ámbito de empresa. Respetar identificadores y permisos al abrir el detalle.
- Evitar métricas, tasas, cobros o causas sin respaldo. Presentar como desconocido lo que carezca de fuente.
- Considerar los umbrales del diagnóstico como propuestas pendientes de calibración.

## Continuidad cuando Michel decida ejecutar

1. Crear un worktree nuevo y aislado desde `origin/main` actualizado.
2. Llevar al worktree las especificaciones OpenSpec locales y preservar su contenido.
3. Comparar cada tarea, hallazgo y criterio de aceptación con el código actual. Registrar evidencia fechada y reproducible, entorno, resultado y enlace. Verificar la vigencia de los hallazgos anteriores.
4. Ajustar el plan según la evidencia antes de implementar.
5. Aplicar TDD estricto y dividir la implementación en PR pequeños.

Marcar tareas únicamente con evidencia. La primera tanda UI no certifica el plan completo; revisar el resumen y los criterios específicos de las fases pendientes. Esta ficha no acredita ejecuciones de cron, backups ni accesos a producción.
