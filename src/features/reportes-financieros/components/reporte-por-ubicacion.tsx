"use client";

import { useState, useEffect } from "react";
import { useAlmacenes } from "@/features/almacenes/hooks/use-almacenes";
import { usePuntosDeVenta } from "@/features/puntos-venta/hooks/use-puntos-de-venta";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import {
	Select,
	SelectContent,
	SelectGroup,
	SelectItem,
	SelectLabel,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { FileIcon as FilePdf, FileText, Warehouse, Store, Package, Boxes, DollarSign } from "lucide-react";
import { exportToPdf, exportToCsv } from "@/lib/export-utils";
import {
	BarChart,
	Bar,
	XAxis,
	YAxis,
	CartesianGrid,
	Tooltip,
	Legend,
	ResponsiveContainer,
} from "recharts";
import {
	StaggerContainer,
	StaggerItem,
	AnimatedCard,
} from "@/components/ui/animations";
import { cn, formatCurrency } from "@/lib/utils";
import { getStockPorUbicacionAction } from "@/features/productos/actions";
import { getProductDisplayIdentifier } from "@/lib/product-display-utils";
import { useInventoryValuation } from "./use-inventory-valuation";
;


import { SURFACE_CARD_CLASS, CHART_COLORS } from "@/features/reportes-financieros/lib/reporte-styles"
import { ReportErrorState } from "./report-error-state";
import { ReportKpiCard } from "./report-kpi-card"

export function ReportePorUbicacion() {
	const [ubicacionId, setUbicacionId] = useState<string>("");
	const [tipoUbicacion, setTipoUbicacion] = useState<"almacen" | "punto_venta">(
		"almacen",
	);

	// ─── Hooks ────────────────────────────────────────────
	const { almacenes } = useAlmacenes();

	const { puntosDeVenta: puntosVenta } = usePuntosDeVenta();

	// ─── Server Actions state ─────────────────────────────
	const [productosUbicacion, setProductosUbicacion] = useState<any[]>([]);
	const [isLoadingStock, setIsLoadingStock] = useState(false);
	const [stockError, setStockError] = useState<string | null>(null);
	const { valuacion, valoracionError, loadingValuation } = useInventoryValuation();
	const costoFifoPorProducto = new Map(
		(valuacion?.porProducto ?? []).map((p) => [p.productoId, p.costoUnitarioFifo]),
	);
	const costoUnitarioDe = (producto: { id: string; precioCosto: number }) =>
		costoFifoPorProducto.get(producto.id) ?? producto.precioCosto;

	useEffect(() => {
		if (!ubicacionId) return;
		let cancelled = false;
		setIsLoadingStock(true);
		setStockError(null);
		getStockPorUbicacionAction({
			ubicacionId,
			tipoUbicacion,
			includeZero: true,
		}).then((r: any) => {
			if (cancelled) return;
			if (r.success) setProductosUbicacion(r.data ?? []);
			else setStockError(r.error?.message ?? "Error desconocido");
			setIsLoadingStock(false);
		});
		return () => {
			cancelled = true;
		};
	}, [ubicacionId, tipoUbicacion]);

	const handleUbicacionChange = (value: string) => {
		const [tipo, id] = value.split(":");
		setTipoUbicacion(tipo as "almacen" | "punto_venta");
		setUbicacionId(id);
	};

	const chartData = productosUbicacion
		?.filter((p: any) => p.stockUbicacion > 0)
		.slice(0, 10)
		.map((p: any) => ({
			name:
				getProductDisplayIdentifier(p).length > 15
					? getProductDisplayIdentifier(p).substring(0, 15) + "..."
					: getProductDisplayIdentifier(p),
			stock: p.stockUbicacion,
			valor: p.stockUbicacion * costoUnitarioDe(p),
		}));

	const nombreUbicacion =
		tipoUbicacion === "almacen"
			? almacenes?.find((a) => a.almacenId === ubicacionId)?.nombre
			: puntosVenta?.find((p) => p.pvId === ubicacionId)?.nombre;

	const handleExportPdf = () => {
		if (!productosUbicacion) return;
		exportToPdf(
			productosUbicacion,
			null,
			`Inventario en ${tipoUbicacion === "almacen" ? "Almacén" : "Punto de Venta"}: ${nombreUbicacion}`,
		);
	};

	const handleExportCsv = () => {
		if (!productosUbicacion) return;

		const data = productosUbicacion.map((producto: any) => ({
			ID: producto.id,
			"Código Interno": producto.codigoInterno || "",
			Producto: getProductDisplayIdentifier(producto),
			Nombre: producto.nombre,
			Categoria: (producto as any)?.categoria?.nombre ?? "",
			Subcategoria: (producto as any)?.subcategoria?.nombre ?? "",
			"Stock en Ubicación": producto.stockUbicacion,
			"Precio Costo": producto.precioCosto,
			"Valor en Ubicación": producto.stockUbicacion * costoUnitarioDe(producto),
		}));

		exportToCsv(data, `Inventario_${nombreUbicacion}`);
	};

	if (valoracionError) return <ReportErrorState title="Valorización no disponible" description={valoracionError} />;
	if (loadingValuation) return <Skeleton className="h-40 w-full" aria-label="Cargando valorización" />;
	if (productosUbicacion?.some((p) => (p.stockUbicacion ?? 0) > 0 && !costoFifoPorProducto.has(p.id))) {
	  return <ReportErrorState title="Valorización no disponible" description="Los productos cambiaron desde la consulta de valorización. Vuelve a consultar." />;
	}

	return (
		<StaggerContainer className="space-y-4">
			<StaggerItem className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
				<div className="flex items-center gap-4">
					<Select
						value={`${tipoUbicacion}:${ubicacionId}`}
						onValueChange={handleUbicacionChange}
					>
						<SelectTrigger className="w-[300px]">
							<SelectValue placeholder="Selecciona una ubicación" />
						</SelectTrigger>
						<SelectContent>
							<SelectGroup>
								<SelectLabel>Almacenes</SelectLabel>
								{almacenes?.map((almacen) => (
									<SelectItem
										key={almacen.almacenId}
										value={`almacen:${almacen.almacenId}`}
									>
										<div className="flex items-center">
											<Warehouse className="mr-2 h-4 w-4" />
											{almacen.nombre}
										</div>
									</SelectItem>
								))}
							</SelectGroup>
							<SelectGroup>
								<SelectLabel>Puntos de Venta</SelectLabel>
								{puntosVenta?.map((punto) => (
									<SelectItem
										key={punto.pvId}
										value={`punto_venta:${punto.pvId}`}
									>
										<div className="flex items-center">
											<Store className="mr-2 h-4 w-4" />
											{punto.nombre}
										</div>
									</SelectItem>
								))}
							</SelectGroup>
						</SelectContent>
					</Select>
				</div>
				<div className="flex items-center gap-2">
					<Button
						variant="outline"
						size="sm"
						onClick={handleExportPdf}
						disabled={!ubicacionId}
					>
						<FilePdf className="mr-2 h-4 w-4" />
						PDF
					</Button>
					<Button
						variant="outline"
						size="sm"
						onClick={handleExportCsv}
						disabled={!ubicacionId}
					>
						<FileText className="mr-2 h-4 w-4" />
						CSV
					</Button>
				</div>
			</StaggerItem>

			{!ubicacionId ? (
				<StaggerItem>
					<div>
						<div className="flex h-100 items-center justify-center rounded-md border border-dashed">
							<div className="text-center">
								<h3 className="text-lg font-medium">
									Selecciona una ubicación
								</h3>
								<p className="text-sm text-muted-foreground">
									Elige un almacén o punto de venta para ver su inventario
								</p>
							</div>
						</div>
					</div>
				</StaggerItem>
			) : stockError ? (
				<StaggerItem>
					<div>
						<div className="flex h-100 items-center justify-center rounded-md border border-dashed border-destructive/30 bg-destructive/10">
							<div className="text-center text-destructive">
								<h3 className="text-lg font-medium">Error al cargar datos</h3>
								<p className="text-sm">
									No se pudo obtener el inventario de la ubicación seleccionada.
									<br />
									{stockError}
								</p>
							</div>
						</div>
					</div>
				</StaggerItem>
			) : isLoadingStock ? (
				<StaggerItem>
					<Skeleton className="h-100 w-full" />
				</StaggerItem>
			) : (
					<StaggerItem className="grid gap-4 md:grid-cols-3">
						<AnimatedCard>
							<ReportKpiCard
								label="Productos en ubicación"
								value={(
									productosUbicacion?.filter((p: any) => p.stockUbicacion > 0)
										.length || 0
								).toLocaleString()}
								icon={Package}
							/>
						</AnimatedCard>
						<AnimatedCard>
							<ReportKpiCard
								label="Unidades totales"
								value={(
									productosUbicacion?.reduce(
										(sum: any, p: any) => sum + p.stockUbicacion,
										0,
									) || 0
								).toLocaleString()}
								icon={Boxes}
							/>
						</AnimatedCard>
						<AnimatedCard>
							<ReportKpiCard
								label="Valor del inventario (FIFO)"
								value={formatCurrency(
									productosUbicacion?.reduce(
										(sum: any, p: any) =>
											sum + p.stockUbicacion * costoUnitarioDe(p),
										0,
									) ?? 0,
								)}
								icon={DollarSign}
							/>
						</AnimatedCard>
					</StaggerItem>
				)}

			{ubicacionId && !stockError && !isLoadingStock && (
				<>
					<StaggerItem>
						<AnimatedCard>
							<Card className={SURFACE_CARD_CLASS}>
								<CardContent className="p-4">
									<h3 className="mb-1 text-lg font-medium">
										Top 10 Productos por Stock
									</h3>
																<p className="mb-4 text-xs text-muted-foreground">Valores a costo FIFO medio por producto (aditivo al total del inventario); sin lote se usa el precio de costo actual.</p>
									<ResponsiveContainer width="100%" height={300}>
										<BarChart data={chartData}>
											<CartesianGrid strokeDasharray="3 3" />
											<XAxis dataKey="name" />
											<YAxis />
											<Tooltip
												formatter={(value, name) => [
													name === "Stock" ? value : formatCurrency(Number(value)),
													name,
												]}
											/>
											<Legend />
											<Bar
												dataKey="stock"
												name="Stock"
												fill={CHART_COLORS[0]}
												radius={[4, 4, 0, 0]}
											/>
											<Bar
												dataKey="valor"
												name="Valor"
												fill={CHART_COLORS[1]}
												radius={[4, 4, 0, 0]}
											/>
										</BarChart>
									</ResponsiveContainer>
								</CardContent>
							</Card>
						</AnimatedCard>
					</StaggerItem>

					<StaggerItem>
						<AnimatedCard>
							<Card className={SURFACE_CARD_CLASS}>
								<CardContent className="p-0">
									<div className="rounded-md border-0">
										<Table>
											<TableHeader className="bg-muted/50">
												<TableRow>
													<TableHead>Producto</TableHead>
													<TableHead>Categoría</TableHead>
													<TableHead>Subcategoría</TableHead>
													<TableHead className="text-right">
														Stock en Ubicación
													</TableHead>
													<TableHead className="text-right">
														Precio Costo
													</TableHead>
													<TableHead className="text-right">
																		Valor en Ubicación (FIFO)
																		</TableHead>
												</TableRow>
											</TableHeader>
											<TableBody>
												{productosUbicacion &&
												productosUbicacion.length === 0 ? (
													<TableRow>
														<TableCell
															colSpan={6}
															className="text-center py-8 text-muted-foreground"
														>
															No hay productos con stock en esta ubicación
														</TableCell>
													</TableRow>
												) : (
													productosUbicacion?.map((producto: any) => (
														<TableRow
															key={producto.id}
															className="hover:bg-muted/50 transition-colors"
														>
															<TableCell className="font-medium">
																{getProductDisplayIdentifier(producto)}
															</TableCell>
															<TableCell>
																{(producto as any)?.categoria?.nombre ?? "-"}
															</TableCell>
															<TableCell>
																{(producto as any)?.subcategoria?.nombre ?? "-"}
															</TableCell>
															<TableCell className="text-right">
																<Badge
																	variant={
																		producto.stockUbicacion > 5
																			? "default"
																			: "destructive"
																	}
																>
																	{producto.stockUbicacion}
																</Badge>
															</TableCell>
															<TableCell className="text-right">
																{formatCurrency(producto.precioCosto)}
															</TableCell>
															<TableCell className="text-right">
																{formatCurrency(producto.stockUbicacion * costoUnitarioDe(producto))}
															</TableCell>
														</TableRow>
													))
												)}
											</TableBody>
										</Table>
									</div>
								</CardContent>
							</Card>
						</AnimatedCard>
					</StaggerItem>
				</>
			)}
		</StaggerContainer>
	);
}
