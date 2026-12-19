# Seguimiento: migración a Prisma 7

Este documento acompaña una cadena de PRs en borrador. No se debe fusionar
el tracker en `main` hasta integrar y validar todos sus componentes.

## Alcance

- Cliente generado, adaptador PostgreSQL y configuración de Prisma 7.
- Compatibilidad de imports, scripts, semillas y pruebas.
- Validación de migraciones y arranque Docker con PostgreSQL aislado.

## Verificación previa

- Ejecutar lint, TypeScript, build y pruebas unitarias e integración.
- Validar migraciones desde cero y con datos sintéticos existentes.
- Construir la imagen y verificar arranque y salud con PostgreSQL desechable.
- Revisar configuración de puerto y estrategia de recuperación antes del despliegue.

El lockfile supera por sí solo el límite habitual de revisión; mantenerlo con
las dependencias que representa y solicitar una excepción de tamaño.
