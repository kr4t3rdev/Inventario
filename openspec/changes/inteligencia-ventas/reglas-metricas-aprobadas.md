# Reglas de métricas ratificadas por Michel — próxima fase

La decisión posterior ratifica las cinco reglas de
decisiones-metricas-pendientes.md. No cambiar el proposal/spec original.
Base de trabajo 994c11d7; el servicio documental y los lectores ya
tienen 60/60 unitarias, 3/3 PG sintéticas, ESLint y TSC de aplicación.
F1-P0 neutral aún pendiente de RED. Las reglas siguientes son contrato
aprobado, no métricas implementadas o resultados de datos reales.

## Decisión explícita

1. Facturación total documental tras descuentos/cupones incluyendo
   crédito; impuestos y transporte separados del ingreso mercancía.
2. Monedas originales separadas y consolidación solo tasa histórica
   acreditada, sin tasa N/D.
3. Ticket medio ventas positivas después descuento antes devoluciones /
   documentos positivos; devoluciones y neto periodo separados.
4. Unidades agrupadas producto y unidad compatible, no sumar piezas/kilos;
   sin conversión histórica N/D.
5. Promedio jornada días por PV con apertura observada incluyendo cero
   ventas, cobertura incompleta explícita, sin evidencia N/D.

Se conservan D1/D2/D3/D6 anteriores: fecha efectiva local acreditada,
retorno en su propia fecha, sin retrotraer ni inventar fecha, exclusión
de anulaciones y apertura desconocida si falta evidencia. No sumar
dos veces cabecera/servicios o descuentos ya aplicados. No usar el
precio de catálogo actual, tasa vigente/por omisión, cobro posterior,
ni dar por pagada una venta por ser documentalmente efectiva.

## Ejemplos sintéticos para criterios de aceptación

- Mercancía 100, descuento 10, transporte 5, impuesto 8:
  facturación documental 103, ingreso mercancía 90, componentes
  transporte 5 e impuesto 8 separados. Si crédito, la venta efectiva
  conserva importe aunque no cobrada. El total documental ya incorpora
  descuento; no volver a restarlo. Un campo ausente no es cero.
- 100 CUP y 10 USD con FX documental 120 CUP/USD acreditado en cada
  operación: consolidado 1,300 CUP. Sin evidencia FX de USD10, mostrar
  originales y consolidación N/D; no elegir una tasa de cobro.
- Ventas positivas después descuento 100 y 200; devolución de otra
  fecha 50 ahora: ticket de venta (100+200)/2 =150, devoluciones 50,
  neto período 250; no usar neto/2 =125 como ticket. Período solo
  devolución: 0 ventas positivas, ticket N/D, neto negativo si está
  acreditado. No introducir redondeo económico nuevo sin contrato;
  preservar numerador y denominador exactos antes de presentación.
- Producto A unidad compatible piezas: 3 vendidas y 1 devuelta =2
  netas. Producto B unidad kg: 2 vendidas; no sumarlas en «4 unidades».
  Si falta unidad histórica o conversión compatible demostrable, N/D
  para ese grupo; no recurrir a catálogo actual. Conservar evidencia
  de cantidad normalizada de la línea y unidad original si consta.
- PV A tres días con turno documentado, 2 ventas+1 venta+0
  ventas: 3/3 =1 documento por día observado, muestra 3 días,
  cobertura NOT_CERTIFIED. Un cuarto día sin evidencia queda
  desconocido y no entra al denominador; sus ventas se informan
  aparte, no se pierden. PV B con ningún día observado: promedio
  N/D, incluso con ventas. No globalizar denominador entre locales.
  El promedio por jornada es descriptivo parcial, no certificación
  de toda la jornada ni autorización para tasa económica por hora.

## Límite del alcance ratificado

D4/D5 tienen semántica aprobada; quedan por acreditar fuentes/FX y
compatibilidad de cada documento con el contrato. No se inventa una
regla de desglose para cabecera mixta con servicios, ni tratamiento
histórico sin evidencia, impuesto/transportes sin fuente separada,
funcional sin registro o retorno sin valor acreditado. Se inicia
por fuentes puras/documentales acreditadas, no por importe de un
documento mixto cuyo desglose no sea demostrable. D7: unidades
compatibles aprobadas, aún pendiente almacén, categoría, vendedor,
atribución de descuentos entre líneas y dimensiones del retorno.
D8 y D9: comparativas, período parcial equivalente, umbrales de
recurrencia/confianza y recomendaciones no ratificados aún. No inferir
que una venta fuera de turno demuestra que la jornada estuvo abierta;
promedio por PV se etiqueta observada y evidencia incompleta.
No introducir cálculo de beneficio/margen antes de acreditar
valoración funcional y restitución FIFO; no simulación ni estimación.

## Secuencia TDD propuesta, independientes y <200 líneas cada una

- P0. DTO neutral probado (63/63 focal en su corte). Conteos documentales separados,
  duración observada por PV y N/D (null) de hora sin evidencia, scopes de
  diagnóstico explícitos y JSON serializable. RED antes de crear fuente.
- E1a. Núcleo puro de monto documental exacto por moneda probado (sin DB):
  venta efectiva positiva, crédito incluido, devolución propia fecha,
  originales por moneda y neto separado; tipos exactos, sin Number
  para sumas fuera de precisión. No inferir componentes si no constan.
  Fixtures de suma, retorno sin venta, cero neto y monto faltante.
- E1b. Composición de componentes documentales acreditados:
  facturación, mercancía neta, impuestos, transporte por separado;
  no aplicar descuento dos veces; bloquear desglose si evidencia
  ausente o inconsistente. Fixtures puros, no leer importe real.
- E2. Ticket medio exacto por moneda, ventas positivas antes de
  devoluciones / count positivo; denominador 0 N/D, preservar
  racional/céntimos con política de redondeo pendiente de presentación.
- E3a. Unidades puras por producto y unidad compatible acreditada;
  cantidades vendida/devuelta/neta, sin conversión por inferencia.
  E3b posterior proyección Prisma de snapshots/retorno y PG sintética.
- E4a. Promedio documental observado por PV/día, incluyendo días con
  turno y cero ventas, ventas de días sin evidencia aparte; N/D sin
  denominador, coverage NOT_CERTIFIED siempre. E4b posterior promedio
  económico solo cuando numerador/moneda tengan evidencia comparable.
- E5a. Consolidación funcional exclusivamente con evidencia histórica
  documentada y N/D ante cobertura incompleta. Contrastar
  fuentes canónicas de devengo antes de leer/modelar portadores FX;
  no usar reconciliación de cobro ni conversión por omisión.
- E6. Adaptar lectores de monto/FX y unidades por cortes independientes;
  PostgreSQL desechable con fixtures sintéticas y contraste de writers
  en otra etapa. Mantener alcance, diagnóstico y no alterar payload
  público. Después evaluar servicio ampliado y, solo autorizado,
  interfaz/endpoint.

Las fechas y cantidades no acreditadas siguen como excepciones
no asignables al período. Sin datos reales, instalación, commit,
publicaciones ni cambios de permiso/SDK.

Estado E1a: 69/69 focal acumulado, seis pruebas nuevas; 161 líneas
fuente/test, ESLint focal exit 0. Importe acreditado en unidad menor
entera, BigInt interno y strings serializables. Cobertura COMPLETE,
INCOMPLETE o NO_DOCUMENTS; total por tipo N/D ante monto/moneda
ausente, subtotal conocido no se confunde con total. No certifica
proyección fuente ni escala de cada documento. E1b siguiente.

## E1b: contrato puro de desglose (probado)

Alcance exclusivamente documento de venta ya acreditado como
PRODUCT_ONLY. El total documental exigible, en unidad menor entera
por moneda original, es dato propio; no recalcularlo a partir de
componentes ni reducirlo otra vez por descuento/cupón. Entrada:
moneda acreditada, total, subtotal bruto de mercancía, descuento
combinado manual+cupón, impuesto y transporte. Todos explícitos,
no negativos y normalizados. Si se verifican descuento <= subtotal
y subtotal − descuento + impuesto + transporte = total, separar
mercancía neta antes de devoluciones y componentes. Caso ejemplo:
10000 − 1000 + 800 + 500 = 10300 (unidades menores), mercancía 9000.
Conservar strings exactos serializables. Evidencia cero explícita
es válida; la ausencia no es cero.

Si falta cualquier componente, total o moneda: INCOMPLETE y
desglose íntegro N/D; si suma/desc no concilia: INCONSISTENT y
desglose N/D. El total documental acreditado se conserva separado
cuando consta. MIXED_OR_UNVERIFIED: NOT_APPLICABLE para desglose de
mercancía, no declarar que la cabecera representa solo producto.
No inventar componente por residual, no asignar impuesto/transporte
a devoluciones sin fuente acreditada, no usar valor de catálogo.
E1a ya trata la magnitud de retorno por fecha propia y neto del
período; no se deduce de nuevo el descuento de una devolución.

Cross-check fuente posterior: POS guarda total cabecera =
subtotal−descuento combinado+transporte; desglose está explícito en
la factura de POS emitida, no hay campo transporte en Venta. Una
venta POS sin factura o un histórico con componentes ausentes no
autoriza inferir transporte de la diferencia. La factura PVE
puede reconstruir subtotal/total y campos con defaults: un default
no prueba componente histórico. Oferta mixta requiere desglose
documental de servicios, no sumar VentaServicios vinculados.
Factura usa Decimal y Venta Int: confirmar escala por writer, no
convertir silenciosamente. Donde falte evidencia, conservar
facturación conocida con desglose N/D y razón; no afectar fecha
efectiva o selección documental.

Pruebas ejecutadas: 76 líneas, 6 casos (verificación exacta,
ceros, ausencias sin inferencia, inconsistencia/exceso descuento,
mixto no atribuible, moneda y precisión superior a Number).
RED módulo ausente exit 1, GREEN 75/75 focal acumulado, 6 nuevas,
14 suites, 147 líneas fuente/test, ESLint focal exit 0. Próximo
E2, ticket puro: importe de ventas positivas acreditadas por
moneda/contador de documentos positivos; devolución no interviene.
Ticket N/D cuando cero documentos positivos o evidencia incompleta
de ventas/moneda, incluso si retorno es conocido. Mantener
numerador/denominador exactos, sin imponer redondeo presentación.

## E2: ticket original racional (probado)

Usar hechos documentales ya preseleccionados y acreditados de E1a;
importe de ventas positivas tras descuentos, estrictamente >0 en
unidad menor, dividido por número de documentos de venta positivos.
Devolución no entra en numerador ni denominador; E1a sigue dando
importe de ventas, retornos y neto del período por separado. Con
10000+20000 y retorno 5000 de una venta anterior, ratio ticket
30000/2 y neto 25000 (no 25000/2). Con 1+1+98, ratio exacto 100/3;
no imponer redondeo al monto en centavos. Representar racional
{numeratorMinor: string, denominator: number}, no coerción Number
del importe. Originales por moneda, nunca un ticket sumando divisas.
Venta de importe cero acreditado no integra documentos positivos;
período retorno-only o sin positivas: NO_POSITIVE_SALES, ticket N/D.
Si falta moneda/importe de una venta, ticket N/D del grupo o de
todos los grupos si no se puede atribuir moneda; conteo de ventas
positivas *conocidas* separado, no denominador definitivo. Devolución
incompleta afecta neto pero no ticket de ventas acreditadas.
Duplicado documental se rechaza vía E1a. Vacío no inventa moneda
o ticket. Sin consulta a DB ni tasa, redondeo, impuestos nuevos,
ingresos por hora o denominador de jornadas. RED módulo ausente exit 1, GREEN 81/81 acumuladas (6 nuevas),
15 suites, 112 líneas fuente/test, ESLint focal exit 0.
