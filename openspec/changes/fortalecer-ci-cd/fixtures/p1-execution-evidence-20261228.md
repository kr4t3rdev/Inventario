# P1 — Resultado y brechas de certificación (2026-12-28)

La matriz `fixtures/business-evidence-matrix.json` es un inventario estático
referido a 155727dd; no se cambia su semántica. Esta hoja separa la ejecución
real posterior de la cobertura que todavía no ha sido acreditada.

## Evidencia oficial

- [#853 CI 52208110567](https://github.com/kr4t3rdev/Inventario/actions/runs/52208110567),
  head `87122c761483b4bee76858f971d09c8a34839501`: 10/10 checks,
  OpenAPI 52208110638 verde; cobro POS y replay en PG real.
- [#854 CI 52235544312](https://github.com/kr4t3rdev/Inventario/actions/runs/52235544312)
  y [Integration 52237081395](https://github.com/kr4t3rdev/Inventario/actions/runs/52237081395),
  head `9227935f10d5f89d4e209c2e35f8cf16f1b6a0ad`: 10/10 y
  dos jobs manuales verdes, Chromium 11/11 incluido POS precio real.
- [#855 CI 52238895479](https://github.com/kr4t3rdev/Inventario/actions/runs/52238895479),
  head `184a5e9197cb51e9201a864ddadf7ab2f1479c20`: 10/10;
  PG job 161543574762, 1100 tests aprobados, 3 omitidos.
  Suite initialization-inventory-sale-postgres 29/29 incluida B5.
  OpenAPI no se activó en #854/#855; no se afirma una ejecución inexistente.
- Main tras integrar #855: `23fa5c69244d61615f6b6d05e4df3819592a2779`.
  Los resultados de PR no acreditan por sí solos la salud del despliegue.

## Cobertura acreditada y límites

| ID | Evidencia concreta | Límite explícito |
|---|---|---|
| B1 | PG initialization-inventory-sale 29/29, última unidad | No exhaustividad de todas las concurrencias |
| B2 | PG venta-formal-rollback 17/17, delivered billing 17/17, service-idempotency 2/2 | Reintento de cobro confirmado sí; creación POS tras respuesta perdida pendiente |
| B3 | Chromium 11/11, escenario POS con base/PV/default/cliente y factura real | No todas las combinaciones de listas o UI móvil |
| B4 | PG ronda2-postgres 38/38 | Mantener regresión al cambiar transferencias |
| B5 | PG FIFO round9 6/6 e initialization 29/29; variante oferta→pedido→entrega→factura→devolución, hermano no afectado | No todas las variantes/ubicaciones posibles |
| B6 | PG devolucion-fifo 5/5 | No todas las combinaciones monetarias/documentales |
| B7 | PG pending-sales-FX 6/6 e initialization 29/29: fuente USD, tasa histórica, venta/reembolso CUP, FIFO/ledger | Venta documental extranjera y retorno FX completos no certificados |
| B8 | PG devolucion-formal-rollback 4/4, mayor-reverso 1/1 | No certifica todos los períodos/asientos históricos |
| B9 | N/D en esta auditoría | Aceptación independiente de roles/licencias/empresa pendiente |
| M1 | PostgreSQL desechable desde vacío, migrate deploy e integración verde | No equivale a migrar una BD poblada |
| M2 | PG accounting-obligation-tenant-ownership-migration 12/12 fixture histórica específica | Sin certificación sistemática de una versión anterior representativa |

Los conteos de suite son resultados de ejecución, no estimaciones de cobertura.
P1.3.2 acredita navegador y PG desechables, no staging real ni toda la UI.
M2 exige SHA/migraciones de origen y destino exactos; fixture sintético
documentado creado en el esquema anterior; aplicar migraciones intactas;
comparar huellas, relaciones, stock, costos y saldos antes/después;
cero pendientes/fallidas y segundo deploy sin alteraciones. No usar datos
reales ni certificar continuidad si falta el fixture. Expandir/migrar/retirar
requiere revisión de compatibilidad del cambio correspondiente.

## Mantenimiento pendiente

CI e integration ya usan referencias inmutables de Actions; OpenAPI y mobile
aún contienen etiquetas v4. Pin sólo de versiones ejecutadas y verificadas,
sin cambiar comandos, permisos, disparadores ni controles; no reactivar
Dependabot ni alterar el workflow móvil como efecto de esta auditoría.
La paridad OpenAPI/contrato no certifica por sí sola la app Expo ni iOS/Android.
Recuperación/rollback y cobertura de permisos siguen sujetos a sus pruebas
y decisiones específicas. P0 conserva el smoke manual, sin aprobación automática.
