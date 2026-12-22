# P0-01.3b.4a — Mermas: espejo físico y Kardex

Base: #651 (d5432a104), Prisma 7.10.1. BD PostgreSQL 17 desechable, 239 migraciones. Sin datos de producción.

| Ruta | Escritura | Observación |
|---|---|---|
| Alta web y POST móvil | StockUbicacion, merma, Kardex, ajuste espejo, asiento formal | Núcleo compartido, débito atómico; espejo leía disponible previo fuera de tx. |
| Edición web | Compensación previa, débito nuevo, ajuste y asiento formal | Segunda edición reutilizaba SALIDA-1; espejo tomaba saldo posterior como teórico y restaba dos veces. |
| Anulación web/móvil | Compensación, espejo, asiento inverso, reposición | CAS de edición/anulación y hoja exacta todavía requieren caracterización. |

RED: alta 20 físicas / 5 reservadas / 2 mermadas producía espejo 15→13 en vez de 20→18. Dos ediciones 2→3→4 dejaban Kardex neto 0 en lugar de -4.
GREEN: saldo físico posterior leído dentro de la misma transacción; teórico = posterior + merma; secuencia numérica libre, costo de última versión registrada si se conserva costo. Alta, edición y anulación conservan reserva.
Pruebas: 9/9 PostgreSQL formal (incluye fallos de asiento, FX e idempotencia de anulación), 42/42 unitarias de mermas y móvil. Setup USD explícito para independizar prueba FX del orden de suites: no era un fallo de la corrección.
Sin nuevas migraciones; no se certifican ni reparan espejos históricos. Sigue CAS/permiso y reversión por hoja. Criterio de rollback: revertir código, no reescribir Kardex histórico.

## Corte 1.3b.4b.i — Concurrencia y trazabilidad por hoja
- Sobre #652 (10d6bb600), RED real con barrera de fila en PostgreSQL: edición 2→3 seguida por edición 2→4 o anulación web/móvil aceptaba dos decisiones de una misma versión legacy sin espejo ni Kardex; y alta multíhoja registraba una salida agregada. Una compensación previa con costo distinto también permitía reponer incorrectamente.
- GREEN: reclamo CAS de versión antes de efectos físicos, Kardex, ajuste y asiento. Anulación gana o edición gana, el perdedor no reaplica snapshot; móvil devuelve 409. Alta/edición registra deltas de hoja reales; compensación verifica cantidades, costo y coincidencia por hoja, restaura exactamente y falla cerrada ante inconsistencia.
- Las mermas antiguas no marcadas conservan la reversión agregada sin certificar hoja; no se reasignan históricos. Edición sin almacén previo verificable se bloquea; el costo histórico sin kardex solo se usa si el documento permite cálculo entero verificable.
- 16 PostgreSQL formal y 42 unitarias; sin migraciones. Pendiente permisos, referencias históricas y evaluación del reporte representativo.

## Corte 1.3b.4b.ii — Permisos y referencias históricas
Base #653 (067872b4). RED: 12 accesos sin permiso aceptados (mutaciones web/móvil y lectores/estadísticas), 3 canales de lectura devolvían relaciones ajenas, y 3 mutaciones sobre una merma con almacén ajeno no devolvían NOT_FOUND.
GREEN: permisos existentes registrar (alta/lectura), editar, eliminar en cada entrada; no se amplían roles. Filtro común por tenant del documento, producto y almacén cuando existe; estadísticas con misma población; verificación transaccional de referencias después del CAS. Legacy sin almacén no se presenta como trazabilidad certificada.
35/35 PostgreSQL real con fixtures sintéticos; 78/78 unitarias/contrato de permisos; lint y tipos focalizados; AS-03 vigente. No se exponen datos ajenos, se mantienen rutas y formato, sin migración. Falta el diagnóstico del historial no certificado; no reparar registros.

## Corte 1.3b.4b.iii — Diagnóstico histórico
- El reporte SQL común de solo lectura incorpora la unión de mermas vigentes, sus espejos y movimientos por tenant; no trata toda merma borrada como huérfana. Contrasta originales/compensaciones exactas (producto, ubicación, hoja, cantidad, costo y secuencia), saldo activo y espejo presente/histórico.
- RED por sección ausente; GREEN 7/7 PostgreSQL 17 sintético. Siete orígenes: vigente y anulado con evidencia coherente sin alertas; legacy, sin movimientos/espejo, referencia ajena, reversión de costo distinto y huérfano sin espejo generan alertas. Mantiene aislamiento, snapshot READ ONLY, timeout, límite 500 y totales.
- No certifica evidencia física por saldo neto, ni reconstruye hoja o corrige datos. Una copia representativa anonimizada continúa pendiente.
