# CDP y Segmentación

Customer Data Platform (CDP): estado auditado de consulta y edición explícita.

## Visión General

El modelo `Cliente` conserva campos de comportamiento, preferencias y segmentación. La UI verifica consultas de relaciones y duplicidad y permite editar un dato concreto con permiso. La gestión automática y fusión no están habilitadas en la nueva vista.

## Campos CDP del Modelo Cliente

| Campo | Tipo | Propósito |
|-------|------|-----------|
| `email` | `String? @unique` | Contacto principal para email marketing |
| `emailSecondary` | `String?` | Contacto secundario |
| `telefonoSecondary` | `String?` | Contacto alternativo |
| `fechaNacimiento` | `DateTime?` | Cumpleaños y promociones de edad |
| `genero` | `String?` | Personalización de recomendaciones |
| `preferenciasComunicacion` | `Json?` | `{ email: true, sms: false, push: true }` |
| `consentimientos` | `Json?` | GDPR/LOPD: `{ marketing: true, analytics: true, shared: false }` |
| `segmento` | `String?` | "VIP", "Mayorista", "Minorista", "Nuevo" |
| `tags` | `Json?` | Array de tags: `["frecuente", "nuevo", "churn-risk"]` |
| `canalPreferido` | `String?` | "POS", "Web", "App" — denormalizado |
| `ultimaCompra` | `DateTime?` | Denormalizado para RFM |
| `totalComprado` | `Int?` | Denormalizado para RFM (centavos) |
| `cantidadCompras` | `Int?` | Denormalizado para RFM |
| `clv` | `Float?` | Customer Lifetime Value calculado |
| `metadata` | `Json?` | Campos personalizados por tenant |

Los campos `ultimaCompra`, `totalComprado` y `cantidadCompras` se actualizan una vez por compra confirmada, sobre el neto, en la misma transacción.

## Consulta y edición auditadas

Ruta `/busy/fidelizacion/crm`, tenant activo. Con `crm-segmentacion` se consulta pertenencia a segmentos. Con `crm-cdp` se consulta duplicidad potencial. Ambas secciones son independientes.

| Action | Gate | Operación |
|---|---|---|
| `getSegmentosDeClienteAction` | `crm-segmentacion` | Recibe ID de cliente, muestra nombre de los segmentos del mismo tenant; ID vacío se rechaza. |
| `buscarDuplicadosAction` | `crm-cdp` | Obtiene pares con IDs, nombres, similitud y criterios; no expone email, teléfono ni dirección de las coincidencias. |
| `actualizarPerfilCdpAction` | `crm-cdp` y `operaciones.clientes.gestionar` | Edición explícita de un dato en la UI. |

`EditarPerfilCdp` solo envía un dato no vacío elegido expresamente: `email`, `telefonoSecondary` o `fechaNacimiento`, y el ID de cliente. Otros campos no se envían ni se limpian. Sin permiso aparece «Solo consulta». El éxito o el error se muestra tras guardar; no se presenta como fusión ni limpieza masiva.

No se expone creación, edición, asignación, fusión o segmentación automática en esta vista. Las acciones y modelos legacy existen, pero no son parte del contrato operativo de la interfaz auditada.

## Segmentos y deduplicación

Los modelos `SegmentoCliente` y `ClienteSegmento` mantienen reglas y asociaciones. El servicio de detección emplea email, teléfono, nombre e identificador fiscal para identificar coincidencias potenciales; la detección no fusiona ni borra clientes. El backend comprueba las relaciones de cliente y segmento dentro del tenant.

## Actualización automática de compra confirmada

`registrarCompraEnPerfil` se ejecuta dentro de la transacción de la venta POS confirmada o la entrega del pedido, para tenants con CRM o lealtad. Usa el total neto persistido (centavos), actualiza la última compra según fecha de confirmación y marca `cdpCompraProcesada` para evitar incrementos duplicados. No computa pedido pendiente ni escritura retroactiva de registros históricos null. D2: la devolución/anulación de una compra contabilizada (marcador true) resta el neto confirmado aunque no tenga puntos. `cdpImporteRevertido` acumula el importe restado y `cdpFrecuenciaRevertida` evita retirar frecuencia más de una vez. La compra se agota por devolución neta total, devolución de todas las líneas o anulación. El transporte no devuelto permanece en el total monetario; frecuencia/recencia reflejan la compra agotada. La recencia se reconstruye de compras efectivas con marcador true; una fecha histórica posterior no se descarta. No se deduce agregado de ventas legacy null ni se reescribe su historial.

La edición de consentimiento por la acción del servidor cuenta con auditoría transaccional, pero la UI actual no ofrece esa edición ni campañas. No asumir uso de datos para comunicaciones externas.
