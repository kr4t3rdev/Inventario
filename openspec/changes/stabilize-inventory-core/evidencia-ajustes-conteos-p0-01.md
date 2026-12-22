# P0-01.3b.5a — Ajustes manuales sobre Prisma 7

Base local 04952246b (módulo mermas). Las invariantes #07–08 previas solo certificaban anulación concurrente y hoja explícita de un ajuste antiguo.

RED PostgreSQL:
- Tres ajustes derivados de merma, vale o conteo se podían anular desde el flujo manual, fuera de la compensación del documento de origen.
- Salida multíhoja de ajuste manual se etiquetaba como un único movimiento General; una entrada en General podía compensarse debitando otra hoja.
- Dos ajustes absolutos con teórico 20 y conteos 18/17 aceptaban ambos deltas obsoletos bajo contienda real de fila.
- Consulta, alta y anulación admitían referencias a PV de otro tenant.

GREEN: se bloquean espejos en servidor/CAS y se oculta su anulación en la UI; nuevas entradas/salidas registran deltas físicos reales (HOJA explícita, PV sin hoja). Reversión valida sumas, origen y costo, afecta cada hoja exacta o revierte todo. Referencias del tenant y reclamo de cantidad física antes de aplicar el delta; saldo ausente inicializa cero de forma única dentro de la misma transacción. Los históricos sin marca mantienen solo el tratamiento legacy; no se certifica General asignado automáticamente.
13/13 PostgreSQL, pruebas unitarias/UI y tipos/lint focalizados. Sin migraciones. No tocar producción. Pendiente carrera entre apertura de conteo y ajuste, y escritores/lectores restantes.

## Corte conteos 01 — referencias y Kardex
- Base: cac22c99f; PostgreSQL 17, base desechable con 239 migraciones.
- RED 1 (3 fallos de aserción): finales duplicados o ajenos eran aceptados; salida agregada -6 aparecía en General aunque dos hojas tenían -3 cada una (reserva de 2 conservada).
- GREEN 1: 8/8 PostgreSQL; cada movimiento registra la hoja efectiva y costo, secuencia CONTEO-<línea>-HOJA-<n>; PV sin hoja. Diferencia no trazable revierte la transacción.
- RED 2 (3 fallos): inicio y conciliación en PV ajeno y producto inexistente sin varianza terminaban exitosamente.
- GREEN 2: 11/11 PostgreSQL; ubicación y referencias de productos validadas en transacción, incluso sin varianza. No se modifica la política del cálculo de varianza.
- 21/21 unitarias/UI, TypeScript focal y ESLint sin errores. Sin migración. Sin certificación retroactiva de Kardex legacy; pendiente apertura concurrente, capturas y movimientos externos durante conteos.
