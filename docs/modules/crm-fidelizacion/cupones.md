# Motor de Cupones y Promociones

Estado del tren auditado: consulta de cupones activos y cotización/confirmación POS con cliente y código. No se habilita administración, distribución A/B ni cashback en esta UI.

## Tipos de Cupones

| Tipo | Cálculo del validador | Estado |
|---|---|---|
| `PORCENTAJE` | floor(base elegible × porcentaje/100), porcentaje hasta 100 | POS |
| `FIJO` | valor en centavos, sin multiplicarlo por 100 | POS |
| `2X1` | Unidades elegibles menos costosas por grupo; reglas de cantidad y porcentaje verificadas | POS con contexto válido |
| `PRODUCTO_GRATIS` | Unidades gratuitas entre líneas elegibles del carrito, no añade producto | POS con contexto válido |
| `ENVIO_GRATIS` | Hasta el costo real de envío, solo con carrito elegible | Validador probado; POS actual no suministra costoEnvio y no se promete beneficio de envío |
| `CASHBACK_PUNTOS` | D3 pendiente; no produce beneficio válido | Deshabilitado |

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
- `CASHBACK_PUNTOS` queda en rechazo hasta decidir base, redondeo y acreditación (D3).

## Server Actions

| Action | Descripción |
|--------|-------------|
| `getCuponesAction` | Lista cupones activos del tenant |
| `getCuponAction` | Obtiene un cupón por ID |
| `createCuponAction` | Crea un nuevo cupón |
| `updateCuponAction` | Actualiza un cupón existente |
| `deleteCuponAction` | Elimina un cupón |
| `aplicarCuponAction` | Valida y aplica un cupón en el checkout |

### Ejemplo: Crear cupón

```typescript
const result = await createCuponAction({
  codigo: 'BIENVENIDO10',
  tipo: 'PORCENTAJE',
  valor: 10,
  usoMinimo: 5000,
  usoMaximo: 2000,
  vecesMaximo: 500,
  vecesPorCliente: 1,
  validoDesde: new Date(),
  validoHasta: new Date('2026-12-31'),
  aplicableA: 'TODOS',
  canalAplicacion: 'TODOS',
});
```

### Ejemplo: Aplicar cupón en checkout

```typescript
const result = await aplicarCuponAction({
  codigo: 'BIENVENIDO10',
  clienteId: 'cliente456',
  totalCompra: 50000,
  canal: 'POS',
  productoIds: ['prod1', 'prod2'],
});

if (result.success) {
  console.log('Descuento aplicado:', result.data.descuento);
}
```

## A/B Testing

El modelo `CuponABTest` permite comparar variantes de cupones:

```typescript
// Crear un experimento A/B
const experimento = await createABTestAction({
  nombre: 'Test: 10% vs envío gratis',
  varianteA: {
    tipo: 'PORCENTAJE',
    valor: 10,
  },
  varianteB: {
    tipo: 'ENVIO_GRATIS',
    valor: 150, // $1.50 de envío
  },
  segmentoTarget: 'NUEVO',
});

// Los resultados se actualizan automáticamente al redimir cupones
const resultados = await getABTestResultsAction(experimento.abTestId);
// { varianteA: { enviadoA: 100, redimidoPor: 15 }, varianteB: { enviadoA: 100, redimidoPor: 22 } }
```

## Integración con Checkout

El cupón se valida antes de la transacción de venta. Si es válido, el descuento se aplica al total y se registra dentro de la transacción:

```typescript
// 1. Validar cupón antes de la transacción
const validacion = validarCupon({ cupon, totalCompra, canal, clienteId, ... });
if (!validacion.valido) {
  throw new ActionError(validacion.motivoRechazo, 'CUPON_INVALIDO');
}

// 2. Dentro de la transacción, registrar el uso
await tx.cuponUso.create({
  data: {
    tenantId,
    cuponId: cupon.cuponId,
    clienteId,
    ventaId: venta.ventaId,
    descuentoAplicado: validacion.descuento,
    canal: 'POS',
  },
});

// 3. Incrementar contador de usos
await tx.cupon.update({
  where: { cuponId: cupon.cuponId },
  data: { vecesUsado: { increment: 1 } },
});
```

## Consideraciones

- **Tenant isolation**: Todos los queries filtran por `tenantId`
- **Códigos únicos**: El código de cupón es único por tenant (`@@unique([tenantId, codigo])`)
- **Performance**: La validación es rápida (sin queries adicionales si los datos ya están cargados)
- **Tipos especiales**: `2X1` y `PRODUCTO_GRATIS` requieren lógica adicional en el carrito que no está implementada en el validador base
