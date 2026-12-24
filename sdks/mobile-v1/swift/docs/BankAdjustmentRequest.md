# BankAdjustmentRequest

## Properties
Name | Type | Description | Notes
------------ | ------------- | ------------- | -------------
**cuentaId** | **String** |  | 
**tipo** | **String** |  | 
**monto** | **Double** |  | 
**moneda** | **String** |  | [optional] [default to "CUP"]
**descripcion** | **String** |  | 
**motivo** | **String** |  | 
**tasaCambio** | **Double** |  | [optional] 
**fechaOperacion** | **Date** |  | [optional] 
**idempotencyKey** | **String** |  | [optional] 
**confirmarSaldoNegativo** | **Bool** | Confirmación expresa si el egreso resulta en saldo negativo. | [optional] 

[[Back to Model list]](../README.md#documentation-for-models) [[Back to API list]](../README.md#documentation-for-api-endpoints) [[Back to README]](../README.md)


