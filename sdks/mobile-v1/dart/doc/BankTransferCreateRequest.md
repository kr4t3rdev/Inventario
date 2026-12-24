# tcp_mobile_v1_sdk.model.BankTransferCreateRequest

## Load the model package
```dart
import 'package:tcp_mobile_v1_sdk/api.dart';
```

## Properties
Name | Type | Description | Notes
------------ | ------------- | ------------- | -------------
**cuentaOrigenId** | **String** |  | 
**cuentaDestinoId** | **String** |  | 
**montoOrigen** | **num** |  | 
**montoDestino** | **num** |  | [optional] 
**motivo** | **String** |  | 
**descripcion** | **String** |  | [optional] 
**tasaCambio** | **num** |  | [optional] 
**monedaPrincipal** | **String** |  | [optional] 
**idempotencyKey** | **String** | Clave estable por intención; reutilizar en cada reintento de la misma transferencia. | 

[[Back to Model list]](../README.md#documentation-for-models) [[Back to API list]](../README.md#documentation-for-api-endpoints) [[Back to README]](../README.md)


