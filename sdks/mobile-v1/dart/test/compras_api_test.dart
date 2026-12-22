//
// AUTO-GENERATED FILE, DO NOT MODIFY!
//
// @dart=2.18

// ignore_for_file: unused_element, unused_import
// ignore_for_file: always_put_required_named_parameters_first
// ignore_for_file: constant_identifier_names
// ignore_for_file: lines_longer_than_80_chars

import 'package:tcp_mobile_v1_sdk/api.dart';
import 'package:test/test.dart';


/// tests for ComprasApi
void main() {
  // final instance = ComprasApi();

  group('tests for ComprasApi', () {
    // Compensar reposición pendiente
    //
    // Anulación RESTOCK idempotente por documento. Revierte stock, lote, Kardex, gasto y CxP solo si toda la evidencia es válida y la empresa autoriza la gestión.
    //
    //Future<RestockCancelResponse> mobileCancelRestock(String id, RestockCancelRequest restockCancelRequest) async
    test('test mobileCancelRestock', () async {
      // TODO
    });

    // Detalle de compra
    //
    // Devuelve el detalle de una compra.
    //
    //Future<GetComprasDetailResponse> mobileGetComprasById(String id) async
    test('test mobileGetComprasById', () async {
      // TODO
    });

    // Listar compras
    //
    // Devuelve el listado de compras del tenant.
    //
    //Future<GetComprasListResponse> mobileListCompras() async
    test('test mobileListCompras', () async {
      // TODO
    });

    // Listar reposiciones
    //
    // Reposiciones del tenant activo, exige compras.compras.gestionar. PuedeAnular indica estado preliminar; el motor valida elegibilidad definitiva.
    //
    //Future<RestockListResponse> mobileListRestocks({ String productoId, int page, int limit }) async
    test('test mobileListRestocks', () async {
      // TODO
    });

  });
}
