# P0-04 — Identidad y procedencia de reposiciones

## Corte identidad 01 — identidad del producto y códigos únicos

Base 3e0913f90 (tren #657–662). `Producto` tiene unicidad por tenant de SKU, código interno y código negocio, todos anulables. SKU nulo no es clave de agrupación. `auto` y `sumar_stock` conservan el ID elegido y su SKU; no se modifica esa política. `nueva_instancia` explícita continúa admitida por el esquema Zod, modelo de restock y el formulario web; no se halló ruta móvil directa de restock en el backend. No se cambia la API ni se elimina el diálogo.

RED PostgreSQL 17: la prueba con código interno real y SKU no nulo falla al confirmar `nueva_instancia` con «Ya existe un registro con estos datos únicos». El helper copiaba el código único del padre. Las dos pruebas del helper revelaban el contrato obsoleto. La prueba normal y SKU nulo pasó desde el inicio (caracterización, no RED). GREEN: la instancia nueva no hereda el código interno; queda nulo, conserva parentesco explícito y puede recibir un identificador propio después. No se inventan SKU ni códigos; la clave idempotente devuelve el mismo hijo y no duplica compra/Kardex. Padre conserva saldo, SKU y código interno. 7/7 PG, 57/57 unitarias/UI, TypeScript focal y lint aprobados. Diff check con CRLF reconocido para preservar el archivo legado. Sin migración.

## Siguiente corte: procedencia técnica de compra de reposición

- En la base desechable, consulta de solo lectura sobre tenants sintéticos r01: 10 compras RESTOCK, 0 con lote del producto. No representa producción. `Lote` carece de FK a `CompraProducto`; el FIFO actual no tiene fuente RESTOCK explícita.
- No copiar `4ff3bcde7` entero: retira `nueva_instancia` y reemplaza una regla de fuentes SQL. El nuevo lote interno debe vincular la compra, tenant y producto, uno por compra; fecha y costo unitario histórico en moneda funcional, sin doble conversión. No implica lote comercial ni vencimiento.
- Próximo corte: esquema aditivo, FK compuesto, exclusión de fuentes incompatibles, preservación estricta de las tres fuentes anteriores y de los controles de factura-recepción. Migración primero en copia desechable con prueba de upgrade; no reconstruir histórico por nombre o SKU nulo.
- Posteriormente: crear lote + consumo FIFO + retorno como recorrido coherente, comprobar reintento, rollback y no descontar disponibilidad dos veces. Revisar anulación de CompraProducto y exclusión de lotes anulados antes de integración. No activar el escritor de lotes nuevo sin consumidor FIFO listo.

## Corte identidad 02 — contrato de procedencia RESTOCK

Base abf5db9eb. RED de contrato: en PostgreSQL con 239 migraciones, las cuatro columnas de procedencia no existían. GREEN inicial con migración 20261222174500: FK compuesto tenant/compra/producto, un lote por compra, costo y moneda persistidos, FK tenant/compra/lote en asignación, cuatro fuentes mutuamente excluyentes conservando literalmente las tres cláusulas anteriores. Guardas impiden asignar lote RESTOCK como compra directa y mutar evidencia de procedencia.

RED adicional: en la base actualizada era posible crear lote RESTOCK para compra REGULAR y una fuente de apertura que apuntara al mismo lote. Segunda migración 20261222174600 conserva el historial de la primera y bloquea ambas rutas, además de reclasificación de compra vinculada. No se añadió backfill, ni se activó ningún escritor de lotes nuevo.

- Upgrade real 239 → 241 sobre PostgreSQL 17 desechable, 0 migraciones fallidas, segundo migrate deploy sin pendientes. Prisma validate y generate 7.10.1 aprobados; después de pruebas, las filas persistentes de lotes y asignaciones legacy mantienen restockId nulo.
- 6/6 pruebas de esquema e integridad (tres RED de alcance), 25/25 PG incluyendo compra/recepción, apertura, reposición y devoluciones previas; 66/66 unitarias FIFO más 3/3 AS-03; tipos focales y lint aprobados.
- El esquema aún no consume RESTOCK ni prueba su flujo de negocio: pendiente escritor y asignador, valoración histórica, devolución y anulación. No desplegar escritor aislado. Los resultados no autorizan ejecutar ninguna migración sobre producción.

## Corte identidad 03 — consumidor FIFO y valoración RESTOCK
- RED dos pruebas PostgreSQL: una venta de cuatro con reposición anterior/factura/reposición posterior solo asignaba una línea; dos ventas concurrentes sobre un lote de tres no consumían ninguna unidad. GREEN: lote técnico compite por fecha con las tres fuentes existentes, excluye compra anulada/eliminada, bloquea lotes del tenant/producto en orden antes de sumar asignaciones, y registra costo/moneda/fecha histórica, sin descontar dos veces el saldo del lote.
- La valoración exige identidad compuesta de lote/compra/producto de la venta y snapshot FX verificable. Una venta de cuatro cuesta 370 incluso tras cambiar el costo actual a 1500; una huella válida vinculada a otro producto se rechaza. Dos ventas de dos unidades sobre tres asignan 2+1, sin usar lote anulado. 34/34 PG, 66/66 FIFO y 3 AS-03; tipos/lint verdes.
- Sin nuevo escritor, sin migración adicional. Pendiente retorno y anulación de compra RESTOCK; mantener escritor desactivado hasta completar dichos recorridos.

## Corte identidad 04 — reversión de asignación RESTOCK
- Base c2cc77a77. RED 2 PostgreSQL: devolución de una unidad de factura más antigua (100) y lote RESTOCK posterior (80) devolvía costo 80, por fecha legacy 1970; asignación con huella válida del producto equivocado también se eliminaba al devolver.
- GREEN: RESTOCK conserva la fecha real de su lote en orden de devolución; misma validación de identidad y snapshot para venta/restauración, antes de escribir. Devolver parcial conserva la huella y el costo restante; el siguiente consumo libera disponibilidad una sola vez, sin incrementar cantidadDisponible del lote. Asignación ajena intacta al rechazar.
- 36/36 PG incluyendo devoluciones anteriores, 66/66 unitarias FIFO y 3/3 AS-03; TypeScript/lint verdes. No migración adicional. Pendiente bloqueo/anulación de compra RESTOCK y escritor transaccional del lote; la prueba invoca el servicio real de restauración, no el flujo completo de nota de crédito RESTOCK.

## Corte identidad 05 — protección ante anulación ficticia
- Base 8fb759f6d. El DELETE móvil legacy borraba lógicamente CompraProducto sin tocar stock, Kardex o gasto; la anulación web existente opera sobre CompraDocumento (otro modelo). RED: cuatro status HTTP erróneos y falta de CAS en el regular; PostgreSQL aceptaba estado ANULADA y borrado lógico sin compensación en RESTOCK.
- GREEN: DELETE legacy responde 409 a RESTOCK y compras con gasto/CxP, conserva eliminación de registros REGULAR sin impacto con CAS completo por tenant y efectos; una carrera devuelve CONFLICT. La migración local 20261222182600 protege RESTOCK históricos y nuevos frente a borrado lógico, anulación por simple UPDATE o reclasificación; no bloquea cambios de estado de pago. No simula una reversión que no existe.
- 18/18 unitarias API, 25/25 PG (schema, reposición, FIFO, anulación/reemplazo anterior), tipos/lint verdes. Upgrade 241→242 en PostgreSQL desechable y segundo deploy sin pendientes. Sin datos reales.
- **Límite:** no se ofrece todavía una nueva acción de anulación RESTOCK: exige transacción explícita que compense gasto/pagos/CxP, saldo físico, Kardex, costo y fuente FIFO, y no puede borrar procedencia histórica ya consumida. Hasta implementarla, conservar la barrera, no cambiar estado manualmente. El escritor de lotes debe continuar siendo local hasta que se valide su recorrido y se acuerde la política de reversión.
