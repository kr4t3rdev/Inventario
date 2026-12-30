## ADDED Requirements

### Requirement: Historial comparable
El sistema SHALL aplicar los filtros y permisos de la empresa en todas las vistas,
agrupar por hora local de la operación, excluir anulaciones y descontar devoluciones.

#### Scenario: Comparación entre monedas
- **WHEN** se consolidan ventas de distintas monedas
- **THEN** se usan tasas históricas de cada operación y se informa toda cobertura incompleta.

#### Scenario: Acceso desde el resumen
- **WHEN** se abre el informe desde el dashboard
- **THEN** se conservan período, filtros y métrica sin exponer costos sin autorización.

### Requirement: Actividad y recurrencia
El informe SHALL distinguir volumen total, promedio por jornada abierta y regularidad.

#### Scenario: Apertura sin ventas
- **WHEN** de cuatro lunes dos registran ventas, uno abrió sin ventas y otro cerró
- **THEN** se indican dos lunes efectivos de tres abiertos y el promedio incluye el cero.

#### Scenario: Fechas desiguales
- **WHEN** se compara el día 31 con el 15
- **THEN** solo se cuentan fechas existentes y abiertas, mostrando la muestra por día.
- **AND** si falta el calendario se indica apertura desconocida en lugar de inferir cierre.

### Requirement: Rentabilidad histórica
El informe SHALL separar facturación de beneficio bruto y margen mensual y trimestral.

#### Scenario: Costos incompletos
- **WHEN** faltan costos históricos para calcular ventas netas menos costo de lo vendido
- **THEN** se informa la cobertura y se excluye el período del ranking de beneficio.

#### Scenario: Período en curso
- **WHEN** se compara un trimestre incompleto
- **THEN** se identifica como parcial y se compara con un intervalo equivalente.

### Requirement: Recomendaciones explicables
Cada sugerencia SHALL enlazar su evidencia filtrada, indicar recurrencia y confianza,
y distinguir el impacto estimado de un resultado confirmado.

#### Scenario: Pico recurrente antes del cierre
- **WHEN** la demanda supera el umbral de recurrencia configurado en la última hora abierta
- **THEN** se propone probar una extensión y medir beneficio incremental frente al costo del turno.

#### Scenario: Pico aislado
- **WHEN** una venta excepcional explica el pico o la muestra resulta insuficiente
- **THEN** se señala la limitación y se evita recomendar cambios permanentes.
