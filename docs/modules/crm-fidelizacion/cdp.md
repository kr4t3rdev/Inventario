# CDP y Segmentación

Customer Data Platform (CDP): estado auditado de consulta y edición explícita.

## Visión General

El modelo `Cliente` conserva campos de comportamiento, preferencias y segmentación. La UI verifica consultas de relaciones y duplicidad y permite editar un dato concreto con permiso. La gestión automática y fusión no están habilitadas en la nueva vista.

## Campos CDP del Modelo Cliente

| Campo | Tipo | Propósito |
|-------|------|-----------|
| `email` | `String? @unique` | Contacto principal para email marketing |
| `emailSecondary` | `String?` | Contacto secundario |
| `telefonoSecondary` | `String?` | Contacto alternativo |
| `fechaNacimiento` | `DateTime?` | Cumpleaños y promociones de edad |
| `genero` | `String?` | Personalización de recomendaciones |
| `preferenciasComunicacion` | `Json?` | `{ email: true, sms: false, push: true }` |
| `consentimientos` | `Json?` | GDPR/LOPD: `{ marketing: true, analytics: true, shared: false }` |
| `segmento` | `String?` | "VIP", "Mayorista", "Minorista", "Nuevo" |
| `tags` | `Json?` | Array de tags: `["frecuente", "nuevo", "churn-risk"]` |
| `canalPreferido` | `String?` | "POS", "Web", "App" — denormalizado |
| `ultimaCompra` | `DateTime?` | Denormalizado para RFM |
| `totalComprado` | `Int?` | Denormalizado para RFM (centavos) |
| `cantidadCompras` | `Int?` | Denormalizado para RFM |
| `clv` | `Float?` | Customer Lifetime Value calculado |
| `metadata` | `Json?` | Campos personalizados por tenant |

Los campos `ultimaCompra`, `totalComprado` y `cantidadCompras` se actualizan una vez por compra confirmada, sobre el neto, en la misma transacción.

## Consulta y edición auditadas

Ruta `/busy/fidelizacion/crm`, tenant activo. Con `crm-segmentacion` se consulta pertenencia a segmentos. Con `crm-cdp` se consulta duplicidad potencial. Ambas secciones son independientes.

| Action | Gate | Operación |
|---|---|---|
| `getSegmentosDeClienteAction` | `crm-segmentacion` | Recibe ID de cliente, muestra nombre de los segmentos del mismo tenant; ID vacío se rechaza. |
| `buscarDuplicadosAction` | `crm-cdp` | Obtiene pares con IDs, nombres, similitud y criterios; no expone email, teléfono ni dirección de las coincidencias. |
| `actualizarPerfilCdpAction` | `crm-cdp` y `operaciones.clientes.gestionar` | Edición explícita de un dato en la UI. |

`EditarPerfilCdp` solo envía un dato no vacío elegido expresamente: `email`, `telefonoSecondary` o `fechaNacimiento`, y el ID de cliente. Otros campos no se envían ni se limpian. Sin permiso aparece «Solo consulta». El éxito o el error se muestra tras guardar; no se presenta como fusión ni limpieza masiva.

No se expone creación, edición, asignación, fusión o segmentación automática en esta vista. Las acciones y modelos legacy existen, pero no son parte del contrato operativo de la interfaz auditada.

## Deduplicación de Clientes

### Modelo de Datos

```prisma
model ClienteDuplicado {
  id               String   @id @default(cuid())
  tenantId         String
  clientePrincipal String   // El cliente "ganador" después de la fusión
  clientesFusionados String[] // Array de clienteIds fusionados
  criteriosMatch   Json     // { email: true, telefono: true, nombre: true }
  resueltoEn       DateTime @default(now())
  resueltoPor      String?  // userId o "AUTO"
}
```

### Servicio de Deduplicación

El servicio `deduplication-service.ts` proporciona:

```typescript
// Detecta si un cliente es duplicado de otro existente
export function detectarDuplicado(
  cliente: any,
  existentes: any[],
): DuplicadoInfo | null

// Encuentra todos los duplicados en una lista de clientes
export function encontrarDuplicados(
  clientes: any[],
): DuplicadoGroup[]

// Determina cuál cliente es el "principal" (el que se mantiene)
export function determinarClientePrincipal(grupo: any[]): any
```

#### Criterios de detección

- **Email coincidente** (exacto o normalizado)
- **Teléfono coincidente** (con normalización de formato)
- **Nombre similar** (comparación fuzzy)

#### Ejemplo: Buscar duplicados

```typescript
const result = await encontrarDuplicadosAction();
if (result.success) {
  result.data.duplicados.forEach((grupo) => {
    console.log(`Grupo: ${grupo.clientes.map(c => c.nombre).join(', ')}`);
    console.log(`Principal: ${grupo.clientePrincipal.nombre}`);
  });
}
```

## Actualización Automática

Los campos denormalizados del cliente se actualizan automáticamente en cada venta:

```typescript
// Dentro de la transacción de la venta:
await tx.cliente.update({
  where: { clienteId },
  data: {
    ultimaCompra: new Date(),
    totalComprado: { increment: venta.total },
    cantidadCompras: { increment: 1 },
    canalPreferido: venta.canal,
  },
});
```

## Consideraciones

- **Tenant isolation**: Todos los queries filtran por `tenantId`
- **Performance**: La segmentación automática puede ser costosa; ejecutarla como job nocturno para tenants con muchos clientes
- **Consentimientos**: Respetar las preferencias de comunicación del cliente antes de enviar marketing
- **GDPR/LOPD**: Los consentimientos se almacenan en formato JSON y deben ser verificados antes de cualquier comunicación
