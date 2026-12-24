# tcp_mobile_v1_sdk.model.BankAdjustmentRequest

## Load the model package
```dart
import 'package:tcp_mobile_v1_sdk/api.dart';
```

## Properties
Name | Type | Description | Notes
------------ | ------------- | ------------- | -------------
**cuentaId** | **String** |  | 
**tipo** | **String** |  | 
**monto** | **num** |  | 
**moneda** | **String** |  | [optional] [default to 'CUP']
**descripcion** | **String** |  | 
**motivo** | **String** |  | 
**tasaCambio** | **num** |  | [optional] 
**fechaOperacion** | [**DateTime**](DateTime.md) |  | [optional] 
**idempotencyKey** | **String** |  | [optional] 
**confirmarSaldoNegativo** | **bool** | Confirmación expresa si el egreso resulta en saldo negativo. | [optional] 

[[Back to Model list]](../README.md#documentation-for-models) [[Back to API list]](../README.md#documentation-for-api-endpoints) [[Back to README]](../README.md)


