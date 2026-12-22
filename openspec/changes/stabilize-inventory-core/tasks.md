# Tasks — Estabilización P0

Base revisada: `origin/main` en `f7f62dc3` (Prisma 7.10.1). [Resumen comparativo y mapa de las diez rondas](resumen-comparativo.md). Los checks cerrados acreditan solo el alcance indicado.

## 0. Evidencia y línea base

- [x] 0.1 Conservar referencia de la auditoría inicial en `096a573e3` (95 + 52 pruebas focalizadas históricas).
- [x] 0.2 Contrastar el plan local, ambos worktrees OpenSpec y el tren integrado #594–609. Verificar equivalencia de árbol R01 y registrar diferencias de esquemas, contratos y migraciones.
- [x] 0.3 Identificar las correcciones ya integradas: persistencia multilínea preexistente; reposición normal con SKU estable, suma concurrente, Kardex e idempotencia en #608–609. Referenciar el CI de main y las cinco pruebas PostgreSQL de R01; no extrapolar a todo el P0.
- [ ] 0.4 Antes de implementar, fijar SHA actualizado desde `origin/main` en un worktree nuevo. Inventariar escritores/lectores, restricciones, triggers y contratos de compras, producción, mermas, ajustes, conteos, devoluciones, anulaciones, apertura, ofertas, POS, móvil, reportes y OpenAPI.
- [ ] 0.5 Preparar PostgreSQL aislado sobre Prisma 7. Registrar suites, tipos, lint, build y fallos preexistentes; no reutilizar migraciones de la rama Prisma 6.

**Regla transversal:** RED de comportamiento → GREEN mínimo → REFACTOR verde, con comando, resultado y SHA. Si el caso ya pasa desde main, registrar caracterización, sin fabricar RED. Cortes revisables de <400 líneas incluyendo pruebas y migraciones; no publicar fases intermedias con carreras o efectos parciales. No hacer push, merge ni tocar producción sin autorización correspondiente.

Implementación iniciada: [matriz inicial, ejecución y evidencia RED/GREEN](conciliacion-primer-corte.md).

## 1. P0-01 — Autoridad y conciliación (siguiente)

- [ ] 1.1 Entregar matriz de rutas por tenant, producto, unidad, ubicación, fuente de lectura, escrituras, Kardex, FIFO, reservas, transacción y prueba. Empezar por `Producto.stock`, `StockUbicacion`, detalle por hoja y consumidores de móvil/reportes. Documentar su semántica y proponer fuente de autoridad; no cambiarla todavía.
- [x] 1.2a Implementar reporte **de solo lectura** sobre saldo actual y Kardex observado hasta el corte de la transacción, sin sumar detalle al agregado. Validar con PostgreSQL aislado y fixtures sintéticos.
- [ ] 1.2b Ejecutar en copia representativa anonimizada y certificar aperturas/cobertura histórica; interpretar diferencias de proyecciones y reservas. No reparar datos automáticamente.
- [x] 1.3a Corregir la salida de ofertas confirmada en PostgreSQL, con Kardex por línea, FIFO sin duplicación y rollback.
- [ ] 1.3b Caracterizar las otras rutas de la matriz según el informe en sombra. Verificar traslados, reservas, reversos, aislamiento y apertura. Ningún cambio de fuente o cutover hasta aceptar el informe.
  - [x] 1.3b.1 Vales: POST y Server Actions, compensación por hoja y costo histórico, rollback y carrera de anulación; [evidencia](evidencia-vales-p0-01.md).
  - [x] 1.3b.2a Paridad de consultas y edición de vales, permisos, alcance y estado; [evidencia](evidencia-vales-p0-01.md).
  - [x] 1.3b.2b.i Diagnóstico histórico de vales y movimientos huérfanos de solo lectura; [evidencia](evidencia-vales-p0-01.md).
  - [ ] 1.3b.2b.ii Ejecutar el diagnóstico en copia representativa anonimizada (producción sin vales al 22/12/2026); no corregir sin trazabilidad y autorización.
  - [x] 1.3b.3a Matriz inicial traslados/reservas; cancelación móvil CAS completo, conflicto de disponibilidad 409 y caracterización parcial; [matriz](matriz-traslados-reservas.md).
  - [x] 1.3b.3b.i Permisos de gestión en crear/editar/cancelar web/móvil y validación de referencias cambiadas; [matriz](matriz-traslados-reservas.md).
  - [x] 1.3b.3b.ii Disponible PV y matriz de cuatro topologías (completada y parcial, reversión web/móvil), con reservas; [matriz](matriz-traslados-reservas.md).
  - [x] 1.3b.3b.iii Validación acumulada de SKU repetido por solicitud y ubicación, sin fusionar documentos; [matriz](matriz-traslados-reservas.md).
  - [x] 1.3b.3b.iv Guard de referencias históricas en edición/recepción/reversión y documentos ambiguos; [matriz](matriz-traslados-reservas.md).
  - [x] 1.3b.3b.v Lecturas web/móvil con producto/extremos del tenant y paginación coherente; [matriz](matriz-traslados-reservas.md).
  - [x] 1.3b.3b.vi.a Movimientos nuevos, edición y reversión exacta por hoja certificada.
  - [x] 1.3b.3b.vi.b.i Informe de historial no certificado para vales/traslados (solo lectura; 6 pruebas PostgreSQL).
  - [ ] 1.3b.3b.vi.b.ii Ejecutar en copia representativa anonimizada; pendiente disponibilidad.
  - [x] 1.3b.4a Mermas: espejo físico transaccional y secuencia de Kardex en ediciones sucesivas; [evidencia](evidencia-mermas-p0-01.md).
  - [x] 1.3b.4b.i Mermas: CAS edición/anulación y movimientos/reversión exacta por hoja certificada.
  - [x] 1.3b.4b.ii Mermas: permisos en web/móvil y filtro de referencias históricas por tenant.
  - [x] 1.3b.4b.iii Mermas: diagnóstico histórico de solo lectura, incluyendo anulaciones con evidencia.
  - [ ] 1.3b.4b.iv Validar las mermas históricas sobre copia representativa anonimizada.
  - [x] 1.3b.5a Ajustes manuales: origen del documento, CAS de saldo, referencias del tenant y reversión exacta por hoja.
  - [x] 1.3b.5b Conteos físicos:
    - [x] Conciliación: ubicación y productos del tenant, finales no ambiguos y Kardex por hoja real (evidencia-ajustes-conteos-p0-01.md).
    - [x] Aperturas concurrentes/alcances superpuestos: transacción serializable, agregado excluye sus hojas, hojas distintas permitidas.
    - [x] Carreras de apertura frente a alta/anulación manual de ajustes: misma garantía transaccional serializable; conserva CAS y compensaciones.
    - [x] Conciliación obsoleta por movimientos: lock de saldos, verificación del teórico y Kardex, rechazo atómico y recuento.
    - [x] Saldos legacy sin desglose: apertura y conciliación por hoja exigen igualdad de físico y reservado agregado/detalle.
    - [x] Capturas: referencias válidas del tenant y ubicación, segunda captura con primera completa y autor distinto, conciliación con dos cantidades reales.
    - [x] Diagnóstico histórico de ajustes manuales y conteos: referencias, autores, espejos y Kardex por línea; reporte solo lectura.
  - [ ] 1.3b.5c Ejecutar diagnóstico histórico de ajustes y conteos sobre copia representativa anonimizada; no aplicar correcciones automáticas.

## 2. P0-04 — Procedencia de reposición e identidad histórica

- [x] 2.1 Reutilizar la corrección de #608 para SKU estable en reposición normal; no volver a portar `25f0794d1` ni la suma/Kardex duplicados de Server, salvo regresión demostrada.
- [x] 2.2 Política conservadora: SKU nulo no identifica ni agrupa; lote interno no equivale a lote comercial. Conservar `nueva_instancia` explícita, corrigiendo duplicación de código interno; no copiar códigos únicos. Verificar contrato web y modelo (evidencia-identidad-lotes.md).
- [ ] 2.3 Caracterizar y portar selectivamente la procedencia de `4ff3bcde7` sobre Prisma 7. Probar una compra de reposición → un lote → asignación FIFO histórica → devolución/reverso sin duplicación; rollback si falla lote/contabilidad. Diseñar una migración nueva sobre las restricciones vigentes y probar upgrade, no copiar SQL existente.
  - [x] 2.3a Esquema RESTOCK aditivo y fuente exclusiva: FK tenant/compra/producto/lote, costo y moneda persistidos, no mezclar fuentes; validar upgrade 239→241.
  - [ ] 2.3b Integrar creación de lote, consumo FIFO y valoración/reversión; no activar escritor antes del consumidor.
  - [x] 2.3c Corregir pagos y deuda RESTOCK según moneda funcional, evidencia FX e identidad de cuenta, con regresiones PostgreSQL.
  - [x] 2.3d Validar coherencia de modalidad/estado/pago RESTOCK y rechazo sin efectos.
  - [ ] 2.3e Definir y probar reversión operativa física y financiera antes de desplegar el escritor; mantener protección de anulación ficticia.
    - [x] 2.3e.1 Persistir snapshot prospectivo de reversión con estado anterior/posterior y Kardex por hoja; no reconstruir históricos.
    - [x] 2.3e.2 Validar elegibilidad bajo bloqueo y detectar incluso efectos neto cero; no exponer todavía acción.
    - [x] 2.3e.3 Motor interno de compensación física y financiera serializable, guard SQL, rollback y doble anulación.
    - [x] 2.3e.4 Endurecer prueba persistida por hoja y terminalidad financiera, diagnóstico de anulación y acción web/móvil existente con permisos; PG y contratos de rutas.
    - [ ] 2.3e.5 Certificar recorrido navegador/móvil y contrato v1/SDK, pruebas integrales y staging dentro del bloque 6.
- [ ] 2.4 Inventariar fragmentación y compras RESTOCK sin lote. Ensayar mapeo de solo lectura con vínculos y documentos comprobables, SKU nulos y casos ambiguos; no fusionar por nombre ni reasignar históricos sin autorización.
  - [x] 2.4a Diagnóstico SQL de solo lectura por compra, con vínculos explícitos, alertas de gasto/Kardex/lote/FIFO, aislamiento por tenant y pruebas sintéticas.
  - [ ] 2.4b Ejecutar diagnóstico sobre copia representativa anonimizada; evaluar evidencia y proponer tratamiento de casos ambiguos sin cambiar datos.

## 3. P0-02 — Certificación de ventas y FIFO

- [x] 3.1 Caracterizar venta de dos SKU con lectura posterior, descuento exacto, rollback de segunda línea, duplicados, cantidad inválida, conversión y venta individual.
- [x] 3.2 Comparar POS, pedido, oferta y móvil, facturas y reportes (matriz focal; certificación monetaria/E2E pendiente en 4 y 6). Verificar que no se sume cabecera más líneas y que el coste histórico use asignaciones, incluidas devoluciones posteriores al corte.
- [x] 3.3 Detectar ventas sin detalle. Reconstruir solo si hay evidencia verificable; listar las irrecuperables. No imputar precios o costes actuales a un documento histórico.

## 4. P0-03 — Concurrencia transversal y precisión separada

- [x] 4.1 Dar por cubiertos, para reposición en main, los casos +20/+30, reintento idéntico y concurrente, ausencia de clave y conflicto de huella. Conservar una sola tabla y el UUID obligatorio de #609.
- [ ] 4.2 Ampliar la matriz con conexiones reales y barrera determinista: última unidad entre dos ventas, venta vs traslado/ajuste, traslados cruzados, compras/restock sobre el mismo producto. Verificar orden de bloqueos, reintentos acotados y ausencia de efectos parciales.
- [ ] 4.3 Rescatar de Server y revalidar sobre Prisma 7 pruebas de fallo de pago/contabilidad, aislamiento de la misma clave entre empresas y revocación de permiso antes de recuperar el recibo.
- [ ] 4.4 Auditar precisión como corte independiente (`23d4e79c3`, `1711f4699` como referencia): contrato de moneda/centavos, costo fraccionario, conservación del total en Kardex y contabilidad, múltiples líneas por origen, devoluciones, negativos y reportes. Antes de cambiar tipos, medir casts, locks, conversiones de clientes y reversión con datos representativos.

## 5. Criterios de salida

- [ ] 5.1 Ejecutar suites completas, PostgreSQL, tipos, lint, build y compatibilidad OpenAPI por corte. Distinguir pruebas nuevas de evidencia previa.
- [ ] 5.2 Probar migración candidata sobre base limpia y copia representativa anonimizada; conciliar cantidades, valor FIFO y contabilidad, y validar reversión. No introducir otra tabla de idempotencia, un ledger paralelo ni un backlog de reparaciones automáticas.
- [ ] 5.3 Documentar discrepancias residuales y aprobar por separado conciliación, migración y activación. Mantener `add-multichannel-commerce` bloqueado hasta completar P0.
