"use client"

import { useEffect, useMemo, useRef, useState } from "react"
import { z } from "zod"
import { useForm } from "react-hook-form"
import { zodResolver } from "@hookform/resolvers/zod"
import { toast } from "sonner"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form"
import { Loader2 } from "lucide-react"
import { registrarPagoPrestamoAction, getPrestamoCashPaymentQuoteAction } from "@/features/contabilidad/actions-prestamos-cash"
import type { PrestamoCash } from "@/app/models/model"

import { useCashPaymentQuote } from "../use-cash-payment-quote"

const pagoSchema = z.object({
  monto: z.coerce.number<string | number>().positive("El monto debe ser mayor que 0"),
  cuentaId: z.string().min(1, "Seleccione una cuenta bancaria"),
  tipoPagoId: z.string().min(1, "Seleccione el tipo de pago"),
  moneda: z.string().optional(),
  tasaCambio: z.coerce.number<string | number>().positive().optional(),
  observaciones: z.string().optional(),
})

type PagoFormInput = z.input<typeof pagoSchema>
type PagoFormValues = z.output<typeof pagoSchema>

interface PagoPrestamoModalProps {
  prestamo: PrestamoCash | null
  open: boolean
  onOpenChange: (open: boolean) => void
  cuentasBancarias?: Array<{ cuentaId: string; nombreBanco: string; numeroCuenta: string; moneda: string }>
  tiposPago?: Array<{ tipoId: string; nombre: string }>
  onSuccess?: () => void
}

/**
 * @description Modal para registrar un pago de préstamo en efectivo.
 * @param {PagoPrestamoModalProps} props - Props del componente.
 * @returns {JSX.Element} Diálogo de pago de préstamo.
 */
export function PagoPrestamoModal({
  prestamo,
  open,
  onOpenChange,
  cuentasBancarias = [],
  tiposPago = [],
  onSuccess,
}: PagoPrestamoModalProps) {
  const [isLoading, setIsLoading] = useState(false)
  const requestIntent = useRef<{ signature: string; key: string } | null>(null)

  const { quote, failed } = useCashPaymentQuote(open, prestamo?.id, getPrestamoCashPaymentQuoteAction)
  const saldoPendiente = quote?.amount ?? 0

  const form = useForm<PagoFormInput, unknown, PagoFormValues>({
    resolver: zodResolver(pagoSchema),
    defaultValues: {
      monto: 0,
      cuentaId: "",
      tipoPagoId: "",
      observaciones: "",
    },
  })

  const montoIngresado = form.watch("monto")
  const cuentaIdSeleccionada = form.watch("cuentaId")
  const tasaCambio = form.watch("tasaCambio")
  const montoConvertido = montoIngresado && tasaCambio ? Number(montoIngresado) * Number(tasaCambio) : null
  const saldoRestanteLuegoDePago = Math.max(0, saldoPendiente - (Number(montoIngresado) || 0))

  const cuentaSeleccionada = useMemo(
    () => cuentasBancarias.find((c) => c.cuentaId === cuentaIdSeleccionada),
    [cuentasBancarias, cuentaIdSeleccionada]
  )
  const mostrarTasaCambio = cuentaSeleccionada && prestamo && cuentaSeleccionada.moneda !== prestamo.moneda

  useEffect(() => {
    if (prestamo && open && quote) {
      form.reset({
        monto: saldoPendiente,
        cuentaId: "",
        tipoPagoId: "",
        moneda: prestamo.moneda,
        observaciones: "",
      })
    }
  }, [prestamo, open, form, saldoPendiente, quote])

  const handleSubmit = async (values: PagoFormValues) => {
    if (!prestamo || !quote) return

    if (values.monto > saldoPendiente) {
      toast.error("El monto no puede exceder el saldo pendiente")
      return
    }

    setIsLoading(true)
    try {
      const signature = JSON.stringify({ loanId: prestamo.id, values })
      if (requestIntent.current?.signature !== signature) {
        requestIntent.current = { signature, key: crypto.randomUUID() }
      }
      const result = await registrarPagoPrestamoAction({
        id: prestamo.id,
        monto: values.monto,
        cuentaId: values.cuentaId,
        tipoPagoId: values.tipoPagoId,
        moneda: values.moneda,
        tasaCambio: values.tasaCambio,
        observaciones: values.observaciones || undefined,
        idempotencyKey: requestIntent.current.key,
      })

      if (!result.success) {
        toast.error(result.error?.message || "No se pudo registrar el pago")
        return
      }

      toast.success("Pago registrado correctamente")
      requestIntent.current = null
      onSuccess?.()
      onOpenChange(false)
    } catch (error) {
      toast.error("No se pudo registrar el pago")
    } finally {
      setIsLoading(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[480px]">
        <DialogHeader>
          <DialogTitle>Registrar Pago de Préstamo</DialogTitle>
          <DialogDescription>
            {prestamo
              ? `Préstamo #${prestamo.idNumerico} • Cliente: ${prestamo.cliente?.nombre ?? "—"} • Saldo: ${prestamo.moneda} ${quote ? saldoPendiente.toFixed(4) : "—"}`
              : "Seleccione un préstamo."}
          </DialogDescription>
        </DialogHeader>

        <Form {...form}>
          {!quote && <p role="status">{failed ? "No se pudo verificar el saldo liquidable. Cierre y vuelva a abrir el diálogo." : "Calculando saldo liquidable…"}</p>}
          {quote && <p className="text-xs text-muted-foreground">Liquidación al {quote.date.slice(0, 10)} (UTC), incluye intereses devengados.</p>}
          <form onSubmit={form.handleSubmit(handleSubmit, () => { toast.error('Completá los campos requeridos antes de continuar.') })} className="space-y-4">
            <FormField
              control={form.control}
              name="monto"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Monto a pagar</FormLabel>
                  <FormControl>
                    <Input type="number" step="0.0001" min="0" max={quote?.amount} disabled={!quote} {...field} />
                  </FormControl>
                  <p className="text-xs text-muted-foreground">
                    Saldo pendiente actual: {quote ? saldoPendiente.toFixed(4) : "—"} {prestamo?.moneda}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    Saldo restante tras este pago: {quote ? saldoRestanteLuegoDePago.toFixed(4) : "—"} {prestamo?.moneda}
                  </p>
                  {quote && Number(montoIngresado) > saldoPendiente && (
                    <p className="text-xs text-red-500">Excede el saldo pendiente ({saldoPendiente.toFixed(4)})</p>
                  )}
                  <FormMessage />
                </FormItem>
              )}
            />

            <FormField
              control={form.control}
              name="cuentaId"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Cuenta Bancaria</FormLabel>
                  <Select onValueChange={field.onChange} value={field.value || ""}>
                    <FormControl>
                      <SelectTrigger>
                        <SelectValue placeholder="Seleccione cuenta" />
                      </SelectTrigger>
                    </FormControl>
                    <SelectContent>
                      {cuentasBancarias.map((cuenta) => (
                        <SelectItem key={cuenta.cuentaId} value={cuenta.cuentaId}>
                          {cuenta.nombreBanco} - {cuenta.numeroCuenta} - {cuenta.moneda}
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
              name="tipoPagoId"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Tipo de Pago</FormLabel>
                  <Select onValueChange={field.onChange} value={field.value || ""}>
                    <FormControl>
                      <SelectTrigger>
                        <SelectValue placeholder="Seleccione tipo de pago" />
                      </SelectTrigger>
                    </FormControl>
                    <SelectContent>
                      {tiposPago.map((tipo) => (
                        <SelectItem key={tipo.tipoId} value={tipo.tipoId}>
                          {tipo.nombre}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <FormMessage />
                </FormItem>
              )}
            />

            {mostrarTasaCambio && (
              <FormField
                control={form.control}
                name="tasaCambio"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>
                      Tasa de Cambio ({cuentaSeleccionada.moneda} → {prestamo?.moneda})
                    </FormLabel>
                    <FormControl>
                      <Input type="number" step="0.0001" placeholder="1.0000" {...field} />
                    </FormControl>
                    {montoConvertido !== null && (
                      <p className="text-xs text-muted-foreground">
                        Monto convertido: {montoConvertido.toFixed(2)} {prestamo?.moneda}
                      </p>
                    )}
                    <FormMessage />
                  </FormItem>
                )}
              />
            )}

            <FormField
              control={form.control}
              name="observaciones"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Observaciones (Opcional)</FormLabel>
                  <FormControl>
                    <Textarea placeholder="Notas adicionales..." rows={2} {...field} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />

            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
                Cancelar
              </Button>
              <Button type="submit" disabled={isLoading || !quote || Number(montoIngresado) > saldoPendiente}>
                {isLoading && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                Registrar Pago
              </Button>
            </DialogFooter>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  )
}
