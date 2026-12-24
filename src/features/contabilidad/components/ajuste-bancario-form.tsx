'use client'

import React, { useState, useEffect , useRef} from 'react'
import { useForm, Controller } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { AlertTriangle, DollarSign, TrendingDown, TrendingUp } from 'lucide-react'
import { sileo } from '@/lib/sileo-shim'
import { getCuentasBancariasAction } from '@/features/contabilidad/actions-cuentas-bancarias'
import { getMonedasAction } from '@/features/contabilidad/actions-exchange'
import { createAjusteBancarioAction } from '@/features/contabilidad/actions-ajustes-bancarios'
import { CuentaBancaria, Moneda } from '@/app/models/model'

const ajusteBancarioSchema = z.object({
  cuentaId: z.string().min(1, 'Debe seleccionar una cuenta bancaria'),
  tipo: z.enum(['ingreso', 'egreso'], {
    error: 'Debe seleccionar el tipo de ajuste'
  }),
  monto: z.string()
    .min(1, 'El monto es requerido')
    .refine((val) => !isNaN(Number(val)) && Number(val) > 0, 'El monto debe ser mayor a 0'),
  moneda: z.string().min(1, 'Debe seleccionar una moneda'),
  tasaCambio: z.string().optional().refine(value => !value || (Number.isFinite(Number(value)) && Number(value) > 0), 'Tasa inválida'),
  descripcion: z.string()
    .min(10, 'La descripción debe tener al menos 10 caracteres')
    .max(500, 'La descripción no puede exceder 500 caracteres'),
  motivo: z.string()
    .min(5, 'El motivo debe tener al menos 5 caracteres')
    .max(200, 'El motivo no puede exceder 200 caracteres'),
  fechaOperacion: z.string().min(1, 'La fecha de operación es obligatoria'),
})

type AjusteBancarioFormData = z.infer<typeof ajusteBancarioSchema>

/** @description Builds a bank-adjustment payload with a stable key for request retries. */
export function buildBankAdjustmentPayload(data: AjusteBancarioFormData, idempotencyKey: string, confirmarSaldoNegativo = false) {
  return {
    cuentaId: data.cuentaId,
    tipo: data.tipo,
    monto: Number(data.monto),
    moneda: data.moneda,
    descripcion: data.descripcion,
    motivo: data.motivo,
    fechaOperacion: new Date(`${data.fechaOperacion}T12:00:00.000Z`),
    idempotencyKey,
    ...(data.tasaCambio ? { tasaCambio: Number(data.tasaCambio) } : {}),
    ...(confirmarSaldoNegativo ? { confirmarSaldoNegativo: true } : {}),
  }
}

interface AjusteBancarioFormProps {
  onSuccess?: () => void
  onCancel?: () => void
}

export function AjusteBancarioForm({ onSuccess, onCancel }: AjusteBancarioFormProps) {
    const [showWarning, setShowWarning] = useState(false)
    const [warningMessage, setWarningMessage] = useState('')
    const [cuentasBancarias, setCuentasBancarias] = useState<any[]>([])
    const [monedas, setMonedas] = useState<Moneda[]>([])
    const [isSubmitting, setIsSubmitting] = useState(false)
    const isLoadingCuentas = useRef(true)
    const pendingIdempotencyKey = useRef<string | null>(null)

    useEffect(() => {
      Promise.all([
        getCuentasBancariasAction(),
        getMonedasAction(),
      ]).then(([c, m]) => {
        if (c.success) setCuentasBancarias(c.data?.cuentas ?? [])
        if (m.success) {
          const monedasArr = Array.isArray(m.data) ? m.data : (m.data as any)?.data ?? []
          setMonedas(monedasArr)
        }
        isLoadingCuentas.current = false;
      })
    }, [])
  
  const monedaPrincipal = 'CUP'

  const {
    register,
    handleSubmit,
    watch,
    control,
    formState: { errors },
    reset
  } = useForm<AjusteBancarioFormData>({
    resolver: zodResolver(ajusteBancarioSchema),
    defaultValues: {
      moneda: monedaPrincipal || 'CUP',
      fechaOperacion: new Date().toISOString().slice(0, 10),
    }
  })

  const watchedValues = watch()
  const selectedCuenta = cuentasBancarias.find(c => c.cuentaId === watchedValues.cuentaId)
  const selectedMoneda = monedas.find(m => m.codigo === watchedValues.moneda)

  // Efecto para auto-seleccionar la moneda cuando se cambia la cuenta
  React.useEffect(() => {
    if (selectedCuenta && (!watchedValues.moneda || selectedCuenta.moneda !== watchedValues.moneda)) {
      // Solo cambiar si no hay moneda seleccionada o si no coincide
      reset((prev) => ({
        ...prev,
        moneda: selectedCuenta.moneda
      }))
    }
  }, [selectedCuenta, watchedValues.moneda, reset])

  // Validación en tiempo real: verificar que la moneda coincida con la cuenta
  const validacionMoneda = () => {
    if (!selectedCuenta || !selectedMoneda) return null

    if (selectedCuenta.moneda !== selectedMoneda.codigo) {
      return {
        error: `La moneda ${selectedMoneda.nombre} (${selectedMoneda.simbolo}) no coincide con la moneda de la cuenta bancaria seleccionada (${selectedCuenta.moneda}). Los ajustes deben realizarse en la misma moneda que la cuenta.`,
        cuentaMoneda: selectedCuenta.moneda,
        ajusteMoneda: selectedMoneda.codigo
      }
    }

    return null
  }

  const monedaError = validacionMoneda()

  // Calcular el nuevo saldo después del ajuste
  const calculateNewBalance = () => {
    if (!selectedCuenta || !watchedValues.monto || !watchedValues.tipo) return null

    const monto = Number(watchedValues.monto)
    const currentBalance = Number(selectedCuenta.saldo)

    if (watchedValues.tipo === 'ingreso') {
      return currentBalance + monto
    } else {
      return currentBalance - monto
    }
  }

  const newBalance = calculateNewBalance()

  // Verificar si el ajuste resultará en saldo negativo
  const checkNegativeBalance = () => {
    if (newBalance !== null && newBalance < 0) {
      setWarningMessage(
        `Este ajuste resultará en un saldo negativo de ${newBalance.toFixed(2)} ${selectedCuenta?.moneda}. ¿Está seguro de continuar?`
      )
      setShowWarning(true)
      return true
    }
    return false
  }

  const handleFormSubmit = (data: AjusteBancarioFormData) => {
    // Verificar saldo negativo
    if (checkNegativeBalance()) {
      return
    }

    submitAjuste(data)
  }

  const handleCancel = () => {
    pendingIdempotencyKey.current = null
    onCancel?.()
  }

  const submitAjuste = async (data: AjusteBancarioFormData, confirmado = false) => {
    try {
      setIsSubmitting(true)
      const idempotencyKey = pendingIdempotencyKey.current ?? crypto.randomUUID()
      pendingIdempotencyKey.current = idempotencyKey
      const result = await createAjusteBancarioAction(
        buildBankAdjustmentPayload(data, idempotencyKey, confirmado),
      )

      if (!result.success) {
        if (result.error?.code === 'CONFIRMACION_SALDO_NEGATIVO_REQUERIDA') {
          setWarningMessage(result.error.message)
          setShowWarning(true)
          setIsSubmitting(false)
          return
        }
        throw new Error(result.error?.message || 'Error al crear ajuste')
      }

      sileo.success({ title: 'Ajuste bancario creado exitosamente.' })
      reset()
      pendingIdempotencyKey.current = null
      setShowWarning(false)
      onSuccess?.()
    } catch (error: unknown) {
      setIsSubmitting(false)
      const err = error as { data?: { error?: string } }
      sileo.error({ title: err?.data?.error || 'Error al crear el ajuste bancario.' })
    }
  }



  const confirmWithNegativeBalance = () => {
    setShowWarning(false)
    handleSubmit(data => submitAjuste(data, true))()
  }

  return (
    <>
      <Card className="w-full max-w-2xl mx-auto">
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <DollarSign className="h-5 w-5" />
            Ajuste Bancario Manual
          </CardTitle>
          <CardDescription>
            Registre ajustes manuales para corregir discrepancias o movimientos externos
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleSubmit(handleFormSubmit)} noValidate className="space-y-6">
            {/* Selección de cuenta bancaria */}
            <div className="space-y-2">
              <Label htmlFor="cuentaId">Cuenta Bancaria *</Label>
              <Controller
                name="cuentaId"
                control={control}
                render={({ field }) => (
                  <Select value={field.value || ''} onValueChange={field.onChange}>
                    <SelectTrigger>
                      <SelectValue placeholder="Seleccione una cuenta bancaria" />
                    </SelectTrigger>
                    <SelectContent>
                      {cuentasBancarias
                        .filter(cuenta => cuenta.isActive)
                        .map((cuenta) => (
                          <SelectItem key={cuenta.cuentaId} value={cuenta.cuentaId}>
                            {cuenta.nombreBanco} - {cuenta.numeroCuenta}
                            (Saldo: {Number(cuenta.saldo).toFixed(2)} {cuenta.moneda})
                          </SelectItem>
                        ))}
                    </SelectContent>
                  </Select>
                )}
              />
              <input type="hidden" {...register('cuentaId')} />
              {errors.cuentaId && (
                <p className="text-sm text-red-600">{errors.cuentaId.message}</p>
              )}
            </div>

            {/* Tipo de ajuste */}
            <div className="space-y-2">
              <Label htmlFor="tipo">Tipo de Ajuste *</Label>
              <Controller
                name="tipo"
                control={control}
                render={({ field }) => (
                  <Select value={field.value || ''} onValueChange={field.onChange}>
                    <SelectTrigger>
                      <SelectValue placeholder="Seleccione el tipo de ajuste" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="ingreso">
                        <div className="flex items-center gap-2">
                          <TrendingUp className="h-4 w-4 text-green-600" />
                          Ingreso (Aumentar saldo)
                        </div>
                      </SelectItem>
                      <SelectItem value="egreso">
                        <div className="flex items-center gap-2">
                          <TrendingDown className="h-4 w-4 text-red-600" />
                          Egreso (Disminuir saldo)
                        </div>
                      </SelectItem>
                    </SelectContent>
                  </Select>
                )}
              />
              <input type="hidden" {...register('tipo')} />
              {errors.tipo && (
                <p className="text-sm text-red-600">{errors.tipo.message}</p>
              )}
            </div>

            {/* Monto y moneda */}
            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label htmlFor="monto">Monto *</Label>
                <Input
                  id="monto"
                  type="number"
                  step="0.01"
                  min="0"
                  placeholder="0.00"
                  {...register('monto')}
                />
                {errors.monto && (
                  <p className="text-sm text-red-600">{errors.monto.message}</p>
                )}
              </div>

              <div className="space-y-2">
                <Label htmlFor="moneda">Moneda *</Label>
                <Controller
                  name="moneda"
                  control={control}
                  render={({ field }) => (
                    <Select
                      value={field.value || ''}
                      onValueChange={field.onChange}
                    >
                      <SelectTrigger>
                        <SelectValue placeholder="Seleccione moneda" />
                      </SelectTrigger>
                      <SelectContent>
                        {monedas
                          .filter(moneda => moneda.isActive)
                          .map((moneda) => (
                            <SelectItem key={moneda.codigo} value={moneda.codigo}>
                              {moneda.codigo} - {moneda.nombre}
                            </SelectItem>
                          ))}
                      </SelectContent>
                    </Select>
                  )}
                />
                <input type="hidden" {...register('moneda')} />
                {errors.moneda && (
                  <p className="text-sm text-red-600">{errors.moneda.message}</p>
                )}
                {monedaError && (
                  <Alert className="border-red-200 bg-red-50">
                    <AlertTriangle className="h-4 w-4 text-red-600" />
                    <AlertDescription className="text-red-800">
                      {monedaError.error}
                    </AlertDescription>
                  </Alert>
                )}
              </div>
            </div>


            <div className="space-y-2">
              <Label htmlFor="tasaCambio">Tasa hacia la moneda funcional (si es distinta)</Label>
              <Input id="tasaCambio" type="number" step="any" min="0" {...register('tasaCambio')} />
              {errors.tasaCambio && <p className="text-sm text-red-600">{errors.tasaCambio.message}</p>}
            </div>

            {/* Mostrar nuevo saldo calculado */}
            {selectedCuenta && newBalance !== null && (
              <Alert className={newBalance < 0 ? 'border-red-200 bg-red-50' : 'border-blue-200 bg-blue-50'}>
                <AlertDescription>
                  <div className="flex gap-3 items-center justify-between">
                    <span>Saldo actual: {Number(selectedCuenta.saldo).toFixed(2)} {selectedCuenta.moneda}</span>

                    <span className={newBalance < 0 ? 'text-red-600 font-semibold' : 'text-blue-600 font-semibold'}>
                      Nuevo saldo: {newBalance.toFixed(2)} {selectedCuenta.moneda}
                    </span>
                  </div>
                </AlertDescription>
              </Alert>
            )}

            {/* Fecha de operación */}
            <div className="space-y-2">
              <Label htmlFor="fechaOperacion">Fecha de operación *</Label>
              <Input
                id="fechaOperacion"
                type="date"
                {...register('fechaOperacion')}
              />
              {errors.fechaOperacion && (
                <p className="text-sm text-red-600">{errors.fechaOperacion.message}</p>
              )}
            </div>

            {/* Descripción */}
            <div className="space-y-2">
              <Label htmlFor="descripcion">Descripción *</Label>
              <Textarea
                id="descripcion"
                placeholder="Describa detalladamente el ajuste realizado..."
                className="min-h-[80px]"
                {...register('descripcion')}
              />
              <p className="text-xs text-gray-500">
                Mínimo 10 caracteres, máximo 500 caracteres
              </p>
              {errors.descripcion && (
                <p className="text-sm text-red-600">{errors.descripcion.message}</p>
              )}
            </div>

            {/* Motivo */}
            <div className="space-y-2">
              <Label htmlFor="motivo">Motivo *</Label>
              <Input
                id="motivo"
                placeholder="Ej: Corrección por error contable, depósito no registrado..."
                {...register('motivo')}
              />
              <p className="text-xs text-gray-500">
                Mínimo 5 caracteres, máximo 200 caracteres
              </p>
              {errors.motivo && (
                <p className="text-sm text-red-600">{errors.motivo.message}</p>
              )}
            </div>

            {/* Botones */}
            <div className="flex gap-3 pt-4">
              <Button
                type="submit"
                disabled={isSubmitting}
                className="flex-1"
              >
                {isSubmitting ? 'Procesando...' : 'Crear Ajuste'}
              </Button>
              {onCancel && (
                <Button
                  type="button"
                  variant="outline"
                  onClick={handleCancel}
                  disabled={isSubmitting}
                >
                  Cancelar
                </Button>
              )}
            </div>
          </form>
        </CardContent>
      </Card>


      {/* Diálogo de advertencia de saldo negativo */}
      {showWarning && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
          <Card className="w-full max-w-md mx-4">
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-amber-600">
                <AlertTriangle className="h-5 w-5" />
                Advertencia de Saldo Negativo
              </CardTitle>
            </CardHeader>
            <CardContent>
              <p className="text-sm text-gray-600 mb-4">
                {warningMessage}
              </p>
              <div className="flex gap-3">
                <Button
                  onClick={confirmWithNegativeBalance}
                  variant="destructive"
                  className="flex-1"
                  disabled={isSubmitting}
                >
                  Continuar
                </Button>
                <Button
                  onClick={() => setShowWarning(false)}
                  variant="outline"
                  className="flex-1"
                  disabled={isSubmitting}
                >
                  Cancelar
                </Button>
              </div>
            </CardContent>
          </Card>
        </div>
      )}
    </>
  )
}
