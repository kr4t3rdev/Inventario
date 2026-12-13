# Integración con Ventas

Estado verificado del checkout POS y entrega de pedido en el tren CRM. No implica despliegue ni activación de funciones bloqueadas.

## Flujo POS

1. Cliente y productos seleccionados: el servidor determina precios, identidad, tenant y feature/permiso.
2. `cotizarCuponPosAction` con `CreateVentaInput` verifica el código y devuelve total/descuento, sin persistir ni reservar.
3. Diálogo de pago muestra total neto. La edición del código invalida la cotización. La solicitud `POST /api/ventas/punto-venta/ventas` lleva código explícito y desglose.
4. `VentaMutationService.create` vuelve a calcular condiciones, importe cobrado, política POS y revalida el cupo en la transacción.

`PuntoDeVenta.cuponPolitica`: ESTRICTA rechaza código inválido (`CUPON_INVALIDO`); TOLERANTE/null continúa a total completo. Si ya se cotizó beneficio y cambia/excede cupo al confirmar, la transacción aborta: no alterar silenciosamente el total de cobro. D1 pendiente de copy final; D3 cashback no habilitado.

## Implementación en el servicio de venta

En `src/features/ventas/services/venta-mutation-service.ts`: `prepararVenta` calcula precio, subtotal elegible, descuentos y condiciones. El POS exige cliente al usar explícitamente cupón y no acepta beneficio en pedido.

La transacción crea venta, reserva cupón mediante `registrarUsoCupon`, actualiza inventario, documento/factura y cobro/contabilidad según modo. La reserva serializa la venta y el cupón con locks, comprueba límites y recalcula beneficio antes de registrar `CuponUso` e incrementar `vecesUsado`; nunca invocar una creación independiente de uso.

### Paso 3: Acumulación de Puntos (fuera de la transacción)

```typescript
// Después de prisma.$transaction
import { acumularPuntosPorCompraVenta } from '@/features/ventas/services/lealtad-integration';

if (!esPedido && parsed.clienteId) {
  try {
    await acumularPuntosPorCompraVenta({
      clienteId: parsed.clienteId,
      ventaId: venta.ventaId,
      totalCompra: Math.max(totalVenta, 0),
      tenantId,
    });
  } catch (error) {
    // Error en lealtad no debe fallar la venta; solo se loguea
    console.error('[VentaMutationService] Error acumulando puntos de lealtad:', error);
  }
}
```

## `lealtad-integration.ts` — Puente entre Ventas y Lealtad

Archivo: `src/features/ventas/services/lealtad-integration.ts`

Esta función es el puente entre el módulo de ventas y el de lealtad. Se llama fuera de la transacción principal para no bloquear el checkout.

```typescript
export async function acumularPuntosPorCompraVenta(params: {
  clienteId: string;
  ventaId: string;
  totalCompra: number;
  tenantId: string;
}): Promise<{ puntos: number; motivo: string }>
```

### Qué hace internamente

1. Busca el programa de lealtad activo del tenant
2. Verifica la idempotencia con la clave `COMPRA-{ventaId}`
3. Calcula los puntos: `floor(totalCompra * puntosPorPeso)`
4. Obtiene o crea el perfil `ClienteLealtad`
5. Crea el registro en `HistorialPuntos`
6. Actualiza el saldo en `ClienteLealtad`
7. Actualiza los campos denormalizados de `Cliente`:
   - `ultimaCompra` → fecha actual
   - `totalComprado` → incrementa con el total de la compra
   - `cantidadCompras` → incrementa en 1

### Por qué está fuera de la transacción

La acumulación de puntos ocurre **después** de que la venta se confirma, en una transacción separada. Esto garantiza que:

- **La venta no se bloquea** por operaciones de lealtad lentas
- **El checkout es rápido** — el usuario no espera a que se procesen los puntos
- **Si falla la lealtad, la venta sigue siendo válida** — solo se loguea el error

## Consideraciones de Performance

| Operación | Ubicación | Impacto en checkout |
|-----------|-----------|---------------------|
| Validación de cupón | Antes de la transacción | Bajo (~1-2ms) |
| Registro de CuponUso | Dentro de la transacción | Bajo (~1ms) |
| Acumulación de puntos | Fuera de la transacción | Nulo (async) |
| Evaluación de tier | Fuera de la transacción | Nulo (async) |
| Evaluación de misiones | Fuera de la transacción | Nulo (async) |

## Manejo de Errores

| Escenario | Comportamiento |
|-----------|---------------|
| Cupón inválido | Se rechaza la venta con `CUPON_INVALIDO` |
| Cupón no encontrado | Se rechaza la venta con `CUPON_NO_ENCONTRADO` |
| Error acumulando puntos | Se loguea, la venta se completa normalmente |
| Sin programa de lealtad activo | Se loguea silenciosamente, la venta se completa |
| Puntos ya procesados (idempotencia) | Se retorna el resultado existente sin duplicar |

## Pruebas

Para probar la integración:

1. Crear un programa de lealtad activo
2. Crear un cupón activo
3. Crear una venta con `cuponCodigo`
4. Verificar que:
   - El descuento se aplicó correctamente
   - Se registró el `CuponUso`
   - Se incrementó `vecesUsado`
   - Se acumularon puntos en `HistorialPuntos`
   - Se actualizó `ClienteLealtad.saldoPuntos`
   - Se actualizaron `Cliente.ultimaCompra`, `totalComprado`, `cantidadCompras`
