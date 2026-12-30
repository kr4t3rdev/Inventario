import { pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';

/**
 * @description Siembra fixtures nuevas y atómicas solo en una base local desechable.
 * @returns {Promise<void>} Finaliza sin modificar identidades existentes.
 */
interface CrmScenario {
  clienteId: string;
  cuponId: string;
  codigo: string;
}
interface CrmFixtures {
  valid: CrmScenario;
  retry: CrmScenario;
  refund: CrmScenario;
  cashback: CrmScenario;
  programaId: string;
}
export interface E2EFixtureOwnership {
  tenantId: string;
  userId: string;
  email: string;
  fixtures: {
    almacenId: string;
    productoId: string;
    proveedorId: string;
    crm?: CrmFixtures;
  };
  /** Tenant vacío para el E2E de inicialización de cuentas (sin catálogo). */
  initTenant: {
    tenantId: string;
    userId: string;
    email: string;
    productoId: string;
    almacenId: string;
    clienteId: string;
    proveedorId: string;
  };
}

export async function run(): Promise<E2EFixtureOwnership> {
  const { assertDisposableDatabase } = await import('./ci/disposable-database.cjs');
  assertDisposableDatabase(process.env);
  const password = process.env.E2E_TEST_PASSWORD;
  if (!password || password.length < 16) throw new Error('E2E_TEST_PASSWORD requiere 16 caracteres.');
  const { createPrismaClient } = await import('../src/lib/db/create-prisma-client');
  const { default: bcrypt } = await import('bcryptjs');
  const { seedPlanContable, seedPlantillasGlobales } = await import('../src/features/contabilidad-formal/services/seed-plan-contable');
  const client = createPrismaClient();
  const fixtureId = `e2e-${randomUUID()}`;
  const E2E_TENANT_ID = fixtureId;
  try {
    const ownership = await client.$transaction(async (prisma) => {
      const E2E_USER = {
        email: `${fixtureId}@test.invalid`,
        password,
        name: 'E2E Playwright Test',
        role: 'user',
      }

      const E2E_FIXTURES = {
        almacenId: `${fixtureId}-almacen-principal`,
        categoriaId: `${fixtureId}-categoria-produccion`,
        unidadLitroId: `${fixtureId}-unidad-litro`,
        unidadKgId: `${fixtureId}-unidad-kilogramo`,
        productoAceiteId: `${fixtureId}-producto-aceite`,
        productoArrozId: `${fixtureId}-producto-arroz`,
        // LP-1.4: fixtures de listas de precios para el E2E del POS.
        listaPvId: `${fixtureId}-lista-pv`,
        pvTarifadoId: `${fixtureId}-pv-tarifado`,
        listaClienteId: `${fixtureId}-lista-cliente`,
        listaDefaultId: `${fixtureId}-lista-default`,
        clienteListaId: `${fixtureId}-cliente-lista`,
        pvListaId: `${fixtureId}-pv-lista`,
        cuentaId: `${fixtureId}-cuenta-caja`,
        tipoPagoId: `${fixtureId}-tipo-pago-efectivo`,
      }

      /**
       * @description Crea el catálogo mínimo para los tests E2E de producción.
       * @returns {Promise<void>} Promesa resuelta cuando el catálogo queda listo.
       */
      async function seedProductionCatalog(): Promise<void> {
        await prisma.almacen.upsert({
          where: { almacenId: E2E_FIXTURES.almacenId },
          update: {
            nombre: 'Almacén E2E Producción',
          },
          create: {
            almacenId: E2E_FIXTURES.almacenId,
            nombre: 'Almacén E2E Producción',
            tenant: { connect: { tenantId: E2E_TENANT_ID } },
          },
        })

        await prisma.categoria.upsert({
          where: { catId: E2E_FIXTURES.categoriaId },
          update: {
            nombre: 'Categoría E2E Producción',
            descripcion: 'Catálogo dedicado para pruebas E2E de producción',
            parentId: null,
          },
          create: {
            catId: E2E_FIXTURES.categoriaId,
            nombre: 'Categoría E2E Producción',
            descripcion: 'Catálogo dedicado para pruebas E2E de producción',
            parentId: null,
            tenantId: E2E_TENANT_ID,
          },
        })

        await prisma.unidad.upsert({
          where: { unidadId: E2E_FIXTURES.unidadLitroId },
          update: {
            nombre: 'Litro',
            simbolo: 'L',
          },
          create: {
            unidadId: E2E_FIXTURES.unidadLitroId,
            nombre: 'Litro',
            simbolo: 'L',
            tenantId: E2E_TENANT_ID,
          },
        })

        await prisma.unidad.upsert({
          where: { unidadId: E2E_FIXTURES.unidadKgId },
          update: {
            nombre: 'Kilogramo',
            simbolo: 'kg',
          },
          create: {
            unidadId: E2E_FIXTURES.unidadKgId,
            nombre: 'Kilogramo',
            simbolo: 'kg',
            tenantId: E2E_TENANT_ID,
          },
        })

        await prisma.producto.upsert({
          where: { id: E2E_FIXTURES.productoAceiteId },
          update: {
            nombre: 'E2E Aceite Volumen 1L',
            descripcion: 'Producto sembrado para pruebas E2E de unidades',
            precioCosto: 120,
            precioVenta: 180,
            stock: 50,
            stockMinimo: 5,
            categoriaId: E2E_FIXTURES.categoriaId,
            almacenId: E2E_FIXTURES.almacenId,
            unidadId: E2E_FIXTURES.unidadLitroId,
            subcategoriaId: null,
            puntoDeVentaId: null,
            vendorId: null,
            fotos: [],
          },
          create: {
            id: E2E_FIXTURES.productoAceiteId,
            nombre: 'E2E Aceite Volumen 1L',
            descripcion: 'Producto sembrado para pruebas E2E de unidades',
            precioCosto: 120,
            precioVenta: 180,
            stock: 50,
            stockMinimo: 5,
            categoriaId: E2E_FIXTURES.categoriaId,
            almacenId: E2E_FIXTURES.almacenId,
            unidadId: E2E_FIXTURES.unidadLitroId,
            tenantId: E2E_TENANT_ID,
            fotos: [],
          },
        })

        await prisma.producto.upsert({
          where: { id: E2E_FIXTURES.productoArrozId },
          update: {
            nombre: 'E2E Arroz Masa 1kg',
            descripcion: 'Producto sembrado para pruebas E2E de unidades',
            precioCosto: 90,
            precioVenta: 140,
            stock: 50,
            stockMinimo: 5,
            categoriaId: E2E_FIXTURES.categoriaId,
            almacenId: E2E_FIXTURES.almacenId,
            unidadId: E2E_FIXTURES.unidadKgId,
            subcategoriaId: null,
            puntoDeVentaId: null,
            vendorId: null,
            fotos: [],
          },
          create: {
            id: E2E_FIXTURES.productoArrozId,
            nombre: 'E2E Arroz Masa 1kg',
            descripcion: 'Producto sembrado para pruebas E2E de unidades',
            precioCosto: 90,
            precioVenta: 140,
            stock: 50,
            stockMinimo: 5,
            categoriaId: E2E_FIXTURES.categoriaId,
            almacenId: E2E_FIXTURES.almacenId,
            unidadId: E2E_FIXTURES.unidadKgId,
            tenantId: E2E_TENANT_ID,
            fotos: [],
          },
        })
      }

      /**
       * @description Garantiza la licencia activa del tenant E2E con los features de
       * servicios habilitados (sin ellos el plan Básico no expone /busy/servicios).
       * @returns {Promise<void>} Licencia activa con featureOverrides de servicios.
       */
      async function seedLicenseE2E(): Promise<void> {
        const plan = await prisma.plan.findFirst({ where: { nombre: 'Profesional' } })
        if (!plan) throw new Error('No existe el plan Profesional — ejecuta pnpm run seed:plans primero')

        const now = new Date()
        const expiry = new Date(now.getFullYear() + 1, now.getMonth(), now.getDate())
        await prisma.tenantLicense.upsert({
          where: { tenantLicenseId: `${fixtureId}-license-1` },
          update: {
            planId: plan.planId,
            activa: true,
            expiracion: expiry,
            featureOverrides: {
              clientes: true,
              servicios: true,
              'venta-servicios': true,
              'compras-servicios': true,
              // LP-1.4: el flujo POS con cliente exige facturación.
              facturacion: true,
              'ventas-factura': true,
              'ventas-pedidos': true,
              ...(process.env.E2E_CRM_FIXTURES === '1' ? {
                'crm-cdp': true, 'lealtad-programa': true, 'cupones-promociones': true, 'automatizacion-triggers': true,
              } : {}),
            },
          },
          create: {
            tenantLicenseId: `${fixtureId}-license-1`,
            tenantId: E2E_TENANT_ID,
            planId: plan.planId,
            activa: true,
            inicio: now,
            expiracion: expiry,
            maxUsuarios: 100,
            maxAlmacenes: 10,
            maxProductos: 90000,
            maxClientes: 90000,
            featureOverrides: {
              clientes: true,
              servicios: true,
              'venta-servicios': true,
              'compras-servicios': true,
              // LP-1.4: el flujo POS con cliente exige facturación.
              facturacion: true,
              'ventas-factura': true,
              'ventas-pedidos': true,
              ...(process.env.E2E_CRM_FIXTURES === '1' ? {
                'crm-cdp': true, 'lealtad-programa': true, 'cupones-promociones': true, 'automatizacion-triggers': true,
              } : {}),
            },
            listPriceUsd: 0,
            finalPriceUsd: 0,
          },
        })
      }

      /**
       * Fixed documentary facts for the isolated browser report only.
       * These deliberately synthetic dates/evidence never represent historical
       * production sales. Existing fixture catalog, license and identity only.
       */
      async function seedTemporalReportDocuments(userId: string): Promise<void> {
        const { assertDisposableDatabaseIdentity } = await import('./ci/disposable-database.cjs');
        const [identity] = await prisma.$queryRaw<Array<{
          databaseName: string; roleName: string; serverPort: number;
        }>>`SELECT current_database() AS "databaseName", current_user AS "roleName", inet_server_port() AS "serverPort"`;
        assertDisposableDatabaseIdentity(identity, process.env);
        const { appendCurrentMoneySnapshot } = await import('../src/features/reportes-financieros/lib/temporal-money-snapshot-repository');
        const accountCurrency = 'CUP';
        const pv = E2E_FIXTURES.pvListaId;
        const product = E2E_FIXTURES.productoAceiteId;
        async function sale(date: string, currency: string, quantity: number, price: number) {
          const at = new Date(date + 'T12:00:00Z');
          const total = quantity * price;
          const document = await prisma.venta.create({ data: {
            tenantId: E2E_TENANT_ID, puntoDeVentaId: pv, cantidad: quantity, total,
            estado: 'FACTURADA', costoVentaFecha: at, createdAt: at,
            items: { create: { productoId: product, cantidad: quantity, precioUnitario: price, total } },
          }, include: { items: true } });
          await appendCurrentMoneySnapshot(prisma, {
            tenantId: E2E_TENANT_ID, kind: 'SALE', id: document.ventaId, saleId: document.ventaId,
            documentEffectiveAt: at, capturedAt: at, sourceRecordedAt: at,
            source: 'WRITER_DOCUMENT_SNAPSHOT_V1', sourceRef: 'synthetic-e2e-sale:' + document.ventaId,
            scope: 'PRODUCT_ONLY', currency, scale: 2, totalMinor: String(total),
            merchandiseSubtotalMinor: String(total), combinedDiscountMinor: '0', taxMinor: '0', transportMinor: '0',
          }, accountCurrency, null);
          return document;
        }
        const cup = await sale('2020-01-11', 'CUP', 5, 500);
        await sale('2020-01-12', 'USD', 1, 1200);
        const at = new Date('2020-01-13T12:00:00Z');
        const refund = await prisma.devolucionVenta.create({ data: {
          tenantId: E2E_TENANT_ID, ventaId: cup.ventaId, createdById: userId,
          createdAt: at, estado: 'REGISTRADA', subtotal: 500, descuento: 0, total: 500, moneda: 'CUP',
          items: { create: { ventaItemId: cup.items[0].id, productoId: product, cantidad: 1,
            precioUnitario: 500, total: 500, costoUnitarioDevolucion: 100,
            tipoUbicacion: 'punto_venta', ubicacionId: pv } },
        } });
        await appendCurrentMoneySnapshot(prisma, {
          tenantId: E2E_TENANT_ID, kind: 'RETURN', id: refund.devolucionId, saleId: cup.ventaId,
          documentEffectiveAt: at, capturedAt: at, sourceRecordedAt: at,
          source: 'WRITER_DOCUMENT_SNAPSHOT_V1', sourceRef: 'synthetic-e2e-return:' + refund.devolucionId,
          scope: 'PRODUCT_ONLY', currency: 'CUP', scale: 2, totalMinor: '500',
          merchandiseSubtotalMinor: null, combinedDiscountMinor: null, taxMinor: null, transportMinor: null,
        }, accountCurrency, null);
      }

      /**
       * @description Siembra el tenant vacío para el E2E de inicialización de
       * cuentas: usuario manager con licencia Profesional, catálogo maestro
       * mínimo y subledgers vacíos para probar los apartados opcionales.
       * @param {string} hashedPassword - Hash bcrypt de E2E_TEST_PASSWORD.
       * @returns {Promise<{ tenantId: string; userId: string; email: string; productoId: string; almacenId: string; clienteId: string; proveedorId: string }>} Tenant vacío y referencias de catálogo.
       */
      async function seedInitTenant(hashedPassword: string): Promise<{ tenantId: string; userId: string; email: string; productoId: string; almacenId: string; clienteId: string; proveedorId: string }> {
        const initTenantId = `${fixtureId}-init`;
        const initEmail = `${fixtureId}-init@test.invalid`;
        const initIds = {
          almacenId: `${fixtureId}-init-almacen`,
          categoriaId: `${fixtureId}-init-categoria`,
          productoId: `${fixtureId}-init-producto`,
          clienteId: `${fixtureId}-init-cliente`,
          proveedorId: `${fixtureId}-init-proveedor`,
        };
        await prisma.tenant.create({ data: { tenantId: initTenantId, nombre: 'Tenant E2E inicialización' } });
        const initUser = await prisma.user.create({
          data: {
            name: 'E2E Inicialización', email: initEmail, password: hashedPassword,
            role: 'user', isActive: true,
          },
        });
        await prisma.tenantMembership.upsert({
          where: { tenantId_userId: { tenantId: initTenantId, userId: initUser.userId } },
          update: { tenantRole: 'manager', isActive: true },
          create: { tenantId: initTenantId, userId: initUser.userId, tenantRole: 'manager', isActive: true },
        });
        await prisma.moneda.upsert({
          where: { codigo: 'CUP' },
          update: { nombre: 'Peso cubano', simbolo: 'CUP', isActive: true },
          create: { codigo: 'CUP', nombre: 'Peso cubano', simbolo: 'CUP', isActive: true },
        });
        await prisma.tenantAccountingPolicy.create({
          data: {
            tenantId: initTenantId,
            functionalCurrencyCode: 'CUP',
            updatedBy: initUser.userId,
          },
        });
        await prisma.almacen.create({
          data: { almacenId: initIds.almacenId, tenantId: initTenantId, nombre: 'Almacén apertura E2E' },
        });
        await prisma.categoria.create({
          data: { catId: initIds.categoriaId, tenantId: initTenantId, nombre: 'Categoría apertura E2E' },
        });
        await prisma.producto.create({
          data: {
            id: initIds.productoId,
            tenantId: initTenantId,
            nombre: 'Producto apertura E2E',
            precioCosto: 50,
            precioVenta: 75,
            stock: 0,
            categoriaId: initIds.categoriaId,
            almacenId: initIds.almacenId,
          },
        });
        await prisma.cliente.create({
          data: { clienteId: initIds.clienteId, tenantId: initTenantId, nombre: 'Cliente apertura E2E' },
        });
        await prisma.vendor.create({
          data: { vendorId: initIds.proveedorId, tenantId: initTenantId, nombre: 'Proveedor apertura E2E' },
        });
        await prisma.review.upsert({
          where: { tenantId_userId: { tenantId: initTenantId, userId: initUser.userId } },
          update: {},
          create: {
            reviewId: `${fixtureId}-init-review-suppress-prompt`,
            tenantId: initTenantId,
            userId: initUser.userId,
            rating: 5,
            comment: 'Fixture para mantener las pruebas E2E deterministas.',
            isApproved: false,
            isPositive: true,
          },
        });
        const plan = await prisma.plan.findFirst({ where: { nombre: 'Profesional' } });
        if (!plan) throw new Error('No existe el plan Profesional — ejecuta pnpm run seed:plans primero');
        const now = new Date();
        const expiry = new Date(now.getFullYear() + 1, now.getMonth(), now.getDate());
        // El asiento de apertura exige diario APERTURA_CIERRE + cuentas de rol;
        // sin esto la confirmación falla con DIARIO_NO_ENCONTRADO.
        await seedPlanContable(prisma as never, initTenantId);
        await seedPlantillasGlobales(prisma as never);
        await prisma.tenantLicense.upsert({
          where: { tenantLicenseId: `${fixtureId}-init-license-1` },
          update: { planId: plan.planId, activa: true, expiracion: expiry },
          create: {
            tenantLicenseId: `${fixtureId}-init-license-1`,
            tenantId: initTenantId,
            planId: plan.planId,
            activa: true,
            inicio: now,
            expiracion: expiry,
            maxUsuarios: 100,
            maxAlmacenes: 10,
            maxProductos: 90000,
            maxClientes: 90000,
            listPriceUsd: 0,
            finalPriceUsd: 0,
          },
        });
        return {
          tenantId: initTenantId,
          userId: initUser.userId,
          email: initEmail,
          ...initIds,
        };
      }

      /**
       * @description Garantiza el catálogo mínimo de servicios/vendors/clientes para
       * probar el carrito con toggle Venta/Compra.
       * @returns {Promise<void>} Catálogo de servicios y contrapartes del tenant E2E.
       */
      async function seedServiciosCatalog(): Promise<void> {
        await prisma.servicios.upsert({
          where: { servicioId: `${fixtureId}-servicio-1` },
          update: {},
          create: {
            servicioId: `${fixtureId}-servicio-1`,
            tenantId: E2E_TENANT_ID,
            nombre: 'Reparación general',
            descripcion: 'Servicio de reparación general',
            precio: 500,
            moneda: 'CUP',
          },
        })
        await prisma.servicios.upsert({
          where: { servicioId: `${fixtureId}-servicio-2` },
          update: {},
          create: {
            servicioId: `${fixtureId}-servicio-2`,
            tenantId: E2E_TENANT_ID,
            nombre: 'Instalación',
            descripcion: 'Instalación de equipo',
            precio: 1500,
            moneda: 'CUP',
          },
        })
        await prisma.vendor.upsert({
          where: { vendorId: `${fixtureId}-proveedor-1` },
          update: {},
          create: {
            vendorId: `${fixtureId}-proveedor-1`,
            tenantId: E2E_TENANT_ID,
            nombre: 'Proveedor Demo',
          },
        })
        await prisma.cliente.upsert({
          where: { clienteId: `${fixtureId}-cliente-1` },
          update: {},
          create: {
            clienteId: `${fixtureId}-cliente-1`,
            tenantId: E2E_TENANT_ID,
            nombre: 'Cliente Demo',
          },
        })
      }

      /**
       * @description Garantiza las fixtures de listas de precios para el E2E del
       * POS (LP-1.4): lista default del tenant (fallback H3/LP-1.2), lista del
       * cliente, cliente con lista asignada, punto de venta sin lista propia
       * y stock del producto fixture en ese PV. Precios: base 180, default 165,
       * cliente 150.
       * @returns {Promise<void>} Catálogo de precios del tenant E2E.
       */
      async function seedPrecioListaCatalog(): Promise<void> {
        await prisma.listaPrecio.upsert({
          where: { id: E2E_FIXTURES.listaDefaultId },
          update: { nombre: 'E2E Lista Default' },
          create: {
            id: E2E_FIXTURES.listaDefaultId,
            tenantId: E2E_TENANT_ID,
            nombre: 'E2E Lista Default',
            esDefault: true,
          },
        })

        await prisma.listaPrecio.upsert({
          where: { id: E2E_FIXTURES.listaClienteId },
          update: { nombre: 'E2E Lista Cliente' },
          create: {
            id: E2E_FIXTURES.listaClienteId,
            tenantId: E2E_TENANT_ID,
            nombre: 'E2E Lista Cliente',
            esDefault: false,
          },
        })

        await prisma.cliente.upsert({
          where: { clienteId: E2E_FIXTURES.clienteListaId },
          update: {},
          create: {
            clienteId: E2E_FIXTURES.clienteListaId,
            tenantId: E2E_TENANT_ID,
            nombre: 'E2E Cliente Lista',
            listaPrecioId: E2E_FIXTURES.listaClienteId,
          },
        })

        await prisma.precioProducto.upsert({
          where: {
            listaPrecioId_productoId: {
              listaPrecioId: E2E_FIXTURES.listaDefaultId,
              productoId: E2E_FIXTURES.productoAceiteId,
            },
          },
          update: { precio: 165 },
          create: {
            listaPrecioId: E2E_FIXTURES.listaDefaultId,
            productoId: E2E_FIXTURES.productoAceiteId,
            precio: 165,
          },
        })

        await prisma.precioProducto.upsert({
          where: {
            listaPrecioId_productoId: {
              listaPrecioId: E2E_FIXTURES.listaClienteId,
              productoId: E2E_FIXTURES.productoAceiteId,
            },
          },
          update: { precio: 150 },
          create: {
            listaPrecioId: E2E_FIXTURES.listaClienteId,
            productoId: E2E_FIXTURES.productoAceiteId,
            precio: 150,
          },
        })

        await prisma.puntoDeVenta.upsert({
          where: { pvId: E2E_FIXTURES.pvListaId },
          update: { nombre: 'E2E Punto de Venta' },
          create: {
            pvId: E2E_FIXTURES.pvListaId,
            tenantId: E2E_TENANT_ID,
            nombre: 'E2E Punto de Venta',
            almacenId: E2E_FIXTURES.almacenId,
          },
        })

        await prisma.stockUbicacion.upsert({
          where: {
            productoId_tipoUbicacion_ubicacionId: {
              productoId: E2E_FIXTURES.productoAceiteId,
              tipoUbicacion: 'punto_venta',
              ubicacionId: E2E_FIXTURES.pvListaId,
            },
          },
          update: { cantidad: 50, cantidadReservada: 0, cantidadDisponible: 50 },
          create: {
            tenantId: E2E_TENANT_ID,
            productoId: E2E_FIXTURES.productoAceiteId,
            tipoUbicacion: 'punto_venta',
            ubicacionId: E2E_FIXTURES.pvListaId,
            cantidad: 50,
            cantidadReservada: 0,
            cantidadDisponible: 50,
          },
        })

        // Caja adicional de lectura: no cambia la lista del PV ya utilizado
        // por los demás escenarios ni realiza una venta.
        await prisma.listaPrecio.upsert({
          where: { id: E2E_FIXTURES.listaPvId },
          update: { esDefault: false },
          create: { id: E2E_FIXTURES.listaPvId, tenantId: E2E_TENANT_ID,
            nombre: 'E2E Lista Caja', esDefault: false },
        })
        await prisma.precioProducto.upsert({
          where: { listaPrecioId_productoId: { listaPrecioId: E2E_FIXTURES.listaPvId,
            productoId: E2E_FIXTURES.productoAceiteId } },
          update: { precio: 160 },
          create: { listaPrecioId: E2E_FIXTURES.listaPvId,
            productoId: E2E_FIXTURES.productoAceiteId, precio: 160 },
        })
        await prisma.puntoDeVenta.upsert({
          where: { pvId: E2E_FIXTURES.pvTarifadoId },
          update: { listaPrecioId: E2E_FIXTURES.listaPvId },
          create: { pvId: E2E_FIXTURES.pvTarifadoId, tenantId: E2E_TENANT_ID,
            nombre: 'E2E Caja Tarifada', almacenId: E2E_FIXTURES.almacenId,
            listaPrecioId: E2E_FIXTURES.listaPvId, tipoCaja: 'SECUNDARIA' },
        })
        for (const productoId of [E2E_FIXTURES.productoAceiteId, E2E_FIXTURES.productoArrozId]) {
          await prisma.stockUbicacion.upsert({
            where: { productoId_tipoUbicacion_ubicacionId: {
              productoId, tipoUbicacion: 'punto_venta', ubicacionId: E2E_FIXTURES.pvTarifadoId,
            } },
            update: { cantidad: 1, cantidadReservada: 0, cantidadDisponible: 1 },
            create: { tenantId: E2E_TENANT_ID, productoId, tipoUbicacion: 'punto_venta',
              ubicacionId: E2E_FIXTURES.pvTarifadoId, cantidad: 1, cantidadReservada: 0, cantidadDisponible: 1 },
          })
        }
      }

      /**
       * @description Crea la cuenta y el tipo de pago necesarios para finalizar
       * la venta del E2E de precios en el POS.
       * @returns {Promise<void>} Catálogo de cobro listo para la venta E2E.
       */
      async function seedPaymentCatalog(): Promise<void> {
        await prisma.cuentaBancaria.upsert({
          where: { cuentaId: E2E_FIXTURES.cuentaId },
          update: { isActive: true, saldo: 0 },
          create: {
            cuentaId: E2E_FIXTURES.cuentaId,
            tenantId: E2E_TENANT_ID,
            nombreBanco: 'Caja E2E',
            numeroCuenta: `${fixtureId}-caja`,
            tipoCuenta: 'EFECTIVO',
            saldo: 0,
            moneda: 'CUP',
            isActive: true,
          },
        })

        await prisma.tipoPago.upsert({
          where: { tipoId: E2E_FIXTURES.tipoPagoId },
          update: { isActive: true, cuentaDefecto: E2E_FIXTURES.cuentaId },
          create: {
            tipoId: E2E_FIXTURES.tipoPagoId,
            tenantId: E2E_TENANT_ID,
            nombre: 'Efectivo E2E',
            descripcion: 'Tipo de pago local para pruebas E2E',
            requiereCuenta: true,
            cuentaDefecto: E2E_FIXTURES.cuentaId,
            isActive: true,
          },
        })

        // La caja principal exige turno abierto para facturar pedidos o cobrar POS.
        // Es el mismo turno NORMAL de los escenarios CRM, sin duplicarlo.
        await prisma.turnoPuntoVenta.create({ data: {
          tenantId: E2E_TENANT_ID, puntoDeVentaId: E2E_FIXTURES.pvListaId,
          estado: 'ABIERTO', tipo: 'NORMAL', fondoInicialCup: 0, fondoInicialUsd: 0,
        } })
      }

      /**
       * @description Ejecuta la siembra del usuario y del catálogo E2E.
       * @returns {Promise<void>} Promesa resuelta cuando todas las fixtures quedan listas.
       */
      /** @description CRM fixtures opt-in, independientes por escenario. */
      async function seedCrmCatalog(userId: string): Promise<CrmFixtures> {
        const tenantId = E2E_TENANT_ID;
        const programaId = fixtureId + '-crm-programa';
        // The sale must traverse formal accounting and FIFO, not a mocked ledger.
        const now = new Date();
        await prisma.periodoContable.create({ data: {
          tenantId, tipo: 'MENSUAL', estado: 'ABIERTO',
          fechaInicio: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)),
          fechaFin: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0, 23, 59, 59, 999)),
        } });
        await prisma.tenantAccountingPolicy.create({ data: { tenantId, functionalCurrencyCode: 'CUP', updatedBy: userId } });
        await seedPlanContable(prisma as never, tenantId);
        const compraDocumentoId = fixtureId + '-crm-compra';
        await prisma.compraDocumento.create({ data: {
          compraDocumentoId, tenantId, proveedorId: fixtureId + '-proveedor-1', formaPago: 'EFECTIVO', estado: 'RECIBIDA',
        } });
        await prisma.compraDocumentoItem.create({ data: {
          compraDocumentoId, tenantId, productoId: E2E_FIXTURES.productoAceiteId,
          cantidad: 50, precioUnitario: 120, totalLinea: 6000,
        } });
        await prisma.programaLealtad.create({ data: {
          tenantId, programaId, nombre: 'E2E Lealtad', puntosPorPeso: 1,
          monedaCanje: 'CUP', puntosMinimos: 100, valorCanje: 100,
        } });
        await prisma.puntoDeVenta.update({
          where: { tenantId, pvId: E2E_FIXTURES.pvListaId }, data: { cuponPolitica: 'ESTRICTA' },
        });
        async function scenario(name: 'valido' | 'reintento' | 'devolucion' | 'cashback'): Promise<CrmScenario> {
          const clienteId = fixtureId + '-crm-' + name;
          const cuponId = fixtureId + '-cupon-' + name;
          const codigo = 'E2E-' + name.toUpperCase();
          await prisma.cliente.create({ data: {
            tenantId, clienteId, nombre: 'E2E CRM ' + name, listaPrecioId: E2E_FIXTURES.listaClienteId,
          } });
          await prisma.cupon.create({ data: {
            tenantId, cuponId, codigo, tipo: name === 'cashback' ? 'CASHBACK_PUNTOS' : 'PORCENTAJE', valor: 10, validoDesde: new Date(0),
            vecesMaximo: 1, vecesPorCliente: 1, canalAplicacion: 'POS',
          } });
          return { clienteId, cuponId, codigo };
        }
        return { valid: await scenario('valido'), retry: await scenario('reintento'), refund: await scenario('devolucion'), cashback: await scenario('cashback'), programaId };
      }

      async function main() {
        const hashedPassword = await bcrypt.hash(E2E_USER.password, 10)

        await prisma.tenant.create({ data: { tenantId: E2E_TENANT_ID, nombre: 'Tenant E2E local' } })

        const user = await prisma.user.create({
          data: {
            name: E2E_USER.name, email: E2E_USER.email, password: hashedPassword,
            role: E2E_USER.role, isActive: true,
          },
        })

        await prisma.tenantMembership.upsert({
          where: {
            tenantId_userId: {
              tenantId: E2E_TENANT_ID,
              userId: user.userId,
            },
          },
          update: {
            tenantRole: 'manager',
            isActive: true,
          },
          create: {
            tenantId: E2E_TENANT_ID,
            userId: user.userId,
            tenantRole: 'manager',
            isActive: true,
          },
        })

        await prisma.review.upsert({
          where: {
            tenantId_userId: {
              tenantId: E2E_TENANT_ID,
              userId: user.userId,
            },
          },
          update: {},
          create: {
            reviewId: `${fixtureId}-review-suppress-prompt`,
            tenantId: E2E_TENANT_ID,
            userId: user.userId,
            rating: 5,
            comment: 'Fixture para mantener las pruebas E2E deterministas.',
            isApproved: false,
            isPositive: true,
          },
        })

        const initTenant = await seedInitTenant(hashedPassword)

        await seedProductionCatalog()
        await seedLicenseE2E()
        await seedServiciosCatalog()
        await seedPrecioListaCatalog()
        await seedPaymentCatalog()
        await seedTemporalReportDocuments(user.userId)
        const crm = process.env.E2E_CRM_FIXTURES === '1' ? await seedCrmCatalog(user.userId) : undefined;

        return {
          tenantId: E2E_TENANT_ID,
          userId: user.userId,
          email: E2E_USER.email,
          fixtures: {
            almacenId: E2E_FIXTURES.almacenId,
            productoId: E2E_FIXTURES.productoAceiteId,
            proveedorId: `${fixtureId}-proveedor-1`,
            ...(crm ? { crm } : {}),
          },
          initTenant,
        };
      }
      return main();
    }, { timeout: 30000 });
    console.log('[E2E Seed] Fixtures locales creadas; credenciales no registradas.');
    return ownership;
  } finally {
    await client.$disconnect();
  }
}

/**
 * @description Bloquea la limpieza hasta disponer de una eliminación acotada y verificada.
 * @param {E2EFixtureOwnership} ownership - Identificadores opacos del tenant y usuario E2E.
 * @returns {Promise<void>} Rechaza sin modificar la base de datos.
 */
export async function cleanup(ownership: E2EFixtureOwnership): Promise<void> {
  const { assertDisposableDatabase } = await import('./ci/disposable-database.cjs');
  assertDisposableDatabase(process.env);
  if (!ownership.tenantId.startsWith('e2e-') || !ownership.userId) {
    throw new Error('Manifiesto de fixtures E2E inválido.');
  }
  throw new Error('Limpieza E2E deshabilitada: se conservan las fixtures y la base de datos.');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) Promise.reject(
  new Error('Usa Playwright con globalSetup/globalTeardown; el seed aislado no deja fixtures huérfanas.'),
).catch(() => {
  console.error('[E2E Seed] Ejecución directa rechazada; usa el ciclo E2E administrado.');
  process.exitCode = 1;
});
