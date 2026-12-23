
# SaleReconciliationRequest

## Properties
| Name | Type | Description | Notes |
| ------------ | ------------- | ------------- | ------------- |
| **ventaId** | **kotlin.String** |  |  |
| **cuentaId** | **kotlin.String** |  |  |
| **tipoPagoId** | **kotlin.String** |  |  |
| **monto** | [**java.math.BigDecimal**](java.math.BigDecimal.md) |  |  |
| **idempotencyKey** | **kotlin.String** | Clave estable por cobro lógico; reutilizar al reintentar la misma solicitud. |  |
| **moneda** | **kotlin.String** |  |  [optional] |
| **fechaReconciliacion** | [**java.time.OffsetDateTime**](java.time.OffsetDateTime.md) |  |  [optional] |
| **observaciones** | **kotlin.String** |  |  [optional] |
| **tasaCambio** | [**java.math.BigDecimal**](java.math.BigDecimal.md) | Tasa moneda del pago hacia CUP; obligatoria cuando el pago no es CUP. |  [optional] |
| **tasaCambioCuenta** | [**java.math.BigDecimal**](java.math.BigDecimal.md) | Tasa moneda del pago hacia moneda de cuenta bancaria cuando difieren. |  [optional] |



