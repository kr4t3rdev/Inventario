# ComprasAPI

All URIs are relative to */api/mobile/v1*

Method | HTTP request | Description
------------- | ------------- | -------------
[**mobileCancelRestock**](ComprasAPI.md#mobilecancelrestock) | **POST** /compras/restock/{id}/cancel | Compensar reposición pendiente
[**mobileGetComprasById**](ComprasAPI.md#mobilegetcomprasbyid) | **GET** /compras/{id} | Detalle de compra
[**mobileListCompras**](ComprasAPI.md#mobilelistcompras) | **GET** /compras | Listar compras
[**mobileListRestocks**](ComprasAPI.md#mobilelistrestocks) | **GET** /compras/restock | Listar reposiciones


# **mobileCancelRestock**
```swift
    open class func mobileCancelRestock(id: String, restockCancelRequest: RestockCancelRequest, completion: @escaping (_ data: RestockCancelResponse?, _ error: Error?) -> Void)
```

Compensar reposición pendiente

Anulación RESTOCK idempotente por documento. Revierte stock, lote, Kardex, gasto y CxP solo si toda la evidencia es válida y la empresa autoriza la gestión.

### Example
```swift
// The following code samples are still beta. For any issue, please report via http://github.com/OpenAPITools/openapi-generator/issues/new
import TCPMobileV1SDK

let id = "id_example" // String | 
let restockCancelRequest = RestockCancelRequest(motivo: "motivo_example") // RestockCancelRequest | 

// Compensar reposición pendiente
ComprasAPI.mobileCancelRestock(id: id, restockCancelRequest: restockCancelRequest) { (response, error) in
    guard error == nil else {
        print(error)
        return
    }

    if (response) {
        dump(response)
    }
}
```

### Parameters

Name | Type | Description  | Notes
------------- | ------------- | ------------- | -------------
 **id** | **String** |  | 
 **restockCancelRequest** | [**RestockCancelRequest**](RestockCancelRequest.md) |  | 

### Return type

[**RestockCancelResponse**](RestockCancelResponse.md)

### Authorization

[bearerAuth](../README.md#bearerAuth)

### HTTP request headers

 - **Content-Type**: application/json
 - **Accept**: application/json

[[Back to top]](#) [[Back to API list]](../README.md#documentation-for-api-endpoints) [[Back to Model list]](../README.md#documentation-for-models) [[Back to README]](../README.md)

# **mobileGetComprasById**
```swift
    open class func mobileGetComprasById(id: String, completion: @escaping (_ data: GetComprasDetailResponse?, _ error: Error?) -> Void)
```

Detalle de compra

Devuelve el detalle de una compra.

### Example
```swift
// The following code samples are still beta. For any issue, please report via http://github.com/OpenAPITools/openapi-generator/issues/new
import TCPMobileV1SDK

let id = "id_example" // String | 

// Detalle de compra
ComprasAPI.mobileGetComprasById(id: id) { (response, error) in
    guard error == nil else {
        print(error)
        return
    }

    if (response) {
        dump(response)
    }
}
```

### Parameters

Name | Type | Description  | Notes
------------- | ------------- | ------------- | -------------
 **id** | **String** |  | 

### Return type

[**GetComprasDetailResponse**](GetComprasDetailResponse.md)

### Authorization

[bearerAuth](../README.md#bearerAuth)

### HTTP request headers

 - **Content-Type**: Not defined
 - **Accept**: application/json

[[Back to top]](#) [[Back to API list]](../README.md#documentation-for-api-endpoints) [[Back to Model list]](../README.md#documentation-for-models) [[Back to README]](../README.md)

# **mobileListCompras**
```swift
    open class func mobileListCompras(completion: @escaping (_ data: GetComprasListResponse?, _ error: Error?) -> Void)
```

Listar compras

Devuelve el listado de compras del tenant.

### Example
```swift
// The following code samples are still beta. For any issue, please report via http://github.com/OpenAPITools/openapi-generator/issues/new
import TCPMobileV1SDK


// Listar compras
ComprasAPI.mobileListCompras() { (response, error) in
    guard error == nil else {
        print(error)
        return
    }

    if (response) {
        dump(response)
    }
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
```swift
    open class func mobileListRestocks(productoId: String? = nil, page: Int? = nil, limit: Int? = nil, completion: @escaping (_ data: RestockListResponse?, _ error: Error?) -> Void)
```

Listar reposiciones

Reposiciones del tenant activo, exige compras.compras.gestionar. PuedeAnular indica estado preliminar; el motor valida elegibilidad definitiva.

### Example
```swift
// The following code samples are still beta. For any issue, please report via http://github.com/OpenAPITools/openapi-generator/issues/new
import TCPMobileV1SDK

let productoId = "productoId_example" // String |  (optional)
let page = 987 // Int |  (optional) (default to 1)
let limit = 987 // Int |  (optional) (default to 20)

// Listar reposiciones
ComprasAPI.mobileListRestocks(productoId: productoId, page: page, limit: limit) { (response, error) in
    guard error == nil else {
        print(error)
        return
    }

    if (response) {
        dump(response)
    }
}
```

### Parameters

Name | Type | Description  | Notes
------------- | ------------- | ------------- | -------------
 **productoId** | **String** |  | [optional] 
 **page** | **Int** |  | [optional] [default to 1]
 **limit** | **Int** |  | [optional] [default to 20]

### Return type

[**RestockListResponse**](RestockListResponse.md)

### Authorization

[bearerAuth](../README.md#bearerAuth)

### HTTP request headers

 - **Content-Type**: Not defined
 - **Accept**: application/json

[[Back to top]](#) [[Back to API list]](../README.md#documentation-for-api-endpoints) [[Back to Model list]](../README.md#documentation-for-models) [[Back to README]](../README.md)

