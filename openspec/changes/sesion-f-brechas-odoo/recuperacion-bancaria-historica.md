# Diseño: recuperación bancaria histórica

Estado al 2026-12-07: el esquema del expediente y el servicio para guardar una
declaración pendiente ya están publicados. Todavía no existe una acción o ruta
de usuario que habilite el flujo de aprobación, revocación y consumo por la
apertura de períodos. El expediente no demuestra completitud bancaria; no se
creó un expediente ni se abrió diciembre en producción.

## Problema y evidencia

La apertura del mes siguiente exige evidencia bancaria al inicio del período.
El lector actual requiere una escritura física `INSERT` o `ANCLA` registrada
no después del corte, y verifica movimientos, mayor y cadena de escrituras.
Una captura posterior no demuestra, por sí sola, que no faltaron escrituras
antes de su captura.

Para Banco QA de Lolo, la inicialización y el mayor muestran 100.000 CUP;
dos conciliaciones con sus asientos muestran salidas de 100 y 1 CUP. El
handoff registra 99.900 CUP observados el 27/11/2026 y un balance de
99.899 CUP después del cierre. El dump previo a las migraciones del 5/12
contiene 99.899 CUP y ambas conciliaciones. Su SHA-256 verificado es
`212fc65ee47a9b2567ce0469635e0b90868fb5d194dd0a051873856a9269bd43`; está
preservado en `/Users/arturo/Documents/Respaldos FinanceMDM/evidencia-sesion-f/pre-migraciones-2026-12-05.dump`.
El dump es posterior al corte. No contiene checkpoint, snapshot ni ajuste
bancario asociado a la cuenta/período; el ancla física es posterior al corte.
Estas fuentes respaldan la cifra de 99.899 CUP, pero no demuestran una cadena
física completa de escrituras durante el intervalo histórico.
El gasto de 1 CUP fue registrado el 2/12 con fecha contable de noviembre,
antes de aprobar el cierre; deben conservarse ambas fechas.

## Decisión propuesta

Crear un expediente de **saldo histórico conciliado y revisado**, distinto
de la evidencia bancaria automática. Su aceptación es una decisión humana
trazable sobre evidencia incompleta, no una prueba de integridad equivalente
al ancla física. Mantener el rechazo actual como opción predeterminada y
habilitar la vía excepcional solo mediante una acción explícita con permiso
contable de aprobación y alcance al tenant. No crear escrituras o anclas
retroactivas ni registrar un asiento de apertura duplicado.

El expediente se limita a una cuenta, moneda y corte exclusivo exactos.
Debe contener saldo propuesto, cuenta del mayor, fecha del corte y zona
contable, identificadores de la inicialización, movimientos y asientos,
fechas efectivas y de registro, resumen de la conciliación, procedencia de
cada fuente y sus huellas SHA-256. Conservar la evidencia original en un
almacenamiento durable con acceso limitado; una ruta temporal no es prueba
durable. Registrar autor, revisor, motivo, limitaciones, hora real y versión
del cálculo. No guardar credenciales ni datos ajenos al expediente.

El expediente aprobado será inmutable; una corrección o revocación crea un
evento posterior vinculado, sin borrar la historia. Debe distinguirse de
`auditoria_escrituras_bancarias` y de los checkpoints de captura automática.
No reutilizar `openingSequence` para representar una revisión humana.

## Validación y consumo

1. Bajo el lock contable del tenant, verificar titularidad, cuenta del mayor
   exclusiva, moneda funcional, período anterior aprobado y límite del corte.
2. Conciliar bidireccionalmente las fuentes y sus asientos al corte, incluidas
   anulaciones, fechas y signos. Comparar con el mayor de la cuenta y con
   las capturas independientes disponibles. Cualquier discrepancia bloquea.
3. Registrar como limitación explícita la ausencia de auditoría física previa;
   no inferir completitud exclusivamente porque los totales coincidan.
4. Generar una huella de las fuentes y del estado relevante. Al aprobar y al
   consumir el expediente, recalcularla bajo el mismo lock. Una modificación,
   cierre reabierto, revocación o cambio de moneda/cuenta invalida su uso.
5. La apertura solo podrá consumir un expediente aprobado que coincida en
   tenant, cuenta, moneda y corte. Otros auxiliares mantienen sus propias
   verificaciones y el cuadre global debe seguir siendo obligatorio.
6. `AperturaPeriodo.detalleJson` debe preservar el identificador y la huella
   del expediente, su clasificación de confianza y sus limitaciones. No
   etiquetar esta fuente como `RECONSTRUCCION_AUDITADA` automática ni crear
   un checkpoint que afirme una captura nativa que no existió.
7. La operación completa debe ser atómica e idempotente. Los reintentos no
   crean una segunda apertura ni asientos. Si falla cualquier comprobación,
   no se persiste el período ni se consume la aprobación.

## Pruebas de aceptación antes de usarlo

- PostgreSQL aislado: inicialización 100.000, salida 100 y salida retroactiva
  de 1; expediente revisado 99.899 y apertura sin nuevos asientos.
- Rechazar fuente ausente, alterada o duplicada; discrepancias en monto,
  moneda, fecha, cuenta, reverso o mayor; datos de otro tenant; actor sin
  permiso; expediente sin aprobación o revocado; corte distinto.
- Rechazar cambios posteriores a la revisión, incluso un asiento retroactivo,
  y verificar carrera entre aprobación, mutación y apertura bajo el lock.
- Comprobar que el camino automático conserva los controles actuales y nunca
  confunde evidencia física con saldo revisado. Ejercitar reintentos y rollback.
- Probar el resto de auxiliares y el balance global; resolver por separado
  cualquier falta de evidencia que aparezca después del banco.

## Resultado de la investigación en producción

- El lector de apertura rechazó el período siguiente por falta de ancla
  bancaria al corte; diciembre no se creó.
- La migración `20261206000000_expediente_recuperacion_bancaria` se aplicó a la
  base de producción tras una prevalidación sin cuentas duplicadas. El chequeo
  de Prisma confirmó que el esquema quedó al día y el despliegue de `main`
  arrancó correctamente después.
- Las PR #345–#348 agregaron la huella determinista, pruebas de restricciones y
  persistencia del borrador. La persistencia está limitada a `PENDIENTE`; esas
  pruebas no implementan ni validan la aprobación o el consumo por apertura.
- Se buscaron nuevamente en Drive extractos y respaldos fechados al 30/11/2026;
  no apareció un documento independiente que permita certificar el corte.
- No se insertó ni retrodató una escritura de auditoría. Tampoco se creó un
  asiento o movimiento para forzar la apertura.
- La revisión independiente del dump confirmó el hash, saldo, movimientos y
  falta de snapshots/checkpoints, y concluyó que el historial al 30/11 no puede
  certificarse con la evidencia disponible.
- El servicio de borrador valida tenant, cuenta, período, moneda y límite del
  corte, requiere permiso y registra estado inmutable `PENDIENTE`. Los hashes
  identifican la declaración y no autentican los documentos. No aprobarla ni
  consumirla hasta contar con respaldo independiente y completar las pruebas de
  aprobación, revocación, invalidación y consumo.
- Para levantar el bloqueo se necesita evidencia independiente y fechada al
  corte (por ejemplo, extracto o backup de 30/11) y conciliación completa.

## Aplicación a Lolo y reversión

Antes de implementar o consumir esta excepción, preservar y verificar la
evidencia en un destino durable y determinar la fecha y el límite exactos de
la captura disponible. La prueba en producción se limitaría a Banco QA y al
corte de diciembre; no implica que otros saldos estén verificados. Si una
revisión se invalida, registrar su revocación, impedir usos posteriores y
evaluar la apertura ya creada mediante el procedimiento contable ordinario;
no borrar ni modificar asientos o evidencias para ocultar el incidente.

## Verificación posterior al despliegue de PR #349

- La cuenta `Cuenta de prueba QA` (`QA-INIT-001`, CUP) muestra un saldo de
  99.899 CUP en `/busy/contabilidad/cuentas`.
- No se encontró extracto bancario ni respaldo independiente con fecha de
  corte 2026-11-30. Los PDF disponibles con fecha 2026-12-02 y 2026-12-05 son
  estados de cuenta de cliente y no prueban el saldo bancario al corte.
- La búsqueda de Drive se repitió el 2026-12-07 con términos específicos de
  extracto, respaldo y cuenta Lolo; las tres búsquedas devolvieron cero archivos.
- La cifra visible en la cuenta es evidencia del estado actual de la app; por
  sí sola no certifica el saldo histórico ni completa la conciliación
  independiente. El saldo reconstruido permanece sin certificar.
- No se creó período, asiento, movimiento bancario ni borrador de apertura
  durante esta verificación. La aplicación sigue bloqueada hasta preservar una
  fuente independiente, completar la conciliación bidireccional y disponer del
  flujo aprobado de revisión, revocación e invalidación descrito arriba.
