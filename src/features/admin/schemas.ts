/**
 * @description Schemas Zod para admin.
 */
import { z } from 'zod';
import { ACCOUNTING_OVERRIDE_FEATURE_KEYS } from './license-feature-overrides';

// ─── Users ─────────────────────────────────────────────────

export const createUserSchema = z.object({
  name: z.string().min(1),
  email: z.string().email(),
  password: z.string().min(6),
  role: z.string().min(1),
  tenantRole: z.string().optional(),
  daysToExpire: z.number().int().optional(),
});

export const updateUserSchema = z.object({
  userId: z.string().min(1),
  name: z.string().min(1).optional(),
  email: z.string().email().optional(),
  password: z.string().min(6).optional(),
  role: z.string().optional(),
  tenantRole: z.string().optional(),
  isActive: z.boolean().optional(),
  daysToExpire: z.number().int().optional(),
});

export const lockUnlockSchema = z.object({
  userId: z.string().min(1),
  reason: z.string().optional(),
});

export const cloudinaryAssetsQuerySchema = z.object({
  status: z.enum(['all', 'active', 'replaced', 'deleted']).optional().default('replaced'),
  ownerType: z.string().optional(),
  ownerId: z.string().optional(),
  slot: z.string().optional(),
  tenantId: z.string().optional(),
  limit: z.number().int().min(1).max(100).optional().default(20),
});

export const cloudinaryCleanupSchema = z.object({
  mode: z.enum(['selected', 'stale']).default('stale'),
  assetIds: z.array(z.string().min(1)).optional().default([]),
  olderThanDays: z.number().int().min(0).max(365).optional().default(7),
  ownerType: z.string().optional(),
  ownerId: z.string().optional(),
  slot: z.string().optional(),
  tenantId: z.string().optional(),
  limit: z.number().int().min(1).max(100).optional().default(20),
  dryRun: z.boolean().optional().default(false),
});

// ─── Tenant User Management ────────────────────────────────

export const updateTenantUserSchema = z.object({
  userId: z.string().min(1),
  tenantRole: z.string().optional(),
  isActive: z.boolean().optional(),
});

// ─── Memberships ───────────────────────────────────────────

export const membershipActionSchema = z.object({
  id: z.string().min(1),
  tenantRole: z.string().min(1),
});

export const addTenantMembershipSchema = z.object({
  userId: z.string().min(1),
  tenantId: z.string().min(1),
  tenantRole: z.enum(["manager", "economico", "dependiente"]),
});

export type AddTenantMembershipInput = z.infer<typeof addTenantMembershipSchema>;

// ─── Licencias ─────────────────────────────────────────────

export const createLicenciaSchema = z.object({
  tenantId: z.string().min(1),
  planId: z.string().min(1),
  inicio: z.string(),
  expiracion: z.string(),
  activa: z.boolean().optional().default(true),
  featureOverrides: z.record(z.string(), z.boolean()).optional().default({}),
});

export const updateLicenciaSchema = z.object({
  id: z.string().min(1),
  activa: z.boolean().optional(),
  expiracion: z.string().optional(),
  isAdminTest: z.boolean().optional(),
  featureOverrides: z.record(z.string(), z.boolean()).optional(),
});

export const updateLicenseAccountingOverridesSchema = z.object({
  id: z.string().min(1),
  featureOverrides: z
    .object(
      Object.fromEntries(
        ACCOUNTING_OVERRIDE_FEATURE_KEYS.map((key) => [key, z.boolean().optional()]),
      ) as Record<string, z.ZodBoolean | z.ZodOptional<z.ZodBoolean>>,
    )
    .refine((value) => Object.keys(value).length > 0, {
      message: 'Debés enviar al menos un override contable',
    }),
});

export const createDemoTenantSchema = z.object({
  planId: z.string().min(1),
  demoName: z.string().trim().optional(),
  durationDays: z.number().int().min(1).max(30).optional().default(6),
});

export const cleanupExpiredDemoLicenciasSchema = z.object({
  dryRun: z.boolean().optional().default(false),
});

export const convertDemoToPaidPlanSchema = z.object({
  tenantLicenseId: z.string().min(1),
  planId: z.string().min(1),
  durationDays: z.number().int().min(1).max(3650).optional(),
});

export const changePlanSchema = z.object({
  tenantLicenseId: z.string().min(1),
  planId: z.string().min(1),
});

export const renewLicenciaSchema = z.object({
  tenantLicenseId: z.string().min(1),
  planId: z.string().min(1),
  registerPayment: z.boolean().optional().default(false),
  amountPaidUsd: z.number().positive().optional(),
  idempotencyKey: z.string().min(1).optional(),
}).refine(
  (v) => (v.registerPayment ? Boolean(v.idempotencyKey) : true),
  {
    message: 'idempotencyKey es requerido si registerPayment es true',
    path: ['idempotencyKey'],
  },
);

// ─── Planes ────────────────────────────────────────────────

export const createPlanSchema = z.object({
  nombre: z.string().min(1),
  descripcion: z.string().optional(),
  precio: z.number().min(0).default(0),
  duracionDias: z.number().int().min(1),
  maxUsuarios: z.number().int().min(1),
  maxAlmacenes: z.number().int().min(1),
  maxProductos: z.number().int().min(1),
  maxClientes: z.number().int().min(0).default(200),
  maxPuntosVenta: z.number().int().min(1),
  maxFacturasMes: z.number().int().min(0).default(200),
  maxContratos: z.number().int().min(0).default(0),
  incluyeBackups: z.boolean().default(false),
  features: z.record(z.string(), z.boolean()).default({}),
});

export const updatePlanSchema = z.object({
  planId: z.string().min(1),
  nombre: z.string().min(1).optional(),
  descripcion: z.string().optional(),
  precio: z.number().min(0).optional(),
  duracionDias: z.number().int().min(1).optional(),
  maxUsuarios: z.number().int().min(1).optional(),
  maxAlmacenes: z.number().int().min(1).optional(),
  maxProductos: z.number().int().min(1).optional(),
  maxClientes: z.number().int().min(0).optional(),
  maxPuntosVenta: z.number().int().min(1).optional(),
  maxFacturasMes: z.number().int().min(0).optional(),
  maxContratos: z.number().int().min(0).optional(),
  incluyeBackups: z.boolean().optional(),
  features: z.record(z.string(), z.boolean()).optional(),
});

// ─── Types ─────────────────────────────────────────────────

export type CreateUserInput = z.infer<typeof createUserSchema>;
export type UpdateUserInput = z.infer<typeof updateUserSchema>;
export type LockUnlockInput = z.infer<typeof lockUnlockSchema>;
export type CloudinaryAssetsQueryInput = z.input<typeof cloudinaryAssetsQuerySchema>;
export type CloudinaryCleanupInput = z.input<typeof cloudinaryCleanupSchema>;
export type UpdateTenantUserInput = z.infer<typeof updateTenantUserSchema>;
export type MembershipActionInput = z.infer<typeof membershipActionSchema>;
export type CreateLicenciaInput = z.input<typeof createLicenciaSchema>;
export type UpdateLicenciaInput = z.infer<typeof updateLicenciaSchema>;
export type UpdateLicenseAccountingOverridesInput = z.infer<
  typeof updateLicenseAccountingOverridesSchema
>;
export type CreateDemoTenantInput = z.input<typeof createDemoTenantSchema>;
export type CleanupExpiredDemoLicenciasInput = z.input<typeof cleanupExpiredDemoLicenciasSchema>;
export type ChangePlanInput = z.infer<typeof changePlanSchema>;
export type RenewLicenciaInput = z.input<typeof renewLicenciaSchema>;
export type ConvertDemoToPaidPlanInput = z.infer<
  typeof convertDemoToPaidPlanSchema
>;
export type CreatePlanInput = z.input<typeof createPlanSchema>;
export type UpdatePlanInput = z.infer<typeof updatePlanSchema>;

// ─── Licencias Query ────────────────────────────────────

export const getLicenciasQuerySchema = z.object({
	page: z.coerce.number().min(1).default(1),
	limit: z.coerce.number().min(1).max(100).default(25),
	sortBy: z.enum(['createdAt', 'expiracion', 'activa', 'tenantId', 'planId']).default('createdAt'),
	sortOrder: z.enum(['asc', 'desc']).default('desc'),
	search: z.string().default(''),
	planFilter: z.string().default('all'),
	statusFilter: z.string().default('all'),
	typeFilter: z.string().default('all'),
});

export type GetLicenciasQueryInput = z.input<typeof getLicenciasQuerySchema>;

export const licenciasStatsQuerySchema = z.object({
	search: z.string().default(''),
	planFilter: z.string().default('all'),
	statusFilter: z.string().default('all'),
	typeFilter: z.string().default('all'),
});

export type LicenciasStatsQueryInput = z.input<typeof licenciasStatsQuerySchema>;

export const adminUserIdSchema = z.object({
  userId: z.string().min(1),
});

export const adminUpdateUserSchema = z.object({
  userId: z.string().min(1),
  name: z.string().min(1).max(120).optional(),
  email: z.string().email("Ingresa un email válido").optional(),
  role: z.enum(["admin", "regularUser", "salesAgent"]).optional(),
});

export const adminAssignTenantSchema = z.object({
  userId: z.string().min(1),
  tenantId: z.string().min(1),
  tenantRole: z.enum(["manager", "economico", "dependiente"]),
  deactivateOthers: z.boolean().optional().default(false),
});

export const adminChangeTenantRoleSchema = z.object({
  userId: z.string().min(1),
  tenantId: z.string().min(1),
  tenantRole: z.enum(["manager", "economico", "dependiente"]),
});

export type AdminUserIdInput = z.infer<typeof adminUserIdSchema>;
export type AdminUpdateUserInput = z.infer<typeof adminUpdateUserSchema>;
export type AdminAssignTenantInput = z.input<typeof adminAssignTenantSchema>;
export type AdminChangeTenantRoleInput = z.infer<
  typeof adminChangeTenantRoleSchema
>;

export const adminLicenciaIdSchema = z.object({
  tenantLicenseId: z.string().min(1),
});

export const adminRenewLicenciaSchema = z.object({
  tenantLicenseId: z.string().min(1),
  planId: z.string().min(1).optional(),
  durationDays: z.number().int().min(1).max(3650).optional(),
});

export type AdminLicenciaIdInput = z.infer<typeof adminLicenciaIdSchema>;
export type AdminRenewLicenciaInput = z.infer<typeof adminRenewLicenciaSchema>;

export const adminActivityLogsQuerySchema = z.object({
  userId: z.string().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(500).optional(),
});

export const adminLoginHistoryQuerySchema = z.object({
  userId: z.string().min(1),
  limit: z.coerce.number().int().min(1).max(500).optional(),
});

export const adminRevokeSessionSchema = z.object({
  sessionId: z.string().min(1),
});

export type AdminActivityLogsQueryInput = z.infer<
  typeof adminActivityLogsQuerySchema
>;
export type AdminLoginHistoryQueryInput = z.infer<
  typeof adminLoginHistoryQuerySchema
>;
export type AdminRevokeSessionInput = z.infer<typeof adminRevokeSessionSchema>;

export const adminTenantIdSchema = z.object({
  tenantId: z.string().min(1),
});

export const adminUpdateTenantSchema = z.object({
  tenantId: z.string().min(1),
  nombre: z.string().min(1).max(120).optional(),
  slug: z.string().min(1).max(120).optional(),
  regimenFiscal: z.string().max(120).nullable().optional(),
  taxId: z.string().max(60).nullable().optional(),
  razonSocial: z.string().max(160).nullable().optional(),
  codigoPostalFiscal: z.string().max(20).nullable().optional(),
  fiscalActivado: z.boolean().optional(),
  contabilidadTimezone: z.string().max(80).optional(),
});

export const adminRemoveTenantUserSchema = z.object({
  tenantId: z.string().min(1),
  userId: z.string().min(1),
});

export const adminAssignTenantLicenseSchema = z.object({
  tenantId: z.string().min(1),
  planId: z.string().min(1),
  durationDays: z.number().int().min(1).max(3650).optional(),
  inicio: z.string().datetime().optional(),
  expiracion: z.string().datetime().optional(),
  activa: z.boolean().optional().default(true),
});

export const adminUpdateTenantLicenseSchema = z.object({
  tenantLicenseId: z.string().min(1),
  planId: z.string().min(1).optional(),
  expiracion: z.string().datetime().optional(),
  activa: z.boolean().optional(),
  isAdminTest: z.boolean().optional(),
  maxUsuarios: z.number().int().min(1).optional(),
  maxAlmacenes: z.number().int().min(1).optional(),
  maxProductos: z.number().int().min(1).optional(),
  maxClientes: z.number().int().min(1).optional(),
});

export type AdminTenantIdInput = z.infer<typeof adminTenantIdSchema>;
export type AdminUpdateTenantInput = z.infer<typeof adminUpdateTenantSchema>;
export type AdminRemoveTenantUserInput = z.infer<
  typeof adminRemoveTenantUserSchema
>;
export type AdminAssignTenantLicenseInput = z.input<typeof adminAssignTenantLicenseSchema>;
export type AdminUpdateTenantLicenseInput = z.infer<
  typeof adminUpdateTenantLicenseSchema
>;
