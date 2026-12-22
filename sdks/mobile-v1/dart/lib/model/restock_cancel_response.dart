//
// AUTO-GENERATED FILE, DO NOT MODIFY!
//
// @dart=2.18

// ignore_for_file: unused_element, unused_import
// ignore_for_file: always_put_required_named_parameters_first
// ignore_for_file: constant_identifier_names
// ignore_for_file: lines_longer_than_80_chars

part of openapi.api;

class RestockCancelResponse {
  /// Returns a new [RestockCancelResponse] instance.
  RestockCancelResponse({
    required this.id,
    required this.estado,
  });

  String id;

  RestockCancelResponseEstadoEnum estado;

  @override
  bool operator ==(Object other) => identical(this, other) || other is RestockCancelResponse &&
    other.id == id &&
    other.estado == estado;

  @override
  int get hashCode =>
    // ignore: unnecessary_parenthesis
    (id.hashCode) +
    (estado.hashCode);

  @override
  String toString() => 'RestockCancelResponse[id=$id, estado=$estado]';

  Map<String, dynamic> toJson() {
    final json = <String, dynamic>{};
      json[r'id'] = this.id;
      json[r'estado'] = this.estado;
    return json;
  }

  /// Returns a new [RestockCancelResponse] instance and imports its values from
  /// [value] if it's a [Map], null otherwise.
  // ignore: prefer_constructors_over_static_methods
  static RestockCancelResponse? fromJson(dynamic value) {
    if (value is Map) {
      final json = value.cast<String, dynamic>();

      // Ensure that the map contains the required keys.
      // Note 1: the values aren't checked for validity beyond being non-null.
      // Note 2: this code is stripped in release mode!
      assert(() {
        requiredKeys.forEach((key) {
          assert(json.containsKey(key), 'Required key "RestockCancelResponse[$key]" is missing from JSON.');
          assert(json[key] != null, 'Required key "RestockCancelResponse[$key]" has a null value in JSON.');
        });
        return true;
      }());

      return RestockCancelResponse(
        id: mapValueOfType<String>(json, r'id')!,
        estado: RestockCancelResponseEstadoEnum.fromJson(json[r'estado'])!,
      );
    }
    return null;
  }

  static List<RestockCancelResponse> listFromJson(dynamic json, {bool growable = false,}) {
    final result = <RestockCancelResponse>[];
    if (json is List && json.isNotEmpty) {
      for (final row in json) {
        final value = RestockCancelResponse.fromJson(row);
        if (value != null) {
          result.add(value);
        }
      }
    }
    return result.toList(growable: growable);
  }

  static Map<String, RestockCancelResponse> mapFromJson(dynamic json) {
    final map = <String, RestockCancelResponse>{};
    if (json is Map && json.isNotEmpty) {
      json = json.cast<String, dynamic>(); // ignore: parameter_assignments
      for (final entry in json.entries) {
        final value = RestockCancelResponse.fromJson(entry.value);
        if (value != null) {
          map[entry.key] = value;
        }
      }
    }
    return map;
  }

  // maps a json object with a list of RestockCancelResponse-objects as value to a dart map
  static Map<String, List<RestockCancelResponse>> mapListFromJson(dynamic json, {bool growable = false,}) {
    final map = <String, List<RestockCancelResponse>>{};
    if (json is Map && json.isNotEmpty) {
      // ignore: parameter_assignments
      json = json.cast<String, dynamic>();
      for (final entry in json.entries) {
        map[entry.key] = RestockCancelResponse.listFromJson(entry.value, growable: growable,);
      }
    }
    return map;
  }

  /// The list of required keys that must be present in a JSON.
  static const requiredKeys = <String>{
    'id',
    'estado',
  };
}


class RestockCancelResponseEstadoEnum {
  /// Instantiate a new enum with the provided [value].
  const RestockCancelResponseEstadoEnum._(this.value);

  /// The underlying value of this enum member.
  final String value;

  @override
  String toString() => value;

  String toJson() => value;

  static const ANULADA = RestockCancelResponseEstadoEnum._(r'ANULADA');

  /// List of all possible values in this [enum][RestockCancelResponseEstadoEnum].
  static const values = <RestockCancelResponseEstadoEnum>[
    ANULADA,
  ];

  static RestockCancelResponseEstadoEnum? fromJson(dynamic value) => RestockCancelResponseEstadoEnumTypeTransformer().decode(value);

  static List<RestockCancelResponseEstadoEnum> listFromJson(dynamic json, {bool growable = false,}) {
    final result = <RestockCancelResponseEstadoEnum>[];
    if (json is List && json.isNotEmpty) {
      for (final row in json) {
        final value = RestockCancelResponseEstadoEnum.fromJson(row);
        if (value != null) {
          result.add(value);
        }
      }
    }
    return result.toList(growable: growable);
  }
}

/// Transformation class that can [encode] an instance of [RestockCancelResponseEstadoEnum] to String,
/// and [decode] dynamic data back to [RestockCancelResponseEstadoEnum].
class RestockCancelResponseEstadoEnumTypeTransformer {
  factory RestockCancelResponseEstadoEnumTypeTransformer() => _instance ??= const RestockCancelResponseEstadoEnumTypeTransformer._();

  const RestockCancelResponseEstadoEnumTypeTransformer._();

  String encode(RestockCancelResponseEstadoEnum data) => data.value;

  /// Decodes a [dynamic value][data] to a RestockCancelResponseEstadoEnum.
  ///
  /// If [allowNull] is true and the [dynamic value][data] cannot be decoded successfully,
  /// then null is returned. However, if [allowNull] is false and the [dynamic value][data]
  /// cannot be decoded successfully, then an [UnimplementedError] is thrown.
  ///
  /// The [allowNull] is very handy when an API changes and a new enum value is added or removed,
  /// and users are still using an old app with the old code.
  RestockCancelResponseEstadoEnum? decode(dynamic data, {bool allowNull = true}) {
    if (data != null) {
      switch (data) {
        case r'ANULADA': return RestockCancelResponseEstadoEnum.ANULADA;
        default:
          if (!allowNull) {
            throw ArgumentError('Unknown enum value to decode: $data');
          }
      }
    }
    return null;
  }

  /// Singleton [RestockCancelResponseEstadoEnumTypeTransformer] instance.
  static RestockCancelResponseEstadoEnumTypeTransformer? _instance;
}


