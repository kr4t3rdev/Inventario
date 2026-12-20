# Change: Consolidar y certificar el núcleo de inventario (P0)

## Why

La auditoría de `ce3f99e4b` precede a los servicios actuales. La revisión de `main`
en `096a573e3` identificó infraestructura reutilizable y riesgos pendientes. No se
han reproducido incidentes en producción. Las 147 pruebas unitarias focalizadas
aprobadas no certifican concurrencia ni conciliación histórica.

Desde esa revisión se integraron las diez rondas de Inventario (#594–609).
La reposición normal con SKU estable, incremento concurrente e idempotencia
ya está cubierta en `f7f62dc3` (Prisma 7). La rama OpenSpec Server aporta candidatos
de lote FIFO y precisión, pero no es una rama de integración. Véase el
[resumen comparativo](resumen-comparativo.md).

## What Changes

- **P0-01, saldos:** inventariar escritores y lectores y conciliar primero en
  modo lectura `StockUbicacion`, su detalle, `StockMoveLine` y `Producto.stock`.
- **P0-04, identidad:** conservar la corrección de SKU ya integrada y validar
  lote de reposición, procedencia FIFO y referencias históricas por separado.
- **P0-02, ventas:** certificar `VentaItem` y sus efectos actuales, corrigiendo
  solo las brechas demostradas en persistencia, lectura, costos y reportes.
- **P0-03, concurrencia:** proteger cada flujo desde su primera modificación;
  cerrar con pruebas simultáneas y de reintentos en PostgreSQL aislado.

## Impact

- Spec: `inventory-core`. Afecta Prisma, productos, inventario, compras, ventas,
  ofertas, producción, transferencias, contabilidad, contratos móviles y OpenAPI.
- Sin modelos paralelos de saldo o Kardex, fusiones por nombre ni borrado histórico.
- Bloquea `add-multichannel-commerce` hasta cerrar P0. Migración, cambio de fuente
  y despliegue productivo requieren revisión y autorización explícitas.
- Referencia Second Brain (Mem): `69c1d474-8cb0-5c35-b5c9-c958778b4123`.
