# Matriz P0-01.3b.3 — Traslados y reservas

Base `d03a86fe7` (#643), Prisma 7.10.1. Esta matriz distingue inspección de código y evidencia PostgreSQL; conserva la semántica existente de mover al recibir y no convierte una transferencia pendiente en reserva automáticamente.

| Entrada | Estado y permisos localizados | Físico/reserva | Kardex y control | Evidencia/pendiente |
|---|---|---|---|---|
| Web `createTransferenciaAction` | PENDIENTE o COMPLETADA; tenant y producto/origen/destino; guard gestión añadido en 3b.i | Almacén lee disponible; PV reconstruye entradas menos salidas/ventas; solo COMPLETADA mueve | Transacción, correlativo único, SALIDA/ENTRADA | **Pendiente:** PV con apertura/reserva; repetición de SKU |
| Web `aprobarTransferenciaAction` | PENDIENTE→APROBADA, permiso aprobar | No reserva ni mueve | CAS del estado | Caracterización pendiente: confirmar si negocio requiere reservar |
| Web `despacharTransferenciaAction` | APROBADA→EN_TRANSITO, gestión | No reserva ni mueve | CAS del estado | Caracterización pendiente |
| Web `completarTransferenciaAction` | APROBADA/EN_TRANSITO/PARCIAL→PARCIAL/COMPLETADA, gestión | Débito de disponible; incremento destino; conserva reserva | CAS datos/version, clave de recepción, SALIDA/ENTRADA por entrega | R02 #06 + prueba real 17 reservadas de 20: recibir 4 rechaza, 3 acepta |
| Web `updateTransferenciaAction` | No EN_TRANSITO/PARCIAL; guard gestión añadido en 3b.i | Reversa y reaplica si COMPLETADA | CAS de datos previos, compensación y nueva versión | R02 #04; relaciones nuevas verificadas en 3b.i; pendientes referencias históricas y hojas/costos al cambiar SKU |
| Web `deleteTransferenciaAction` | Soft-delete idempotente; guard gestión añadido en 3b.i | Revierte cantidad movida (total/recibida); disponible estricto | CAS completo + compensación histórica | R02 #05; falta certificar reversión por hoja |
| Móvil legado `DELETE /api/mobile/transfers/[id]` | Soft-delete idempotente, tenant; sin guard gestión explícito | Idéntico delta a web; reserva bloquea reversión | **Corregido:** CAS de producto/cantidad/ubicaciones y 409 para conflictos de stock | R03b.3a RED/GREEN real; permiso corregido en 3b.i; pendiente compensación exacta por hoja |
| Móvil v1 `GET /api/mobile/v1/transferencias{,/id}`; legado GET | Lectura por tenant; sin escritura | Documento, no disponibilidad | Sin Kardex | Comparar proyecciones de recepción parcial y autorización |
| `upsertStockUbicacion` | Helper usado por web/móvil | StockUbicacion agregado, StockUbicacionDetalle hoja; debita disponible atómicamente, mantiene reserva sin delta explícito | Transacción del llamador; reserva explícita requiere caracterización separada | Caso saldo origen/destino + detalle y reserva comprobado; resto de escritores no certificado |

### Cobertura por topología
- Almacén→almacén: comprobado R02 y casos nuevos. Dos ubicaciones, una hoja por almacén. No generalizar a reversión multíhoja.
- Almacén→PV, PV→almacén, PV→PV: pendientes fixtures con StockUbicacion, venta de origen, stock inicial, reservas y reversión. La prevalidación de PV usa proyección legacy, aunque la mutación usa saldo operativo; reproducir antes de cambiar.
- Recepción pendiente/aprobada/ tránsito no afecta saldo ni reserva por diseño actual. No introducir apartados de mercancía ni cambiar el momento de movimiento sin decisión explícita.

### R03b.3a: evidencia RED → GREEN
- PostgreSQL descartable, barrera de bloqueo de fila real: traslado completado 5, edición web a 7 gana, DELETE móvil obsoleto devuelve 200 y deja origen/destino 18/12 en vez de 13/17; rompe paridad con Kardex. Después de corregir: DELETE obsoleto 409, 13/17 y 6 movimientos; nuevo DELETE válido 20/10.
- Destino 15 unidades, 12 reservadas, 3 disponibles; cancelación de 5 revierte transacción pero devuelve 500. GREEN 409, documento COMPLETADA, 15/15, dos movimientos, reserva intacta.
- Caracterización adicional sin fabricar RED: recibir 4 con 3 disponibles rechaza sin movimientos; recibir 3 deja 17/13, reservas 17/2, disponibles 0/11, hoja igual a agregado; cancelar parcial móvil vuelve a 20/10, reservas 17/2, cuatro movimientos firmados.
- 6/6 PostgreSQL y 90/90 unitarias focalizadas; sin cambio de esquema ni estado de negocio. No se hicieron escrituras en producción. Revertir cambio de ruta para rollback.

### 3b.i — Permisos y relaciones (base a0c3bc9b5 / #644)
- RED real: cuatro operaciones sin permiso (crear, editar, cancelar web y cancelar móvil) aceptadas, edición de pendiente con almacén ajeno aceptada y edición origen=destino aceptada. Seis fallos de comportamiento; seis pruebas previas pasan.
- GREEN: permiso `inventario.transferencias.gestionar` en las cuatro entradas antes de mutar; HTTP 403 para móvil; nuevas referencias de producto/almacén/PV verificadas por tenant; origen distinto de destino. Se conserva el permiso de jefatura para aprobar/rechazar.
- 13/13 PostgreSQL incluyendo usuario no administrador con permiso y rechazo de tres tipos de referencia ajena; 90/90 unitarias, notificaciones simuladas, sin migración ni escrituras en producción.
- No se certifican referencias preexistentes malformadas, consumidores de lectura ni disponibilidad PV. Revertir corte como rollback.

Siguiente corte: prevalidación PV, referencias históricas y matriz de hojas. No cerrar P0-01.3b hasta completar los escritores restantes, copia anonimizada y aprobación de autoridad.
