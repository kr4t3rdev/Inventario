# ComprasApi

All URIs are relative to */api/mobile/v1*

| Method | HTTP request | Description |
| ------------- | ------------- | ------------- |
| [**mobileCancelRestock**](ComprasApi.md#mobileCancelRestock) | **POST** /compras/restock/{id}/cancel | Compensar reposición pendiente |
| [**mobileGetComprasById**](ComprasApi.md#mobileGetComprasById) | **GET** /compras/{id} | Detalle de compra |
| [**mobileListCompras**](ComprasApi.md#mobileListCompras) | **GET** /compras | Listar compras |
| [**mobileListRestocks**](ComprasApi.md#mobileListRestocks) | **GET** /compras/restock | Listar reposiciones |


<a id="mobileCancelRestock"></a>
# **mobileCancelRestock**
> RestockCancelResponse mobileCancelRestock(id, restockCancelRequest)

Compensar reposición pendiente

Anulación RESTOCK idempotente por documento. Revierte stock, lote, Kardex, gasto y CxP solo si toda la evidencia es válida y la empresa autoriza la gestión.

### Example
```kotlin
// Import classes:
//import com.tcp.mobile.v1.infrastructure.*
//import com.tcp.mobile.v1.models.*

val apiInstance = ComprasApi()
val id : kotlin.String = id_example // kotlin.String | 
val restockCancelRequest : RestockCancelRequest =  // RestockCancelRequest | 
try {
    val result : RestockCancelResponse = apiInstance.mobileCancelRestock(id, restockCancelRequest)
    println(result)
} catch (e: ClientException) {
    println("4xx response calling ComprasApi#mobileCancelRestock")
    e.printStackTrace()
} catch (e: ServerException) {
    println("5xx response calling ComprasApi#mobileCancelRestock")
    e.printStackTrace()
}
```

### Parameters
| **id** | **kotlin.String**|  | |
| Name | Type | Description  | Notes |
| ------------- | ------------- | ------------- | ------------- |
| **restockCancelRequest** | [**RestockCancelRequest**](RestockCancelRequest.md)|  | |

### Return type

[**RestockCancelResponse**](RestockCancelResponse.md)

### Authorization


Configure bearerAuth:
    ApiClient.accessToken = ""

### HTTP request headers

 - **Content-Type**: application/json
 - **Accept**: application/json

<a id="mobileGetComprasById"></a>
# **mobileGetComprasById**
> GetComprasDetailResponse mobileGetComprasById(id)

Detalle de compra

Devuelve el detalle de una compra.

### Example
```kotlin
// Import classes:
//import com.tcp.mobile.v1.infrastructure.*
//import com.tcp.mobile.v1.models.*

val apiInstance = ComprasApi()
val id : kotlin.String = id_example // kotlin.String | 
try {
    val result : GetComprasDetailResponse = apiInstance.mobileGetComprasById(id)
    println(result)
} catch (e: ClientException) {
    println("4xx response calling ComprasApi#mobileGetComprasById")
    e.printStackTrace()
} catch (e: ServerException) {
    println("5xx response calling ComprasApi#mobileGetComprasById")
    e.printStackTrace()
}
```

### Parameters
| Name | Type | Description  | Notes |
| ------------- | ------------- | ------------- | ------------- |
| **id** | **kotlin.String**|  | |

### Return type

[**GetComprasDetailResponse**](GetComprasDetailResponse.md)

### Authorization


Configure bearerAuth:
    ApiClient.accessToken = ""

### HTTP request headers

 - **Content-Type**: Not defined
 - **Accept**: application/json

<a id="mobileListCompras"></a>
# **mobileListCompras**
> GetComprasListResponse mobileListCompras()

Listar compras

Devuelve el listado de compras del tenant.

### Example
```kotlin
// Import classes:
//import com.tcp.mobile.v1.infrastructure.*
//import com.tcp.mobile.v1.models.*

val apiInstance = ComprasApi()
try {
    val result : GetComprasListResponse = apiInstance.mobileListCompras()
    println(result)
} catch (e: ClientException) {
    println("4xx response calling ComprasApi#mobileListCompras")
    e.printStackTrace()
} catch (e: ServerException) {
    println("5xx response calling ComprasApi#mobileListCompras")
    e.printStackTrace()
}
```

### Parameters
This endpoint does not need any parameter.

### Return type

[**GetComprasListResponse**](GetComprasListResponse.md)

### Authorization


Configure bearerAuth:
    ApiClient.accessToken = ""

### HTTP request headers

 - **Content-Type**: Not defined
 - **Accept**: application/json

<a id="mobileListRestocks"></a>
# **mobileListRestocks**
> RestockListResponse mobileListRestocks(productoId, page, limit)

Listar reposiciones

Reposiciones del tenant activo, exige compras.compras.gestionar. PuedeAnular indica estado preliminar; el motor valida elegibilidad definitiva.

### Example
```kotlin
// Import classes:
//import com.tcp.mobile.v1.infrastructure.*
//import com.tcp.mobile.v1.models.*

val apiInstance = ComprasApi()
val productoId : kotlin.String = productoId_example // kotlin.String | 
val page : kotlin.Int = 56 // kotlin.Int | 
val limit : kotlin.Int = 56 // kotlin.Int | 
try {
    val result : RestockListResponse = apiInstance.mobileListRestocks(productoId, page, limit)
    println(result)
} catch (e: ClientException) {
    println("4xx response calling ComprasApi#mobileListRestocks")
    e.printStackTrace()
} catch (e: ServerException) {
    println("5xx response calling ComprasApi#mobileListRestocks")
    e.printStackTrace()
}
```

### Parameters
| **productoId** | **kotlin.String**|  | [optional] |
| **page** | **kotlin.Int**|  | [optional] [default to 1] |
| Name | Type | Description  | Notes |
| ------------- | ------------- | ------------- | ------------- |
| **limit** | **kotlin.Int**|  | [optional] [default to 20] |

### Return type

[**RestockListResponse**](RestockListResponse.md)

### Authorization


Configure bearerAuth:
    ApiClient.accessToken = ""

### HTTP request headers

 - **Content-Type**: Not defined
 - **Accept**: application/json

