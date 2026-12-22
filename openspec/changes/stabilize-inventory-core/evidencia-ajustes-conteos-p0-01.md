# P0-01.3b.5a — Ajustes manuales sobre Prisma 7

Base local 04952246b (módulo mermas). Las invariantes #07–08 previas solo certificaban anulación concurrente y hoja explícita de un ajuste antiguo.

RED PostgreSQL:
- Tres ajustes derivados de merma, vale o conteo se podían anular desde el flujo manual, fuera de la compensación del documento de origen.
- Salida multíhoja de ajuste manual se etiquetaba como un único movimiento General; una entrada en General podía compensarse debitando otra hoja.
- Dos ajustes absolutos con teórico 20 y conteos 18/17 aceptaban ambos deltas obsoletos bajo contienda real de fila.
- Consulta, alta y anulación admitían referencias a PV de otro tenant.

GREEN: se bloquean espejos en servidor/CAS y se oculta su anulación en la UI; nuevas entradas/salidas registran deltas físicos reales (HOJA explícita, PV sin hoja). Reversión valida sumas, origen y costo, afecta cada hoja exacta o revierte todo. Referencias del tenant y reclamo de cantidad física antes de aplicar el delta; saldo ausente inicializa cero de forma única dentro de la misma transacción. Los históricos sin marca mantienen solo el tratamiento legacy; no se certifica General asignado automáticamente.
13/13 PostgreSQL, pruebas unitarias/UI y tipos/lint focalizados. Sin migraciones. No tocar producción. Pendiente carrera entre apertura de conteo y ajuste, y escritores/lectores restantes.
