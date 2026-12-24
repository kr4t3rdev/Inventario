import { z } from 'zod';
import { ActionError } from '@/lib/server-actions';
import { prisma } from '@/lib/prisma';
import { acquireAccountingTenantLock } from '@/features/contabilidad/services/accounting-tenant-lock-service';
import { clearEan13Codes, resetProductsForEan13 } from '@/lib/ean13-reset';
import { requireFeature, requireTenant } from '@/lib/services/tenant-scope';
import { cloudinaryAssetSchema } from '@/lib/upload/cloudinary-asset';
import { replaceOwnerAsset } from '@/lib/upload/cloudinary-admin';
import type { AuthenticatedUser } from '@/lib/auth-middleware';

export const miEmpresaUpsertSchema = z.object({
  nombre: z.string().min(1, 'El nombre es requerido').optional(),
  propietario: z.string().min(1, 'El propietario debe tener al menos 1 carácter').optional().nullable(),
  direccion: z.string().min(1, 'La dirección debe tener al menos 1 carácter').optional().nullable(),
  telefono: z.string().regex(/^[0-9\-\+\s\(\)]+$/, 'Teléfono inválido').optional().nullable(),
  email: z.string().email('Email inválido').optional().nullable(),
  carnetIdentidad: z.string().min(1, 'Cédula debe tener al menos 1 carácter').optional().nullable(),
  nit: z.string().min(1, 'NIT debe tener al menos 1 carácter').optional().nullable(),
  licenciaOperacion: z.string().min(1, 'Licencia debe tener al menos 1 carácter').optional().nullable(),
  logoUrl: z.string().url('URL del logo inválida').optional().nullable(),
  logoAsset: cloudinaryAssetSchema.optional().nullable(),
  cuentaBancariaId: z.string().min(1, 'ID de cuenta inválido').optional().nullable(),
  usaCodigoEan13: z.boolean().optional(),
  diasAlertaVencimientoLotes: z.number().int().min(1).max(30).optional(),
  confirmReset: z.boolean().optional(),
});

export type MiEmpresaUpsertInput = z.infer<typeof miEmpresaUpsertSchema>;

const MI_EMPRESA_SELECT = {
  nombre: true,
  propietario: true,
  direccion: true,
  telefono: true,
  email: true,
  carnetIdentidad: true,
  nit: true,
  licenciaOperacion: true,
  logoUrl: true,
  cuentaBancariaId: true,
  usaCodigoEan13: true,
  diasAlertaVencimientoLotes: true,
  cuentaBancaria: {
    select: {
      nombreBanco: true,
      numeroCuenta: true,
      moneda: true,
      tipoCuenta: true,
      isActive: true,
    },
  },
} as const;

export async function getMiEmpresaByTenant(tenantId: string) {
  return prisma.miEmpresa.findUnique({
    where: { tenantId },
    select: MI_EMPRESA_SELECT,
  });
}

export async function upsertMiEmpresa({
  input,
  user,
}: {
  input: unknown;
  user: AuthenticatedUser;
}): Promise<{ data: unknown; message: string }> {
  const tenantId = requireTenant(user);
  const data = miEmpresaUpsertSchema.parse(input);
  const { miEmpresa, isTogglingOn, isTogglingOff } = await prisma.$transaction(async tx => {
    await acquireAccountingTenantLock(tx, tenantId);
    const current = await tx.miEmpresa.findUnique({ where: { tenantId } });

    const isTogglingOn = !current?.usaCodigoEan13 && data.usaCodigoEan13 === true;
    const isTogglingOff = current?.usaCodigoEan13 && data.usaCodigoEan13 === false;

    if (isTogglingOn) {
      requireFeature(user, 'mi-empresa-ean13', 'generación de códigos EAN-13');
      if (!data.confirmReset) {
        throw new ActionError(
          'Activating EAN-13 will delete all existing products. Please confirm by sending confirmReset: true',
          'CONFIRMATION_REQUIRED',
        );
      }
      await resetProductsForEan13(tenantId, tx);
    }

    if (isTogglingOff) {
      await clearEan13Codes(tenantId, tx);
    }

    const updateData: Record<string, unknown> = {};
    if (data.nombre !== undefined) updateData.nombre = data.nombre;
    if (data.propietario !== undefined) updateData.propietario = data.propietario;
    if (data.direccion !== undefined) updateData.direccion = data.direccion;
    if (data.telefono !== undefined) updateData.telefono = data.telefono;
    if (data.email !== undefined) updateData.email = data.email;
    if (data.carnetIdentidad !== undefined) updateData.carnetIdentidad = data.carnetIdentidad;
    if (data.nit !== undefined) updateData.nit = data.nit;
    if (data.licenciaOperacion !== undefined) updateData.licenciaOperacion = data.licenciaOperacion;
    if (data.logoUrl !== undefined) updateData.logoUrl = data.logoUrl;
    if (data.cuentaBancariaId !== undefined) updateData.cuentaBancariaId = data.cuentaBancariaId;
    if (data.usaCodigoEan13 !== undefined) updateData.usaCodigoEan13 = data.usaCodigoEan13;
    if (data.diasAlertaVencimientoLotes !== undefined) {
      updateData.diasAlertaVencimientoLotes = data.diasAlertaVencimientoLotes;
    }

    const miEmpresa = await tx.miEmpresa.upsert({
      where: { tenantId },
      create: {
        tenantId,
        nombre: data.nombre ?? 'Mi Empresa',
        propietario: data.propietario ?? null,
        direccion: data.direccion ?? null,
        telefono: data.telefono ?? null,
        email: data.email ?? null,
        carnetIdentidad: data.carnetIdentidad ?? null,
        nit: data.nit ?? null,
        licenciaOperacion: data.licenciaOperacion ?? null,
        logoUrl: data.logoUrl ?? null,
        cuentaBancariaId: data.cuentaBancariaId ?? null,
        usaCodigoEan13: data.usaCodigoEan13 ?? false,
        diasAlertaVencimientoLotes: data.diasAlertaVencimientoLotes ?? 30,
      },
      update: updateData,
      include: {
        cuentaBancaria: {
          select: {
            cuentaId: true,
            nombreBanco: true,
            numeroCuenta: true,
            moneda: true,
            tipoCuenta: true,
            isActive: true,
          },
        },
      },
    });
    return { miEmpresa, isTogglingOn, isTogglingOff };
  });

  if (data.logoAsset) {
    await replaceOwnerAsset({
      tenantId,
      ownerType: 'miEmpresa',
      ownerId: tenantId,
      slot: 'logo',
      asset: data.logoAsset,
    });
  }

  return {
    data: miEmpresa,
    message: isTogglingOn
      ? 'EAN-13 activated, all products and categories reset'
      : isTogglingOff
        ? 'EAN-13 deactivated, EAN-13 codes cleared'
        : 'Mi Empresa updated',
  };
}
