
# BankAdjustmentRequest

## Properties
| Name | Type | Description | Notes |
| ------------ | ------------- | ------------- | ------------- |
| **cuentaId** | **kotlin.String** |  |  |
| **tipo** | [**inline**](#Tipo) |  |  |
| **monto** | [**java.math.BigDecimal**](java.math.BigDecimal.md) |  |  |
| **descripcion** | **kotlin.String** |  |  |
| **motivo** | **kotlin.String** |  |  |
| **moneda** | **kotlin.String** |  |  [optional] |
| **tasaCambio** | [**java.math.BigDecimal**](java.math.BigDecimal.md) |  |  [optional] |
| **fechaOperacion** | [**java.time.OffsetDateTime**](java.time.OffsetDateTime.md) |  |  [optional] |
| **idempotencyKey** | **kotlin.String** |  |  [optional] |
| **confirmarSaldoNegativo** | **kotlin.Boolean** | Confirmación expresa si el egreso resulta en saldo negativo. |  [optional] |


<a id="Tipo"></a>
## Enum: tipo
| Name | Value |
| ---- | ----- |
| tipo | ingreso, egreso |



