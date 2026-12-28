"use client";

import { useState, useEffect, useRef } from "react";
import {
  DollarSign,
  TrendingUp,
  TrendingDown,
  Users,
  Repeat,
  AlertCircle,
  RefreshCw,
  Calendar,
  Award,
  Activity,
  ArrowUp,
  ArrowDown,
  Filter,
  BarChart3,
} from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { PageTransition } from "@/components/ui/animations";
import { getAdminSubscriptionRevenueAction } from "@/features/admin";
import type { AdminSubscriptionRevenue } from "@/features/admin";

export default function SubscriptionsRevenuePage() {
  const [revenue, setRevenue] = useState<AdminSubscriptionRevenue | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [months, setMonths] = useState(6);
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");

  const latestRequest = useRef(0);

  const loadRevenue = async (params: { months?: number; startDate?: string; endDate?: string }) => {
    const requestId = ++latestRequest.current;
    setIsLoading(true);
    setErrorMessage(null);
    try {
      const result = await getAdminSubscriptionRevenueAction(params);
      if (requestId !== latestRequest.current) return;
      if (result.success && result.data) {
        setRevenue(result.data);
        return;
      }

      setRevenue(null);
      setErrorMessage(!result.success ? result.error.message : "No se pudo cargar revenue de suscripciones");
    } catch (error) {
      if (requestId !== latestRequest.current) return;
      console.error("Error fetching subscription revenue:", error);
      setRevenue(null);
      setErrorMessage("No se pudo cargar revenue de suscripciones");
    } finally {
      if (requestId === latestRequest.current) setIsLoading(false);
    }
  };

  const fetchRevenue = () => {
    const params: { months?: number; startDate?: string; endDate?: string } = { months };
    if (startDate) params.startDate = startDate;
    if (endDate) params.endDate = endDate;
    return loadRevenue(params);
  };

  useEffect(() => {
    fetchRevenue();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [months]);

  const handleApplyDateRange = () => {
    fetchRevenue();
  };

  const handleClearFilters = () => {
    setStartDate("");
    setEndDate("");
    setMonths(6);
    // A changed period already triggers the effect; otherwise query the reset values directly.
    if (months === 6) void loadRevenue({ months: 6 });
  };

  if (isLoading) {
    return (
      <PageTransition className="flex flex-1 flex-col gap-4 p-4 lg:p-6">
        <div className="flex items-center justify-center py-20">
          <RefreshCw className="h-8 w-8 animate-spin text-muted-foreground" />
        </div>
      </PageTransition>
    );
  }

  if (errorMessage || !revenue) {
    return (
      <PageTransition className="flex flex-1 flex-col gap-4 p-4 lg:p-6">
        <Card className="rounded-xl border border-rose-200 bg-rose-50/60 shadow-sm dark:border-rose-900/40 dark:bg-rose-950/10">
          <CardContent className="flex flex-col gap-4 py-6 sm:flex-row sm:items-center sm:justify-between">
            <div className="space-y-1">
              <p className="font-semibold text-rose-700 dark:text-rose-300">
                No se pudo cargar revenue de suscripciones
              </p>
              <p className="text-sm text-rose-600/90 dark:text-rose-200/80">
                {errorMessage || "Ocurrió un error inesperado."}
              </p>
            </div>
            <Button onClick={fetchRevenue} variant="outline">
              Reintentar
            </Button>
          </CardContent>
        </Card>
      </PageTransition>
    );
  }

  const kpiCards = [
    {
      title: "MRR estimado",
      value: `USD ${revenue.mrr.toLocaleString()}`,
      description: "Precios de plan normalizados a 30 días",
      icon: DollarSign,
      color: "text-emerald-600 dark:text-emerald-400",
      bg: "from-emerald-600/15 to-green-600/15",
    },
    {
      title: "ARR estimado",
      value: `USD ${revenue.arr.toLocaleString()}`,
      description: "MRR estimado × 12; no son cobros",
      icon: TrendingUp,
      color: "text-purple",
      bg: "from-primary/15 to-purple/15",
    },
    {
      title: "Tasa estimada de inactivación",
      value: revenue.activeLicenses === 0 && revenue.churnRate === 0 ? "No disponible" : `${revenue.churnRate}%`,
      description: "Inactivas actualizadas en 30 días sobre activas e inactivas actualizadas; no cancelaciones confirmadas",
      icon: TrendingDown,
      color: revenue.churnRate > 5 ? "text-rose-600" : "text-emerald-600",
      bg: revenue.churnRate > 5 ? "from-rose-600/15" : "from-emerald-600/15",
    },
    {
      title: "LTV aproximado por licencia",
      value: revenue.activeLicenses > 0 ? `USD ${revenue.ltv.toLocaleString()}` : "No disponible",
      description: "Estimación por precio medio y tasa aproximada o duración; valor real del cliente no disponible",
      icon: Award,
      color: "text-sky-600 dark:text-sky-400",
      bg: "from-sky-600/15 to-blue-600/15",
    },
    {
      title: "Licencias marcadas activas",
      value: revenue.activeLicenses.toString(),
      description: `${revenue.inactiveLicenses} marcadas inactivas en la consulta`,
      icon: Users,
      color: "text-purple",
      bg: "from-primary/15 to-purple/15",
    },
    {
      title: "Precio medio mensual por licencia",
      value: revenue.activeLicenses > 0 ? `USD ${revenue.avgRevenuePerTenant.toLocaleString()}` : "No disponible",
      description: "Por registro de licencia marcada activa, no por empresa",
      icon: Repeat,
      color: "text-amber-600",
      bg: "from-amber-600/15 to-orange-600/15",
    },
  ];

  const formatPercent = (value: number) => `${value > 0 ? "+" : ""}${value.toFixed(1)}%`;

  return (
    <PageTransition className="flex flex-1 flex-col gap-4 p-4 lg:p-6">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-gradient-to-br from-emerald-600 to-green-600 shadow-lg">
            <DollarSign className="h-6 w-6 text-white" />
          </div>
          <div>
            <h1 className="text-2xl font-bold">Revenue de Suscripciones</h1>
            <p className="text-muted-foreground text-sm">
              Estimaciones basadas en registros de licencias y precios de planes
            </p>
          </div>
        </div>
        <Button
          onClick={fetchRevenue}
          variant="outline"
          disabled={isLoading}
          className="border-slate-200/70 bg-white/70 backdrop-blur-sm dark:border-slate-700/60 dark:bg-slate-900/60"
        >
          <RefreshCw className={`mr-2 h-4 w-4 ${isLoading ? "animate-spin" : ""}`} />
          Actualizar
        </Button>
      </div>

      {/* Filtros */}
      <Card className="rounded-xl border bg-card/80 backdrop-blur-sm shadow-sm">
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <Filter className="h-4 w-4 text-purple" />
            Filtros
          </CardTitle>
          <CardDescription>Selecciona el rango de fechas a analizar</CardDescription>
        </CardHeader>
        <CardContent>
          <div className="flex flex-col gap-4 md:flex-row md:items-end">
            <div className="flex-1">
              <label htmlFor="periodo-rapido" className="text-sm font-medium">Período rápido</label>
              <select
                id="periodo-rapido"
                value={months}
                onChange={(e) => setMonths(Number(e.target.value))}
                className="w-full mt-1 rounded-md border border-input bg-background px-3 py-2 text-sm"
              >
                <option value={3}>Últimos 3 meses</option>
                <option value={6}>Últimos 6 meses</option>
                <option value={12}>Últimos 12 meses</option>
                <option value={24}>Últimos 24 meses</option>
              </select>
            </div>
            <div className="flex-1">
              <label htmlFor="fecha-inicio" className="text-sm font-medium">Fecha inicio</label>
              <input
                id="fecha-inicio"
                type="date"
                value={startDate}
                onChange={(e) => setStartDate(e.target.value)}
                className="w-full mt-1 rounded-md border border-input bg-background px-3 py-2 text-sm"
              />
            </div>
            <div className="flex-1">
              <label htmlFor="fecha-fin" className="text-sm font-medium">Fecha fin</label>
              <input
                id="fecha-fin"
                type="date"
                value={endDate}
                onChange={(e) => setEndDate(e.target.value)}
                className="w-full mt-1 rounded-md border border-input bg-background px-3 py-2 text-sm"
              />
            </div>
            <div className="flex gap-2">
              <Button onClick={handleApplyDateRange} disabled={isLoading}>
                Aplicar
              </Button>
              <Button onClick={handleClearFilters} variant="outline">
                Limpiar
              </Button>
            </div>
          </div>
          <p className="text-xs text-muted-foreground mt-3">
            Rango devuelto por la consulta: {new Date(revenue.dateRange.start).toLocaleDateString('es-CU')}
            {' '}a {new Date(revenue.dateRange.end).toLocaleDateString('es-CU')} 
            {' '}({revenue.dateRange.months} {revenue.dateRange.months === 1 ? 'mes calculado' : 'meses calculados'})
          </p>
          <p className="text-xs text-muted-foreground">
            La selección y reconstrucción mensual no acreditan un período conciliado.
          </p>
        </CardContent>
      </Card>

      {/* Info banner */}
      <Card className="rounded-xl border bg-blue-50/50 dark:bg-blue-950/10 border-blue-200/50">
        <CardContent className="pt-6">
          <div className="flex items-start gap-3">
            <AlertCircle className="h-5 w-5 text-blue-600 flex-shrink-0 mt-0.5" />
            <div className="text-sm">
              <p className="font-medium text-blue-900 dark:text-blue-100">
                Estimación basada en licencias marcadas activas
              </p>
              <p className="text-blue-700 dark:text-blue-300 mt-1">
                El MRR suma los precios disponibles de planes de licencias marcadas activas,
                normalizados a 30 días. No acredita cobros ni pagos reales.
              </p>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* KPI Cards */}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6">
        {kpiCards.map((card) => {
          const Icon = card.icon;
          return (
            <Card key={card.title} className="rounded-xl border bg-card/80 backdrop-blur-sm shadow-sm">
              <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2 mt-4">
                <CardTitle className="text-sm font-medium">{card.title}</CardTitle>
                <div className={`rounded-md bg-gradient-to-br ${card.bg} p-2`}>
                  <Icon className={`h-4 w-4 ${card.color}`} />
                </div>
              </CardHeader>
              <CardContent className="mb-4">
                <div className={`text-2xl font-bold ${card.color}`}>{card.value}</div>
                <p className="mt-1 text-xs text-muted-foreground">{card.description}</p>
              </CardContent>
            </Card>
          );
        })}
      </div>

      {/* Comparación Mes a Mes */}
      {revenue.comparison && (
        <Card className="rounded-xl border bg-card/80 backdrop-blur-sm shadow-sm">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <BarChart3 className="h-4 w-4 text-purple" />
              Comparación Mes a Mes
            </CardTitle>
            <CardDescription>
              Cambios respecto al mes anterior
            </CardDescription>
          </CardHeader>
          <CardContent>
            <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
              <div className="rounded-lg border p-4">
                <div className="flex items-center justify-between">
                  <p className="text-sm text-muted-foreground">MRR</p>
                  {revenue.comparison.mrrChange > 0 ? (
                    <ArrowUp className="h-4 w-4 text-emerald-600" />
                  ) : revenue.comparison.mrrChange < 0 ? (
                    <ArrowDown className="h-4 w-4 text-rose-600" />
                  ) : null}
                </div>
                <p className={`text-2xl font-bold mt-2 ${
                  revenue.comparison.mrrChange > 0 ? 'text-emerald-600' : 
                  revenue.comparison.mrrChange < 0 ? 'text-rose-600' : 
                  'text-muted-foreground'
                }`}>
                  {revenue.comparison.mrrChange > 0 ? '+' : ''}${Math.abs(revenue.comparison.mrrChange).toLocaleString()}
                </p>
                <p className={`text-xs mt-1 ${
                  revenue.comparison.mrrChangePercent > 0 ? 'text-emerald-600' : 
                  revenue.comparison.mrrChangePercent < 0 ? 'text-rose-600' : 
                  'text-muted-foreground'
                }`}>
                  {formatPercent(revenue.comparison.mrrChangePercent)} vs mes anterior
                </p>
              </div>

              <div className="rounded-lg border p-4">
                <div className="flex items-center justify-between">
                  <p className="text-sm text-muted-foreground">Ingresos</p>
                  {revenue.comparison.revenueChange > 0 ? (
                    <ArrowUp className="h-4 w-4 text-emerald-600" />
                  ) : revenue.comparison.revenueChange < 0 ? (
                    <ArrowDown className="h-4 w-4 text-rose-600" />
                  ) : null}
                </div>
                <p className={`text-2xl font-bold mt-2 ${
                  revenue.comparison.revenueChange > 0 ? 'text-emerald-600' : 
                  revenue.comparison.revenueChange < 0 ? 'text-rose-600' : 
                  'text-muted-foreground'
                }`}>
                  {revenue.comparison.revenueChange > 0 ? '+' : ''}${Math.abs(revenue.comparison.revenueChange).toLocaleString()}
                </p>
                <p className={`text-xs mt-1 ${
                  revenue.comparison.revenueChangePercent > 0 ? 'text-emerald-600' : 
                  revenue.comparison.revenueChangePercent < 0 ? 'text-rose-600' : 
                  'text-muted-foreground'
                }`}>
                  {formatPercent(revenue.comparison.revenueChangePercent)} vs mes anterior
                </p>
              </div>

              <div className="rounded-lg border p-4">
                <div className="flex items-center justify-between">
                  <p className="text-sm text-muted-foreground">Licencias Activas</p>
                  {revenue.comparison.licensesChange > 0 ? (
                    <ArrowUp className="h-4 w-4 text-emerald-600" />
                  ) : revenue.comparison.licensesChange < 0 ? (
                    <ArrowDown className="h-4 w-4 text-rose-600" />
                  ) : null}
                </div>
                <p className={`text-2xl font-bold mt-2 ${
                  revenue.comparison.licensesChange > 0 ? 'text-emerald-600' : 
                  revenue.comparison.licensesChange < 0 ? 'text-rose-600' : 
                  'text-muted-foreground'
                }`}>
                  {revenue.comparison.licensesChange > 0 ? '+' : ''}{revenue.comparison.licensesChange}
                </p>
                <p className="text-xs text-muted-foreground mt-1">
                  {revenue.comparison.licensesChange === 0 ? 'Sin cambios' : 
                   `${Math.abs(revenue.comparison.licensesChange)} ${Math.abs(revenue.comparison.licensesChange) === 1 ? 'licencia' : 'licencias'} ${revenue.comparison.licensesChange > 0 ? 'más' : 'menos'}`}
                </p>
              </div>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Gráficos de Tendencia */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {/* MRR Trend */}
        <Card className="rounded-xl border bg-card/80 backdrop-blur-sm shadow-sm">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <TrendingUp className="h-4 w-4 text-emerald-600" />
              Tendencia de MRR
            </CardTitle>
            <CardDescription>Evolución del MRR en el período</CardDescription>
          </CardHeader>
          <CardContent>
            {revenue.licenseHistory.length === 0 ? (
              <p className="text-sm text-muted-foreground py-8 text-center">
                No hay datos suficientes
              </p>
            ) : (
              <div className="space-y-2">
                <div className="flex items-center justify-between text-xs text-muted-foreground">
                  <span>MRR actual: ${revenue.mrr.toLocaleString()}</span>
                  <span>Pico: ${Math.max(...revenue.licenseHistory.map(h => h.mrr)).toLocaleString()}</span>
                </div>
                <div className="h-40 flex items-end gap-1">
                  {revenue.licenseHistory.map((mes, idx) => {
                    const maxMrr = Math.max(...revenue.licenseHistory.map(h => h.mrr), 1);
                    const height = (mes.mrr / maxMrr) * 100;
                    return (
                      <div key={idx} className="flex-1 flex flex-col items-center gap-1 group">
                        <div className="w-full bg-emerald-500/20 dark:bg-emerald-500/30 rounded-t-sm relative overflow-hidden" style={{ height: `${height}%`, minHeight: '2px' }}>
                          <div className="absolute inset-0 bg-gradient-to-t from-emerald-500 to-emerald-400 opacity-80 group-hover:opacity-100 transition-opacity" />
                          <div className="absolute -top-6 left-1/2 -translate-x-1/2 opacity-0 group-hover:opacity-100 transition-opacity bg-emerald-600 text-white text-xs px-2 py-0.5 rounded whitespace-nowrap">
                            ${mes.mrr.toLocaleString()}
                          </div>
                        </div>
                        <span className="text-[10px] text-muted-foreground">{mes.mes.slice(5)}</span>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </CardContent>
        </Card>

        {/* Licencias Activas Trend */}
        <Card className="rounded-xl border bg-card/80 backdrop-blur-sm shadow-sm">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <Users className="h-4 w-4 text-purple" />
              Tendencia de Licencias Activas
            </CardTitle>
            <CardDescription>Evolución de licencias activas</CardDescription>
          </CardHeader>
          <CardContent>
            {revenue.licenseHistory.length === 0 ? (
              <p className="text-sm text-muted-foreground py-8 text-center">
                No hay datos suficientes
              </p>
            ) : (
              <div className="space-y-2">
                <div className="flex items-center justify-between text-xs text-muted-foreground">
                  <span>Actuales: {revenue.activeLicenses}</span>
                  <span>Pico: {Math.max(...revenue.licenseHistory.map(h => h.licenciasActivas))}</span>
                </div>
                <div className="h-40 flex items-end gap-1">
                  {revenue.licenseHistory.map((mes, idx) => {
                    const maxLicenses = Math.max(...revenue.licenseHistory.map(h => h.licenciasActivas), 1);
                    const height = (mes.licenciasActivas / maxLicenses) * 100;
                    return (
                      <div key={idx} className="flex-1 flex flex-col items-center gap-1 group">
                        <div className="w-full bg-purple/20 dark:bg-purple/30 rounded-t-sm relative overflow-hidden" style={{ height: `${height}%`, minHeight: '2px' }}>
                          <div className="absolute inset-0 bg-gradient-to-t from-primary to-purple opacity-80 group-hover:opacity-100 transition-opacity" />
                          <div className="absolute -top-6 left-1/2 -translate-x-1/2 opacity-0 group-hover:opacity-100 transition-opacity bg-purple text-white text-xs px-2 py-0.5 rounded whitespace-nowrap">
                            {mes.licenciasActivas}
                          </div>
                        </div>
                        <span className="text-[10px] text-muted-foreground">{mes.mes.slice(5)}</span>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Two column layout */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {/* Revenue by Plan */}
        <Card className="rounded-xl border bg-card/80 backdrop-blur-sm shadow-sm">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <Activity className="h-4 w-4 text-purple" />
              Distribución de Ingresos por Plan
            </CardTitle>
            <CardDescription>Cuánto genera cada plan mensualmente</CardDescription>
          </CardHeader>
          <CardContent>
            {revenue.revenueByPlan.length === 0 ? (
              <p className="text-sm text-muted-foreground py-8 text-center">
                No hay licencias activas
              </p>
            ) : (
              <div className="space-y-3">
                {revenue.revenueByPlan.map((plan) => {
                  const percentage = revenue.mrr > 0 
                    ? Math.round((plan.mrr / revenue.mrr) * 100) 
                    : 0;
                  return (
                    <div key={plan.planId} className="space-y-2">
                      <div className="flex items-center justify-between">
                        <div className="flex items-center gap-2">
                          <span className="font-medium text-sm">{plan.nombre}</span>
                          <Badge variant="secondary" className="text-xs">
                            {plan.tenants} {plan.tenants === 1 ? "tenant" : "tenants"}
                          </Badge>
                        </div>
                        <div className="text-right">
                          <p className="font-bold text-sm">${plan.mrr.toLocaleString()}/mes</p>
                          <p className="text-xs text-muted-foreground">{percentage}% del MRR</p>
                        </div>
                      </div>
                      <div className="h-2 overflow-hidden rounded-full bg-muted">
                        <div
                          className="h-full rounded-full bg-gradient-to-r from-primary to-purple"
                          style={{ width: `${percentage}%` }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </CardContent>
        </Card>

        {/* Projected Revenue */}
        <Card className="rounded-xl border bg-card/80 backdrop-blur-sm shadow-sm">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <Calendar className="h-4 w-4 text-amber-600" />
              Estimación de licencias del mes actual
            </CardTitle>
            <CardDescription>Vencimientos hasta fin del mes actual según la consulta</CardDescription>
          </CardHeader>
          <CardContent>
            <div className="space-y-4">
              <div className="rounded-lg border bg-amber-50/50 dark:bg-amber-950/10 p-4">
                <div className="flex items-center justify-between">
                  <div>
                    <p className="text-xs text-muted-foreground">Suma de precios de plan de licencias por vencer</p>
                    <p className="text-2xl font-bold text-amber-600 dark:text-amber-400">
                      USD {revenue.projectedRevenue.fromExpiring.toLocaleString()}
                    </p>
                  </div>
                  <div className="text-right">
                    <p className="text-xs text-muted-foreground">Licencias por vencer</p>
                    <p className="text-2xl font-bold text-amber-600 dark:text-amber-400">
                      {revenue.projectedRevenue.expiringCount}
                    </p>
                  </div>
                </div>
              </div>

              <div className="rounded-lg border bg-emerald-50/50 dark:bg-emerald-950/10 p-4">
                <div className="flex items-center justify-between">
                  <div>
                    <p className="text-xs text-muted-foreground">Nuevas licencias registradas este mes</p>
                    <p className="text-2xl font-bold text-emerald-600 dark:text-emerald-400">
                      {revenue.projectedRevenue.fromNew}
                    </p>
                  </div>
                  <TrendingUp className="h-8 w-8 text-emerald-600" />
                </div>
              </div>

              <div className="rounded-lg border bg-purple/10 dark:bg-purple/10 p-4">
                <p className="text-xs text-muted-foreground">Total de cobros proyectado</p>
                <p className="text-3xl font-bold text-purple">
                  No disponible
                </p>
                <p className="text-xs text-muted-foreground mt-1">
                  La fuente no acredita cobros ni una valoración de nuevas licencias.
                </p>
              </div>
            </div>
          </CardContent>
        </Card>
      </div>

      {/* License History */}
      <Card className="rounded-xl border bg-card/80 backdrop-blur-sm shadow-sm">
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <Calendar className="h-4 w-4 text-purple" />
            Histórico estimado de licencias
          </CardTitle>
          <CardDescription>
            Reconstrucción con fechas de registro y precio/estado actuales; no acredita renovaciones ni cobros.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div className="space-y-3">
            {revenue.licenseHistory.map((mes) => (
              <div
                key={mes.mes}
                className="flex items-center justify-between rounded-lg border p-3 hover:bg-muted/50 transition-colors"
              >
                <div className="flex items-center gap-3">
                  <div className="text-sm font-medium w-24">{mes.mes}</div>
                  <div className="flex gap-2">
                    <Badge className="bg-emerald-500">
                      {mes.nuevasLicencias} registros creados
                    </Badge>
                    <Badge variant="secondary">
                      {mes.renovaciones} registros anteriores actualizados
                    </Badge>
                    <Badge variant="outline">
                      {mes.licenciasActivas} marcadas activas al cierre (estado actual)
                    </Badge>
                  </div>
                </div>
                <div className="flex items-center gap-4 text-right">
                  <div>
                    <p className="font-bold text-emerald-600 dark:text-emerald-400">
                      USD {mes.ingresos.toLocaleString()}
                    </p>
                    <p className="text-xs text-muted-foreground">Suma teórica de precios actuales</p>
                  </div>
                  <div>
                    <p className="font-bold text-purple">
                      USD {mes.mrr.toLocaleString()}
                    </p>
                    <p className="text-xs text-muted-foreground">MRR estimado con datos actuales</p>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </CardContent>
      </Card>

      {/* Churn Analysis */}
      {revenue.churnRate > 0 && (
        <Card className="rounded-xl border bg-rose-50/50 dark:bg-rose-950/10 border-rose-200/50">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base text-rose-700 dark:text-rose-300">
              <AlertCircle className="h-4 w-4" />
              Análisis de Churn
            </CardTitle>
            <CardDescription className="text-rose-600 dark:text-rose-400">
              Tasa de cancelación: {revenue.churnRate}%
            </CardDescription>
          </CardHeader>
          <CardContent>
            <p className="text-sm text-rose-700 dark:text-rose-300">
              En los últimos 30 días, se han cancelado {Math.round((revenue.churnRate / 100) * (revenue.activeLicenses + Math.round((revenue.churnRate / 100) * revenue.activeLicenses)))} licencias.
              {revenue.churnRate > 5 && (
                <span className="block mt-2 font-medium">
                  ⚠️ Tasa de churn elevada. Considere estrategias de retención.
                </span>
              )}
            </p>
          </CardContent>
        </Card>
      )}
    </PageTransition>
  );
}
