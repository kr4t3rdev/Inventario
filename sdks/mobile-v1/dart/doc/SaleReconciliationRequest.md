# tcp_mobile_v1_sdk.model.SaleReconciliationRequest

## Load the model package
```dart
import 'package:tcp_mobile_v1_sdk/api.dart';
```

## Properties
Name | Type | Description | Notes
------------ | ------------- | ------------- | -------------
**ventaId** | **String** |  | 
**cuentaId** | **String** |  | 
**tipoPagoId** | **String** |  | 
**monto** | **num** |  | 
**moneda** | **String** |  | [optional] 
**fechaReconciliacion** | [**DateTime**](DateTime.md) |  | [optional] 
**observaciones** | **String** |  | [optional] 
**idempotencyKey** | **String** | Clave estable por cobro lógico; reutilizar al reintentar la misma solicitud. | 
**tasaCambio** | **num** | Tasa moneda del pago hacia CUP; obligatoria cuando el pago no es CUP. | [optional] 
**tasaCambioCuenta** | **num** | Tasa moneda del pago hacia moneda de cuenta bancaria cuando difieren. | [optional] 

[[Back to Model list]](../README.md#documentation-for-models) [[Back to API list]](../README.md#documentation-for-api-endpoints) [[Back to README]](../README.md)


