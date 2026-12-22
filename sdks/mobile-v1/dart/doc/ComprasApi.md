# tcp_mobile_v1_sdk.api.ComprasApi

## Load the API package
```dart
import 'package:tcp_mobile_v1_sdk/api.dart';
```

All URIs are relative to */api/mobile/v1*

Method | HTTP request | Description
------------- | ------------- | -------------
[**mobileCancelRestock**](ComprasApi.md#mobilecancelrestock) | **POST** /compras/restock/{id}/cancel | Compensar reposición pendiente
[**mobileGetComprasById**](ComprasApi.md#mobilegetcomprasbyid) | **GET** /compras/{id} | Detalle de compra
[**mobileListCompras**](ComprasApi.md#mobilelistcompras) | **GET** /compras | Listar compras
[**mobileListRestocks**](ComprasApi.md#mobilelistrestocks) | **GET** /compras/restock | Listar reposiciones


# **mobileCancelRestock**
> RestockCancelResponse mobileCancelRestock(id, restockCancelRequest)

Compensar reposición pendiente

Anulación RESTOCK idempotente por documento. Revierte stock, lote, Kardex, gasto y CxP solo si toda la evidencia es válida y la empresa autoriza la gestión.

### Example
```dart
import 'package:tcp_mobile_v1_sdk/api.dart';
// TODO Configure HTTP Bearer authorization: bearerAuth
// Case 1. Use String Token
//defaultApiClient.getAuthentication<HttpBearerAuth>('bearerAuth').setAccessToken('YOUR_ACCESS_TOKEN');
// Case 2. Use Function which generate token.
// String yourTokenGeneratorFunction() { ... }
//defaultApiClient.getAuthentication<HttpBearerAuth>('bearerAuth').setAccessToken(yourTokenGeneratorFunction);

final api_instance = ComprasApi();
final id = id_example; // String | 
final restockCancelRequest = RestockCancelRequest(); // RestockCancelRequest | 

try {
    final result = api_instance.mobileCancelRestock(id, restockCancelRequest);
    print(result);
} catch (e) {
    print('Exception when calling ComprasApi->mobileCancelRestock: $e\n');
}
```

### Parameters

Name | Type | Description  | Notes
------------- | ------------- | ------------- | -------------
 **id** | **String**|  | 
 **restockCancelRequest** | [**RestockCancelRequest**](RestockCancelRequest.md)|  | 

### Return type

[**RestockCancelResponse**](RestockCancelResponse.md)

### Authorization

[bearerAuth](../README.md#bearerAuth)

### HTTP request headers

 - **Content-Type**: application/json
 - **Accept**: application/json

[[Back to top]](#) [[Back to API list]](../README.md#documentation-for-api-endpoints) [[Back to Model list]](../README.md#documentation-for-models) [[Back to README]](../README.md)

# **mobileGetComprasById**
> GetComprasDetailResponse mobileGetComprasById(id)

Detalle de compra

Devuelve el detalle de una compra.

### Example
```dart
import 'package:tcp_mobile_v1_sdk/api.dart';
// TODO Configure HTTP Bearer authorization: bearerAuth
// Case 1. Use String Token
//defaultApiClient.getAuthentication<HttpBearerAuth>('bearerAuth').setAccessToken('YOUR_ACCESS_TOKEN');
// Case 2. Use Function which generate token.
// String yourTokenGeneratorFunction() { ... }
//defaultApiClient.getAuthentication<HttpBearerAuth>('bearerAuth').setAccessToken(yourTokenGeneratorFunction);

final api_instance = ComprasApi();
final id = id_example; // String | 

try {
    final result = api_instance.mobileGetComprasById(id);
    print(result);
} catch (e) {
    print('Exception when calling ComprasApi->mobileGetComprasById: $e\n');
}
```

### Parameters

Name | Type | Description  | Notes
------------- | ------------- | ------------- | -------------
 **id** | **String**|  | 

### Return type

[**GetComprasDetailResponse**](GetComprasDetailResponse.md)

### Authorization

[bearerAuth](../README.md#bearerAuth)

### HTTP request headers

 - **Content-Type**: Not defined
 - **Accept**: application/json

[[Back to top]](#) [[Back to API list]](../README.md#documentation-for-api-endpoints) [[Back to Model list]](../README.md#documentation-for-models) [[Back to README]](../README.md)

# **mobileListCompras**
> GetComprasListResponse mobileListCompras()

Listar compras

Devuelve el listado de compras del tenant.

### Example
```dart
import 'package:tcp_mobile_v1_sdk/api.dart';
// TODO Configure HTTP Bearer authorization: bearerAuth
// Case 1. Use String Token
//defaultApiClient.getAuthentication<HttpBearerAuth>('bearerAuth').setAccessToken('YOUR_ACCESS_TOKEN');
// Case 2. Use Function which generate token.
// String yourTokenGeneratorFunction() { ... }
//defaultApiClient.getAuthentication<HttpBearerAuth>('bearerAuth').setAccessToken(yourTokenGeneratorFunction);

final api_instance = ComprasApi();

try {
    final result = api_instance.mobileListCompras();
    print(result);
} catch (e) {
    print('Exception when calling ComprasApi->mobileListCompras: $e\n');
}
```

### Parameters
This endpoint does not need any parameter.

### Return type

[**GetComprasListResponse**](GetComprasListResponse.md)

### Authorization

[bearerAuth](../README.md#bearerAuth)

### HTTP request headers

 - **Content-Type**: Not defined
 - **Accept**: application/json

[[Back to top]](#) [[Back to API list]](../README.md#documentation-for-api-endpoints) [[Back to Model list]](../README.md#documentation-for-models) [[Back to README]](../README.md)

# **mobileListRestocks**
> RestockListResponse mobileListRestocks(productoId, page, limit)

Listar reposiciones

Reposiciones del tenant activo, exige compras.compras.gestionar. PuedeAnular indica estado preliminar; el motor valida elegibilidad definitiva.

### Example
```dart
import 'package:tcp_mobile_v1_sdk/api.dart';
// TODO Configure HTTP Bearer authorization: bearerAuth
// Case 1. Use String Token
//defaultApiClient.getAuthentication<HttpBearerAuth>('bearerAuth').setAccessToken('YOUR_ACCESS_TOKEN');
// Case 2. Use Function which generate token.
// String yourTokenGeneratorFunction() { ... }
//defaultApiClient.getAuthentication<HttpBearerAuth>('bearerAuth').setAccessToken(yourTokenGeneratorFunction);

final api_instance = ComprasApi();
final productoId = productoId_example; // String | 
final page = 56; // int | 
final limit = 56; // int | 

try {
    final result = api_instance.mobileListRestocks(productoId, page, limit);
    print(result);
} catch (e) {
    print('Exception when calling ComprasApi->mobileListRestocks: $e\n');
}
```

### Parameters

Name | Type | Description  | Notes
------------- | ------------- | ------------- | -------------
 **productoId** | **String**|  | [optional] 
 **page** | **int**|  | [optional] [default to 1]
 **limit** | **int**|  | [optional] [default to 20]

### Return type

[**RestockListResponse**](RestockListResponse.md)

### Authorization

[bearerAuth](../README.md#bearerAuth)

### HTTP request headers

 - **Content-Type**: Not defined
 - **Accept**: application/json

[[Back to top]](#) [[Back to API list]](../README.md#documentation-for-api-endpoints) [[Back to Model list]](../README.md#documentation-for-models) [[Back to README]](../README.md)

