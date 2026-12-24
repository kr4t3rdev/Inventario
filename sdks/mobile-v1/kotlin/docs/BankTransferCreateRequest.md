
# BankTransferCreateRequest

## Properties
| Name | Type | Description | Notes |
| ------------ | ------------- | ------------- | ------------- |
| **cuentaOrigenId** | **kotlin.String** |  |  |
| **cuentaDestinoId** | **kotlin.String** |  |  |
| **montoOrigen** | [**java.math.BigDecimal**](java.math.BigDecimal.md) |  |  |
| **motivo** | **kotlin.String** |  |  |
| **idempotencyKey** | **kotlin.String** | Clave estable por intención; reutilizar en cada reintento de la misma transferencia. |  |
| **montoDestino** | [**java.math.BigDecimal**](java.math.BigDecimal.md) |  |  [optional] |
| **descripcion** | **kotlin.String** |  |  [optional] |
| **tasaCambio** | [**java.math.BigDecimal**](java.math.BigDecimal.md) |  |  [optional] |
| **monedaPrincipal** | **kotlin.String** |  |  [optional] |



