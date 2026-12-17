# Loyalty Engine

Motor de lealtad: consulta auditada y acumulación transaccional de compras confirmadas.

## Visión General

La página `/busy/fidelizacion/lealtad` requiere tenant activo y `lealtad-programa`. Es **solo consulta**: no permite administrar programa/niveles, canjear o ajustar puntos. Los modelos de gamificación/referidos y servicios legacy no implican que se ejecuten en una compra.

## Modelo de Datos

### Programa de Lealtad

```prisma
model ProgramaLealtad {
  programaId        String   @id @default(cuid())
  tenantId          String
  nombre            String   // "Programa Fidelización TCP"
  activo            Boolean  @default(true)
  puntosPorPeso     Float    @default(1) // 1 punto por $1 gastado
  puntosMinimos     Int      @default(1000) // Para canjear
  valorCanje        Int      @default(100) // $100 por 1000 puntos
  reglas            Json?    // Reglas personalizadas por categoría, canal, periodo
  createdAt         DateTime @default(now())
  updatedAt         DateTime @updatedAt
  @@unique([tenantId, nombre])
}
```

### Tiers (Niveles)

```prisma
model TierLealtad {
  tierId            String           @id @default(cuid())
  programaId        String
  nombre            String           // "Bronce", "Plata", "Oro", "VIP"
  orden             Int              // 1=Bronce, 2=Plata, 3=Oro, 4=VIP
  umbralGasto       Int              // Gasto anual mínimo (centavos)
  umbralFrecuencia  Int?             // Compras anuales mínimas
  beneficios        Json             // { descuento: 0.1, envioGratis: true }
  color             String?          // UI: "#CD7F32"
  icono             String?          // Emoji o icono
  activo            Boolean          @default(true)
  programa          ProgramaLealtad  @relation(fields: [programaId], references: [programaId])
  @@unique([programaId, nombre])
}
```

### Historial de Puntos

```prisma
model HistorialPuntos {
  historialId       String           @id @default(cuid())
  tenantId          String
  clienteId         String
  programaId        String
  puntos            Int              // Positivo = ganados, negativo = canjes o ajustes
  tipo              String           // "COMPRA", "REVERSO_COMPRA", "CASHBACK", "REVERSO_CASHBACK", "CANJE", "BONUS", "CUMPLEANOS", "REFERIDO", "MISION", "MANUAL"
  referenciaId      String?          // ventaId, cuponId, misionId
  saldoAcumulado    Int              // Snapshot del saldo después de esta operación
  idempotenciaKey   String?          // Para prevenir duplicados
  createdAt         DateTime         @default(now())
  @@unique([tenantId, idempotenciaKey])
}
```

### Perfil de Lealtad del Cliente

```prisma
model ClienteLealtad {
  clienteLealtadId  String           @id @default(cuid())
  tenantId          String
  clienteId         String           @unique
  programaId        String
  tierId            String?
  saldoPuntos       Int              @default(0)
  puntosGanados     Int              @default(0)
  puntosCanjeados   Int              @default(0)
  puntosExpirados   Int              @default(0)
  tierActual        String?          // Denormalizado: "Bronce", "Plata"
  updatedAt          DateTime         @updatedAt
}
```

## Motor de puntos de compras confirmadas

`otorgarPuntosPorVenta` recibe tenant, cliente y venta, bloquea la venta confirmada no eliminada y verifica que el cliente pertenece al tenant. No confía en un total enviado desde el cliente. Selecciona el programa activo canónico, ordenado por programaId.

Solo la confirmación de la compra puede originar puntos. La acción de compatibilidad
`acumularPuntosPorCompraAction` consulta el movimiento histórico: devuelve cero si no
existe y nunca acredita con las reglas de un programa posterior. Una devolución
registrada, incluso parcial, impide generar un crédito original tardío. Los reversos
se consultan por separado; la acreditación histórica no representa el saldo actual.

Cálculo: `floor(totalNetoCentavos × puntosPorPeso / 100)`. Ejemplo: 50.000 centavos ($500) con 1 punto por unidad monetaria otorgan 500 puntos, no 50.000. Sin programa o sin puntos aplicables no se crea un movimiento. Se rechazan valores fuera del rango de saldo.

El servicio `acumularPuntosPorCompraTx` usa la transacción de la venta POS confirmada o entrega del pedido. La acumulación no se otorga al crear pedido pendiente, ni al facturar de nuevo una compra ya confirmada. Cualquier falla del ledger aborta la transacción. CDP utiliza un marcador separado; ambos usan el neto.

## Sistema de tiers

La vista consulta los niveles activos configurados y sus umbrales de gasto en centavos y frecuencia. Muestra el nivel registrado del cliente, o «Sin nivel asignado». No recalcula ni promete ascensos, descuentos o envíos gratuitos al confirmar la compra.

## Canje

El programa puede informar puntos mínimos y valor de canje configurados. La UI de consulta **no habilita canje ni manuales**, cambios administrativos o expirar puntos; cashback solo se acredita desde POS bajo gate explícito. Los canjes legacy requieren auditoría propia; no se habilitan por consultar saldo.

## Gamificación y referidos (inventario legacy)

Los modelos de misiones, progreso y referidos permanecen en el esquema; la compra auditada no automatiza misiones, ascensos, recompensas de referido ni acciones de marketing. Las operaciones administrativas y de escritura correspondientes no se ofrecen en esta UI.

## Idempotencia y saldo

`HistorialPuntos.idempotenciaKey` es única por tenant. La compra confirmada usa `COMPRA-{ventaId}`, con lock del cliente para serializar el saldo. Si reintenta la misma referencia y coincide cliente/tipo/venta, devuelve el movimiento existente; un conflicto falla. No asumir que los IDs nuevos de venta son idempotentes.

D2: la devolución registrada y la anulación de una compra acreditada emiten `REVERSO_COMPRA` negativo dentro de la transacción fiscal, sin modificar el movimiento original ni los ganados históricos. El objetivo acumulado usa puntos originales y neto devuelto; el delta es idempotente por origen y movimiento. Si ya gastó puntos, el saldo contable puede ser negativo: saldo utilizable = max(0, saldo); la vista muestra «Puntos pendientes de compensar». Compras posteriores compensan sin deuda monetaria. No se libera cupo de cupón ni se habilita canje legacy.

La reversión CDP es independiente de los puntos. La evidencia real cubre PostgreSQL y rollback fiscal; el evento de reversión se retiene transaccionalmente con flag y licencia explícitos. E2E de devolución con nota de crédito verificado en Chromium/PostgreSQL aislado; al devolver compra gratuita se repone el costo FIFO sin ingreso ficticio, o se omite asiento si el costo verificable también es cero. D3: `CASHBACK-{usoId}` acredita la recompensa persistida, independiente de `COMPRA`; `REVERSO_CASHBACK` ajusta sobre cantidades elegibles históricas, incluso si cambia el programa o se apaga el flag de nuevas compras. El ledger no recalcula valores, permite saldo negativo y retiene eventos de acreditación/reversión transaccionalmente. Historial muestra etiquetas en puntos, sin exponer usoId. Compra + devolución fiscal verificadas en PG desechable; E2E cashback 4/4 verificado con teardown en GitHub Actions. No habilitar canje ni entrega real.

## Server Actions de consulta

| Action | Uso |
|---|---|
| `getProgramaLealtadAction` | Programa activo canónico y tiers activos o null. |
| `getClienteLealtadAction` | ID de cliente; saldo, puntos ganados/canjeados, nivel y programa. |
| `getHistorialPuntosAction` | ID de cliente; últimos 50 movimientos, saldo registrado y referencia de venta en la reversión, sin clave interna. |

Todas requieren `lealtad-programa` y tenant activo; el backend comprueba que cliente y programa pertenecen al mismo tenant. Se distinguen datos ausentes de errores de permiso/validación.

## Evidencia

PostgreSQL verifica el ledger en compra de neto 450 centavos, 4 puntos con ratio 1 por unidad monetaria, con rollback de factura/cupo/CDP si falla el ledger, y entrega de pedido sin duplicación. Chromium comprueba venta neta 135 centavos, un punto y un uso. Datos sintéticos exclusivamente. No cambia el estado de licencias ni activa operación legacy.
