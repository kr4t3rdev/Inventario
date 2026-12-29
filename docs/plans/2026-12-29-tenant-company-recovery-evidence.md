# Evidencia de recuperación por alcance (QA)

Revisión de código sobre main `e03c46dcd4a9cd8a6540f08b8bb992a7e2495326`.
Es un registro de evidencia y bloqueos, no un plan de ejecución ni autorización operativa.

## Estado acreditado

| Alcance | Evidencia actual | Límite |
| --- | --- | --- |
| Global QA | #870: CI Backup QA [52447306049](https://github.com/kr4t3rdev/Inventario/actions/runs/52447306049), marcador `global_qa_correspondence_ok rows=21`. | Restauración física del fixture artificial y almacenamiento simulado; no esquema completo de la aplicación, recuperación productiva, RPO/RTO ni selectividad. |
| Tenant | Codec y registro de políticas puros; CI integral [52447306095](https://github.com/kr4t3rdev/Inventario/actions/runs/52447306095): 19 pruebas codec, 15 política, 27 engine y 13 acciones aprobadas (suites completas). | El backup legado por tenant existe, pero su restauración está explícitamente no disponible; los contratos no acreditan recuperación estructurada. |
| Empresa | La identidad empresarial está asociada al tenant en Prisma. | No existe un tipo independiente de backup o restauración por empresa. No certificar restauración selectiva. |

## Identidad de empresa y datos compartidos

- `prisma/schema.prisma` blob `529759bd`: la relación `Tenant.empresa` es opcional y singular; `MiEmpresa.tenantId` es nullable y único. El modelo no acredita varias empresas por tenant. El fixture global emplea un modelo lógico distinto, sin convertirlo en contrato de producto.
- `src/features/backups/schemas.ts` blob `6a70db4a`: los tipos nativos de creación son full, tenant y config. No existe company. Una restauración por empresa se mantiene sin certificar; no inferir identidad de registros sin propietario.
- `src/features/backups/tenant-backup/model-policy.ts` blob `b2fdbcb6`: MiEmpresa es candidato de propiedad tenant, no autorización de exportación/restauración. La relación circular con CuentaBancaria sigue explícitamente pendiente. Tenant/User/Plan son referencias de solo lectura; control, identidad y permisos no se convierten en datos restaurables.
- Si producto decide que empresa significa el tenant asociado, debe acreditarse esa identidad en el contrato. Un alcance empresarial independiente necesitaría decisiones sobre propiedad y relaciones compartidas antes de cualquier implementación.

## Requisitos pendientes para certificar tenant

1. Completar revisión de todos los campos, relaciones, exclusiones y ciclos del manifiesto empresarial independiente. El manifiesto actual de 132 modelos es inventario candidato, no habilitación. No inferir cobertura por conteos o claves directas.
2. Acreditar metadatos durables de procedencia y formato del artefacto: el esquema actual de BackupLog conserva metadatos legados y no incluye el contrato estructurado completo del diseño aprobado.
3. Acreditar aislamiento y preservación contable/documental; datos globales compartidos e identidades deben conservar su clasificación de referencia/exclusión. Ausencia de evidencia o relaciones ambiguas significa no certificado.
4. Acreditar la recuperación selectiva con una prueba representativa en entorno desechable, artefacto sintético y evidencia independiente. El formato, la custodia y el almacenamiento privados requieren revisión específica; no crear recursos ni credenciales desde este cierre.

## Decisión

La restauración tenant continúa no disponible por el contrato existente de acciones y motor (`0047919b`, `881083a6`). La ruta administrativa full/imported/config es distinta, no sustituto de la recuperación selectiva. No crear otra ruta operativa, no modificar permisos, no alterar cron, retención o datos reales. Cualquier recuperación productiva requiere aprobación y evidencia propias.

Referencia vigente: [diseño de backups estructurados](./2026-10-22-structured-tenant-backups-design.md). La prueba adicional de política mantiene MiEmpresa como candidato, clases compartidas conservadas y el ciclo pendiente; es una regresión pura y no una certificación de restauración.
