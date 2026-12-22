# Primer corte P0-01 — conciliación en sombra

Base `f7f62dc3eec74cb60b027b2a6c35f331df93f7d7` (Prisma 7.10.1), rama
`fix/stabilize-inventory-core-prisma7`. Este corte no cambia escritores, contratos,
migraciones ni datos productivos. No modifica la finalidad de `Producto.stock`.

## Inventario inicial de rutas

| Flujo | Escritura/lectura localizada | Validación siguiente |
| --- | --- | --- |
| Reposición y productos | `productos/actions-restock.ts` (saldo legado, almacén, Kardex); `actions-crud.ts` y `actions-variantes.ts` (altas y stock). | R01 ya cubre reposición; caracterizar inicialización y guardar la distinción producto/variante. |
| Apertura, compra y recepción | `contabilidad/services/initial-inventory-persistence.ts`, `compras-productos/actions.ts`, `actions-oc.ts`, `devoluciones.ts`. | Conciliar apertura contra líneas firmadas, ubicación y procedencia; comparar compra directa con recepción y reverso. |
| Venta, oferta y devolución | `ventas/services/{venta-mutation-service,venta-lifecycle-service,devolucion-venta-service}.ts`; `ofertas/services/facturar-oferta-workflow.ts`. | Ofertas es el primer candidato: el recorrido debita POS y asigna FIFO, sin registro directo de Kardex localizado en el workflow. Verificar llamadas/triggers y probar una oferta real antes de corregir. |
| Ajustes, conteos y mermas | `inventario/{actions-ajustes,actions-conteos}.ts`; `mermas/actions.ts`, servicio de registro y `app/api/mobile/mermas/[id]/route.ts`. | Contrastar reversos, hojas y escrituras escritorio/móvil. |
| Producción y vales | `produccion/actions.ts`, servicios y rutas en `app/api/produccion/`. | Verificar paridad API/web. La anulación de vale en API restaura ubicación; confirmar la traza indirecta antes de clasificar una brecha. |
| Transferencias | `transferencias/actions.ts` y `app/api/mobile/transfers/[id]/route.ts`. | R02 cubre carreras y reintentos concretos; falta matriz web/móvil, parcial, reverso y total. |
| Lectores | `lib/services/stock-ubicacion-queries.ts`, `lib/mobile-sync/product-sync-service.ts` (stock derivado de ubicaciones), `productos/services/producto-service.ts` y `reportes-financieros/actions.ts`. | Comparar físico, disponible, reservas, reportes y OpenAPI; no usar el legado como autoridad. |

La matriz es un inventario inicial, no certificación por ruta de tenant, permisos,
FIFO, unidad, disparadores o pruebas.

## Ejecutar el diagnóstico

Usar **solo una base aislada** con una cuenta de lectura, tenant explícito y el
esquema de la base revisada. Configurar la conexión de PostgreSQL fuera del repo;
no usar `.env` del proyecto. No reutilizar el script legado que admite `--fix`.

```sh
psql -XAtq -v tenant_id=ID_DE_EMPRESA_DE_PRUEBA \
  -f scripts/ops/inventory-reconciliation.sql
```

El JSON usa una transacción `REPEATABLE READ READ ONLY`. Compara los saldos
actuales con los movimientos firmados observados hasta el corte de esa transacción.
No calcula snapshots de una fecha histórica arbitraria. El detalle de almacén
se muestra aparte y no incrementa el total. El legado se compara con el almacén
del producto como señal, no como fuente de verdad. Una apertura observada no
certifica historia completa; una diferencia o un Kardex ausente no autoriza
ajustar existencias. Los listados devuelven hasta 500 filas por sección y los
totales incluyen las filas no mostradas.

La vista histórica adapta la idea de `restock-history-preview.ts` de
`4ff3bcde7` al esquema de Prisma 7: filtra compras RESTOCK vigentes y parentesco
explícito dentro de la empresa, excluye variantes y no propone fusiones. No puede
afirmar que falte un lote: el vínculo dedicado de Server todavía no existe en main.

## Evidencia y límite

- PostgreSQL 17.11 desechable, 232 migraciones de main aplicadas desde cero.
- RED de comportamiento: 3 fallos con fixtures válidos y reporte vacío, no por
  importación, compilación ni por la primera versión inválida del fixture.
- GREEN: 3/3 pruebas reales; dos ubicaciones con traslado de signos opuestos,
  reservas y detalle sin doble conteo; brechas y saldo faltante con Kardex
  negativo; aislamiento y vista de candidatos sin mapeo.
- Repetir con el guard de DB desechable del repo, `psql` disponible en PATH y
  `DATABASE_URL_TEST` de localhost: `node --test scripts/ops/__tests__/inventory-reconciliation.test.mjs`.
- Falta correr el informe sobre copia representativa anonimizada. No se afirma
  que tengan esas diferencias los datos de producción.

## Corrección P0-01.3a — facturación de ofertas

- RED en PostgreSQL 17 con Prisma 7.10.1: una oferta con dos líneas del mismo SKU
  bajaba el saldo de 10 a 7 y asignaba 3 unidades FIFO, pero dejaba 0 salidas en Kardex.
- GREEN: el workflow registra una salida por línea en la misma transacción que
  el débito de POS. La secuencia por línea evita que el Kardex deduplique dos
  líneas legítimas del mismo SKU; se conserva el coste de inventario conforme al
  writer de venta ordinaria, sin cambiar la asignación FIFO.
- PostgreSQL: reintentar la misma oferta no genera otro débito, factura ni
  movimiento. Un fallo posterior a FIFO revierte saldo, documentos, asignaciones
  y Kardex. Suite de ofertas completa: 6 pruebas PostgreSQL aprobadas.
- Sin migración ni reconstrucción histórica. Sigue pendiente medir discrepancias
  sobre la copia anonimizada y caracterizar por separado la anulación de vales.


## Extensión de traslados históricos
El JSON incluye `totalTraslados`, `trasladosConAlertas`, `movimientosTrasladoSinDocumento` y hasta 500 documentos ordenados por alertas. Una traza legacy no equivale a historial exacto aunque figure General. Las compensaciones requieren correspondencia por documento, producto, ubicación, hoja, secuencia, cantidad y costo. No se repara ni certifica el saldo histórico automáticamente; la copia anonimizada representativa sigue siendo requisito de aceptación.

### Mermas
El JSON incorpora `totalMermasAuditadas`, `mermasConAlertas` y `mermas` (hasta 500 orígenes, vigentes o físicamente eliminados). No considera huérfano todo origen sin Merma: verifica el espejo y compensaciones exactas, sin dar por certificado el saldo histórico ni reparar discrepancias.
