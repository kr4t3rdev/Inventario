# Motor de Cupones y Promociones

Estado del tren auditado: consulta de cupones activos y cotización/confirmación POS con cliente y código. No se habilita administración ni distribución A/B. El cashback POS D3 requiere habilitación explícita; apagado por defecto.

## Tipos de Cupones

| Tipo | Cálculo del validador | Estado |
|---|---|---|
| `PORCENTAJE` | floor(base elegible × porcentaje/100), porcentaje hasta 100 | POS |
| `FIJO` | valor en centavos, sin multiplicarlo por 100 | POS |
| `2X1` | Unidades elegibles menos costosas por grupo; reglas de cantidad y porcentaje verificadas | POS con contexto válido |
| `PRODUCTO_GRATIS` | Unidades gratuitas entre líneas elegibles del carrito, no añade producto | POS con contexto válido |
| `ENVIO_GRATIS` | Hasta el costo real de envío, solo con carrito elegible | Validador probado; POS actual no suministra costoEnvio y no se promete beneficio de envío |
| `CASHBACK_PUNTOS` | D3: puntos sobre base elegible neta, sin descuento | POS bajo gate explícito |

El descuento nunca supera la base elegible, el total ni `usoMaximo`. Todos los importes monetarios se representan en centavos. Si el beneficio calculado es cero el cupón se rechaza.

## Modelo de Datos

### Cupón

```prisma
model Cupon {
  cuponId           String   @id @default(cuid())
  tenantId          String
  codigo            String   // "VERANO2026", "BIENVENIDO10"
  tipo              String   // Tipo de descuento
  valor             Float    // porcentaje o centavos para FIJO/ENVIO_GRATIS
  descripcion       String?
  usoMinimo         Int?     // Monto mínimo de compra (centavos)
  usoMaximo         Int?     // Monto máximo de descuento
  vecesMaximo       Int?     // Límite total de usos
  vecesPorCliente   Int?     // Límite por cliente
  validoDesde       DateTime
  validoHasta       DateTime?
  activo            Boolean  @default(true)
  aplicableA        String?  // "TODOS", "CATEGORIA", "PRODUCTO", "SEGMENTO"
  filtros           Json?    // { categoriaIds: [...], productoIds: [...] }
  canalAplicacion   String?  // "POS", "WEB", "APP", "TODOS"
  segmentoTarget    String?  // "VIP", "NUEVO", "CHURN_RISK"
  canalTarget       String?  // Canal donde se envió el cupón
  vecesUsado        Int      @default(0)
  tasaRedencion     Float    @default(0)
  impactoAov        Float?
  createdAt         DateTime @default(now())
  updatedAt         DateTime @updatedAt
  usos              CuponUso[]
  abTests           CuponABTest[]
  @@unique([tenantId, codigo])
}
```

### Uso de Cupón

```prisma
model CuponUso {
  usoId             String   @id @default(cuid())
  tenantId          String
  cuponId           String
  clienteId         String?  // Null = uso anónimo
  ventaId           String
  descuentoAplicado Int      // Centavos
  canal             String   // "POS", "WEB", "APP"
  createdAt         DateTime @default(now())
  cupon             Cupon    @relation(fields: [cuponId], references: [cuponId])
}
```

### A/B Testing (modelo legacy, no habilitado en la vista)

```prisma
model CuponABTest {
  abTestId          String   @id @default(cuid())
  tenantId          String
  nombre            String   // "Test descuento vs envío gratis"
  cuponId           String
  variante          String   // "A", "B"
  segmentoTarget    String?
  enviadoA          Int      @default(0)
  redimidoPor       Int      @default(0)
  activo            Boolean  @default(true)
  cupon             Cupon    @relation(fields: [cuponId], references: [cuponId])
}
```

## Validación de Cupones

`validarCupon` verifica activo, fechas, límites total y por cliente, compra mínima, canal, segmento y contexto de líneas. Se necesita identidad para segmentación y límites por cliente. Un ID de producto aislado no acredita elegibilidad: el contexto contiene precios, cantidades, producto y categoría verificados en servidor, y debe cuadrar con la base.

- El POS recalcula subtotal con la lista de precios efectiva (cliente > PV > default > base). El descuento de cupón no supera el subtotal restante después del descuento previo.
- `2X1` usa `unidadesElegibles` (mínimo dos) y `porcentajeDescuento`; `PRODUCTO_GRATIS` usa `unidadesGratis` y productos elegibles. Las cantidades del contexto deben ser enteras positivas y los importes enteros seguros no negativos.
- `ENVIO_GRATIS` solo descuenta un costo real enviado en el contexto; la cotización POS actual no lo incorpora.
- `CASHBACK_PUNTOS` requiere `CRM_CASHBACK_PUNTOS_ENABLED=true`, prestaciones cupones y lealtad, cliente identificado, programa activo canónico y moneda de canje explícita CUP para ventas POS. No se infiere tasa ni se habilita canje.
- D3: prorratear descuento previo acumulado por línea, excluir envío y líneas no elegibles; recompensa = floor(base elegible × porcentajeBps / 10000), acotada por `usoMaximo` en centavos. Puntos = floor(recompensa × puntos mínimos / valor de canje en centavos). Rechazar beneficio cero, moneda incompatible o desbordamiento.
- `CuponUso` conserva `descuentoAplicado=0`, programa y parámetros históricos, base y recompensa en centavos y puntos. `CuponCashbackLinea` vincula las líneas vendidas reales con cantidad y base elegible. El lock de venta, cupón y programa fija la evidencia; no se cobra menos ni se omiten puntos ordinarios.

## Server Actions

- `getCuponesAction`: lista activa con DTO de consulta; UI `/busy/fidelizacion/lealtad` y feature `cupones-promociones`.
- `cotizarCuponPosAction`: lectura a partir de `CreateVentaInput`, requiere feature y permiso POS; devuelve {total, descuentoCupon, cashbackPuntos?} sin escribir ni reservar.
- `aplicarCuponAction`: confirma un uso previamente persistido del mismo tenant/venta/canal; **no reserva** cupón nuevo ni valida checkout autónomo.

CRUD y A/B testing de cupones legacy no se exponen en esta vista.

## Integración con POS y reserva

1. Usuario elige cliente (flujo Crear venta y factura), ingresa código en diálogo de cobro y valida. Política de `PuntoDeVenta.cuponPolitica`: ESTRICTA rechaza código sin beneficio con `CUPON_INVALIDO`; TOLERANTE/null mantiene el total sin descuento. D1 implementado: «Selecciona un cliente para aplicar el cupón» si no hay cliente; «No se pudo aplicar el cupón. Revisa el código o retíralo para continuar» ante rechazo estricto; «El cupón no se aplicó. El total se mantiene sin descuento» en modo tolerante. Retirar cupón invalida la cotización y restaura el total base. Sin cliente el código explícito no genera beneficio.
2. Cualquier edición del código invalida la cotización; el importe neto cotizado se usa en el cobro. El cliente envía `cuponCodigo` y desglose real de pago, no un descuento inventado. Para cashback confirma `cashbackPuntosEsperados`; si los puntos cambian o el beneficio desaparece, recotizar incluso en política tolerante.
3. El servidor recomputa el precio y valida las condiciones al confirmar. `registrarUsoCupon` bloquea venta y cupón en la misma transacción, verifica uso total (máximo de contador y filas históricas), cupo por cliente, vigencia y beneficio recalculado.
4. Un uso idéntico de la misma venta no duplica el contador; un conflicto devuelve `CUPON_CONFLICTO`. Si otro comprador agotó cupo después de cotizar, se aborta la venta, no se cambia silenciosamente el cobro.
5. Uso de cupón y contador, stock, factura/cobro, CDP y puntos sobre neto se confirman juntos o se revierten en caso de error. No se admite cupón nuevo de pedido. No se promete reintento idempotente de una solicitud de venta independiente.

## Evidencia de pruebas

Cobertura PostgreSQL de concurrencia, revalidación, rollback de cupón/CDP/puntos, y E2E Chromium del POS: bruto 150, cupón 10% = 15, neto 135; una venta, un uso, un punto y CDP 135/1. Cupón inválido no escribe; recotizar y doble click no duplican venta. Las pruebas requieren clúster PostgreSQL desechable y datos sintéticos; no ejecutar contra producción. Para configurar el navegador: `playwright.crm.config.ts`, `E2E_CRM_PORT` dedicado, guard desechable y fixtures opt-in, con setup/teardown administrados.

En cashback el ajuste de devolución usa base elegible histórica por la cantidad devuelta acumulada y no reabre cupo. Prueba de PG desechable valida compra/devolución fiscal y rollback; E2E cashback 4/4 verificado en Chromium/PostgreSQL de GitHub Actions con teardown. No activar cashback, canje, automatización externa ni administración en producción por documentar el contrato.
