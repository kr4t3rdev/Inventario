'use client'

import { Activity, Shield, Clock, Loader2, RefreshCw } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { PageTransition } from "@/components/ui/animations"
import { useCallback, useEffect, useRef, useState } from "react"
import { getAdminSystemHealthAction, type AdminSystemHealth } from "@/features/admin"

export const dynamic = 'force-dynamic'

export default function SistemaPage() {
  const [system, setSystem] = useState<AdminSystemHealth | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [hasError, setHasError] = useState(false);
  const [lastReceived, setLastReceived] = useState<Date | null>(null);
  const safeSystem = system;
  const reportedCompletedAt = safeSystem?.readEvidence?.source === 'admin_metrics'
    ? safeSystem.readEvidence.completedAt
    : undefined;
  const serverCompletedAt = typeof reportedCompletedAt === 'string'
    && Number.isFinite(Date.parse(reportedCompletedAt))
    && new Date(reportedCompletedAt).toISOString() === reportedCompletedAt
    ? reportedCompletedAt
    : null;
  const databaseEvidence = isLoading
    ? 'lectura en curso; conectividad actual no comprobada'
    : hasError || !system || !lastReceived
      ? 'conectividad actual no comprobada'
      : 'conectividad observada durante esta lectura de métricas';
  const latestRequest = useRef(0);

  const refetch = useCallback(async () => {
    const requestId = ++latestRequest.current;
    setIsLoading(true);
    setHasError(false);
    try {
      const result = await getAdminSystemHealthAction();
      if (requestId !== latestRequest.current) return;
      if (!result.success || !result.data) {
        setHasError(true);
        return;
      }
      setSystem(result.data as unknown as AdminSystemHealth);
      setLastReceived(new Date());
    } catch {
      if (requestId === latestRequest.current) setHasError(true);
    } finally {
      if (requestId === latestRequest.current) setIsLoading(false);
    }
  }, []);

  useEffect(() => { void refetch(); }, [refetch]);

  return (
    <PageTransition className="flex flex-1 flex-col gap-4 p-4 lg:p-6">
      <div className="flex items-center gap-3">
        <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-linear-to-br from-primary to-purple shadow-lg">
          <Activity className="h-6 w-6 text-white" />
        </div>
        <div className="flex-1">
          <h1 className="text-2xl font-bold">Salud del Sistema</h1>
          <p className="text-muted-foreground text-sm">Métricas de usuarios reales, licencias reales y sesiones activas</p>
          <p className="text-muted-foreground text-xs">Fuente: métricas internas de uso de la plataforma</p>
          <p className="text-muted-foreground text-xs">Hora de medición del servidor: no informada</p>
          <p className="text-muted-foreground text-xs">
            Finalización informada por servidor (lectura administrativa): {serverCompletedAt ?? 'no informada'}
          </p>
          <p className="text-muted-foreground text-xs">
            La finalización no indica cuándo se midieron los datos ni su vigencia actual.
          </p>
          <p className="text-muted-foreground text-xs">Disponibilidad externa: no medida</p>
          <p className="text-muted-foreground text-xs">PostgreSQL: {databaseEvidence}</p>
          <p className="text-muted-foreground text-xs">
            La lectura administrativa exitosa aporta evidencia de acceso a PostgreSQL; no comprueba readiness independiente ni disponibilidad externa.
          </p>
          {lastReceived && (
            <p className="text-muted-foreground text-xs">
              Última lectura recibida en el navegador: {lastReceived.toLocaleString('es')}
            </p>
          )}
        </div>
        <Button
          onClick={refetch}
          variant="outline"
          disabled={isLoading}
          className="border-slate-200/70 bg-white/70 backdrop-blur-sm dark:border-slate-700/60 dark:bg-slate-900/60"
        >
          <RefreshCw className={`mr-2 h-4 w-4 ${isLoading ? "animate-spin" : ""}`} />
          Actualizar
        </Button>
      </div>

      {hasError && (
        <p role="alert" className="rounded-lg border p-3 text-sm">
          No se pudieron cargar las métricas.{' '}
          {system ? 'Mostrando la lectura anterior.' : 'Inténtalo de nuevo.'}
        </p>
      )}
      {isLoading && !system && (
        <p role="status" className="text-sm text-muted-foreground">Cargando métricas…</p>
      )}

      {safeSystem && <><div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Card className="rounded-xl border bg-card/80 backdrop-blur-sm shadow-sm">
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium text-muted-foreground">Usuarios Totales</CardTitle>
          </CardHeader>
          <CardContent>
            {isLoading ? (
              <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
            ) : (
              <p className="text-3xl font-bold">{safeSystem.users.total}</p>
            )}
            <p className="text-xs text-muted-foreground mt-1">
              {safeSystem.users.byRole.find((r: { role: string; count: number }) => r.role === "admin")?.count ?? 0} admins
            </p>
          </CardContent>
        </Card>

        <Card className="rounded-xl border bg-card/80 backdrop-blur-sm shadow-sm">
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium text-muted-foreground">Registros de sesión activos</CardTitle>
          </CardHeader>
          <CardContent>
            {isLoading ? (
              <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
            ) : (
              <p className="text-3xl font-bold text-emerald-600 dark:text-emerald-400">{safeSystem.sessions.active}</p>
            )}
            <p className="text-xs text-muted-foreground mt-1">Registros activos en la lectura; no representan personas únicas</p>
          </CardContent>
        </Card>

        <Card className="rounded-xl border bg-card/80 backdrop-blur-sm shadow-sm">
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium text-muted-foreground">Licencias marcadas activas</CardTitle>
          </CardHeader>
          <CardContent>
            {isLoading ? (
              <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
            ) : (
              <p className="text-3xl font-bold text-sky-600 dark:text-sky-400">{safeSystem.licenses.active}</p>
            )}
            <p className="text-xs text-muted-foreground mt-1">de {safeSystem.licenses.total} licencias reales</p>
          </CardContent>
        </Card>

        <Card className="rounded-xl border bg-card/80 backdrop-blur-sm shadow-sm">
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium text-muted-foreground">Marcadas activas por vencer</CardTitle>
          </CardHeader>
          <CardContent>
            {isLoading ? (
              <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
            ) : (
                <p className={`text-3xl font-bold ${safeSystem.licenses.expiringSoon > 0 ? "text-amber-600 dark:text-amber-400" : "text-emerald-600 dark:text-emerald-400"}`}>
                  {safeSystem.licenses.expiringSoon}
                </p>
            )}
            <p className="text-xs text-muted-foreground mt-1">Subconjunto de marcadas activas en próximos 30 días</p>
          </CardContent>
        </Card>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Card className="rounded-xl border bg-card/80 backdrop-blur-sm shadow-sm">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <Shield className="h-4 w-4 text-purple" />
              Distribución de Roles
            </CardTitle>
            <CardDescription>Usuarios reales del sistema por tipo de rol</CardDescription>
          </CardHeader>
          <CardContent>
            {isLoading ? (
              <div className="flex items-center justify-center py-8">
                <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
              </div>
            ) : (
              <div className="space-y-3">
                {safeSystem.users.byRole.map((r) => {
                  const pct = safeSystem.users.total > 0
                    ? Math.round((r.count / safeSystem.users.total) * 100)
                    : 0
                  const colors: Record<string, string> = {
                    admin: "bg-purple",
                    regularUser: "bg-slate-500",
                    dependiente: "bg-slate-500",
                  }
                  return (
                    <div key={r.role} className="flex items-center justify-between">
                      <span className="text-sm font-medium capitalize">{r.role}</span>
                      <div className="flex items-center gap-2">
                        <div className="h-2 w-40 overflow-hidden rounded-full bg-muted">
                          <div
                            className={`h-full rounded-full ${colors[r.role] ?? "bg-slate-500"}`}
                            style={{ width: `${pct}%` }}
                          />
                        </div>
                        <span className="text-xs font-medium w-12 text-right">{r.count}</span>
                      </div>
                    </div>
                  )
                })}
              </div>
            )}
          </CardContent>
        </Card>

        <Card className="rounded-xl border bg-card/80 backdrop-blur-sm shadow-sm">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <Clock className="h-4 w-4 text-amber-600" />
              Estado registrado de licencias
            </CardTitle>
            <CardDescription>Por vencer es un subconjunto de marcadas activas; no se suma a los estados. El estado registrado no acredita vigencia ni cobro.</CardDescription>
          </CardHeader>
          <CardContent>
            {isLoading ? (
              <div className="flex items-center justify-center py-8">
                <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
              </div>
            ) : (
              <div className="space-y-3">
                {[
                  { label: "Marcadas activas", value: safeSystem.licenses.active, color: "bg-emerald-500", total: safeSystem.licenses.total },
                  { label: "Marcadas activas por vencer (30d)", value: safeSystem.licenses.expiringSoon, color: "bg-amber-500", total: safeSystem.licenses.total },
                  { label: "Marcadas inactivas", value: safeSystem.licenses.total - safeSystem.licenses.active, color: "bg-rose-500", total: safeSystem.licenses.total },
                ].map((item) => {
                  const pct = item.total > 0 ? Math.round((item.value / item.total) * 100) : 0
                  return (
                    <div key={item.label} className="flex items-center justify-between">
                      <span className="text-sm">{item.label}</span>
                      <div className="flex items-center gap-2">
                        <div className="h-2 w-40 overflow-hidden rounded-full bg-muted">
                          <div
                            className={`h-full rounded-full ${item.color}`}
                            style={{ width: `${pct}%` }}
                          />
                        </div>
                        <span className="text-xs font-medium w-8 text-right">{item.value}</span>
                      </div>
                    </div>
                  )
                })}
              </div>
            )}
          </CardContent>
        </Card>
      </div></>}
    </PageTransition>
  )
}
