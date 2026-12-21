## ADDED Requirements

### Requirement: Stable SKU identity
El sistema SHALL conservar la identidad vendible y el historial al cambiar precios o costos.

#### Scenario: Reposición con costo o precio diferente
- **WHEN** se recibe el mismo producto con un costo o precio distinto
- **THEN** se conserva su ID y SKU, se registra una adquisición valorable y no se duplican producto, ingreso ni costo.

#### Scenario: Variante comercial diferente
- **WHEN** se da de alta una variante distinta
- **THEN** recibe identidad y SKU propios dentro de la empresa sin alterar referencias históricas.

### Requirement: Canonical inventory
El sistema SHALL mantener un saldo físico y disponible conciliable con el Kardex por empresa, producto y ubicación.

#### Scenario: Transferencia
- **WHEN** se trasladan cinco unidades
- **THEN** se debitan y acreditan cinco atómicamente, con movimientos opuestos y sin cambiar el total.

#### Scenario: Reserva y reversión
- **WHEN** se reservan dos de cinco unidades y luego se libera la reserva
- **THEN** el físico permanece en cinco y el disponible pasa de cinco a tres y vuelve a cinco.

#### Scenario: Conciliación por corte
- **WHEN** se concilian compras, ventas, ajustes, mermas, devoluciones y reversos
- **THEN** apertura más movimientos firmados coincide con el físico, sin sumar dos veces las hojas; los reversos conservan el original.

### Requirement: Persist complete sales
El sistema SHALL persistir cabecera, líneas y efectos de venta efectiva de forma atómica con precios y costos históricos verificables.

#### Scenario: Venta con varios SKU
- **WHEN** se venden dos SKU y se consulta la venta en otra transacción
- **THEN** se recuperan ambas líneas, se descuenta cada cantidad una vez y factura y reporte coinciden con las líneas más ajustes.

#### Scenario: Fallo durante la venta
- **WHEN** falla la segunda línea
- **THEN** no persisten cabecera, líneas, movimientos, asignaciones FIFO ni efectos financieros parciales.

#### Scenario: Historial incompleto
- **WHEN** falta evidencia para reconstruir una línea o costo
- **THEN** se informa la excepción sin inventar datos ni utilizar precios actuales.

### Requirement: Concurrent inventory safety
El sistema SHALL impedir saldos negativos, actualizaciones perdidas y duplicación de efectos en solicitudes concurrentes o repetidas.

#### Scenario: Última unidad
- **WHEN** dos transacciones intentan vender simultáneamente la última unidad
- **THEN** exactamente una venta tiene éxito y el disponible final es cero.

#### Scenario: Reposiciones simultáneas
- **WHEN** se reciben 20 y 30 unidades independientes sobre un físico de 100 sin otras operaciones
- **THEN** el físico final es 150 y las dos entradas quedan conciliadas con Kardex y proyecciones equivalentes.

#### Scenario: Reintento autorizado
- **WHEN** se repite una operación con la misma clave y contenido dentro de la misma empresa
- **THEN** se devuelve el resultado anterior sin repetir efectos físicos ni financieros.

#### Scenario: Clave reutilizada con contenido distinto
- **WHEN** se cambia la cantidad de una solicitud ya procesada conservando su clave
- **THEN** se rechaza el conflicto sin modificar los saldos.

#### Scenario: Aislamiento y permisos
- **WHEN** se intenta consultar o repetir una operación ajena o sin permiso vigente
- **THEN** no se expone el resultado protegido ni se modifica inventario.
