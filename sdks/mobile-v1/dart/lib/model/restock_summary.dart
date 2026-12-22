//
// AUTO-GENERATED FILE, DO NOT MODIFY!
//
// @dart=2.18

// ignore_for_file: unused_element, unused_import
// ignore_for_file: always_put_required_named_parameters_first
// ignore_for_file: constant_identifier_names
// ignore_for_file: lines_longer_than_80_chars

part of openapi.api;

class RestockSummary {
  /// Returns a new [RestockSummary] instance.
  RestockSummary({
    required this.compraId,
    required this.productoId,
    required this.cantidad,
    required this.precioUnitario,
    required this.total,
    required this.estado,
    required this.fechaCompra,
    required this.puedeAnular,
  });

  String compraId;

  String productoId;

  int cantidad;

  /// Costo unitario a escala 4
  num precioUnitario;

  /// Valor total exacto a escala 4
  num total;

  String estado;

  DateTime fechaCompra;

  bool puedeAnular;

  @override
  bool operator ==(Object other) => identical(this, other) || other is RestockSummary &&
    other.compraId == compraId &&
    other.productoId == productoId &&
    other.cantidad == cantidad &&
    other.precioUnitario == precioUnitario &&
    other.total == total &&
    other.estado == estado &&
    other.fechaCompra == fechaCompra &&
    other.puedeAnular == puedeAnular;

  @override
  int get hashCode =>
    // ignore: unnecessary_parenthesis
    (compraId.hashCode) +
    (productoId.hashCode) +
    (cantidad.hashCode) +
    (precioUnitario.hashCode) +
    (total.hashCode) +
    (estado.hashCode) +
    (fechaCompra.hashCode) +
    (puedeAnular.hashCode);

  @override
  String toString() => 'RestockSummary[compraId=$compraId, productoId=$productoId, cantidad=$cantidad, precioUnitario=$precioUnitario, total=$total, estado=$estado, fechaCompra=$fechaCompra, puedeAnular=$puedeAnular]';

  Map<String, dynamic> toJson() {
    final json = <String, dynamic>{};
      json[r'compraId'] = this.compraId;
      json[r'productoId'] = this.productoId;
      json[r'cantidad'] = this.cantidad;
      json[r'precioUnitario'] = this.precioUnitario;
      json[r'total'] = this.total;
      json[r'estado'] = this.estado;
      json[r'fechaCompra'] = this.fechaCompra.toUtc().toIso8601String();
      json[r'puedeAnular'] = this.puedeAnular;
    return json;
  }

  /// Returns a new [RestockSummary] instance and imports its values from
  /// [value] if it's a [Map], null otherwise.
  // ignore: prefer_constructors_over_static_methods
  static RestockSummary? fromJson(dynamic value) {
    if (value is Map) {
      final json = value.cast<String, dynamic>();

      // Ensure that the map contains the required keys.
      // Note 1: the values aren't checked for validity beyond being non-null.
      // Note 2: this code is stripped in release mode!
      assert(() {
        requiredKeys.forEach((key) {
          assert(json.containsKey(key), 'Required key "RestockSummary[$key]" is missing from JSON.');
          assert(json[key] != null, 'Required key "RestockSummary[$key]" has a null value in JSON.');
        });
        return true;
      }());

      return RestockSummary(
        compraId: mapValueOfType<String>(json, r'compraId')!,
        productoId: mapValueOfType<String>(json, r'productoId')!,
        cantidad: mapValueOfType<int>(json, r'cantidad')!,
        precioUnitario: num.parse('${json[r'precioUnitario']}'),
        total: num.parse('${json[r'total']}'),
        estado: mapValueOfType<String>(json, r'estado')!,
        fechaCompra: mapDateTime(json, r'fechaCompra', r'')!,
        puedeAnular: mapValueOfType<bool>(json, r'puedeAnular')!,
      );
    }
    return null;
  }

  static List<RestockSummary> listFromJson(dynamic json, {bool growable = false,}) {
    final result = <RestockSummary>[];
    if (json is List && json.isNotEmpty) {
      for (final row in json) {
        final value = RestockSummary.fromJson(row);
        if (value != null) {
          result.add(value);
        }
      }
    }
    return result.toList(growable: growable);
  }

  static Map<String, RestockSummary> mapFromJson(dynamic json) {
    final map = <String, RestockSummary>{};
    if (json is Map && json.isNotEmpty) {
      json = json.cast<String, dynamic>(); // ignore: parameter_assignments
      for (final entry in json.entries) {
        final value = RestockSummary.fromJson(entry.value);
        if (value != null) {
          map[entry.key] = value;
        }
      }
    }
    return map;
  }

  // maps a json object with a list of RestockSummary-objects as value to a dart map
  static Map<String, List<RestockSummary>> mapListFromJson(dynamic json, {bool growable = false,}) {
    final map = <String, List<RestockSummary>>{};
    if (json is Map && json.isNotEmpty) {
      // ignore: parameter_assignments
      json = json.cast<String, dynamic>();
      for (final entry in json.entries) {
        map[entry.key] = RestockSummary.listFromJson(entry.value, growable: growable,);
      }
    }
    return map;
  }

  /// The list of required keys that must be present in a JSON.
  static const requiredKeys = <String>{
    'compraId',
    'productoId',
    'cantidad',
    'precioUnitario',
    'total',
    'estado',
    'fechaCompra',
    'puedeAnular',
  };
}

