import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockPrisma } = vi.hoisted(() => ({
	mockPrisma: {
		periodoContable: { findFirst: vi.fn(), findUnique: vi.fn() },
		aperturaPeriodo: { findUnique: vi.fn(), create: vi.fn() },
		cuentaBancaria: { findMany: vi.fn() },
		cuentaPorCobrar: { aggregate: vi.fn() },
		cuentaPorPagar: { aggregate: vi.fn() },
		tenantAccountingPolicy: { findUnique: vi.fn() },
	},
}));

vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));
vi.mock("@/features/contabilidad/services/financial-auxiliary-checkpoint-service", () => ({
	collectFinancialAuxiliaryEvidence: vi.fn(),
}));

import { AperturaPeriodoService } from "../apertura-periodo-service";
import { TipoPeriodo } from "../periodo-contable-types";
import { collectFinancialAuxiliaryEvidence } from
	"@/features/contabilidad/services/financial-auxiliary-checkpoint-service";
import { hashImmutableFinancialEvidence } from
	"@/features/contabilidad/services/immutable-financial-evidence";

const period = {
	periodoId: "periodo-nuevo",
	tenantId: "tenant-1",
	tipo: TipoPeriodo.MENSUAL,
	fechaInicio: new Date("2026-04-01T00:00:00.000Z"),
};

function entry(sourceType: string, amount: string) {
	return {
		sourceId: sourceType,
		sourceType,
		status: "VERIFIED_AT_CUTOFF",
		identity: {},
		originalAmount: amount,
		originalCurrency: "CUP",
		functionalAmount: amount,
		functionalCurrency: "CUP",
		fxEvidence: null,
		evidenceFingerprint: `fingerprint-${sourceType}`,
	};
}

describe("AperturaPeriodoService", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mockPrisma.periodoContable.findUnique.mockResolvedValue(period);
		mockPrisma.aperturaPeriodo.findUnique.mockResolvedValue(null);
		mockPrisma.periodoContable.findFirst.mockResolvedValue(null);
		mockPrisma.cuentaBancaria.findMany.mockResolvedValue([]);
		mockPrisma.cuentaPorCobrar.aggregate.mockResolvedValue({ _sum: { montoDeuda: null, montoPagado: null } });
		mockPrisma.cuentaPorPagar.aggregate.mockResolvedValue({ _sum: { saldoPendiente: null } });
		mockPrisma.tenantAccountingPolicy.findUnique.mockResolvedValue({
			functionalCurrencyCode: "CUP",
		});
		vi.mocked(collectFinancialAuxiliaryEvidence).mockRejectedValue(
			new Error("evidencia de corte incompleta"),
		);
	});

	it("rejects opening when no complete verified opening-balance evidence exists", async () => {
		await expect(
			AperturaPeriodoService.createAperturaPeriodo("periodo-nuevo", "tenant-1", "user-1"),
		).rejects.toMatchObject({ code: "APERTURA_SALDOS_NO_VERIFICABLES" });

		expect(mockPrisma.aperturaPeriodo.create).not.toHaveBeenCalled();
	});

	it("returns the existing tenant opening on retry without creating a duplicate", async () => {
		const evidence = { origen: "RECONSTRUCCION_AUDITADA", cutoffAt: period.fechaInicio.toISOString() };
		const opening = {
			aperturaId: "apertura-existente",
			periodoId: period.periodoId,
			tenantId: period.tenantId,
			detalleJson: { ...evidence, evidenceHash: hashImmutableFinancialEvidence(evidence) },
		};
		mockPrisma.aperturaPeriodo.findUnique.mockResolvedValue(opening);

		await expect(
			AperturaPeriodoService.createAperturaPeriodo("periodo-nuevo", "tenant-1", "user-1"),
		).resolves.toEqual(opening);

		expect(mockPrisma.aperturaPeriodo.create).not.toHaveBeenCalled();
	});

	it("rejects a tampered reconstructed opening instead of treating it as an idempotent retry", async () => {
		mockPrisma.aperturaPeriodo.findUnique.mockResolvedValue({
			aperturaId: "apertura-alterada",
			periodoId: period.periodoId,
			tenantId: period.tenantId,
			detalleJson: {
				origen: "RECONSTRUCCION_AUDITADA",
				cutoffAt: period.fechaInicio.toISOString(),
				evidenceHash: "0".repeat(64),
			},
		});

		await expect(
			AperturaPeriodoService.createAperturaPeriodo("periodo-nuevo", "tenant-1", "user-1"),
		).rejects.toMatchObject({ code: "APERTURA_SALDOS_NO_VERIFICABLES" });
		expect(mockPrisma.aperturaPeriodo.create).not.toHaveBeenCalled();
	});

	it("rejects validly hashed evidence from a different cutoff", async () => {
		const cutoffAt = new Date(period.fechaInicio.getTime() - 1).toISOString();
		const evidence = { origen: "RECONSTRUCCION_AUDITADA", cutoffAt };
		mockPrisma.aperturaPeriodo.findUnique.mockResolvedValue({
			aperturaId: "apertura-existente",
			periodoId: period.periodoId,
			tenantId: period.tenantId,
			detalleJson: { ...evidence, evidenceHash: hashImmutableFinancialEvidence(evidence) },
		});

		await expect(
			AperturaPeriodoService.createAperturaPeriodo(period.periodoId, period.tenantId, "user-1"),
		).rejects.toMatchObject({ code: "APERTURA_SALDOS_NO_VERIFICABLES" });
		expect(mockPrisma.aperturaPeriodo.create).not.toHaveBeenCalled();
	});

	it("reconstructs, reconciles and persists historical cutoff evidence", async () => {
		const evidence = {
			bankAccounts: [entry("BANK_ACCOUNT", "100"), entry("CAJA_PRINCIPAL_CONTROL_TOTAL", "0")],
			inventory: [entry("INVENTORY_CONTROL_TOTAL", "250")],
			receivables: [
				entry("RECEIVABLE_CONTROL_TOTAL", "200"),
				entry("PRESTAMOS_OTORGADOS_CONTROL_TOTAL", "30"),
				entry("ANTICIPOS_PROVEEDORES_CONTROL_TOTAL", "20"),
			],
			payables: [
				entry("PAYABLE_CONTROL_TOTAL", "100"),
				entry("ANTICIPOS_CLIENTES_CONTROL_TOTAL", "15"),
			],
			debt: [entry("DEBT_CONTROL_TOTAL", "80")],
			capital: [
				entry("CAPITAL_CONTROL_TOTAL", "370"),
				entry("RESULTADOS_ACUMULADOS_CONTROL_TOTAL", "25"),
				entry("RESULTADO_PERIODO_CONTROL_TOTAL", "10"),
			],
		};
		vi.mocked(collectFinancialAuxiliaryEvidence).mockResolvedValue(evidence);
		mockPrisma.aperturaPeriodo.create.mockImplementation(async ({ data }) => ({
			aperturaId: "apertura-nueva",
			...data,
		}));

		const result = await AperturaPeriodoService.createAperturaPeriodo(
			"periodo-nuevo", "tenant-1", "user-1",
		);

		expect(collectFinancialAuxiliaryEvidence).toHaveBeenCalledWith(expect.objectContaining({
			tenantId: "tenant-1",
			cutoffAt: period.fechaInicio,
			functionalCurrency: "CUP",
		}));
		expect(result).toMatchObject({
			tenantId: "tenant-1",
			periodoId: "periodo-nuevo",
			saldoBancoInicial: "100",
			saldoCajaInicial: "0",
			saldoInventarioInicial: "250",
			saldoCuentasCobrarInicial: "200",
			saldoCuentasPagarInicial: "100",
			saldoCapitalInicial: "370",
			saldoResultadoAcumInicial: "35",
			detalleJson: expect.objectContaining({
				origen: "RECONSTRUCCION_AUDITADA",
				evidencia: evidence,
				totales: expect.objectContaining({ difference: "0" }),
			}),
		});
	});

	it("rejects an older multi-currency summary instead of summing unlike currencies", async () => {
		mockPrisma.periodoContable.findFirst.mockResolvedValue({
			periodoId: "periodo-anterior",
			codigo: "2026-03",
			estado: "CERRADO",
			resumenJson: { saldosPorMoneda: { CUP: 100, USD: 20, MLC: 5 } },
		});

		await expect(
			AperturaPeriodoService.createAperturaPeriodo("periodo-nuevo", "tenant-1", "user-1"),
		).rejects.toMatchObject({ code: "APERTURA_SALDOS_NO_VERIFICABLES" });

		expect(mockPrisma.aperturaPeriodo.create).not.toHaveBeenCalled();
	});

	it("rejects a V3-shaped balance that does not explicitly split opening rubrics", async () => {
		mockPrisma.periodoContable.findFirst.mockResolvedValue({
			periodoId: "periodo-anterior",
			codigo: "2026-03",
			estado: "CERRADO",
			resumenJson: {
				version: 3,
				tenantId: "tenant-1",
				cutoffAt: "2026-04-01T00:00:00.000Z",
				functionalCurrency: "CUP",
				approvedAt: "2026-04-01T00:00:02.000Z",
				balance: {
					assets: {
						cashAndBanks: 100,
						inventory: { total: 50 },
						receivables: 20,
					},
					liabilities: { payables: 15, externalDebt: 10 },
					equity: { capital: 100, retainedEarnings: 30, currentResult: 15 },
				},
			},
		});

		await expect(
			AperturaPeriodoService.createAperturaPeriodo("periodo-nuevo", "tenant-1", "user-1"),
		).rejects.toMatchObject({ code: "APERTURA_SALDOS_NO_VERIFICABLES" });

		expect(mockPrisma.aperturaPeriodo.create).not.toHaveBeenCalled();
	});
});
