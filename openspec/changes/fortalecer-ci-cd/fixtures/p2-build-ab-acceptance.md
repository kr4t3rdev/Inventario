# P2 — Contrato de evaluación de Build paralelo (propuesta no ejecutada)

Objetivo: reducir espera de CI sin perder certificación ni medir facturación.
La única hipótesis de cambio es separar Build de su cláusula needs; no se
aplica ningún parche ni se modifica el workflow vigente en este corte documental.

## Precondiciones de los pares A/B

- A: blobs de CI e integration de la línea base documentada; B: diff
  revisado de una sola dependencia del job Build, conservando comandos,
  env, runner, timeout, actions pin, restore-keys, artifacts y permisos.
- Comparar mismo árbol de app/pruebas/migraciones/lockfile y mismo tipo de
  evento, runner, versión Node/pnpm y mecanismo de timestamps. Registrar
  SHA, árbol y blobs exactos, run/attempt, fecha y resultados de cada par.
- No lanzar nuevo CI ni crear infraestructura hasta autorización específica.
  Preferir observar ejecuciones normales de candidatos equivalentes; si
  no hay muestras comparables, resultado N/D, no una conclusión de ahorro.
- Etiquetar cache hit/miss cuando exista evidencia, no inferirlo de success.
  Comparar estratos similares; excluir intentos incompletos/skipped inesperados.

## Contrato de integridad

- Required CI checks mantiene exactamente: lint, typecheck, test, coverage,
  integration y build; mismo if, comandos, gate y conclusiones.
- Los cuatro shards ejecutan idéntica suite: mismo reparto, maxWorkers,
  reportes, cuatro blobs obligatorios y cobertura global sin relax.
- PostgreSQL aplica las mismas migraciones y ejecuta test:integration y
  reconciliación; E2E manual sigue disponible sin cambios.
- Ningún resultado fallido/cancelado alimenta una aprobación automática.
  Si A o B falta un check obligatorio, falla la comparación y no se integra.
- Verificar todos los jobs y artefactos esperados antes de medir; repetir
  sólo por actividad normal o permiso específico, nunca para ocultar fallos.

## Resultado verificable

- Propuesta: al menos tres pares A/B completos, reportar por separado
  intervalo global, suma de duraciones, PG, Build, coverage, espera entre jobs
  y spread de shards; mediana y rango por condición/metodología.
- Recomendar cambio sólo si reducción de espera reproducible con integridad
  demostrada y sin aumento material de suma de jobs bajo éxito. Umbral
  explícito a acordar antes de ejecutar, no inferir de esta línea base.
- Registrar también riesgo de trabajo desperdiciado: Build comienza aunque
  después falle otro job; no confundir verde de Build con CI válido.
- Si no hay pares equivalentes, duración observada solamente, no mejora.
  Ni tiempos observados ni suma de jobs equivalen a minutos facturados.
