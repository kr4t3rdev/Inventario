# Google OAuth: identidad y onboarding

## Reglas
- Identidad primaria: proveedor Google y subject estable; correo normalizado solo para vinculación inicial.
- Cuenta local existente: vinculación automática únicamente con correo local previamente verificado y Google como autoridad del correo (Gmail o Workspace cuyo dominio coincide). Nunca reemplazar hash, perfil, permisos o empresas. Correo ambiguo, subject incompatible o correo externo sin prueba actual: rechazar de forma segura, usar acceso original/recuperación; no duplicar cuenta.
- Cuenta nueva Gmail/Workspace: User y Account google en una transacción; nombre, given_name y family_name persistidos desde UserInfo, password NULL, cuenta inactiva. No se asigna contraseña de Google ni contraseña aleatoria.
- Onboarding: cookie HttpOnly limitada a /api/auth/onboarding, sin sesión normal; seleccionar tipo y continuar aprobaciones existentes. Si se aprobó una membresía activa, salir del onboarding obsoleto. El rol persistido determina el destino, no parámetros URL.
- Si desea contraseña local, pedir enlace de recuperación y establecerla; el trigger sincroniza Account credential con el mismo User.id. No se bloquea al usuario sin credencial con intentos de contraseña.
- La migración agrega nombres opcionales y permite NULL en password; conserva hashes históricos. No modifica filas históricas. Desplegar tras validar copia y backup. No ejecutar en producción desde PR.

## Validación
- RED/GREEN: proxy/origen CSRF, cookie vs Bearer obsoleto, registro Google nuevo, vinculación verificada y rechazos, navegación por rol, miembro aprobado, mensaje de recuperación, cuenta passwordless sin bloqueo.
- Suite PostgreSQL con Google simulado y base desechable (workflow Integration): persistencia User/Account, onboarding/me y type, reentrada, recuperación real con token sintético, login local y Google de cuenta existente sin cambiar hash.
- Los tests no intercambian credenciales reales de Google ni envían correo. Ejecutar CI completo y Chromium manual; demostración de Google real requiere usuario de prueba y Google configurado en entorno autorizado.
- Pendiente de verificación: usuarios Google con correos de terceros requieren una prueba adicional explícita de propiedad; no habilitar autovinculación por el mero flag verified_email.
