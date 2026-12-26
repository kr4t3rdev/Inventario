# Evidencia documental del recibo de venta móvil

**Estado:** decisión de negocio aprobada el 26 de diciembre de 2026; implementación y certificación pendientes. Corte A: candidato QA #849. El corte B de sincronización depende de este cierre.

## Decisión aprobada

- El recibo es una **entidad documental dependiente de la venta**, con relación verificable a su documento. La titularidad es de la empresa y la venta, no del operador personalmente; la atribución histórica del operador no modifica la titularidad.
- Se conserva su identidad e historia incluso después de una anulación o reversión documentada y de la desactivación del operador.
- La venta y su recibo deben conservarse y restaurarse conjuntamente de forma consistente como evidencia documental empresarial protegida. La restauración no crea ni reactiva identidades de operadores, no modifica sus facultades y no extiende el alcance de consulta o reintento.
- No es una nueva venta ni un asiento contable independiente. La evidencia no sustituye los documentos ni los movimientos de negocio.

## Contrato de negocio y retención

- Una operación móvil confirmada corresponde a una sola venta y a sus efectos documentales. La confirmación y su evidencia deben persistir juntas.
- Repetir la misma operación por pérdida de respuesta no duplica venta, factura, movimiento de existencias ni asiento; recupera la referencia documentada. Un contenido distinto para la misma operación es un conflicto documental.
- Cuando falta evidencia histórica, conservar el dato ausente como no disponible y reconciliar antes de volver a operar. No fabricar recibos retroactivos, reasignar evidencias ni regenerar claves históricas.
- La anulación y la reversión siguen los flujos normales de ventas: conservan el documento original y su evidencia, no reactivan una venta ni crean otra por repetición.
- La retención del recibo sigue la conservación aprobada de la venta y las obligaciones aplicables de trazabilidad. No purgarlo por antigüedad mientras puedan existir reintentos admitidos.
- El archivo o eventual borrado legítimo debe ajustarse a una política explícita y auditada, contemplando el ciclo de vida de venta, operador y empresa. La desactivación del operador no autoriza el borrado del recibo. No dejar recibos huérfanos ni interpretar la desaparición de evidencia como autorización para repetir operaciones.
- No se establece un plazo legal o numérico de conservación sin una decisión documentada aplicable.

## Relación y consistencia del documento

La representación aprobada es la entidad dependiente, no un registro genérico compartido entre dominios. Los precedentes de ventas de servicios y conciliación conservan su propia evidencia operacional. No reutilizar registros de otros dominios ni cambiar su semántica.

Debe revisarse formalmente la relación de ciclo de vida y titularidad del recibo con el documento de venta, para asegurar que se conserva correctamente durante operaciones legítimas. Las políticas y pruebas existentes de clasificación y acceso a datos siguen vigentes. No abrir excepciones, modificar permisos ni debilitar los controles para acomodar la propuesta. Las discrepancias detectadas por CI bloquean la integración hasta su resolución documentada por los responsables.

## Respaldo lógico y restauración

- Los respaldos por empresa y globales deben incluir el recibo junto a la venta, sus documentos y efectos correspondientes al mismo punto consistente.
- La restauración legítima conserva identidad, huella documental, estado y relación histórica. Si existe un procedimiento soportado que remapea identificadores, debe acreditarse previamente el significado de la relación restaurada; no inferirlo.
- Verificar recuentos y conciliación antes/después: ventas, facturas, existencias, costo y contabilidad. Cualquier diferencia u orfandad detiene la certificación y se registra como hallazgo.
- Un respaldo anterior al nuevo modelo no contiene esta evidencia. Conservar intactos los datos previos y mantener la evidencia ausente como no disponible. Nunca restaurar datos reales en QA.

## Criterios de aceptación funcional (datos sintéticos)

1. Crear una venta ordinaria documentada y comprobar exactamente un recibo y una sola cadena de efectos.
2. Repetir la operación por una respuesta perdida o simultaneidad; recuperar el documento original, sin duplicar sus efectos.
3. Una operación con contenido distinto y la misma referencia produce conflicto documental, sin mutaciones silenciosas.
4. Un fallo transaccional ordinario no deja venta ni recibo a medio confirmar, ni evidencias huérfanas.
5. Anular la venta mediante su flujo ordinario; verificar que el documento, su estado histórico y el recibo se conservan, incluso tras desactivación documentada del operador.
6. Ensayar actualización de una copia sintética histórica: no fabricar recibos, comprobar recuentos y efectos originales intactos.
7. Respaldar y restaurar una venta sintética con su recibo; comprobar identidad, huella, estado y conciliación exacta; repetir la operación documentada sin duplicar sus efectos.
8. CI integral, pruebas PostgreSQL y OpenAPI en verde, sin relajar controles existentes; documentar evidencia y condiciones de reversibilidad.

## Decisiones y puertas de integración pendientes

- Responsables del modelo: acreditar la titularidad aprobada empresa-venta, independiente del operador, la relación de ciclo de vida y clasificación como evidencia protegida, y aprobar la política documentada de retención, archivo y borrado legítimo.
- Responsables de respaldo/restauración: confirmar cobertura, consistencia y restauración histórica por empresa y global.
- Responsables de acceso a datos: revisar el uso de mecanismos existentes aprobados, sin excepciones improvisadas ni cambios de permisos. Los tres controles rechazados en #849 no son falsos positivos y permanecen pendientes.
- Mantener #849 en borrador y preservar los tres commits del corte B hasta certificar A. No publicar actualizaciones, integrar ni aplicar migraciones de producción basándose únicamente en este documento.
