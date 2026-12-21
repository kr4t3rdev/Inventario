'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { zodResolver } from '@hookform/resolvers/zod'
import { useFieldArray, useForm, useWatch } from 'react-hook-form'
import { z } from 'zod'
import { sileo } from '@/lib/sileo-shim'
import { LazyMotion, m as motion, AnimatePresence } from 'framer-motion'
import { ShoppingCart, Loader2, Plus, Trash2, Package } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Form, FormControl, FormDescription, FormField, FormItem, FormLabel, FormMessage } from '@/components/ui/form'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Separator } from '@/components/ui/separator'
import { Skeleton } from '@/components/ui/skeleton'

import { ProductPhotoUpload } from '@/features/productos/components/product-photo-upload'
import type { Producto, Vendor } from '@/app/models/model'
import { useVendors } from '@/features/vendors/hooks/use-vendors'
import { useProductos } from '@/features/productos/hooks/use-productos'
import { useAuth } from '@/contexts/auth-context'
import { createCompraProductoAction } from '@/features/compras-productos/actions'
import { getDirectPurchaseUnitsAction } from '@/features/productos/actions'
import { getOrdenesCompraAction } from '@/features/compras-productos/actions-oc'
import { getAnticiposAction } from '@/features/contabilidad/actions-anticipos'
import { getCuentasBancariasAction } from '@/features/contabilidad/actions-cuentas-bancarias'
import { getTiposPagoAction } from '@/features/contabilidad/actions-tipos-pago'
import { FORMA_PAGO_ANTICIPO_PAGO } from '@/lib/constants/anticipos'
import { buildPurchaseUnitPayload } from '@/features/compras-productos/unit-selection-payload'

const itemSchema = z.object({
  productoId: z.string().min(1, 'Seleccione un producto'),
  unidadId: z.string().optional(),
  precioCosto: z.coerce.number<number | ''>().positive('El precio de costo debe ser mayor a 0'),
  cantidad: z.coerce.number<number | ''>().int('La cantidad debe ser un entero').positive('La cantidad debe ser mayor a 0'),
})

const compraDocumentoSchema = z.object({
  proveedorId: z.string().min(1, 'Seleccione un proveedor'),
  ordenCompraId: z.string().optional().default(''),
  numeroFactura: z.string().optional().default(''),
  facturaUrl: z.string().optional().default(''),
  formaPago: z.enum(['PAGO_PARCIAL', 'PAGO_COMPLETO', FORMA_PAGO_ANTICIPO_PAGO]),
  estado: z.enum(['PENDIENTE', 'PAGADA']),
  moneda: z.enum(['CUP', 'USD', 'EUR', 'MLC']),
  cuentaId: z.string().optional().default(''),
  tipoPagoId: z.string().optional().default(''),
  tasaCambio: z.number().finite().positive().optional(),
  descripcionCompra: z.string().max(500).optional().default(''),
  fechaVencimiento: z.string().optional().default(''),
  anticipoPagoId: z.string().optional().default(''),
  items: z.array(itemSchema).min(1, 'Agregue al menos un producto'),
}).refine(
  (data) => {
    if (data.formaPago === 'PAGO_COMPLETO' || data.formaPago === FORMA_PAGO_ANTICIPO_PAGO) {
      return data.estado === 'PAGADA'
    }
    return data.estado === 'PENDIENTE'
  },
  {
    message: 'El estado no coincide con la forma de pago',
    path: ['estado']
  }
).refine(
  (data) => {
    if (data.formaPago !== FORMA_PAGO_ANTICIPO_PAGO) {
      return true
    }
    return !!data.anticipoPagoId
  },
  {
    message: 'Seleccione un anticipo para completar la compra',
    path: ['anticipoPagoId']
  }
).refine(
  (data) => data.formaPago !== 'PAGO_COMPLETO' || (!!data.cuentaId && !!data.tipoPagoId),
  {
    message: 'Seleccione una cuenta bancaria y un tipo de pago',
    path: ['cuentaId']
  }
).refine(
  (data) => data.moneda === 'CUP' || data.tasaCambio != null,
  {
    message: 'Indique la tasa de cambio aplicada',
    path: ['tasaCambio']
  }
)

type CompraDocumentoFormValues = z.input<typeof compraDocumentoSchema>
type CompraDocumentoOutput = z.output<typeof compraDocumentoSchema>

interface CompraProductoFormProps {
  onSuccess?: () => void
}

/**
 * @description Formulario para registrar compras múltiples de productos.
 * Permite agregar N productos con cantidades y costos individuales.
 * @param {CompraProductoFormProps} props - Props del componente
 * @returns {JSX.Element} Formulario de compra múltiple
 */
export function CompraProductoForm({ onSuccess }: CompraProductoFormProps) {
  const router = useRouter()
  const [isLoading, setIsLoading] = useState(false)
  const [unitOptionsByProduct, setUnitOptionsByProduct] = useState<Record<string, Array<{ unidadId: string; nombre: string; simbolo: string; factorAStock: string }>>>({})
  const [unitOptionsLoading, setUnitOptionsLoading] = useState<Record<string, boolean>>({})
  const [unitOptionsError, setUnitOptionsError] = useState<Record<string, string>>({})
  const [cuentasPago, setCuentasPago] = useState<Array<{
    cuentaId: string
    nombreBanco: string
    numeroCuenta: string
    moneda: string
    isActive: boolean
  }>>([])
  const [tiposPago, setTiposPago] = useState<Array<{ tipoId: string; nombre: string; isActive: boolean }>>([])
  const submittingRef = useRef(false)
  const [claveIdempotencia] = useState(() =>
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random()}`,
  )
  const anticiposFeatureEnabled = process.env.NEXT_PUBLIC_ENABLE_ANTICIPOS !== 'false'

  const { user } = useAuth()
  const unitConversionsEnabled = user?.role === 'admin' || user?.planFeatures?.unidades === true
  const { productos: products, isLoading: isLoadingProducts } = useProductos()
  const { vendors, isLoading: isLoadingVendors } = useVendors()
  const form = useForm<CompraDocumentoFormValues, unknown, CompraDocumentoOutput>({
    resolver: zodResolver(compraDocumentoSchema),
    defaultValues: {
      proveedorId: '',
      ordenCompraId: '',
      numeroFactura: '',
      facturaUrl: '',
      formaPago: 'PAGO_COMPLETO',
      estado: 'PAGADA',
      moneda: 'CUP',
      cuentaId: '',
      tipoPagoId: '',
      tasaCambio: undefined,
      descripcionCompra: '',
      fechaVencimiento: '',
      anticipoPagoId: '',
      items: [{ productoId: '', precioCosto: '', cantidad: 1 }],
    }
  })

  const { fields, append, remove, replace } = useFieldArray({
    control: form.control,
    name: 'items',
  })

  const formaPagoSeleccionada = form.watch('formaPago')
  const monedaCompra = form.watch('moneda')
  const ordenCompraSeleccionada = form.watch('ordenCompraId')
  const proveedorSeleccionado = form.watch('proveedorId')
  const items = useWatch({ control: form.control, name: 'items' }) ?? []

  const productosCatalogo = useMemo<Producto[]>(
    () => (Array.isArray(products) ? products : []),
    [products]
  )
  const proveedoresCatalogo = useMemo<Vendor[]>(
    () => (Array.isArray(vendors) ? vendors : []),
    [vendors]
  )
  const productosComprables = useMemo<Producto[]>(
    () => productosCatalogo.filter((product) => !product.productoPadreId),
    [productosCatalogo]
  )

  const productoLookup = useMemo(() => {
    const map = new Map<string, Producto>()
    for (const product of productosCatalogo) {
      map.set(product.id, product)
    }
    return map
  }, [productosCatalogo])

  const [ordenesDisponibles, setOrdenesDisponibles] = useState<any[]>([])

  const [anticiposDisponibles, setAnticiposDisponibles] = useState<{ anticipos: any[] } | undefined>(undefined)
  const [isLoadingAnticipos, setIsLoadingAnticipos] = useState(false)

  useEffect(() => {
    if (formaPagoSeleccionada !== 'PAGO_COMPLETO') return
    let cancelled = false
    Promise.all([getCuentasBancariasAction(), getTiposPagoAction()]).then(([accounts, paymentTypes]) => {
      if (cancelled) return
      if (accounts.success) {
        setCuentasPago((accounts.data?.cuentas ?? []).filter((account) => account.isActive))
      }
      if (paymentTypes.success) {
        setTiposPago((paymentTypes.data?.data ?? []).filter((paymentType) => paymentType.isActive))
      }
    }).catch(() => {
      if (!cancelled) sileo.error({ title: 'No se pudieron cargar las opciones de pago.' })
    })
    return () => { cancelled = true }
  }, [formaPagoSeleccionada])

  useEffect(() => {
    const cuentaSeleccionadaId = form.getValues('cuentaId')
    if (formaPagoSeleccionada !== 'PAGO_COMPLETO' || !cuentaSeleccionadaId) return
    const cuenta = cuentasPago.find((option) => option.cuentaId === cuentaSeleccionadaId)
    if (!cuenta) return
    const currency = cuenta.moneda.trim().toUpperCase()
    if (currency !== monedaCompra && currency !== 'CUP') {
      form.setValue('cuentaId', '')
    }
  }, [cuentasPago, formaPagoSeleccionada, form, monedaCompra])

  useEffect(() => {
    if (!anticiposFeatureEnabled || formaPagoSeleccionada !== FORMA_PAGO_ANTICIPO_PAGO || !proveedorSeleccionado) {
      setAnticiposDisponibles(undefined)
      return
    }

    let cancelled = false
    setIsLoadingAnticipos(true)
    getAnticiposAction({ proveedorId: proveedorSeleccionado, moneda: 'CUP' }).then((res) => {
      if (!cancelled && res.success) {
        setAnticiposDisponibles(res.data)
      }
    }).finally(() => {
      if (!cancelled) setIsLoadingAnticipos(false)
    })
    return () => { cancelled = true }
  }, [anticiposFeatureEnabled, formaPagoSeleccionada, proveedorSeleccionado])

  useEffect(() => {
    let cancelled = false
    getOrdenesCompraAction({ page: 1, limit: 100 }).then((result) => {
      if (!cancelled && result.success) {
        setOrdenesDisponibles((result.data?.items ?? []).filter((orden: any) => {
          if (!['PARCIAL', 'RECIBIDA', 'CANCELADA'].includes(orden.estado)) return false
          const recibidaPorProducto = new Map<string, number>()
          for (const line of orden.items ?? []) {
            recibidaPorProducto.set(
              line.productoId,
              (recibidaPorProducto.get(line.productoId) ?? 0) + Number(line.cantidadRecibida),
            )
          }
          return [...recibidaPorProducto].some(([productoId, recibida]) =>
            recibida > Number(orden.facturadoPorProducto?.[productoId] ?? 0),
          )
        }))
      }
    })
    return () => { cancelled = true }
  }, [])

  // Calcular monto total estimado (con parsing robusto)
  const montoEstimadoCompra = useMemo(() => {
    return items.reduce((sum, item) => {
      const costo = parseFloat(String(item.precioCosto)) || 0
      const cant = parseInt(String(item.cantidad), 10) || 0
      return sum + (costo * cant)
    }, 0)
  }, [items])

  // Contar items válidos
  const itemsValidos = useMemo(() => {
    return items.filter((item) => {
      const costo = parseFloat(String(item.precioCosto)) || 0
      const cant = parseInt(String(item.cantidad), 10) || 0
      return costo > 0 && cant > 0
    }).length
  }, [items])

  useEffect(() => {
    if (!formaPagoSeleccionada) return
    const nextEstado =
      formaPagoSeleccionada === 'PAGO_COMPLETO' || formaPagoSeleccionada === FORMA_PAGO_ANTICIPO_PAGO
        ? 'PAGADA'
        : 'PENDIENTE'
    form.setValue('estado', nextEstado, { shouldValidate: true })
    if (formaPagoSeleccionada !== FORMA_PAGO_ANTICIPO_PAGO) {
      form.setValue('anticipoPagoId', '')
    }
    if (formaPagoSeleccionada !== 'PAGO_COMPLETO') {
      form.setValue('cuentaId', '')
      form.setValue('tipoPagoId', '')
    }
  }, [formaPagoSeleccionada, form])

  const handleProductoChange = useCallback((index: number, productoId: string) => {
    const producto = productoLookup.get(productoId)
    if (!producto) return

    // Clear the previous product's choice before loading its tenant-scoped units.
    form.setValue(`items.${index}.unidadId`, producto.unidadId ?? undefined, { shouldValidate: true })
    setUnitOptionsByProduct((current) => ({ ...current, [productoId]: [] }))
    if (!form.getValues('ordenCompraId') && unitConversionsEnabled) {
      setUnitOptionsError((current) => ({ ...current, [productoId]: '' }))
      setUnitOptionsLoading((current) => ({ ...current, [productoId]: true }))
      getDirectPurchaseUnitsAction(productoId)
        .then((result) => {
          if (result.success && result.data) {
            setUnitOptionsByProduct((current) => ({ ...current, [productoId]: result.data! }))
          } else if (!result.success) {
            const message = result.error?.message || 'No se pudieron cargar las unidades de compra.'
            setUnitOptionsError((current) => ({ ...current, [productoId]: message }))
            sileo.error({ title: message })
          }
        })
        .catch(() => {
          const message = 'No se pudieron cargar las unidades de compra.'
          setUnitOptionsError((current) => ({ ...current, [productoId]: message }))
          sileo.error({ title: message })
        })
        .finally(() => setUnitOptionsLoading((current) => ({ ...current, [productoId]: false })))
    }

    // Auto-fill proveedor si está vacío o si todos los items son del mismo proveedor
    const selectedVendorId = typeof producto.vendorId === 'string' ? producto.vendorId : ''
    if (selectedVendorId) {
      const currentVendor = form.getValues('proveedorId')
      if (!currentVendor) {
        form.setValue('proveedorId', selectedVendorId, { shouldValidate: true })
      }
    }

    // Auto-fill precio costo
    const selectedPrecioCosto = Number(producto.precioCosto ?? 0)
    if (selectedPrecioCosto > 0) {
      form.setValue(`items.${index}.precioCosto`, selectedPrecioCosto, { shouldValidate: true })
    }
  }, [productoLookup, form, unitConversionsEnabled])

  function handleOrdenCompraChange(ordenCompraId: string) {
    if (ordenCompraId === 'directa') {
      // Volver a compra directa descarta las líneas de la OC.
      form.setValue('ordenCompraId', '')
      replace([{ productoId: '', precioCosto: '' as unknown as number, cantidad: 1 }])
      return
    }
    form.setValue('ordenCompraId', ordenCompraId)
    const orden = ordenesDisponibles.find((item) => item.id === ordenCompraId)
    if (!orden) return
    form.setValue('proveedorId', orden.proveedorId, { shouldValidate: true })
    const recibidas = new Map<string, { cantidad: number; costoTotal: number }>()
    for (const line of orden.items ?? []) {
      const cantidad = Number(line.cantidadRecibida)
      const actual = recibidas.get(line.productoId) ?? { cantidad: 0, costoTotal: 0 }
      actual.cantidad += cantidad
      actual.costoTotal += cantidad * Number(line.precioUnitario)
      recibidas.set(line.productoId, actual)
    }
    const lineasRecibidas = [...recibidas].flatMap(([productoId, recibida]) => {
      const cantidad = recibida.cantidad - Number(orden.facturadoPorProducto?.[productoId] ?? 0)
      if (cantidad <= 0) return []
      return [{
        productoId,
        cantidad,
        precioCosto: Math.round(recibida.costoTotal / recibida.cantidad),
      }]
    })
    if (lineasRecibidas.length > 0) {
      replace(lineasRecibidas)
    } else {
      form.setValue('ordenCompraId', '')
      sileo.error({ title: 'La orden no tiene cantidades pendientes de facturar.' })
    }
  }

  const addItem = useCallback(() => {
    append({ productoId: '', precioCosto: '', cantidad: 1 })
  }, [append])

  const removeItem = useCallback((index: number) => {
    if (fields.length > 1) {
      remove(index)
    }
  }, [fields.length, remove])

  async function onSubmit(data: CompraDocumentoOutput) {
    if (submittingRef.current) return
    submittingRef.current = true
    setIsLoading(true)
    try {
      const idempotencyKey =
        typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? crypto.randomUUID()
          : `${Date.now()}-${Math.random()}`

      const actionResult = await createCompraProductoAction({
        ...data,
        items: buildPurchaseUnitPayload(
          data.items,
          new Map([...productoLookup].map(([id, product]) => [id, product.unidadId])),
          !data.ordenCompraId,
        ),
        numeroFactura: data.numeroFactura ?? '',
        facturaUrl: data.facturaUrl ?? '',
        estado:
          data.formaPago === 'PAGO_COMPLETO' || data.formaPago === FORMA_PAGO_ANTICIPO_PAGO
            ? 'PAGADA'
            : 'PENDIENTE',
        fechaVencimiento: data.fechaVencimiento || undefined,
        ordenCompraId: data.ordenCompraId || undefined,
        anticipoPagoId: data.formaPago === FORMA_PAGO_ANTICIPO_PAGO ? data.anticipoPagoId : undefined,
        idempotencyKey: data.formaPago === FORMA_PAGO_ANTICIPO_PAGO ? idempotencyKey : undefined,
        cuentaId: data.formaPago === 'PAGO_COMPLETO' ? data.cuentaId : undefined,
        tipoPagoId: data.formaPago === 'PAGO_COMPLETO' ? data.tipoPagoId : undefined,
        tasaCambio: data.tasaCambio,
        claveIdempotencia,
      })

      if (!actionResult.success) throw new Error(actionResult.error?.message || 'Error')

      const result = actionResult.data

      if (result.compraDocumento?.compraDocumentoId) {
        const itemCount = result.items?.length || 0
        const stockTraces = (result.items || [])
          .filter((item: any) => item.stockAntes !== undefined && item.stockDespues !== undefined)
          .map((item: any) => {
            const producto = item.producto?.nombre || 'N/A'
            return ` ${producto}: ${item.stockAntes} → ${item.stockDespues}`
          })
          .join(',')

        if (data.formaPago === 'PAGO_COMPLETO') {
          sileo.success({ title: `Compra múltiple registrada: ${itemCount} productos.${stockTraces}` })
        } else if (data.formaPago === FORMA_PAGO_ANTICIPO_PAGO) {
          sileo.success({ title: `Compra múltiple registrada con anticipo: ${itemCount} productos.${stockTraces}` })
        } else {
          sileo.success({ title: `Compra múltiple registrada: ${itemCount} productos. Se generó una cuenta por pagar.${stockTraces}` })
        }
      }

      if (onSuccess) onSuccess()
      router.push('/busy/compras-productos')
    } catch (error: any) {
      console.error('Error al registrar compra:', error)
      const errorMessage = error?.message || error?.data?.error || 'Hubo un error al registrar la compra.'
      sileo.error({ title: errorMessage })
    } finally {
      submittingRef.current = false
      setIsLoading(false)
    }
  }

  if (isLoadingProducts || isLoadingVendors) {
    return (
      <motion.div initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.5 }}>
        <Card className='border-dashed'>
          <CardContent className='pt-6'>
            <div className='flex items-center justify-center py-8 mb-6'>
              <motion.div
                className='w-12 h-12 border-4 border-primary border-t-transparent rounded-full'
                animate={{ rotate: 360 }}
                transition={{ duration: 1, repeat: Infinity, ease: 'linear' }}
              />
            </div>
            <div className='space-y-6'>
              <Skeleton className='h-10 w-full' />
              <Skeleton className='h-10 w-full' />
              <Skeleton className='h-10 w-full' />
              <div className='flex justify-end space-x-4'>
                <Skeleton className='h-10 w-24' />
                <Skeleton className='h-10 w-24' />
              </div>
            </div>
          </CardContent>
        </Card>
      </motion.div>
    )
  }

  return (
    <motion.div initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.5 }}>
      <Card className='border-dashed overflow-hidden'>
        <div className='h-1 bg-primary' />
        <CardContent className='pt-6'>
          <motion.div className='flex items-center gap-3 mb-6' initial={{ opacity: 0, x: -20 }} animate={{ opacity: 1, x: 0 }} transition={{ delay: 0.1 }}>
            <motion.div className='w-10 h-10 bg-primary rounded-xl flex items-center justify-center shadow-lg'>
              <ShoppingCart className='h-5 w-5 text-white' />
            </motion.div>
            <div className='relative'>
              <h2 className='text-lg font-semibold'>Datos de la Compra</h2>
              <p className='text-sm text-muted-foreground'>Agregue productos del clasificador y registre la compra múltiple</p>
            </div>
          </motion.div>

          <Form {...form}>
            <form onSubmit={form.handleSubmit(onSubmit, () => { sileo.error({ title: 'Completa los campos requeridos antes de continuar.' }) })} className='space-y-6'>
              {/* Cabecera: Proveedor y Factura */}
              <div className='grid grid-cols-1 md:grid-cols-2 gap-4'>
                <FormField
                  control={form.control}
                  name='proveedorId'
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Proveedor</FormLabel>
                      <Select onValueChange={field.onChange} value={field.value}>
                        <FormControl>
                          <SelectTrigger aria-label='Proveedor'>
                            <SelectValue placeholder='Seleccione un proveedor' />
                          </SelectTrigger>
                        </FormControl>
                        <SelectContent>
                          {proveedoresCatalogo.map((vendor) => (
                            <SelectItem key={vendor.vendorId} value={vendor.vendorId}>
                              {vendor.nombre}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      <FormMessage />
                    </FormItem>
                  )}
                />

                <FormField
                  control={form.control}
                  name='ordenCompraId'
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Orden de compra (opcional)</FormLabel>
                      <Select onValueChange={handleOrdenCompraChange} value={field.value}>
                        <FormControl>
                          <SelectTrigger aria-label='Orden de compra (opcional)'>
                            <SelectValue placeholder='Compra directa' />
                          </SelectTrigger>
                        </FormControl>
                        <SelectContent>
                          <SelectItem value='directa'>Compra directa</SelectItem>
                          {ordenesDisponibles.map((orden) => (
                            <SelectItem key={orden.id} value={orden.id}>
                              {orden.id} · {orden.proveedor?.nombre ?? orden.proveedorId}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      <FormDescription>Órdenes con mercancía recibida. El sistema valida que no se facture dos veces lo ya cobrado.</FormDescription>
                      <FormMessage />
                    </FormItem>
                  )}
                />

                <FormField
                  control={form.control}
                  name='numeroFactura'
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Nro. Factura</FormLabel>
                      <FormControl>
                         <Input aria-label='Nro. Factura' type='text' placeholder='Ej: F-2024-0012' {...field} />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
              </div>

              <FormField
                control={form.control}
                name='facturaUrl'
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Captura de Factura</FormLabel>
                    <FormControl>
                      <ProductPhotoUpload
                        photos={field.value ? [field.value] : []}
                        onPhotosChange={(photos) => field.onChange(photos[0] || '')}
                        maxPhotos={1}
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />

              <div className='grid grid-cols-1 md:grid-cols-2 gap-4'>
                <FormField
                  control={form.control}
                  name='formaPago'
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Forma de Pago</FormLabel>
                      <Select onValueChange={field.onChange} value={field.value}>
                        <FormControl>
                          <SelectTrigger aria-label='Forma de Pago'>
                            <SelectValue placeholder='Seleccione la forma de pago' />
                          </SelectTrigger>
                        </FormControl>
                        <SelectContent>
                          <SelectItem value='PAGO_COMPLETO'>Pago completo</SelectItem>
                          <SelectItem value='PAGO_PARCIAL'>Pago parcial</SelectItem>
                          <SelectItem value={FORMA_PAGO_ANTICIPO_PAGO}>Pago anticipado</SelectItem>
                        </SelectContent>
                      </Select>
                      <FormDescription>
                        El pago completo descuenta la cuenta seleccionada; el pago parcial genera una cuenta por pagar.
                      </FormDescription>
                      <FormMessage />
                    </FormItem>
                  )}
                />

                <FormField
                  control={form.control}
                  name='moneda'
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Moneda</FormLabel>
                      <Select
                        onValueChange={(value) => {
                          field.onChange(value)
                          if (value === 'CUP') form.setValue('tasaCambio', undefined)
                        }}
                        value={field.value}
                      >
                        <FormControl>
                          <SelectTrigger aria-label='Moneda'>
                            <SelectValue placeholder='Moneda de la compra' />
                          </SelectTrigger>
                        </FormControl>
                        <SelectContent>
                          <SelectItem value='CUP'>CUP</SelectItem>
                          <SelectItem value='USD'>USD</SelectItem>
                          <SelectItem value='EUR'>EUR</SelectItem>
                          <SelectItem value='MLC'>MLC</SelectItem>
                        </SelectContent>
                      </Select>
                      <FormDescription>La compra y el pago se registran en esta moneda.</FormDescription>
                      <FormMessage />
                    </FormItem>
                  )}
                />

                {formaPagoSeleccionada === 'PAGO_COMPLETO' && (
                  <>
                    <FormField
                      control={form.control}
                      name='cuentaId'
                      render={({ field }) => (
                        <FormItem>
                          <FormLabel>Cuenta de pago</FormLabel>
                          <Select onValueChange={field.onChange} value={field.value}>
                            <FormControl>
                              <SelectTrigger aria-label='Cuenta de pago'>
                                <SelectValue placeholder='Seleccione una cuenta' />
                              </SelectTrigger>
                            </FormControl>
                            <SelectContent>
                              {cuentasPago
                                .filter((account) => {
                                  const currency = account.moneda.trim().toUpperCase()
                                  return currency === monedaCompra || currency === 'CUP'
                                })
                                .map((account) => (
                                  <SelectItem key={account.cuentaId} value={account.cuentaId}>
                                    {`${account.nombreBanco} · ${account.numeroCuenta} · ${account.moneda}`}
                                  </SelectItem>
                                ))}
                            </SelectContent>
                          </Select>
                          <FormDescription>Solo se muestran cuentas compatibles con la moneda de compra.</FormDescription>
                          <FormMessage />
                        </FormItem>
                      )}
                    />

                    <FormField
                      control={form.control}
                      name='tipoPagoId'
                      render={({ field }) => (
                        <FormItem>
                          <FormLabel>Tipo de pago</FormLabel>
                          <Select onValueChange={field.onChange} value={field.value}>
                            <FormControl>
                              <SelectTrigger aria-label='Tipo de pago'>
                                <SelectValue placeholder='Seleccione un tipo de pago' />
                              </SelectTrigger>
                            </FormControl>
                            <SelectContent>
                              {tiposPago.map((paymentType) => (
                                <SelectItem key={paymentType.tipoId} value={paymentType.tipoId}>
                                  {paymentType.nombre}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                  </>
                )}

                {monedaCompra !== 'CUP' && (
                  <FormField
                    control={form.control}
                    name='tasaCambio'
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>Tasa de cambio a CUP</FormLabel>
                        <FormControl>
                          <Input
                            type='number'
                            min='0'
                            step='0.00000001'
                            aria-label='Tasa de cambio a CUP'
                            value={field.value ?? ''}
                            onChange={(event) => {
                              const value = event.target.value
                              field.onChange(value === '' ? undefined : Number(value))
                            }}
                          />
                        </FormControl>
                        <FormDescription>Se conserva como evidencia de valoración de la compra.</FormDescription>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                )}

                <FormField
                  control={form.control}
                  name='estado'
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Estado</FormLabel>
                      <Select value={field.value} onValueChange={field.onChange} disabled>
                        <FormControl>
                                       <SelectTrigger aria-label='Estado'>
                            <SelectValue placeholder='Estado' />
                          </SelectTrigger>
                        </FormControl>
                        <SelectContent>
                          <SelectItem value='PAGADA'>Pagada</SelectItem>
                          <SelectItem value='PENDIENTE'>Pendiente</SelectItem>
                        </SelectContent>
                      </Select>
                      <FormMessage />
                    </FormItem>
                  )}
                />
              </div>

              {anticiposFeatureEnabled && formaPagoSeleccionada === FORMA_PAGO_ANTICIPO_PAGO && (
                <FormField
                  control={form.control}
                  name='anticipoPagoId'
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Anticipo disponible</FormLabel>
                      <Select onValueChange={field.onChange} value={field.value}>
                        <FormControl>
                          <SelectTrigger>
                            <SelectValue placeholder='Seleccione un anticipo de pago' />
                          </SelectTrigger>
                        </FormControl>
                        <SelectContent>
                          {(anticiposDisponibles?.anticipos || []).map((anticipo) => (
                            <SelectItem key={anticipo.anticipoId} value={anticipo.anticipoId}>
                              {`${anticipo.anticipoId.slice(0, 8)} · Saldo ${Number(anticipo.saldoDisponible).toFixed(2)} ${anticipo.moneda}`}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      <FormDescription>
                        {isLoadingAnticipos
                          ? 'Cargando anticipos disponibles...'
                          : `Monto estimado de compra: ${Number(montoEstimadoCompra || 0).toFixed(2)} CUP`}
                      </FormDescription>
                      <FormMessage />
                    </FormItem>
                  )}
                />
              )}

              <FormField
                control={form.control}
                name='descripcionCompra'
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Descripción de compra (opcional)</FormLabel>
                    <FormControl>
                      <Input placeholder='Notas de la compra' {...field} />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />

              <Separator className='my-6' />

              {/* Items de compra */}
              <div className='space-y-4'>
                <div className='flex items-center justify-between'>
                  <div className='flex items-center gap-2'>
                    <Package className='h-5 w-5 text-muted-foreground' />
                    <h3 className='text-sm font-semibold'>Productos a comprar</h3>
                  </div>
                  <Button
                    type='button'
                    variant='outline'
                    size='sm'
                    onClick={addItem}
                    className='cursor-pointer'
                  >
                    <Plus className='h-4 w-4 mr-1' />
                    Agregar producto
                  </Button>
                </div>

                <AnimatePresence>
                  {fields.map((field, index) => (
                    <motion.div
                      key={field.id}
                      initial={{ opacity: 0, height: 0 }}
                      animate={{ opacity: 1, height: 'auto' }}
                      exit={{ opacity: 0, height: 0 }}
                      transition={{ duration: 0.2 }}
                    >
                      <Card className='p-4 bg-muted/30'>
                        <div className='flex items-start gap-3'>
                          <div className='flex-1 grid grid-cols-1 md:grid-cols-3 gap-3'>
                            <FormField
                              control={form.control}
                              name={`items.${index}.productoId`}
                              render={({ field: itemField }) => (
                                <FormItem>
                                  <FormLabel className='text-xs'>Producto</FormLabel>
                                  <Select
                                    onValueChange={(value) => {
                                      itemField.onChange(value)
                                      handleProductoChange(index, value)
                                    }}
                                    value={itemField.value}
                                  >
                                    <FormControl>
                                      <SelectTrigger>
                                        <SelectValue placeholder='Seleccione' />
                                      </SelectTrigger>
                                    </FormControl>
                                    <SelectContent>
                                      {productosComprables.map((product) => (
                                        <SelectItem key={product.id} value={product.id}>
                                          {product.nombre}
                                        </SelectItem>
                                      ))}
                                    </SelectContent>
                                  </Select>
                                  <FormMessage />
                                </FormItem>
                              )}
                            />

                            {unitOptionsLoading[items[index]?.productoId] ? (
                              <p role='status' className='self-center text-xs text-muted-foreground'>Cargando unidades…</p>
                            ) : null}
                            {unitOptionsError[items[index]?.productoId] ? (
                              <p role='alert' className='self-center text-xs text-destructive'>{unitOptionsError[items[index]?.productoId]}</p>
                            ) : null}

                            {!ordenCompraSeleccionada && unitOptionsByProduct[items[index]?.productoId]?.length > 1 ? (
                              <FormItem>
                                <FormLabel className='text-xs'>Unidad de compra</FormLabel>
                                <Select
                                  value={items[index]?.unidadId || ''}
                                  onValueChange={(value) => form.setValue(`items.${index}.unidadId`, value, { shouldValidate: true })}
                                  disabled={Boolean(unitOptionsLoading[items[index]?.productoId])}
                                >
                                  <FormControl><SelectTrigger aria-label='Unidad de compra'><SelectValue placeholder='Seleccione una unidad' /></SelectTrigger></FormControl>
                                  <SelectContent>{unitOptionsByProduct[items[index]?.productoId].map((unit) => (
                                    <SelectItem key={unit.unidadId} value={unit.unidadId}>
                                      {unit.nombre} ({unit.simbolo}; factor de stock: {unit.factorAStock})
                                    </SelectItem>
                                  ))}</SelectContent>
                                </Select>
                              </FormItem>
                            ) : null}

                            <FormField
                              control={form.control}
                              name={`items.${index}.cantidad`}
                              render={({ field: itemField }) => (
                                <FormItem>
                                  <FormLabel className='text-xs'>Cantidad</FormLabel>
                                  <FormControl>
                                    <Input
                                      type='number'
                                      min={1}
                                      value={itemField.value}
                                      onChange={(e) => {
                                        const raw = e.target.value
                                        itemField.onChange(raw === '' ? '' : e.target.valueAsNumber)
                                      }}
                                      onBlur={itemField.onBlur}
                                      ref={itemField.ref}
                                      name={itemField.name}
                                    />
                                  </FormControl>
                                  <FormMessage />
                                </FormItem>
                              )}
                            />

                            <FormField
                              control={form.control}
                              name={`items.${index}.precioCosto`}
                              render={({ field: itemField }) => (
                                <FormItem>
                                  <FormLabel className='text-xs'>Costo unitario</FormLabel>
                                  <FormControl>
                                    <Input
                                      type='number'
                                      step='0.01'
                                      min={0}
                                      value={itemField.value}
                                      onChange={(e) => {
                                        const raw = e.target.value
                                        itemField.onChange(raw === '' ? '' : e.target.valueAsNumber)
                                      }}
                                      onBlur={itemField.onBlur}
                                      ref={itemField.ref}
                                      name={itemField.name}
                                    />
                                  </FormControl>
                                  <FormMessage />
                                </FormItem>
                              )}
                            />
                          </div>

                          {fields.length > 1 && (
                            <Button
                              type='button'
                              variant='ghost'
                              size='icon'
                              onClick={() => removeItem(index)}
                              className='mt-6 text-destructive hover:text-destructive cursor-pointer'
                              title='Quitar producto'
                            >
                              <Trash2 className='h-4 w-4' />
                            </Button>
                          )}
                        </div>

                        {/* Subtotal por línea */}
                        {(() => {
                          const costo = parseFloat(String(items[index]?.precioCosto)) || 0
                          const cant = parseInt(String(items[index]?.cantidad), 10) || 0
                          if (costo <= 0 || cant <= 0) return null
                          return (
                            <div className='mt-2 text-right text-sm text-muted-foreground'>
                              Subtotal: <span className='font-medium text-foreground'>
                                ${(costo * cant).toLocaleString('es-CU')}
                              </span>
                            </div>
                          )
                        })()}
                      </Card>
                    </motion.div>
                  ))}
                </AnimatePresence>

                {/* Total general */}
                <div className='flex justify-end pt-2'>
                  <div className='text-right space-y-1'>
                    <div className='text-xs text-muted-foreground'>
                      {itemsValidos} {itemsValidos === 1 ? 'producto' : 'productos'} con precio
                    </div>
                    <div className='flex items-baseline gap-2'>
                      <span className='text-sm text-muted-foreground'>Total general:</span>
                      <span className='text-xl font-bold text-primary'>
                        ${montoEstimadoCompra.toLocaleString('es-CU')}
                      </span>
                    </div>
                  </div>
                </div>
              </div>

              <div className='flex justify-end space-x-4 pt-4'>
                <Button type='button' variant='destructive' className='cursor-pointer' onClick={() => router.push('/busy/compras-productos')}>
                  Cancelar
                </Button>
                <Button type='submit' disabled={isLoading} className='cursor-pointer bg-primary text-primary-foreground hover:bg-primary/90'>
                  {isLoading ? (
                    <>
                      <Loader2 className='mr-2 h-4 w-4 animate-spin' />
                      Procesando...
                    </>
                  ) : (
                    `Registrar compra (${itemsValidos} ${itemsValidos === 1 ? 'producto' : 'productos'})`
                  )}
                </Button>
              </div>
            </form>
          </Form>
        </CardContent>
      </Card>
    </motion.div>
  )
}
