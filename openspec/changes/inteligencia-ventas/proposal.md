# Inteligencia de ventas

Propuesta · 2026-12-22 · Pendiente de implementación

## Why

El reporte de horario efectivo permite explorar picos y patrones semanales. Para decidir
turnos, compras y promociones también interesa saber si el patrón se repite, cuánto
beneficio genera y qué evidencia respalda cada recomendación.

## What Changes

Evolucionar `/busy/reportes/horario-ventas` en Reportes → Inteligencia de ventas.
Conservar el acceso actual y añadir al dashboard un resumen enlazado con los mismos filtros.

| Vista | Visualización y decisión |
|---|---|
| Resumen | Facturación, beneficio bruto, margen, operaciones y ticket promedio frente al período comparable. |
| Horarios | Mapa día × hora, picos por importe, operaciones y beneficio, horas bajas y franjas que reúnen el 80 % de ventas. |
| Días y semanas | Barras por día abierto, regularidad semanal y calendario 1–31 con quincenas, semanas y cierre de mes. |
| Estacionalidad | Barras de ventas, línea de beneficio y referencia interanual; clasificación mensual y trimestral por beneficio y margen. |
| Recomendaciones | Evidencia, frecuencia, confianza, impacto estimado y acciones: ver análisis, descartar o marcar como aplicada. |

Filtros comunes: 7, 30, 90, 180 o 365 días o intervalo libre; punto de venta, almacén,
producto, categoría, vendedor y moneda. Comparar con período anterior o año anterior.
Permitir alternar entre los cinco indicadores del resumen y unidades.

## Impact

Reutilizar `src/features/reportes-financieros/components/horario-ventas`.
Agregar en servidor con aislamiento por empresa y permisos de consulta de costos.
Validar primero la disponibilidad de horarios de apertura, costos y tasas históricas.
No presentar proyecciones ni ejemplos como resultados observados.

## Entrega por fases

1. Horarios, días abiertos y calendario mensual.
2. Comparativas, estacionalidad, rentabilidad y resumen ejecutivo.
3. Reglas explicables sin IA externa y seguimiento de recomendaciones.
4. Cruzar inventario, compras y personal: productos por franja, reposición, beneficio por
   hora abierta, comparativas entre locales y evaluación de promociones.
5. Evaluar pronósticos de demanda, cierre mensual y ventas no realizadas por falta de
   existencias. Exigir validación retrospectiva y comunicar incertidumbre.
