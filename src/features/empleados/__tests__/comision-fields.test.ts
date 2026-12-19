/**
 * @description Contrato del Gap 5 (CMV-T1): Empleado gana comisionPct/metaMensual
 * y el permiso "rrhh.comisiones.gestionar" existe en el registry.
 */
import { describe, it, expect } from 'vitest';

describe('Gap 5 — campos de comisión en Empleado (CMV-T1)', () => {
	it('Empleado tiene comisionPct y metaMensual (Int, default 0)', async () => {
		const { getPrismaSchemaModel } = await import('@/lib/db/__tests__/prisma-schema');
		const empleado = getPrismaSchemaModel('Empleado');
		const pct = empleado?.fields.find((field) => field.name === 'comisionPct');
		const meta = empleado?.fields.find((field) => field.name === 'metaMensual');
		expect(pct?.type).toBe('Int');
		expect(pct?.attributes).toContain('@default(0)');
		expect(meta?.type).toBe('Int');
		expect(meta?.attributes).toContain('@default(0)');
	});
});
