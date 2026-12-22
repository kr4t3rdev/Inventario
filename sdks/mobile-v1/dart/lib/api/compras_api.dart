//
// AUTO-GENERATED FILE, DO NOT MODIFY!
//
// @dart=2.18

// ignore_for_file: unused_element, unused_import
// ignore_for_file: always_put_required_named_parameters_first
// ignore_for_file: constant_identifier_names
// ignore_for_file: lines_longer_than_80_chars

part of openapi.api;


class ComprasApi {
  ComprasApi([ApiClient? apiClient]) : apiClient = apiClient ?? defaultApiClient;

  final ApiClient apiClient;

  /// Compensar reposición pendiente
  ///
  /// Anulación RESTOCK idempotente por documento. Revierte stock, lote, Kardex, gasto y CxP solo si toda la evidencia es válida y la empresa autoriza la gestión.
  ///
  /// Note: This method returns the HTTP [Response].
  ///
  /// Parameters:
  ///
  /// * [String] id (required):
  ///
  /// * [RestockCancelRequest] restockCancelRequest (required):
  Future<Response> mobileCancelRestockWithHttpInfo(String id, RestockCancelRequest restockCancelRequest,) async {
    // ignore: prefer_const_declarations
    final path = r'/compras/restock/{id}/cancel'
      .replaceAll('{id}', id);

    // ignore: prefer_final_locals
    Object? postBody = restockCancelRequest;

    final queryParams = <QueryParam>[];
    final headerParams = <String, String>{};
    final formParams = <String, String>{};

    const contentTypes = <String>['application/json'];


    return apiClient.invokeAPI(
      path,
      'POST',
      queryParams,
      postBody,
      headerParams,
      formParams,
      contentTypes.isEmpty ? null : contentTypes.first,
    );
  }

  /// Compensar reposición pendiente
  ///
  /// Anulación RESTOCK idempotente por documento. Revierte stock, lote, Kardex, gasto y CxP solo si toda la evidencia es válida y la empresa autoriza la gestión.
  ///
  /// Parameters:
  ///
  /// * [String] id (required):
  ///
  /// * [RestockCancelRequest] restockCancelRequest (required):
  Future<RestockCancelResponse?> mobileCancelRestock(String id, RestockCancelRequest restockCancelRequest,) async {
    final response = await mobileCancelRestockWithHttpInfo(id, restockCancelRequest,);
    if (response.statusCode >= HttpStatus.badRequest) {
      throw ApiException(response.statusCode, await _decodeBodyBytes(response));
    }
    // When a remote server returns no body with a status of 204, we shall not decode it.
    // At the time of writing this, `dart:convert` will throw an "Unexpected end of input"
    // FormatException when trying to decode an empty string.
    if (response.body.isNotEmpty && response.statusCode != HttpStatus.noContent) {
      return await apiClient.deserializeAsync(await _decodeBodyBytes(response), 'RestockCancelResponse',) as RestockCancelResponse;
    
    }
    return null;
  }

  /// Detalle de compra
  ///
  /// Devuelve el detalle de una compra.
  ///
  /// Note: This method returns the HTTP [Response].
  ///
  /// Parameters:
  ///
  /// * [String] id (required):
  Future<Response> mobileGetComprasByIdWithHttpInfo(String id,) async {
    // ignore: prefer_const_declarations
    final path = r'/compras/{id}'
      .replaceAll('{id}', id);

    // ignore: prefer_final_locals
    Object? postBody;

    final queryParams = <QueryParam>[];
    final headerParams = <String, String>{};
    final formParams = <String, String>{};

    const contentTypes = <String>[];


    return apiClient.invokeAPI(
      path,
      'GET',
      queryParams,
      postBody,
      headerParams,
      formParams,
      contentTypes.isEmpty ? null : contentTypes.first,
    );
  }

  /// Detalle de compra
  ///
  /// Devuelve el detalle de una compra.
  ///
  /// Parameters:
  ///
  /// * [String] id (required):
  Future<GetComprasDetailResponse?> mobileGetComprasById(String id,) async {
    final response = await mobileGetComprasByIdWithHttpInfo(id,);
    if (response.statusCode >= HttpStatus.badRequest) {
      throw ApiException(response.statusCode, await _decodeBodyBytes(response));
    }
    // When a remote server returns no body with a status of 204, we shall not decode it.
    // At the time of writing this, `dart:convert` will throw an "Unexpected end of input"
    // FormatException when trying to decode an empty string.
    if (response.body.isNotEmpty && response.statusCode != HttpStatus.noContent) {
      return await apiClient.deserializeAsync(await _decodeBodyBytes(response), 'GetComprasDetailResponse',) as GetComprasDetailResponse;
    
    }
    return null;
  }

  /// Listar compras
  ///
  /// Devuelve el listado de compras del tenant.
  ///
  /// Note: This method returns the HTTP [Response].
  Future<Response> mobileListComprasWithHttpInfo() async {
    // ignore: prefer_const_declarations
    final path = r'/compras';

    // ignore: prefer_final_locals
    Object? postBody;

    final queryParams = <QueryParam>[];
    final headerParams = <String, String>{};
    final formParams = <String, String>{};

    const contentTypes = <String>[];


    return apiClient.invokeAPI(
      path,
      'GET',
      queryParams,
      postBody,
      headerParams,
      formParams,
      contentTypes.isEmpty ? null : contentTypes.first,
    );
  }

  /// Listar compras
  ///
  /// Devuelve el listado de compras del tenant.
  Future<GetComprasListResponse?> mobileListCompras() async {
    final response = await mobileListComprasWithHttpInfo();
    if (response.statusCode >= HttpStatus.badRequest) {
      throw ApiException(response.statusCode, await _decodeBodyBytes(response));
    }
    // When a remote server returns no body with a status of 204, we shall not decode it.
    // At the time of writing this, `dart:convert` will throw an "Unexpected end of input"
    // FormatException when trying to decode an empty string.
    if (response.body.isNotEmpty && response.statusCode != HttpStatus.noContent) {
      return await apiClient.deserializeAsync(await _decodeBodyBytes(response), 'GetComprasListResponse',) as GetComprasListResponse;
    
    }
    return null;
  }

  /// Listar reposiciones
  ///
  /// Reposiciones del tenant activo, exige compras.compras.gestionar. PuedeAnular indica estado preliminar; el motor valida elegibilidad definitiva.
  ///
  /// Note: This method returns the HTTP [Response].
  ///
  /// Parameters:
  ///
  /// * [String] productoId:
  ///
  /// * [int] page:
  ///
  /// * [int] limit:
  Future<Response> mobileListRestocksWithHttpInfo({ String? productoId, int? page, int? limit, }) async {
    // ignore: prefer_const_declarations
    final path = r'/compras/restock';

    // ignore: prefer_final_locals
    Object? postBody;

    final queryParams = <QueryParam>[];
    final headerParams = <String, String>{};
    final formParams = <String, String>{};

    if (productoId != null) {
      queryParams.addAll(_queryParams('', 'productoId', productoId));
    }
    if (page != null) {
      queryParams.addAll(_queryParams('', 'page', page));
    }
    if (limit != null) {
      queryParams.addAll(_queryParams('', 'limit', limit));
    }

    const contentTypes = <String>[];


    return apiClient.invokeAPI(
      path,
      'GET',
      queryParams,
      postBody,
      headerParams,
      formParams,
      contentTypes.isEmpty ? null : contentTypes.first,
    );
  }

  /// Listar reposiciones
  ///
  /// Reposiciones del tenant activo, exige compras.compras.gestionar. PuedeAnular indica estado preliminar; el motor valida elegibilidad definitiva.
  ///
  /// Parameters:
  ///
  /// * [String] productoId:
  ///
  /// * [int] page:
  ///
  /// * [int] limit:
  Future<RestockListResponse?> mobileListRestocks({ String? productoId, int? page, int? limit, }) async {
    final response = await mobileListRestocksWithHttpInfo( productoId: productoId, page: page, limit: limit, );
    if (response.statusCode >= HttpStatus.badRequest) {
      throw ApiException(response.statusCode, await _decodeBodyBytes(response));
    }
    // When a remote server returns no body with a status of 204, we shall not decode it.
    // At the time of writing this, `dart:convert` will throw an "Unexpected end of input"
    // FormatException when trying to decode an empty string.
    if (response.body.isNotEmpty && response.statusCode != HttpStatus.noContent) {
      return await apiClient.deserializeAsync(await _decodeBodyBytes(response), 'RestockListResponse',) as RestockListResponse;
    
    }
    return null;
  }
}
