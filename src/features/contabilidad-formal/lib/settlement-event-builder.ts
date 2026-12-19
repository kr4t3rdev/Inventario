/**
 * @description Construye los eventos formales de liquidación de cuentas por
 * cobrar y por pagar (COBRO_CXC / PAGO_CXP), preservando la valoracion exacta
 * de la escritura operativa.
 *
 * Igual que el builder de pagos cash, el constructor NO recalcula moneda ni
 * tipo de cambio: consume la valoracion ya persistida en la conciliacion, de
 * modo que el asiento formal y la fila operativa comparten la misma evidencia
 * FX.
 */

import type { DecimalInput } from '../services/posting-engine';
import { Prisma } from '@/generated/prisma/client';

export type SettlementDecimalInput = DecimalInput;

/** Origen operativo del evento: la conciliacion que lo produjo. */
export type SettlementOriginType =
	| 'reconciliacion_venta'
	| 'reconciliacion_gasto'
	| 'reconciliacion_servicio'
	| 'cobro_cxc_externo'
	| 'pago_cxp_externo';

export interface SettlementEvent {
	tipo: 'COBRO_CXC' | 'PAGO_CXP' | 'COBRO_SERVICIO';
	fecha: Date;
	descripcion: string;
	origen: { tipo: SettlementOriginType; id: string };
	monto: SettlementDecimalInput;
	moneda: string;
	montoFuncional: SettlementDecimalInput | null;
	monedaFuncional: string | null;
	tasaCambio: SettlementDecimalInput | null;
	fxEvidenceFingerprint: string | null;
	medioCobro?: 'CAJA' | 'BANCOS';
	cuentaBancariaId?: string;
	referencia?: string;
	auxiliares?: { diferenciaFx?: SettlementDecimalInput };
}

export interface SettlementEventParams {
	/** Identificador de la conciliacion que origina el evento. */
	reconciliationId: string;
	/** Monto en moneda original (el de la conciliacion). */
	amount: SettlementDecimalInput;
	/** Moneda original del cobro o pago. */
	currency: string;
	/** Monto ya convertido a moneda funcional (null si el writer no lo persistio). */
	functionalAmount?: SettlementDecimalInput | null;
	/** Importe funcional histórico aplicado a la CxC externa, ya persistido. */
	valorContableAplicado?: string;
	/** Moneda funcional del tenant (persistida o de la politica contable). */
	functionalCurrency?: string | null;
	/** Tasa aplicada en la conciliacion. */
	exchangeRate?: SettlementDecimalInput | null;
	/** Huella de la evidencia FX (obligatoria si la moneda difiere de la funcional). */
	fxEvidenceFingerprint?: string | null;
	/** Tipo de la cuenta bancaria emisora (EFECTIVO = CAJA, resto = BANCOS). */
	treasuryAccountType?: string | null;
	/** Fecha operativa de la conciliacion. */
	fecha: Date;
	/** Referencia externa (idempotencia, numero de operacion, etc.). */
	reference?: string;
	/** Descripcion legible del evento. */
	descripcion?: string;
}

/**
 * @description Deriva el medio de cobro desde el tipo de la cuenta bancaria.
 * @param {string | null | undefined} treasuryAccountType - Tipo de la cuenta bancaria.
 * @returns {'CAJA' | 'BANCOS'} CAJA para efectivo, BANCOS para el resto.
 */
export function derivarMedioCobro(treasuryAccountType?: string | null): 'CAJA' | 'BANCOS' {
	return treasuryAccountType === 'EFECTIVO' ? 'CAJA' : 'BANCOS';
}

/**
 * @description Construye un evento de liquidacion (cobro o pago) a partir de una
 * conciliacion ya persistida.
 * @param {SettlementEventParams} params - Conciliacion y evidencia ya persistidas.
 * @param {'COBRO_CXC' | 'PAGO_CXP'} tipo - Plantilla formal a emitir.
 * @param {SettlementOriginType} origenTipo - Tipo de conciliacion de origen.
 * @returns {SettlementEvent} Evento apto para el motor formal.
 */
export function buildSettlementEvent(
	params: SettlementEventParams,
	tipo: 'COBRO_CXC' | 'PAGO_CXP' | 'COBRO_SERVICIO',
	origenTipo: SettlementOriginType,
): SettlementEvent {
	if (origenTipo === 'cobro_cxc_externo' && tipo !== 'COBRO_CXC') {
		throw new Error('El origen externo solo corresponde a cobros de CxC');
	}
	if (origenTipo === 'pago_cxp_externo' && tipo !== 'PAGO_CXP') {
		throw new Error('El origen externo solo corresponde a pagos de CxP');
	}
	let diferenciaFx: SettlementDecimalInput = 0;
	if (origenTipo === 'cobro_cxc_externo' || origenTipo === 'pago_cxp_externo') {
		const decimalFuncional = /^\d{1,16}(?:\.\d{1,4})?$/;
		const esCobro = origenTipo === 'cobro_cxc_externo';
		if (typeof params.functionalAmount !== 'string' || !decimalFuncional.test(params.functionalAmount)
			|| typeof params.valorContableAplicado !== 'string' || !decimalFuncional.test(params.valorContableAplicado)) {
			throw new Error(esCobro
				? 'El cobro externo requiere importes funcionales verificables'
				: 'El pago externo requiere importes funcionales verificables');
		}
		const pagado = new Prisma.Decimal(params.functionalAmount);
		const aplicado = new Prisma.Decimal(params.valorContableAplicado);
		if (!pagado.gt(0) || !aplicado.gt(0)) throw new Error('Los importes funcionales deben ser positivos');
		// Cobro: diferencia = recibido − aplicado (recibir más que el valor
		// contable es ganancia). Pago: diferencia = aplicado − pagado (pagar
		// menos que el valor contable es ganancia). El signo opuesto refleja que
		// la plantilla PAGO_CXP debita la CxP por el aplicado y acredita la
		// diferencia como ingreso cuando es positiva, igual que el cobro.
		diferenciaFx = esCobro
			? pagado.minus(aplicado).toString()
			: aplicado.minus(pagado).toString();
	}
	const fingerprint = params.fxEvidenceFingerprint ?? null;
	return {
		tipo,
		fecha: params.fecha,
		descripcion:
			params.descripcion ??
			(tipo === 'COBRO_CXC'
				? 'Cobro de cuenta por cobrar'
				: tipo === 'COBRO_SERVICIO'
					? 'Cobro de servicio'
					: 'Pago de cuenta por pagar'),
		origen: { tipo: origenTipo, id: params.reconciliationId },
		monto: params.amount,
		moneda: params.currency,
		montoFuncional: params.functionalAmount ?? null,
		monedaFuncional: params.functionalCurrency ?? null,
		tasaCambio: params.exchangeRate ?? null,
		fxEvidenceFingerprint: fingerprint,
		...(params.treasuryAccountType == null
			? {}
			: { medioCobro: derivarMedioCobro(params.treasuryAccountType) }),
		...(params.reference == null ? {} : { referencia: params.reference }),
		auxiliares: { diferenciaFx },
	};
}

/**
 * @description Construye el evento formal de un cobro contra cuentas por cobrar.
 * @param {SettlementEventParams} params - Conciliacion de venta ya persistida.
 * @returns {SettlementEvent} Evento COBRO_CXC apto para el motor formal.
 */
/**
 * @description Construye el evento formal de un cobro de CxC inicial externa.
 * @param {SettlementEventParams} params - Cobro ya persistido con su valor contable aplicado.
 * @returns {SettlementEvent} Evento COBRO_CXC con origen cobro_cxc_externo.
 */
export function buildCobroCxcExternoEvent(params: SettlementEventParams): SettlementEvent {
	return buildSettlementEvent(params, 'COBRO_CXC', 'cobro_cxc_externo');
}

/**
 * @description Construye el evento formal de un pago de CxP inicial externa.
 * @param {SettlementEventParams} params - Pago ya persistido con su valor contable aplicado.
 * @returns {SettlementEvent} Evento PAGO_CXP con origen pago_cxp_externo.
 */
export function buildPagoCxpExternoEvent(params: SettlementEventParams): SettlementEvent {
	return buildSettlementEvent(params, 'PAGO_CXP', 'pago_cxp_externo');
}

export function buildCobroCxcEvent(params: SettlementEventParams): SettlementEvent {
	return buildSettlementEvent(params, 'COBRO_CXC', 'reconciliacion_venta');
}

/**
 * @description Construye el evento formal de un pago contra cuentas por pagar.
 * @param {SettlementEventParams} params - Conciliacion de gasto ya persistida.
 * @returns {SettlementEvent} Evento PAGO_CXP apto para el motor formal.
 */
export function buildPagoCxpEvent(params: SettlementEventParams): SettlementEvent {
	return buildSettlementEvent(params, 'PAGO_CXP', 'reconciliacion_gasto');
}

/**
 * @description Construye el evento formal de un cobro de servicio.
 * @param {SettlementEventParams} params - Conciliación de servicio persistida.
 * @returns {SettlementEvent} Evento COBRO_SERVICIO apto para el motor formal.
 */
export function buildCobroServicioEvent(params: SettlementEventParams): SettlementEvent {
	return buildSettlementEvent(params, 'COBRO_SERVICIO', 'reconciliacion_servicio');
}
