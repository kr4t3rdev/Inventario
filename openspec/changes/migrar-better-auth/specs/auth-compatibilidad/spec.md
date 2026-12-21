# Autenticación: compatibilidad durante la migración

## Requisitos

### Requirement: Compatibilidad de clientes móviles

El sistema MUST mantener operativos los clientes móviles existentes sin requerir actualización, incluyendo los contratos de `src/app/api/mobile/v1/auth/` para login, Bearer, renovación, logout y selección de tenant.

#### Scenario: Renovación con cliente existente

- **Given** un cliente existente con una sesión móvil vigente y un refresh válido
- **When** envía la solicitud de renovación con el contrato actual
- **Then** recibe la respuesta compatible y puede usar el access token resultante según los permisos vigentes.

#### Scenario: Credencial revocada

- **Given** una sesión revocada o una credencial de renovación ya consumida
- **When** el cliente intenta renovar o acceder con esa credencial
- **Then** el servidor MUST rechazarla y MUST NO aceptarla por un fallback alternativo.

### Requirement: Continuidad segura del onboarding con OAuth

El sistema MUST permitir que un usuario Google verificado en mid-onboarding continúe el flujo sin concederle una sesión de aplicación antes de su activación.

#### Scenario: Cuenta inactiva continúa onboarding OAuth

- **Given** un usuario existente e inactivo cuyo estado está en mid-onboarding y cuyo correo Google está verificado
- **When** completa el callback OAuth con un state válido y un Google subject vinculado o sin conflicto
- **Then** el servidor MUST redirigir a `/onboarding`, emitir únicamente un token de onboarding en cookie HttpOnly restringida a las APIs de onboarding y MUST NOT crear una sesión Better Auth de aplicación.

#### Scenario: Token de onboarding usado fuera de su propósito

- **Given** una solicitud a una API de onboarding con token inválido, expirado o de otro propósito
- **When** intenta leer o modificar datos de onboarding
- **Then** el servidor MUST responder 401 y MUST NOT modificar datos.

#### Scenario: Token válido pero estado de onboarding cerrado

- **Given** un token de propósito `onboarding` válido para un usuario cuyo estado persistido ya no pertenece a un flujo de onboarding
- **When** consulta el contexto de onboarding o intenta avanzar una etapa
- **Then** el servidor MUST rechazar la operación antes de consultar datos de tenant o mutar usuario/membresías.

#### Scenario: Repetición concurrente al seleccionar tenant

- **Given** dos solicitudes con token válido intentan avanzar al mismo tiempo desde `selecting_tenant`
- **When** ambas compiten por registrar una membership pendiente
- **Then** solo una transición condicional MUST tener éxito y la actualización de estado y membership MUST quedar atómica.

### Requirement: Protección CSRF para cookie de onboarding

El sistema MUST validar el origen en métodos que mutan estado cuando la autenticación proviene de la cookie automática `onboarding_token`. El encabezado `x-request-id` MUST NOT considerarse por sí mismo una defensa CSRF.

#### Scenario: Mutación cookie-authenticated desde otro origen

- **Given** una solicitud de mutación con cookie `onboarding_token` y un `Origin` ausente o distinto del origen de la solicitud
- **When** se invoca una API de onboarding
- **Then** el servidor MUST rechazarla antes de modificar datos.

#### Scenario: Compatibilidad con Bearer y lecturas

- **Given** una solicitud autenticada con Bearer, o una lectura de onboarding autenticada por cookie
- **When** no incluye `Origin`
- **Then** el servidor MUST conservar el contrato Bearer y las lecturas sin exigir ese encabezado.

### Requirement: Protección del callback OAuth

El sistema MUST validar `state` ligado al navegador y exigir PKCE S256 antes de intercambiar un código de autorización. El `code_verifier` MUST permanecer en cookie HttpOnly callback-scoped, tener vida limitada y eliminarse al responder; errores del proveedor MUST NOT exponer códigos, tokens, verifier, secretos ni stacks en logs.

#### Scenario: Callback sin verifier PKCE

- **Given** un callback con state válido pero sin el verifier de su solicitud
- **When** el servidor recibe el código de autorización
- **Then** MUST rechazarlo antes de llamar al proveedor y MUST NOT crear una sesión.

#### Scenario: Error de intercambio del proveedor

- **Given** un error del proveedor que puede contener detalles de credenciales
- **When** el callback registra el fallo
- **Then** el log MUST limitarse a información segura y MUST NOT incluir mensaje o stack sin sanear.

### Requirement: Aislamiento multi-tenant

El sistema MUST verificar usuario, sesión, membresía activa y permisos aplicables antes de autorizar operaciones de tenant.

#### Scenario: Membresía desactivada

- **Given** un usuario cuya membresía en una empresa fue desactivada
- **When** intenta utilizar una sesión o seleccionar esa empresa
- **Then** el servidor MUST rechazar el acceso a esa empresa.

### Requirement: Preservación de identidad

La migración MUST preservar los identificadores y relaciones de usuarios y proporcionar un mecanismo verificado para usar o migrar hashes bcrypt existentes.

#### Scenario: Usuario existente

- **Given** un usuario sintético existente con hash bcrypt y membresía activa
- **When** se completa la migración de prueba y se autentica con la contraseña correcta
- **Then** conserva su identificador y acceso autorizado a la empresa.

### Requirement: Migración y rollback seguros

La migración MUST definir una autoridad de sesión y revocación, y MUST contar con un rollback probado antes de despliegue.

#### Scenario: Fallo durante la transición

- **Given** una transición parcialmente aplicada y sesiones creadas por ambas versiones
- **When** se ejecuta el procedimiento de rollback ensayado
- **Then** las sesiones revocadas permanecen revocadas y se reconcilian los datos conforme al plan aprobado.

## Ajustes en la versión de Better Auth

La versión candidata se actualiza a 1.7.23, disponible desde `registry.npmjs.org`. Los paquetes son:

- `better-auth@1.7.23`
- `@prisma/client@6.19.1`
- `prisma@6.19.1`
- `bcryptjs@3.0.3`
- `@next-auth/prisma-adapter` — **no se instala** (dependencia muerta)
- `@clerk/nextjs` — **no se instala** (dependencia muerta)

## Worktree actual

- **Ruta:** `/Users/arturo/Documents/Proyecto Inventario/TCP-better-auth-new`
- **Base:** `origin/main` (75544b34e)
- **Rama:** `feature/better-auth-migration`
- **Base de PostgreSQL desechable para la integración actual:** `tcp_test_better_auth_app_1794607235` en `localhost:5433` (verificar `current_database()` antes de toda escritura).
