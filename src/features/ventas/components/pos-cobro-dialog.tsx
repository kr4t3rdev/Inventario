'use client';

import { useMemo, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogHeader,
	DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Loader2 } from 'lucide-react';
import { formatCurrency } from '@/lib/utils';
import type { ActionResponse } from '@/lib/server-actions';
import { calcularVuelto } from '@/features/ventas/services/pos-vuelto-calcu';

/** Método de pago del cobro del POS. */
export type MetodoPagoPos = 'EFECTIVO' | 'TARJETA' | 'TRANSFERENCIA' | 'CREDITO' | 'MIXTO';

/** Datos normalizados del cobro que el diálogo devuelve al confirmarse. */
export interface CobroPos {
	cuponCodigo?: string;
	cashbackPuntosEsperados?: number;
	metodoPago: MetodoPagoPos;
	montoEfectivo: number | null;
	montoTarjeta: number | null;
	montoTransferencia: number | null;
	montoCredito: number | null;
	montoRecibidoEfectivo: number | null;
}

type Cotizacion = { total: number; descuentoCupon: number; cashbackPuntos?: number };

interface PosCobroDialogProps {
	soloCredito?: boolean;
	clienteIdentificado?: boolean;
	cotizarCupon?: (codigo: string) => Promise<ActionResponse<Cotizacion>>;
	open: boolean;
	onOpenChange: (open: boolean) => void;
	total: number;
	isProcessing?: boolean;
	onConfirm: (cobro: CobroPos) => void;
}

function toNum(v: string): number {
	const n = Number(v);
	return Number.isFinite(n) ? Math.round(n) : 0;
}

/**
 * @description Diálogo de cobro del POS (VC): método de pago, desglose por
 * método, monto recibido en efectivo y vuelto en vivo; bloquea el cobro cuando
 * el recibido no alcanza la porción en efectivo o el MIXTO no suma el total.
 * @param {PosCobroDialogProps} props - Apertura, total y callback de confirmación.
 * @returns {JSX.Element} Diálogo de cobro.
 */
export function PosCobroDialog({ open, onOpenChange, total: totalBase, isProcessing, onConfirm, cotizarCupon, clienteIdentificado, soloCredito }: PosCobroDialogProps) {
	const [metodoElegido, setMetodoPago] = useState<MetodoPagoPos>('EFECTIVO');
	const metodoPago = soloCredito ? 'CREDITO' : metodoElegido;
	const [montoEfectivoTxt, setMontoEfectivoTxt] = useState('');
	const [montoTarjetaTxt, setMontoTarjetaTxt] = useState('');
	const [montoTransferenciaTxt, setMontoTransferenciaTxt] = useState('');
	const [recibidoTxt, setRecibidoTxt] = useState('');

	const [codigo, setCodigo] = useState('');
	const [cotizacion, setCotizacion] = useState<Cotizacion | null>(null);
	const [errorCupon, setErrorCupon] = useState('');
	const [cotizando, setCotizando] = useState(false);
	const consultando = useRef(false);
	const confirmado = useRef(false);
	const codigoNormalizado = codigo.trim().toUpperCase();
	const total = cotizacion?.total ?? totalBase;

	const cambiarCodigo = (valor: string) => {
		setCodigo(valor);
		setCotizacion(null);
		setErrorCupon('');
	};

	const validar = async () => {
		if (!cotizarCupon || !codigoNormalizado || isProcessing || consultando.current || confirmado.current) return;
		consultando.current = true;
		setCotizando(true);
		setCotizacion(null);
		setErrorCupon('');
		try {
			const resultado = await cotizarCupon(codigoNormalizado);
			if (resultado.success) setCotizacion(resultado.data);
			else if (resultado.error.code === 'CUPON_INVALIDO') {
				setErrorCupon(clienteIdentificado === false
					? 'Selecciona un cliente para aplicar el cupón'
					: 'No se pudo aplicar el cupón. Revisa el código o retíralo para continuar');
			} else setErrorCupon('No se pudo validar el cupón. Inténtalo de nuevo');
		} catch {
			setErrorCupon('No se pudo validar el cupón');
		} finally {
			consultando.current = false;
			setCotizando(false);
		}
	};

	const requiereEfectivo = metodoPago === 'EFECTIVO' || metodoPago === 'MIXTO';
	const montoEfectivo = metodoPago === 'EFECTIVO' ? total : metodoPago === 'MIXTO' ? toNum(montoEfectivoTxt) : 0;
	const recibido = recibidoTxt === '' ? null : toNum(recibidoTxt);

	const vuelto = useMemo(
		() => calcularVuelto(metodoPago, montoEfectivo, recibido),
		[metodoPago, montoEfectivo, recibido],
	);

	const desgloseMixtoIncompleto =
		metodoPago === 'MIXTO' &&
		toNum(montoEfectivoTxt) + toNum(montoTarjetaTxt) + toNum(montoTransferenciaTxt) !== total;

	const recibidoInsuficiente = requiereEfectivo && recibido == null;
	const recibidoCorto = requiereEfectivo && recibido != null && recibido < montoEfectivo;

	const mezclaIncompatible = clienteIdentificado && metodoPago === 'MIXTO' &&
		montoEfectivo > 0 && (toNum(montoTarjetaTxt) > 0 || toNum(montoTransferenciaTxt) > 0);
	const puedeCobrar = !cotizando && (!codigoNormalizado || cotizacion !== null) &&
		!isProcessing && !desgloseMixtoIncompleto && !recibidoInsuficiente &&
		!recibidoCorto && !mezclaIncompatible;

	const cobrar = () => {
		if (!puedeCobrar || consultando.current || confirmado.current) return;
		confirmado.current = true;
		onConfirm({
			...(codigoNormalizado && cotizacion ? { cuponCodigo: codigoNormalizado,
				...(cotizacion.cashbackPuntos ? { cashbackPuntosEsperados: cotizacion.cashbackPuntos } : {}) } : {}),
			metodoPago,
			montoEfectivo: metodoPago === 'EFECTIVO' ? total : metodoPago === 'MIXTO' ? toNum(montoEfectivoTxt) : null,
			montoTarjeta: metodoPago === 'TARJETA' ? total : metodoPago === 'MIXTO' ? toNum(montoTarjetaTxt) : null,
			montoTransferencia: metodoPago === 'TRANSFERENCIA' ? total : metodoPago === 'MIXTO' ? toNum(montoTransferenciaTxt) : null,
			montoCredito: metodoPago === 'CREDITO' ? total : null,
			montoRecibidoEfectivo: requiereEfectivo ? recibido : null,
		});
	};

	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent className="sm:max-w-md">
				<DialogHeader>
					<DialogTitle>{soloCredito ? 'Venta a crédito' : 'Cobrar venta'}</DialogTitle>
					<DialogDescription>
						{soloCredito ? 'Total pendiente' : 'Total a cobrar'}: {formatCurrency(total)}
					</DialogDescription>
				</DialogHeader>

				<div className="grid gap-4 py-2">
					{cotizarCupon && (
						<div className="grid gap-2">
							<Label htmlFor="pos-cupon">Código de cupón</Label>
							<Input id="pos-cupon" value={codigo} disabled={cotizando || isProcessing}
								onChange={(e) => {
									setCodigo(e.target.value);
									setCotizacion(null);
									setErrorCupon('');
								}} />
							<Button variant="outline" disabled={!codigoNormalizado || cotizando || isProcessing} onClick={validar}>
								{cotizando ? 'Validando…' : 'Validar cupón'}
							</Button>
							{codigoNormalizado && (
								<Button variant="outline" disabled={cotizando || isProcessing} onClick={() => cambiarCodigo('')}>
									Retirar cupón
								</Button>
							)}
							{errorCupon && <p role="alert" className="text-destructive">{errorCupon}</p>}
							{cotizacion && <p role="status">{cotizacion.cashbackPuntos
								? `${cotizacion.cashbackPuntos} puntos estimados de cashback. El total se mantiene sin descuento`
								: cotizacion.descuentoCupon > 0
								? `Descuento de cupón: ${formatCurrency(cotizacion.descuentoCupon)}`
								: 'El cupón no se aplicó. El total se mantiene sin descuento'}</p>}
						</div>
					)}

					{!soloCredito && <div className="grid gap-1">
						<Label htmlFor="metodo-pago">Método de pago</Label>
						<select
							id="metodo-pago"
							className="h-9 rounded-md border bg-background px-3 text-sm"
							value={metodoPago}
							onChange={(e) => setMetodoPago(e.target.value as MetodoPagoPos)}
						>
							<option value="EFECTIVO">Efectivo</option>
							<option value="TARJETA">Tarjeta</option>
							<option value="TRANSFERENCIA">Transferencia</option>
							<option value="MIXTO">Mixto</option>
						</select>
					</div>}

					{mezclaIncompatible && (
						<p role="alert" className="text-sm text-destructive">
							Esta factura no permite combinar efectivo con tarjeta o transferencia.
							Elige efectivo o usa solo medios bancarios.
						</p>
					)}
					{metodoPago === 'MIXTO' && (
						<div className="grid gap-2 rounded-md border p-3">
							<p className="text-xs font-medium text-muted-foreground">
								Desglose mixto (debe sumar {formatCurrency(total)})
							</p>
							<div className="grid gap-1">
								<Label htmlFor="monto-efectivo">Monto efectivo</Label>
								<Input id="monto-efectivo" inputMode="numeric" value={montoEfectivoTxt} onChange={(e) => setMontoEfectivoTxt(e.target.value)} />
							</div>
							<div className="grid gap-1">
								<Label htmlFor="monto-tarjeta">Monto tarjeta</Label>
								<Input id="monto-tarjeta" inputMode="numeric" value={montoTarjetaTxt} onChange={(e) => setMontoTarjetaTxt(e.target.value)} />
							</div>
							<div className="grid gap-1">
								<Label htmlFor="monto-transferencia">Monto transferencia</Label>
								<Input id="monto-transferencia" inputMode="numeric" value={montoTransferenciaTxt} onChange={(e) => setMontoTransferenciaTxt(e.target.value)} />
							</div>
							{desgloseMixtoIncompleto && (
								<p className="text-xs text-destructive">
									La suma de los montos debe ser igual al total de la venta.
								</p>
							)}
						</div>
					)}

					{requiereEfectivo && (
						<div className="grid gap-1">
							<Label htmlFor="monto-recibido">Monto recibido (efectivo)</Label>
							<Input
								id="monto-recibido"
								inputMode="numeric"
								value={recibidoTxt}
								onChange={(e) => setRecibidoTxt(e.target.value)}
								placeholder={`Mínimo ${formatCurrency(montoEfectivo)}`}
							/>
						</div>
					)}

					{recibidoCorto && (
						<p className="text-xs font-medium text-destructive">
							El monto recibido es insuficiente para cubrir el efectivo.
						</p>
					)}

					{vuelto != null && recibido != null && recibido >= montoEfectivo && (
						<p className="rounded-md bg-emerald-50 px-3 py-2 text-sm font-semibold text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300">
							Vuelto a entregar: {formatCurrency(vuelto)}
						</p>
					)}
				</div>

				<div className="flex justify-end gap-2">
					<Button variant="outline" onClick={() => onOpenChange(false)} disabled={isProcessing}>
						Cancelar
					</Button>
					<Button onClick={cobrar} disabled={!puedeCobrar}>
						{isProcessing ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
						{soloCredito ? 'Confirmar a crédito' : 'Cobrar'}
					</Button>
				</div>
			</DialogContent>
		</Dialog>
	);
}
