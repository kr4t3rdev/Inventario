/**
 * Seed script para crear los 3 planes de suscripción.
 * Usa las claves del Feature Registry (src/features/planes/feature-registry.ts)
 *
 * Ejecutar: npx tsx prisma/seed/plans-seed.ts
 */

import { createPrismaClient } from "@/lib/db/create-prisma-client";

/* ─── Plan 1: Básico — $30/mes (referido: $25/mes) ─── */

export const PLAN_BASICO_FEATURES: Record<string, boolean> = {
	// Inventario
	productos: true,
	"productos-stock-masivo": false,
	restock: true,
	categorias: true,
	"categorias-ean13": false,
	unidades: true,
	"listas-precios": false,
	"ficha-costo": false,
	"ficha-costo-bulk": false,
	// Paridad Odoo: núcleo auditable en Básico
	kardex: true,
	"ajustes-inventario": true,
	"conteo-fisico": true,
	"unidades-conversion": false,
	"lotes-series": false,
	variantes: false,
	// Operaciones
	almacenes: true,
	"puntos-venta": true,
	transferencias: true,
	mermas: true,
	"ubicaciones-avanzadas": false,
	// Ventas
	"ventas-pos": true,
	"ventas-factura": false,
	"turnos-pos": true,
	"arqueo-caja": true,
	"cuadre-diario": false,
	ofertas: false,
	// Clientes y Facturación
	clientes: false,
	facturacion: false,
	"series-facturacion": false,
	// Compras
	proveedores: true,
	compras: true,
	servicios: false,
	"ordenes-compra": false,
	recepciones: false,
	reabastecimiento: false,
	// Financiero
	"gastos": true,
	contabilidad: true,
	"contabilidad-formal": true,
	"transferencias-bancarias": false,
	"ajustes-bancarios": false,
	"multi-moneda": false,
	"moneda-principal-cambio": false,
	"rentabilidad-compra": true,
	"inyeccion-capital": false,
	"reportes-financieros": true,
	"cuentas-cobrar": false,
	"cuentas-pagar": false,
	"prestamos-cash": false,
	"deudas-cash": false,
	anticipos: false,
	"analisis-estado-cuenta": false,
	"facturas-vencidas": false,
	// Producción
	produccion: false,
	reparaciones: false,
	"mrp-avanzado": false,
	// RRHH
	empleados: true,
	vacaciones: false,
	asistencia: false,
	nomina: false,
	// Empresa y Config
	"mi-empresa": true,
	"mi-empresa-ean13": false,
	contratos: false,
	"gestion-usuarios": true,
	notificaciones: false,
	configuracion: true,
	dashboard: true,
	"upload-mi-empresa-logo": true,
	"upload-clientes-logo": false,
	"upload-vendors-logo": false,
	"upload-profile-avatar": false,
	"upload-deudas-cash-receipt": false,
	"upload-productos-photo": false,
	"upload-contratos-attachment": false,
	"upload-contratos-version": false,
	// Infra
	"backups-semanal": true,
	"backups-diario": false,
	"backups-tiempo-real": false,
	"api-integraciones": false,
	// CRM y Fidelización (no en Básico)
	"crm-cdp": false,
	"crm-segmentacion": false,
	"lealtad-programa": false,
	"lealtad-gamificacion": false,
	"lealtad-referidos": false,
	"cupones-promociones": false,
	"cupones-ab-testing": false,
	"cliente-analytics": false,
	"cliente-churn": false,
	"cliente-retencion": false,
	"cliente-basket": false,
	"automatizacion-triggers": false,
	"automatizacion-webhooks": false,
	"fidelizacion-dashboard": false,
};

/* ─── Plan 2: Profesional — $60/mes (referido: $50/mes) ─── */

export const PLAN_PROFESIONAL_FEATURES: Record<string, boolean> = {
	...PLAN_BASICO_FEATURES,
	// Habilita adicionales
	"listas-precios": true,
	"cuadre-diario": true,
	ofertas: true,
	clientes: true,
	facturacion: true,
	"series-facturacion": true,
	"multi-moneda": true,
	"moneda-principal-cambio": false,
	"transferencias-bancarias": true,
	"ajustes-bancarios": true,
	"servicios": true,
	"reportes-financieros": true,
	"cuentas-cobrar": true,
	"cuentas-pagar": true,
	empleados: true,
	nomina: true,
	notificaciones: true,
	"ventas-factura": true,
	"backups-semanal": false,
	"backups-diario": true,
	"upload-clientes-logo": true,
	"upload-vendors-logo": true,
	"upload-profile-avatar": true,
	"upload-deudas-cash-receipt": true,
	// Paridad Odoo P1 Profesional
	"ordenes-compra": true,
	recepciones: true,
	reabastecimiento: true,
	"unidades-conversion": true,
	"lotes-series": true,
	variantes: true,
	"ubicaciones-avanzadas": true,
	"mrp-avanzado": false,
	// CRM y Fidelización (Profesional: CDP, lealtad, cupones, referidos, triggers, dashboard)
	"crm-cdp": true,
	"crm-segmentacion": false,
	"lealtad-programa": true,
	"lealtad-gamificacion": false,
	"lealtad-referidos": true,
	"cupones-promociones": true,
	"cupones-ab-testing": false,
	"cliente-analytics": false,
	"cliente-churn": false,
	"cliente-retencion": false,
	"cliente-basket": false,
	"automatizacion-triggers": true,
	"automatizacion-webhooks": false,
	"fidelizacion-dashboard": true,
};

/* ─── Plan 3: Empresarial — $90/mes (referido: $75/mes) ─── */

export const PLAN_EMPRESARIAL_FEATURES: Record<string, boolean> = {
	...PLAN_PROFESIONAL_FEATURES,
	// Habilita todo excepto reparaciones y api-integraciones
	"productos-stock-masivo": true,
	"categorias-ean13": true,
	produccion: true,
	nomina: true,
	vacaciones: true,
	asistencia: true,
	"mi-empresa-ean13": true,
	contratos: true,
	"cuentas-cobrar": true,
	"cuentas-pagar": true,
	"prestamos-cash": true,
	"deudas-cash": true,
	anticipos: true,
	"analisis-estado-cuenta": true,
	"facturas-vencidas": true,
	"multitenantmembership": true,
	"inyeccion-capital": true,
	"ficha-costo": true,
	"ficha-costo-bulk": true,
	// Backups cada hora + restauración point-in-time
	"backups-diario": false,
	"backups-tiempo-real": true,
	// Solo Empresarial puede cambiar la moneda principal (sin movimientos)
	"moneda-principal-cambio": true,
	"upload-productos-photo": true,
	"upload-contratos-attachment": true,
	"upload-contratos-version": true,
	"mrp-avanzado": true,
	// NO incluidos
	reparaciones: false,
	"api-integraciones": false,
	// CRM y Fidelización (Empresarial: todo habilitado)
	"crm-cdp": true,
	"crm-segmentacion": true,
	"lealtad-programa": true,
	"lealtad-gamificacion": true,
	"lealtad-referidos": true,
	"cupones-promociones": true,
	"cupones-ab-testing": true,
	"cliente-analytics": true,
	"cliente-churn": true,
	"cliente-retencion": true,
	"cliente-basket": true,
	"automatizacion-triggers": true,
	"automatizacion-webhooks": true,
	"fidelizacion-dashboard": true,
};

/* ─── Seed ─── */

export async function seedPlans() {
  const prisma = createPrismaClient();
  try {
    await seedPlansWithClient(prisma);
  } finally {
    await prisma.$disconnect();
  }
}

async function seedPlansWithClient(prisma: ReturnType<typeof createPrismaClient>) {
	const existing = await prisma.plan.count();
	if (existing > 0) {
		console.log(`Ya existen ${existing} planes. Se omite seed (los flags de inventario en planes existentes los propaga la migración 20260905130001).`);
		return;
	}

	await prisma.plan.createMany({
		data: [
			{
				nombre: "Básico",
				descripcion:
					"Base sólida para arrancar tu negocio. Incluye productos con código, almacenes, POS, contabilidad en CUP y backups semanales.",
				precio: 30,
				referralDiscountUsd: 5,
				duracionDias: 30,
				maxUsuarios: 3,
				maxAlmacenes: 2,
				maxProductos: 500,
				maxClientes: 0,
				maxPuntosVenta: 2,
				maxFacturasMes: 0,
				maxContratos: 0,
				incluyeBackups: true,
				features: PLAN_BASICO_FEATURES,
			},
			{
				nombre: "Profesional",
				descripcion:
					"PYME en crecimiento con facturación, multi-moneda, cuentas por cobrar y pagar, empleados, clientes y backups diarios.",
				precio: 60,
				referralDiscountUsd: 10,
				duracionDias: 30,
				maxUsuarios: 5,
				maxAlmacenes: 5,
				maxProductos: 5000,
				maxClientes: 0,
				maxPuntosVenta: 5,
				maxFacturasMes: 0,
				maxContratos: 50,
				incluyeBackups: true,
				features: PLAN_PROFESIONAL_FEATURES,
			},
			{
				nombre: "Empresarial",
				descripcion:
					"Máxima potencia con producción, nómina, generación EAN-13 y backups cada hora + restauración point-in-time.",
				precio: 90,
				referralDiscountUsd: 15,
				duracionDias: 30,
				maxUsuarios: 10,
				maxAlmacenes: 999,
				maxProductos: 999999,
				maxClientes: 0,
				maxPuntosVenta: 999,
				maxFacturasMes: 0,
				maxContratos: 999,
				incluyeBackups: true,
				features: PLAN_EMPRESARIAL_FEATURES,
			},
		],
	});

	console.log(
		"✅ Planes: Básico ($30/$25), Profesional ($60/$50) y Empresarial ($90/$75) creados (lista/referido).",

	);
}

if (require.main === module) {
	seedPlans()
		.catch((e) => {
			console.error(e);
			process.exit(1);
		});
}
