# P0-01.3b — vales de salida: conciliación y paridad de mutaciones

Base exacta: `6ab984bd5786e23af02f1c75b8dee74503934742` (main tras #639).
#610, #611 y #612 son ancestros de main; no reaplicar. PostgreSQL 17 aislado:
239 migraciones del repositorio aplicadas desde cero. Sin cambios de esquema.

## RED reproducido con PostgreSQL
1. POST con dos líneas del mismo SKU (2 y 1): saldo 10 → 7, Kardex vacío.
2. Server Action create: Prisma exige updatedAt; el flujo anterior además no deduce saldo.
3. Server Action anular: elimina el vale, saldo queda en 7 en lugar de 10.
4. Primer GREEN agregado reveló otro RED: la salida se atribuía a General, no a las hojas realmente debitadas.

## Corrección
- Workflow compartido por POST/DELETE y las funciones de Server Actions, con permiso
  de gestión y tenant activo antes de mutar. UUID evita colisión por reloj.
- Salida, detalle, documento y Kardex ocurren en la misma transacción. Cada
  delta de hoja se registra con una secuencia por línea y hoja efectivamente aplicada.
- Anulación exige una salida histórica comprobable por línea, conserva el documento,
  reclama el estado de forma atómica y compensa cada hoja al costo histórico, no actual.
- No inventar entradas para vales históricos sin Kardex verificable: rechazar
  sin efectos y enviarlos a revisión de conciliación. No se reconstruyen históricos.
- La prueba de reverso no certifica FIFO, contabilidad ni todos los escritores de
  inventario. Pendiente caracterizar permisos/estado de edición y consultas legacy,
  además de las restantes rutas de P0-01.3b.

## Publicación
Cambios todavía locales. La extracción del flujo mueve bastante código;
preparar primero un corte de extracción sin cambios de comportamiento y después
cortes TDD revisables inferiores a 400 líneas, sin publicar un estado que simule
procedencia General, omita la compensación o debilite el aislamiento.

## GREEN final (22 de diciembre)
- PostgreSQL real: 24/24 pruebas de producción y ofertas, incluidas 5 nuevas
  de vales (líneas repetidas, dos anulaciones concurrentes, costo histórico,
  hojas exactas, rollback, paridad y rechazo histórico). Diagnóstico SQL: 3/3.
- Unitarias: 68/68 (API producción, permisos, Server Actions, stock agregado y detalle).
- TypeScript focalizado de código y pruebas modificados: exit 0; ESLint focalizado
  exit 0; git diff --check limpio. No implica build o suites globales aprobados.
- Cluster desechable detenido al finalizar; datos únicamente sintéticos,
  sin conexión a producción. Dependencias físicas en Volume Server con
  lockfile idéntico al de main, sin compartir .pnpm con otros worktrees.

## 1.3b.2a — Consulta y edición (base 4fbb5bc2)
- RED PostgreSQL 17 descartable: 5 fallos de comportamiento (lectura sin permiso, edición COMPLETADA, concepto vacío, filtro parcial, línea de otro tenant); 5 regresiones previas verdes.
- Un único servicio para HTTP y Server Actions: permiso y tenant activo en cada entrada, consultas por tenant con proyección limitada y comprobación de relaciones; edición Zod y CAS del estado pendiente en transacción, incluyendo `updatedAt`. No modifica saldos ni Kardex.
- GREEN: 11/11 PostgreSQL (incluida paridad HTTP/acción), 49/49 unitarias; lint y TypeScript focalizado. Una corrida intermedia agotó el timeout de 5 s en el POST previo (P2028); repetición secuencial 11/11 sin cambiar timeouts.
- Sin migración ni contratos OpenAPI nuevos; rollback por revert. Sin escrituras en producción; instancia PostgreSQL de prueba detenida. La copia representativa anonimizada y conciliación de históricos siguen pendientes.

## 1.3b.2b.i — Diagnóstico histórico (base f8bdf09ab / #642)
- RED: dos aserciones de reporte faltante, `totalVales` y `movimientosValeSinDocumento`, sobre PostgreSQL 17 descartable; fixtures válidos y regresiones anteriores verdes.
- GREEN: 5/5 pruebas de `node --test scripts/ops/__tests__/inventory-reconciliation.test.mjs`, ya ejecutado por CI de integración. Ocho vales sintéticos: dos sin alertas, seis con señales (sin salida, parcial, reversión de costo distinto, relación ajena, sin líneas, reverso inesperado) y un movimiento sin documento. Tenant ajeno/ausente no se expone.
- El reporte existente `scripts/ops/inventory-reconciliation.sql` conserva REPEATABLE READ READ ONLY, timeout de 20 s, tenant explícito y máximo 500 vales, con totales completos. Compara secuencia por línea, cantidad, hoja, costo y reverso exacto; saldo neto cero no prueba la historia. El indicador de huérfanos solo cubre secuencias VALE-/REV-VALE- explícitas.
- Sin migraciones, consumidores de runtime ni reparaciones. No certificar históricos, no aplicar arreglos de stock por el informe. Falta el ensayo con copia anonimizada; producción tenía 0 vales al corte previo. Instancia descartable detenida.
