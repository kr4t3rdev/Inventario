# Propuesta de contrato histórico de moneda, escala y FX

**Estado:** propuesta para decisión de Michel, no implementación.
Base validada `2866197611089e19b9f9552737bfe7fdebdcacc5`.
Preserva reglas previamente aprobadas y el servicio documental F1-Rs3
(121 unitarias, 5 PG; no escritores ni migraciones nuevas).
Ver `acreditacion-importes-documentales.md` para contradicciones
históricas y fuentes actuales. No usar producción ni reescribir ventas.

## 1. Invariantes de producto

- Identidad: un hecho por documento venta/retorno elegible. Venta en
  fecha efectiva de entrega `costoVentaFecha`; retorno en su propio
  `createdAt`. Captura posterior nunca desplaza esta fecha ni
  modifica una factura, un cobro o el período contable.
- Total documental tras descuento manual/cupón (una vez), incluye
  ventas a crédito. Retorno propio separado en magnitud positiva;
  neto resta devoluciones del período. Ticket = ventas positivas
  / documentos positivos antes de devolución, no cobros.
- Documentos mixtos con producto: contar documento una vez, importe
  total documental completo solo acreditado como tal. Ingreso de
  mercancía separado solo si existe desglose verificable. No
  atribuir residuo a mercancía/servicio/impuesto/transporte. Los
  componentes sin prueba son N/D, no cero; no dividir un ticket.
- Unidades producto/unidad histórica compatible, no resuelve dinero.
  Cobertura de documentos seleccionados no certifica historia
  completa; ausencia de fecha/turno sigue diagnosticada.

## 2. Escalas y aritmética exacta (recomendación A)

Guardar importe como entero no negativo en unidad de escala explícita.
Ej.: amountMinor=1234, scale=2 -> 12.34; scale=0 -> 1234. No
sumar números crudos de distinta escala. No usar Number ni inferir
escala de código de moneda, símbolo, monto, fecha o configuración.

- Writers modernos que documentan centavos CUP: escala 2 (una unidad
  menor = 0.01). El contrato histórico de Venta es contradictorio;
  no aplicar 2 universalmente retroactivo. Retornos acreditados
  ya documentan moneda y total Int centavos. Otra moneda/escala
  requiere contrato writer propio explícito, no asumir catálogo.
- Escalas de documento explícitas de 0–18 (límite de E3a), verificar
  dominio de writer/columna. Mantener cantidad exacta como integer
  decimal string en DTO y tipo decimal entero acotado en DB
  (p. ej. NUMERIC(38,0), validar rango antes de insertar).
- Agrupar originales por moneda y escala acreditadas. Si hay escalas
  diferentes de misma moneda, mostrar desglose y normalizar
  exactamente a la mayor escala para subtotal compatible, mediante
  potencia de 10 entera; nunca agrupar por raw. Si falta escala,
  cifra afectada N/D. Caso 1234@2 + 100@0 = 11234@2, no 1334.
- Moneda funcional analítica: capturar código histórico del
  documento y escala 4 como propuesta (alineada con precisión del
  ledger, no afirmando equivalencia de sus importes). Conversión
  exacta racional, conservar numerador/denominador, separar monedas
  funcionales distintas incluso si cambió configuración del tenant.
- Propuesta de presentación: HALF_UP simétrico respecto de signo
  (mitad alejándose de cero) una vez por subtotal final, a 4
  decimales funcionales; opcional formato de usuario de 2 decimales
  únicamente en UI, no encadenar redondeos. Ticket se conserva como
  ratio exacto y se redondea una sola vez al mostrar. No modificar
  asientos, saldos o diferencias cambiarias por redondeo analítico.

Ejemplos: USD 100 minor@2, tasa 33/8 CUP por USD, CUP escala4:
100*33*10000/(8*100)=41250 minor -> 4.1250 CUP exacto; a 2
decimales 4.13, sin cambiar dato. Tres ventas de USD 1 minor@2,
tasa 1/3 sintética, cada una 100/3 minor CUP@4; exacto agregado
100 minor -> 0.0100 CUP, no 0.0099 por redondeo precoz.
Neto -0.0050 a dos decimales -> -0.01. Tasa de este ejemplo
racional sintético, no una tasa histórica inventada.

Alternativa B: escala fija2 para todo simplifica UI pero pierde
precisión y fuerza reinterpretación histórica; no recomendable.
Alternativa C: mantener solo ratio exacto sin redondeo de
presentación; máxima trazabilidad, UI más compleja. A conserva
exactitud y ofrece convención visual explícita.

## 3. Evidencia FX y cronología (recomendación)

Tasa directa unidad mayor funcional por unidad mayor original.
Persistir ratio positivo exacto reducido (tasa Decimal leída como
string, no Number; límite de precisión según columna real), id de
tasa, par, vigencia, publicación/registro y valor capturado.
`exchange-rate-provider.ts:getRateAsOf` actualmente convierte
Decimal a Number y ordena por vigencia/createdAt/id; no usar ese
retorno para acreditación exacta ni consultar retrospectivamente
para decidir qué se aplicó. `functional-valuation.ts` usa precisión
4 y fallback de fecha; no reutilizar fallback para este contrato.

- `effectiveAt` documento: momento real del hecho (no fecha actual).
  `rateEffectiveAt <= documentEffectiveAt`, `rateRecordedAt <=
  documentEffectiveAt` para tasa efectivamente disponible en
  ese instante; nunca seleccionar tasa registrada después solo por
  haber sido retrodatada. Captura de snapshot en transacción real.
  `capturedAt` fecha real de captura; histórico importado hoy no
  se antedata. `sourceRecordedAt` histórico solo si respaldado.
- Identidad verificable documento/tenant/par/escala/procedencia.
  Copiar evidencia exacta no referenciar solo una tasa que pueda
  editarse. Sin tasa, operación legítima no se bloquea por el
  reporte: guardar original y estado FX N/D, alertar diagnóstico.
  No relajar validaciones financieras existentes.
- Misma moneda: identidad exacta reescala sin tasa, código/escala
  históricos acreditados. Moneda distinta, incluido monto cero:
  no atribuir tasa ni funcional si falta evidencia (regla E3a).
- No usar tasa factura default1, valor de cobro/conciliación,
  catálogo actual, triangulación o tasa inversa no acreditada.
  Retorno usa fecha propia y su propia evidencia histórica; copiar
  tasa de factura origen no acredita aplicabilidad documental a
  devolución. No recalcular ni cambiar diferencias cambiarias.
- Alternativa: bloquear venta cuando falte tasa da 100% cobertura
  futura pero cambia operatividad; no recomendar para analítica.
  Alternativa: reconstruir tasa por catálogo as-of histórico
  es rápida, pero falsea evidencia aplicada; rechazar.

## 4. Snapshot lógico propuesto (sin DDL)

Entidad separada append-only por tenant/documento/tipo/versión,
preferible a columnas mutables en Venta/Factura: no contamina
contrato previo, distingue captura y conciliación. FK explícitas
según tipo; relación uno a uno de versión activa y unicidad de
intento/evidencia por documento. Revisar límites/retención y
política de anulación, no cascadas que borren historial sin acuerdo.

- Identidad: snapshotId, tenantId, SALE|RETURN, documentId,
  saleId, contractVersion, revision, supersedesId opcional.
- Fecha: documentEffectiveAt, capturedAt, sourceRecordedAt,
  referenceKind/id y fingerprint canónico de versión/evidencia.
- Origen: scope PRODUCT_ONLY|MIXED|UNVERIFIED, originalCurrency,
  originalScale, totalMinor, componente mercancía bruto/neto
  acreditados, combinedDiscountMinor, taxMinor, transportMinor,
  servicios/otros solo explícitos; null=no acreditado.
- FX: functionalCurrency histórico, functionalScale, rateNum,
  rateDen, rateEffectiveAt, rateRecordedAt, rateSourceRef,
  conversionRef/fingerprint, basis SAME_CURRENCY|DOCUMENTARY_RATE,
  valor racional derivado verificable (no rounded amount como prueba).
- Estados independientes de original/componentes/FX:
  ACCREDITED | NOT_AVAILABLE | CONFLICT; razón tipada por métrica.
  No poner valores N/D como 0. Nueva revisión histórica auditada,
  nunca sobreescribir snapshot o retornar fecha distinta al documento.

Propuesta enum de fuente (no equivalen solo por nombre):
`WRITER_DOCUMENT_SNAPSHOT_V1` (captura transaccional moderna);
`LEGACY_RETURN_EXPLICIT_MINOR_V1` (campos total/moneda/centavos,
   propia fecha y vínculo, solo original);
`HISTORICAL_VERSIONED_DOCUMENT_EVIDENCE_V1` (copia archivada
   identificable que prueba versión/escala/fecha/moneda; revisar);
`DOCUMENTARY_FX_SNAPSHOT_V1` (par/tasa/vigencia/captura ligados
   al documento); `UNRESOLVED`, `CONFLICT`.
Asiento crédito y factura pueden corroborar evidencia pero no
por sí solos certificar escala ni fecha. Conciliación de cobro,
configuración vigente, default1 y números coincidentes no son
fuentes acreditadas para reconstruir moneda o tasa.

## 5. Migración/conciliación segura y criterios de aceptación

1. Migración aditiva de estructura vacía, sin backfill e independiente
   de ledger. Ensayar copia aislada (migraciones exactas; verificar
   conteos y hashes documentos/saldos/fechas antes/después).
2. Instrumentar writers legítimos en la misma transacción de
   confirmación efectiva, no en pedido/registro previo ni al cobrar:
   POS/web+móvil, pedido/entrega, ofertas, devolución, reparación.
   Capturar exacto contrato real; casos mixtos no asumir reparto.
   Idempotencia: misma evidencia -> misma versión, no duplicar;
   evidencia diferente -> conflicto/auditoría sin mutar original.
3. Diagnóstico histórico read-only en copia anonimizada: seleccionar
   identidad/fecha, verificar versión/moneda/escala de evidencia,
   conciliar importes/componentes si completos, verificar tasa y
   cutoff. Clasificar por métrica ACCREDITED/N_D/CONFLICT, presentar
   conteo y referencia; ninguna fecha/monto/tasa corregida por
   heurística (incluida tasa as-of por fecha de antigua venta).
   Revisión humana de excepciones antes de anexar evidencia.
4. Añadir revisiones acreditadas solo con aprobación específica,
   con capturedAt real, origen/provenance guardados y sin backfill
   de Venta, Devolucion, Factura, Asiento, saldos o stock. Si no
   hay respaldo inequívoco, permanecer N/D.
5. TDD: cada writer fixture de total post-cupón/crédito, retorno
   fecha propia, mixto y componentes, moneda/escala distintas,
   tasas exactas vs ausentes/retrodatadas, repetición/rollback,
   revisión histórica. SQL sintético confirma misma tx y fechas;
   lector selecciona versión acreditada, agregados exactos,
   cobertura/known vs N/D. Ninguna comparación con pesos inferidos.
6. PRs <200 líneas por corte: contrato/tipos → schema+SQL/guard
   → writers por ruta pequeños → conciliación diagnóstica y
   revisión → lectores + agregación → pruebas integradas → UI
   cuando contrato externo aprobado. No publicar, migrar ni
   integrar sin aprobación separada y CI/QA final.
