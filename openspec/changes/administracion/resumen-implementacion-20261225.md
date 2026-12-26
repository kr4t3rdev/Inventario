# Administración global — primera tanda UI

## Alcance

Base de publicación: `2866197611089e19b9f9552737bfe7fdebdcacc5` (main tras R31/R32 inicial). Los cambios se desarrollaron originalmente sobre `994c11d7` y se revalidan sobre la base actual. La tanda mejora exclusivamente presentación, estados de consulta y formularios existentes; no cambia esquema, permisos, backend, políticas contables, programación ni recuperación.

| Corte | Comportamiento | Evidencia focal antes de reconstruir |
|---|---|---|
| Lecturas de portada | Estados independientes, error y última recepción por fuente | SAFE-02, RED 3/3, GREEN 7/7 incluyendo Salud |
| Conteos y procedencia de portada | Sin dinero no valorado, registros no documentos, series de altas acotadas, rótulos de licencias | SAFE-04/09b/11 y P1-B1 |
| Salud | Fallo/vacío/lectura anterior, fuente y hora, límites de medición, conteos registrados | SAFE-01/06b/09 |
| Finanzas Globales | Registros disponibles, sin montos/resultado no acreditados, sin período/documento únicos inventados | SAFE-03/P1-B0 |
| Suscripciones | Precio teórico USD, histórico estimado, proxies y denominador ausente | P1-A0/A1/A2 |
| Planes | Habilitación, horario configurado, fechas registradas, zona de ejecución desconocida | SAFE-08 |
| Historial | Filas visibles, total, carga, alcance de evidencia | SAFE-06a/10 |
| Consultas de copias y planes | Carga, errores, vacío confirmado, fuentes independientes | SAFE-05 |
| Opciones y formulario | Estado de opciones, cierre solo al éxito, conservación de campos y evidencia no informada | SAFE-07a/07b/10 |

## Validación

En el worktree original, RED reproducidos antes de cambios, 46/46 pruebas focales finales en ocho suites y 17/17 regresión de componentes; TypeScript de aplicación completo y ESLint de los 17 archivos modificados aprobados. La reconstrucción encadenada prioriza cortes menores de 200 líneas, código y pruebas en el mismo corte. La validación sobre la nueva base, CI y E2E deben consultarse en los resultados de los PR; no se consideran aprobadas hasta verificar sus corridas.

Todas las pruebas de esta tanda usan datos y callbacks sintéticos. No se ejecuta una copia, restauración, cron ni mutación sobre datos reales.

## Decisiones de integración

- Los cambios son UI de Administración, con contratos de action existentes. No requieren migración ni cambios de configuración o datos. No desplegar ni fusionar desde esta tanda sin revisión.
- Integrar siguiendo dependencias del tren o una candidata acumulativa que preserve el árbol exacto; no aplicar parcialmente cortes que comparten pantalla/fixture sin revisar su base.
- La recuperación demostrada exige evidencias independientes de integridad y restauración; estado completado no basta. No usar fecha de recepción o creación de registro como orden autoritativo de hechos.
- Finanzas globales: agregados actuales son filas, no necesariamente documentos únicos, sin ventana ni moneda/unidad comparable. No inferir ventas confirmadas, cobros o resultado.
- Suscripciones: precio de lista no acredita pago; histórico reconstruido no equivale a renovaciones verificadas. MRR/ARR y proxies son estimaciones. Separar precio contratado, período, hechos de cobro, deduplicación y denominadores antes de ampliar.
- Salud: estadísticas internas de uso reciben una fecha en navegador; no acreditan disponibilidad externa, ni una serie completa (límite de consulta de altas).
- La fase operativa del plan maestro, integración Linux, verificación de recuperación, TypeScript global de pruebas y conciliación financiera quedan pendientes según evidencia disponible.
