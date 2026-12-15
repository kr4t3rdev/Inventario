export interface InvoiceItem {
  id: string
  codigo?: string
  nombre: string
  cantidad: number
  precioUnitario: number
  total: number
  unidad?: string
}

export interface InvoiceData {
  numeroFactura?: string
  fecha: string
  puntoDeVenta: { id: string; nombre: string } | null
  cliente:
    | {
        clienteId: string
        nombre: string
        direccion?: string
        numeroCuentaCUP?: string
        numeroCuentaUSD?: string
        numeroContrato?: string
      }
    | null
  items: InvoiceItem[]
  subtotal: number
  total: number
  descuento: number
  cargoTransporte: number
  observaciones: string
  /** VC: efectivo recibido del cliente (null si no aplica/no se capturó). */
  montoRecibidoEfectivo?: number | null
  /** VC: vuelto entregado (null si no aplica). */
  cambioDevuelto?: number | null
}

export interface LegacyInvoiceData {
  fecha?: string
  puntoDeVenta?: { id: string; nombre: string } | null
  cliente?:
    | {
        clienteId: string
        nombre: string
        direccion?: string
        numeroCuentaCUP?: string
        numeroCuentaUSD?: string
        numeroContrato?: string
      }
    | null
  items?: InvoiceItem[]
  total?: number
  subtotal?: number
  descuento?: number
  cargoTransporte?: number
  observaciones?: string
}

/**
 * @description Construye los datos de impresión a partir de la factura y su venta relacionada.
 * @param {any} factura - Factura con relaciones de venta, cliente y items.
 * @returns {InvoiceData} Datos normalizados para la vista de impresión.
 */
export function buildInvoiceDataFromFactura(factura: any): InvoiceData {
  const venta = factura?.venta || null
  const cliente = factura?.cliente || venta?.cliente || null
  const fecha = factura?.fechaEmision || venta?.createdAt || new Date().toISOString()

  let items: InvoiceItem[] = []

  if (venta?.oferta?.items?.length) {
    items = venta.oferta.items.map((it: any) => ({
      id: it.id,
      codigo: it.productoId || it.servicioId || it.id,
      nombre: it.producto?.nombre || it.servicio?.nombre || (it.productoId ? "Producto" : it.servicioId ? "Servicio" : "Ítem"),
      cantidad: Number(it.cantidad ?? 0),
      precioUnitario: Number(it.precioUnitario ?? 0),
      total: Number(it.total ?? 0),
      unidad: "",
    }))
  } else if (venta?.items?.length) {
    items = venta.items.map((it: any) => {
      const cantidad = Number(it.cantidad ?? 0)
      const precioUnitario = Number(
        it.precioUnitario ?? it.producto?.precioVenta ?? (cantidad > 0 ? Number(it.total ?? 0) / cantidad : 0)
      )
      const total = Number(it.total ?? precioUnitario * cantidad)
      return {
        id: it.producto?.id || it.productoId || it.id,
        codigo: it.producto?.id || it.productoId || it.id,
        nombre: it.producto?.nombre || "Producto",
        cantidad,
        precioUnitario,
        total,
        unidad: it.producto?.unidad?.simbolo || "",
      }
    })
  } else if (venta?.producto) {
    const cantidad = Number(venta.cantidad ?? 0)
    const precioUnitario = Number(venta.producto.precioVenta ?? 0)
    const total = Number(venta.total ?? precioUnitario * cantidad)
    items = [
      {
        id: venta.producto.id,
        codigo: venta.producto.id,
        nombre: venta.producto.nombre,
        cantidad,
        precioUnitario,
        total,
        unidad: "",
      },
    ]
  } else if (venta?.ordenReparacion) {
    const equipoTipo = venta.ordenReparacion.equipoTipo?.nombre || "Equipo"
    const marca = venta.ordenReparacion.marca || ""
    const modelo = venta.ordenReparacion.modelo || ""
    const descripcion = `Reparación ${equipoTipo} ${marca} ${modelo}`.trim()
    const total = Number(factura?.total ?? venta?.total ?? 0)
    items = [
      {
        id: venta.ordenReparacion.id,
        codigo: venta.ordenReparacion.id,
        nombre: descripcion,
        cantidad: 1,
        precioUnitario: total,
        total,
        unidad: "",
      },
    ]
  } else {
    const total = Number(factura?.total ?? venta?.total ?? 0)
    items = [
      {
        id: factura?.idFactura || venta?.ventaId || "venta-unica",
        codigo: factura?.idFactura || venta?.ventaId || "venta-unica",
        nombre: "Venta única",
        cantidad: 1,
        precioUnitario: total,
        total,
        unidad: "",
      },
    ]
  }

  return {
    numeroFactura: factura?.numeroFactura || venta?.ventaId || "S/N",
    fecha,
    puntoDeVenta: venta?.puntoDeVenta ? { id: venta.puntoDeVenta.pvId, nombre: venta.puntoDeVenta.nombre } : null,
    cliente: cliente
      ? {
          clienteId: cliente.clienteId,
          nombre: cliente.nombre,
          direccion: cliente.direccion,
          numeroCuentaCUP: cliente.numeroCuentaCUP,
          numeroCuentaUSD: cliente.numeroCuentaUSD,
          numeroContrato: cliente.numeroContrato,
        }
      : null,
    items,
    subtotal: Number(factura?.subtotal ?? factura?.total ?? 0),
    total: Number(factura?.total ?? venta?.total ?? 0),
    descuento: Number(factura?.descuento ?? venta?.descuento ?? 0),
    cargoTransporte: Number(factura?.cargoTransporte ?? 0),
    observaciones: factura?.observaciones || venta?.observaciones || "",
    montoRecibidoEfectivo: venta?.montoRecibidoEfectivo ?? null,
    cambioDevuelto: venta?.cambioDevuelto ?? null,
  }
}

/**
 * @description Normaliza el payload legado del sessionStorage a la estructura actual de impresión.
 * @param {LegacyInvoiceData} data - Datos antiguos de impresión.
 * @returns {InvoiceData | null} Datos normalizados o null si son inválidos.
 */
export function normalizeLegacyInvoiceData(data: LegacyInvoiceData): InvoiceData | null {
  if (!data || !data.fecha) return null
  const cargoTransporte = Number(data.cargoTransporte ?? 0)
  const subtotal = Number(data.subtotal ?? data.total ?? 0)
  const total = Number(data.total ?? 0) + cargoTransporte
  return {
    numeroFactura: undefined,
    fecha: data.fecha,
    puntoDeVenta: data.puntoDeVenta ?? null,
    cliente: data.cliente ?? null,
    items: data.items ?? [],
    subtotal,
    total,
    descuento: Number(data.descuento ?? 0),
    cargoTransporte,
    observaciones: data.observaciones ?? "",
    montoRecibidoEfectivo: null,
    cambioDevuelto: null,
  }
}
