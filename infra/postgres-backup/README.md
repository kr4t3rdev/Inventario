# ADM-04 · Copia lógica independiente de PostgreSQL 17

Entrega para el equipo de Administración. **Sin activar en producción.** Es una capa
de recuperación global para una base, no un ejecutor de `BackupPlan`. No modifica
`BackupLog`, no llama al cron web ni elimina objetos. No incluye roles del clúster,
archivos externos ni PITR. El formato no es compatible con el importador SQL.gz del panel.

## Integración en Railway

1. Crear un servicio independiente con raíz `/infra/postgres-backup` y el Dockerfile
   de esa carpeta. No reutilizar el servicio web. Validar primero en staging.
2. Configurar `PGHOST`, `PGPORT`, `PGDATABASE`, `PGUSER` y `PGPASSWORD` mediante
   referencias del entorno. Usar red privada, TLS (`PGSSLMODE=require` por defecto)
   y un rol con lectura completa de todas las tablas y secuencias, incluso bajo RLS.
   Comprobar que no faltan datos de empresas; no forzar la omisión de filas.
3. Generar una identidad con `age-keygen` fuera del servicio. Custodiar la clave privada
   aparte, con copia de recuperación. El trabajo recibe solo `AGE_RECIPIENT` (clave pública
   `age1…`). Mantener las identidades anteriores mientras existan archivos asociados.
4. Configurar `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_DEFAULT_REGION`,
   `BACKUP_BUCKET`, `BACKUP_PREFIX` (p. ej. `financemdm-staging`) y, fuera de AWS,
   `BACKUP_ENDPOINT` HTTPS. Usar un destino privado independiente y permisos de escritura,
   lectura y cancelación de cargas multiparte limitados al prefijo, sin permiso de borrado.
   Revisar compatibilidad con AWS CLI, versionado, bloqueo y ciclo de vida en el proveedor.
5. Presupuestar espacio temporal para un archivo cifrado y tráfico de subida y relectura.
   Programación propuesta `0 2 * * *` UTC, un solo ejecutor. No activar hasta comprobar
   descarga y restauración. Cada invocación genera una clave distinta; no deduplica.
   La retención diaria de 30 días debe configurarse en el destino, no en el cron web.

## Contrato para Salud y Administración

- Código distinto de cero: fallo. Alertar también si falta el evento de éxito durante
  24 horas. En errores de configuración o terminación puede no haber evento de etapa.
- `backup status=readback_ok key=… bytes=… sha256=…` acredita que se descargaron los
  mismos bytes cifrados. Conservar clave, hora UTC y digest en un registro independiente
  protegido. No publicar enlaces de descarga ni credenciales en el panel.
- Un archivo sin evento confirmado no cuenta como copia válida. No confundir la lectura
  correcta con restauración probada. El agente de Administración puede incorporar estos
  estados como fuente externa; no mostrar la fecha como última ejecución de un plan web.

## Ensayo aislado

Ejecutar desde esta carpeta. Requiere Docker y una identidad de prueba. La imagen
no contiene credenciales. Montar únicamente el archivo descargado y la identidad de
ensayo, ambos legibles por `postgres`. No usar archivos de procedencia desconocida.

```sh
docker build -t admin-pg-backup .
docker run --rm --network none --entrypoint bash admin-pg-backup /opt/backup/test.sh
docker run --rm --network none --entrypoint bash \
  -v "$ARCHIVE:/archive:ro" -v "$IDENTITY:/identity:ro" \
  admin-pg-backup /opt/backup/verify.sh /archive /identity "$EXPECTED_SHA256"
```

`verify.sh` crea un clúster temporal sin TCP y lo destruye al salir. Solo comprueba
restauración sin propietarios ni privilegios y lectura de migraciones y empresas.
El evento `backup status=restore_smoke_ok sha256=… migrations=… tenants=…`
acredita el digest verificado y dos conteos observados en ese ensayo aislado;
no acredita todos los datos ni el RPO/RTO. Si faltan los conteos, no emite éxito.
La prueba de contrato `bash test-evidence.sh` usa exclusivamente dobles locales,
no ejecuta PostgreSQL real y no necesita Docker ni red.
El workflow `backup-qa.yml` repite ambos contratos y el ensayo sintético en PRs
propios hacia `main` que toquen estos archivos; `test-workflow.sh` protege el
alcance, los permisos mínimos y la ejecución sin red. No despliega backups.
Para certificar recuperación se deben verificar además extensiones y roles necesarios,
conteos y saldos de referencia, aplicación sobre la copia, fecha de datos, RPO y RTO.
Registrar resultado y evidencias sin datos personales. No apuntar a producción.

La prueba `bash test.sh` usa PostgreSQL y age reales, dos clústeres temporales y un
doble local de AWS. Cubre error de volcado sin publicación, corrupción al releer,
restauración de datos sintéticos y rechazo por checksum. Antes de integrar, repetir
con la imagen y un bucket de staging real; comprobar también denegación de acceso,
fallo del destino y alerta por ejecución omitida. Para revertir, suspender únicamente
el nuevo programador y conservar objetos e identidades para recuperación.
