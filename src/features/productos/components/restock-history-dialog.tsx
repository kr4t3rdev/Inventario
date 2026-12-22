"use client"

import { useState, useEffect } from "react"
import { History } from "lucide-react"
import { LazyMotion, m as motion, AnimatePresence } from "framer-motion"

import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { toast } from "sonner"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog"
import { RestockHistory } from "./restock-history"
import { getRestockHistoryAction, anularRestockAction } from "@/features/productos/actions"

interface RestockHistoryDialogProps {
  productoId: string
  productoNombre: string
  trigger?: React.ReactNode
}

export function RestockHistoryDialog({
  productoId,
  productoNombre,
  trigger
}: RestockHistoryDialogProps) {
  const [open, setOpen] = useState(false)
  const [data, setData] = useState<any>(undefined)
  const [isLoading, setIsLoading] = useState(false)
  const [error, setError] = useState<any>(undefined)
  const [seleccion, setSeleccion] = useState<string | null>(null)
  const [motivo, setMotivo] = useState("")
  const [anulando, setAnulando] = useState(false)
  const [revision, setRevision] = useState(0)

  async function confirmarAnulacion() {
    if (!seleccion || !motivo.trim() || anulando) return
    setAnulando(true)
    try {
      const r = await anularRestockAction({ id: seleccion, motivo })
      if (!r.success) { toast.error(r.error.message); return }
      toast.success("Reposición anulada y compensada")
      setSeleccion(null)
      setMotivo("")
      setRevision(x => x + 1)
    } catch { toast.error("No se pudo confirmar la anulación. Vuelve a consultar el historial.") }
    finally { setAnulando(false) }
  }

  // Fetch cuando se abre el dialog
  useEffect(() => {
    if (!open) return
    let cancelled = false
    setIsLoading(true)
    setError(undefined)
    getRestockHistoryAction({ productoId })
      .then((result) => {
        if (cancelled) return
        if (result.success) {
          setData(result.data)
        } else {
          setError(result.error)
        }
      })
      .catch((err) => {
        if (!cancelled) setError(err)
      })
      .finally(() => {
        if (!cancelled) setIsLoading(false)
      })
    return () => { cancelled = true }
  }, [open, productoId, revision])

  return (
    <Dialog open={open} onOpenChange={next => { setOpen(next); if (!next) { setSeleccion(null); setMotivo("") } }}>
      <DialogTrigger asChild>
        {trigger || (
          <Button variant="outline" className="flex gap-2">
            <History className="h-4 w-4" />
            Historial
          </Button>
        )}
      </DialogTrigger>
      <AnimatePresence>
        {open && (
          <DialogContent className="max-w-[1500px] w-[1200px] max-h-[95vh] flex flex-col p-0">
            <motion.div
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              transition={{ duration: 0.3 }}
              className="flex flex-col h-full"
            >
              <div className="p-6 pb-0">
                <DialogHeader className="border-b pb-4 from-primary/5 -mx-6 px-6 -mt-6 pt-6 bg-muted/30">
                  <div className="flex items-center gap-3">
                    <motion.div 
                      className="w-10 h-10 bg-primary rounded-xl flex items-center justify-center shadow-lg"
                      initial={{ scale: 0, rotate: -180 }}
                      animate={{ scale: 1, rotate: 0 }}
                      transition={{ type: "spring", stiffness: 200, damping: 15, delay: 0.2 }}
                    >
                      <History className="h-5 w-5 text-white" />
                    </motion.div>
                    <div>
                      <DialogTitle className="text-xl">
                        Historial de Restock
                      </DialogTitle>
                      <DialogDescription className="mt-1">
                        Historial completo de restock para <span className="font-semibold text-primary">{productoNombre}</span>
                      </DialogDescription>
                    </div>
                  </div>
                </DialogHeader>
              </div>
              <motion.div 
                className="flex-1 overflow-auto px-6 pb-6"
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ delay: 0.3, duration: 0.3 }}
              >
                {seleccion && (
                  <div className="space-y-2 rounded border p-3" role="group" aria-label="Confirmar anulación">
                    <p>Se revertirán el stock y la deuda pendiente si la reposición aún es elegible.</p>
                    <Input aria-label="Motivo de anulación" value={motivo} onChange={e => setMotivo(e.target.value)} maxLength={500} disabled={anulando} />
                    <Button variant="destructive" disabled={!motivo.trim() || anulando} onClick={confirmarAnulacion}>Confirmar anulación</Button>
                    <Button variant="outline" disabled={anulando} onClick={() => setSeleccion(null)}>Cancelar</Button>
                  </div>
                )}
                <RestockHistory
                  onAnular={id => { setSeleccion(id); setMotivo("") }}
                  data={data}
                  isLoading={isLoading}
                  error={error}
                />
              </motion.div>
            </motion.div>
          </DialogContent>
        )}
      </AnimatePresence>
    </Dialog>
  )
}
