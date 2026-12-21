# Operaciones después del corte a Better Auth

Los tres ejecutables históricos de verificación autenticada, liquidación de
deuda en efectivo y apertura manual de período ya no se ejecutan. Creaban
sesiones de otro usuario fuera del login normal; cambiar el formato de su
token no conservaría los controles de identidad. Invocarlos falla sin tocar
base, red ni credenciales. El historial Git conserva sus versiones anteriores.

| Necesidad | Vía soportada |
| --- | --- |
| Validar autenticación | En staging aislado, iniciar sesión por la UI o el endpoint oficial con un usuario sintético. La prueba local `e2e/prep-auth.spec.ts` comprueba acceso a una ruta protegida y recarga. |
| Validar liquidación contable | Usar un tenant de prueba con datos sintéticos y los permisos reales del flujo de Contabilidad. No habilitar características ni insertar deuda directamente en producción para probar. |
| Abrir un período contable | Usar la solicitud y aprobación de la aplicación con los usuarios y permisos correspondientes. Si se necesita automatización, aprobar y diseñar aparte un actor operativo limitado y auditable. |

No inyectar sesiones en la base ni reutilizar secretos de firma como
credenciales de operaciones. Los JWT acotados a onboarding o recuperación
no se usan como sesiones.
