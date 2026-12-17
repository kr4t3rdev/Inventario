# Integración con Ventas

Estado verificado del checkout POS y entrega de pedido en el tren CRM. No implica despliegue ni activación de funciones bloqueadas.

## Flujo POS

1. Cliente y productos seleccionados: el servidor determina precios, identidad, tenant y feature/permiso.
2. `cotizarCuponPosAction` con `CreateVentaInput` verifica el código y devuelve total/descuento y, cuando aplica, puntos estimados de cashback, sin persistir ni reservar.
3. Diálogo de pago muestra total neto. La edición del código invalida la cotización. La solicitud `POST /api/ventas/punto-venta/ventas` lleva código explícito y desglose.
4. `VentaMutationService.create` vuelve a calcular condiciones, importe cobrado, política POS y revalida el cupo en la transacción.

`PuntoDeVenta.cuponPolitica`: ESTRICTA rechaza código inválido (`CUPON_INVALIDO`); TOLERANTE/null continúa a total completo. Si ya se cotizó beneficio y cambia/excede cupo al confirmar, la transacción aborta: no alterar silenciosamente el total de cobro. D1 implementado: rechazo accionable y retirada del código con recotización; D3 cashback implementado en el tren; apagado por defecto. Confirmar `cashbackPuntosEsperados` antes de cobrar y exigir igualdad con cálculo server-side.

## Implementación en el servicio de venta

En `src/features/ventas/services/venta-mutation-service.ts`: `prepararVenta` calcula precio, subtotal elegible, descuentos y condiciones. El POS exige cliente al usar explícitamente cupón y no acepta beneficio en pedido.

La transacción crea venta, reserva cupón mediante `registrarUsoCupon`, actualiza inventario, documento/factura y cobro/contabilidad según modo. La reserva serializa la venta y el cupón con locks, comprueba límites y recalcula beneficio antes de registrar `CuponUso` e incrementar `vecesUsado`; nunca invocar una creación independiente de uso. Cashback conserva total/pago, reserva un snapshot de base por línea y parámetros bajo lock de programa, acredita ledger independiente y eventos dentro de la misma transacción.

### Facturación y cobro inmediato

La venta directa y la facturación de un pedido ya entregado comparten `resolverCobroConfirmado`.
En ambos casos, el desglose debe coincidir con el neto. Si falla la conciliación de un
pedido, se revierte la factura y el pedido permanece entregado para reintentar el cobro.

Una factura positiva sin vencimiento y con cobro al contado usa `contra_pago`: exige una cuenta de caja o banco apropiada, activa y en CUP, y concilia una sola vez. El cobro a crédito exige un vencimiento válido (`fecha` o `plazo`) y la función de CxC; `plazo` aplica 30 días sin fecha manual. Cero queda pagado sin conciliación ni deuda; un pedido aún no factura ni cobra.

La factura POS solo admite una cuenta de conciliación. No combina caja con banco hasta que contabilidad y replay modelen ese desglose. Antes de integrar, comprobar el manejo de estos errores y requisitos desde clientes iOS y Android; se verificaron los contratos de entrada del servidor.

## Compra confirmada y ledger

`acumularPuntosPorCompraTx` y `registrarCompraEnPerfil` se llaman dentro de la transacción de venta o entrega confirmada, con tenant y venta persistida. CDP se registra con feature CRM o lealtad; puntos solamente con feature lealtad y programa activo. El saldo del cliente se serializa y la clave `COMPRA-{ventaId}` evita un segundo movimiento de compra. Se calcula floor(neto en centavos × puntosPorPeso / 100). Si no hay programa activo o se obtienen cero puntos, no se fabrica movimiento.

CDP reclama `cdpCompraProcesada=false` antes de sumar neto, cantidad 1 y última compra; null histórico se preserva. Al crear pedido pendiente no otorga puntos/CDP; al entregar confirma una vez. Facturar después no vuelve a acreditar.

Falla de stock, cobro, factura, contabilidad, reserva, ledger o CDP durante la transacción revierte efectos conjuntos. D2 ajusta ledger histórico y perfil CDP en la misma transacción de devolución/anulación, después de efectos fiscales y antes de auditoría estricta. No se libera cupo ni se promete idempotencia universal para nuevos IDs de venta. Los tiers, canjes, misiones y referidos no se activan desde este checkout.

Outbox opcional local, con licencia y flag explícito; no se programan trabajos/entregas externas. Los eventos retenidos/simulados no implican delivery.

## Pruebas y ejecución segura

- PostgreSQL desechable: rollback real de venta/cobro/factura, cupón concurrente, puntos y CDP, entrega de pedido sin doble acreditación.
- Chromium mediante `playwright.crm.config.ts`: cuatro escenarios independientes, datos sintéticos (válido, reintento, devolución, cashback). Cupón válido 150 → descuento 15 → neto 135; un uso, un punto y CDP 135/1. Rechazo no escribe, recotizar y doble click confirman a lo sumo una venta.
- Migraciones en base desechable incluyen corrección de columnas de arqueo existentes en schema; consulta real de turno activo y navegación FACTURA verificadas.
- Para ejecutar, usar checkout sin archivos de entorno, PostgreSQL local con nombre `tcp_test_*`, URL explícita igual para DATABASE_URL, DATABASE_URL_TEST y DIRECT_URL, ALLOW_DISPOSABLE_TEST_DB=1, E2E_CRM_PORT dedicado y contraseña sintética E2E_TEST_PASSWORD de al menos 16 caracteres. Aplicar migraciones y seed de planes **solo** a esa base; ejecutar el Playwright instalado con `--config playwright.crm.config.ts`. El setup crea cuatro escenarios CRM; flags de cashback y captura interna solo en este proceso guardado, teardown elimina el esquema desechable completo. Nunca reutilizar servidor ni apuntar a datos reales.

D1 y el ajuste D2 de ledger/CDP/outbox implementados en el tren; E2E de devolución con nota de crédito verificado; neto cero con reposición FIFO validado en PostgreSQL. D3 implementado y validado en PG desechable; E2E cashback 4/4 verificado con teardown. D4 implementado en código y validado con fixtures; sin activar producción.
