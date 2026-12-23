# SaleReconciliationRequest

## Properties
Name | Type | Description | Notes
------------ | ------------- | ------------- | -------------
**ventaId** | **String** |  | 
**cuentaId** | **String** |  | 
**tipoPagoId** | **String** |  | 
**monto** | **Double** |  | 
**moneda** | **String** |  | [optional] 
**fechaReconciliacion** | **Date** |  | [optional] 
**observaciones** | **String** |  | [optional] 
**idempotencyKey** | **String** | Clave estable por cobro lógico; reutilizar al reintentar la misma solicitud. | 
**tasaCambio** | **Double** | Tasa moneda del pago hacia CUP; obligatoria cuando el pago no es CUP. | [optional] 
**tasaCambioCuenta** | **Double** | Tasa moneda del pago hacia moneda de cuenta bancaria cuando difieren. | [optional] 

[[Back to Model list]](../README.md#documentation-for-models) [[Back to API list]](../README.md#documentation-for-api-endpoints) [[Back to README]](../README.md)


