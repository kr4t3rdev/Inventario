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


/// tests for AccountingCapitalApi
void main() {
  // final instance = AccountingCapitalApi();

  group('tests for AccountingCapitalApi', () {
    // Consultar inyecciones de capital
    //
    // Lista aportes de capital registrados para el tenant. Permite precisar la consulta mediante tipo.
    //
    //Future<GetAccountingCapitalInjectionsResponse> mobileGetAccountingCapitalInjections({ String tipo }) async
    test('test mobileGetAccountingCapitalInjections', () async {
      // TODO
    });

    // Registrar inyecciones de capital
    //
    // Registra un aporte de capital y lo vincula con la cuenta bancaria indicada cuando corresponde.
    //
    //Future<PostAccountingCapitalInjectionsResponse> mobilePostAccountingCapitalInjections(CapitalInjectionCreateRequest capitalInjectionCreateRequest, { String tipo }) async
    test('test mobilePostAccountingCapitalInjections', () async {
      // TODO
    });

    // Registrar pago de inyecciones de capital
    //
    // Aplica un pago al saldo pendiente y registra sus efectos bancarios y contables. Requiere clave de idempotencia en cuerpo o cabecera y una cuenta en la misma moneda; un reintento no duplica el pago.
    //
    //Future<PostAccountingCapitalInjectionsIdPaymentsResponse> mobilePostAccountingCapitalInjectionsByIdPayments(String id, CapitalPaymentRequest capitalPaymentRequest, { String idempotencyKey }) async
    test('test mobilePostAccountingCapitalInjectionsByIdPayments', () async {
      // TODO
    });

  });
}
