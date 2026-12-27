# Reintentos de ventas móviles

El cliente iOS usa exclusivamente `POST /api/mobile/v1/sales/sync`, que exige
`Idempotency-Key`. Nunca redirigir al alta convencional si la ruta no existe.
Antes de compilar con `SALES_OFFLINE_SYNC`, comprobar la migración y la ruta
en el servidor de destino. La aplicación procesa la cola en primer plano.
El piloto admite crédito con cliente y vencimiento, y efectivo en CUP con cliente opcional.
En planes con turnos, la sincronización requiere una caja abierta en el punto
de venta. No aplica excepciones de precio o límite de crédito del operador.

## Efectivo sin conexión

En **Borradores de venta**, elige **Efectivo** e indica el importe recibido en pesos
enteros. El catálogo `openShifts` solo incluye puntos con un único turno abierto
en planes con turnos. El borrador conserva ese turno. Guardar no registra un cobro:
revisa el cambio y autoriza únicamente si ya recibiste el efectivo.

El envío usa `EFECTIVO`, `contra_pago`, `turnoId`, `montoEfectivo` por el total neto
y `montoRecibidoEfectivo` por el dinero entregado. El servidor calcula el cambio.
Por ejemplo, con total 165 y recibido 200, el cambio es 35 y el cobro es 165.
Con cliente y facturación, la caja requiere un tipo de cobro con cuenta activa en CUP.

Si el turno cerró, revisa el cobro con el responsable de caja. No vuelvas a cobrar al
cliente. Actualiza el catálogo y, solo si corresponde, vuelve al borrador, selecciona
**Usar el turno actual**, guarda y autoriza de nuevo. Un reintento automático conserva
la clave, los importes y el turno originales.

## Preparar el catálogo sin conexión

`GET /api/mobile/v1/sales/catalog` requiere `ventas.venta.registrar` y una empresa
activa. Devuelve `customers` y `points` (id, name, listId), `defaultListId` y
`prices[productoId][listaPrecioId]` en una lectura consistente. No incluye costos,
datos de contacto ni cuentas bancarias. El precio base proviene del feed de productos.

Para cada producto se usa el primer precio disponible: cliente, punto, lista
predeterminada y precio base. Un precio cero es válido. La selección se recalcula
al editar el cliente o el punto, nunca al reintentar una operación autorizada.
Si el servidor rechaza el precio, vuelve al borrador, actualiza el catálogo con
conexión y pulsa **Aplicar precios del catálogo**. Revisa el total antes de autorizar
la nueva operación.

`inventory.byPoint[puntoId][productoId]` contiene las unidades disponibles en
ese punto, ya descontadas las reservas del servidor. Si el punto existe y el
producto no aparece, quedan cero unidades. `inventory.applied` identifica las
operaciones del usuario ya incluidas en la misma lectura de existencias.
El dispositivo descuenta las pendientes y las confirmadas aún no reflejadas,
sin sumar dos veces una venta cuya respuesta se perdió. Guardar un borrador no
reserva unidades. Otros dispositivos pueden vender mientras este está sin red:
la comprobación definitiva se realiza en el servidor.

`POST /api/mobile/v1/sales/create` acepta el encabezado opcional `Idempotency-Key`
con un UUID. Sin él, cada solicitud puede crear una venta nueva. Aplicar primero
la migración `20261226000000_venta_movil_recibo` y desplegar en todas las
instancias antes de activar reintentos en clientes.

1. Al autorizar el envío, guardar de forma duradera el UUID y el cuerpo JSON.
   Los borradores editables no se envían.
2. Si se pierde la respuesta, reutilizar la misma clave, empresa, usuario y
   contenido. El orden de las propiedades no importa; el de los ítems sí.
3. Un envío ya confirmado devuelve la venta actual con el mismo `ventaId`.
   El recibo se escribe en la transacción de inventario. No caduca automáticamente.
4. Una clave inválida devuelve 400. Un 409 `IDEMPOTENCY_CONFLICT` indica otro
   contenido y `IDEMPOTENCY_UNAVAILABLE` una venta que ya no está disponible.
   Detener los reintentos y revisar la operación sin generar otra clave.
5. Ante `PRICE_MISMATCH` o `STOCK_INSUFICIENTE`, conservar el original para
   revisión. Antes de autorizar una corrección, resolver cualquier envío incierto.

## Prueba de recuperación con iOS y PostgreSQL local

Requiere macOS, Xcode, XcodeGen, un simulador aislado y una base PostgreSQL
desechable con el esquema actualizado. Configurar `DATABASE_URL`, `DATABASE_URL_TEST`
y `DIRECT_URL` con la misma URL local `tcp_test_*` y `ALLOW_DISPOSABLE_TEST_DB=1`.
Aplicar `pnpm exec prisma migrate deploy` en esa base desechable: `db push`
no instala los triggers de credenciales de Better Auth. Usar un secreto de
prueba efímero para `BETTER_AUTH_SECRET` y `BETTER_AUTH_URL=http://127.0.0.1:18764`.
Desde TCP, con `FMD_IOS_DIR` apuntando al directorio absoluto `native/ios`
y `FMD_IOS_SIMULATOR` al UUID del simulador de pruebas:

```sh
export FMD_IOS_DIR FMD_IOS_SIMULATOR
(
  cd "$FMD_IOS_DIR" || exit 1
  xcodegen generate && xcodebuild build-for-testing -scheme FinanceMDM \
    -destination "platform=iOS Simulator,id=$FMD_IOS_SIMULATOR" \
    'SWIFT_ACTIVE_COMPILATION_CONDITIONS=$(inherited) SALES_OFFLINE_SYNC SALES_SYNC_E2E'
) && FMD_IOS_E2E=1 pnpm exec vitest run --config vitest.integration.config.mjs \
  venta-costo-sin-valoracion-postgres
```

El puente escucha solo en `127.0.0.1:18764`. Cada proceso inicia sesión con un
usuario sintético mediante `/auth/login` y valida su empresa con `/auth/me`.
Ejecuta el manejador real de `/sales/sync` y corta la primera respuesta después
del commit. Un segundo proceso de XCTest recupera el archivo del primero. Se
exigen dos solicitudes con la misma clave y contenido, una venta, una deuda de
15 y un solo descuento de una unidad de stock físico y disponible. El tercer
intento de procesar la cola confirmada no debe generar otra solicitud.
La prueba no cubre la interfaz ni un servidor desplegado.
