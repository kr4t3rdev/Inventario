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
