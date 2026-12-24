'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { m as motion, useReducedMotion } from 'framer-motion';
import { ArrowRightLeft, Plus, RefreshCw } from 'lucide-react';
import { toast } from 'sonner';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { cn } from '@/lib/utils';
import {
  cambiarMonedaPrincipalAction,
  getMonedasAction,
  getTasasActualesAction,
} from '@/features/contabilidad/actions-exchange';
import { getAccountingPolicyStateAction } from '@/features/contabilidad/actions-accounting-policy';
import type {
  ExchangeCurrentRate,
  ExchangeCurrentRatesResult,
  ExchangeCurrencyRecord,
} from '@/features/contabilidad/services/exchange-types';

import { ConversionDialog } from './conversion-dialog';
import { HistorialTasasTable } from './historial-tasas-table';
import { MonedaForm } from './moneda-form';
import { TasaCambioForm } from './tasa-cambio-form';

const surfaceCardClass = cn(
  'relative overflow-hidden border-slate-200/60 bg-white/70 shadow-sm backdrop-blur-xl',
  'dark:border-slate-800/60 dark:bg-slate-900/10',
);

const interactiveCardClass = cn(
  surfaceCardClass,
  'transition-all duration-300 hover:-translate-y-1 hover:shadow-lg',
);

interface ExchangeManagerProps {
  /**
   * true solo si el plan de la empresa permite cambiar la moneda principal
   * (feature moneda-principal-cambio). El servidor valida igualmente.
   */
  puedeCambiarMonedaPrincipal?: boolean;
  puedeGestionarCatalogoGlobal?: boolean;
}

/**
 * @description Gestor de monedas, tasas de cambio y conversiones del sistema.
 * La moneda principal mostrada proviene de la política contable del tenant
 * (fuente de verdad), no de la marca esPrincipal del catálogo.
 * @param {ExchangeManagerProps} props - Capacidades del plan actual.
 * @returns {JSX.Element} Vista operativa del módulo exchange.
 */
export function ExchangeManager({
  puedeCambiarMonedaPrincipal = false,
  puedeGestionarCatalogoGlobal = false,
}: ExchangeManagerProps) {
  const shouldReduceMotion = useReducedMotion();
  const [showMonedaForm, setShowMonedaForm] = useState(false);
  const [showTasaForm, setShowTasaForm] = useState(false);
  const [showConversionDialog, setShowConversionDialog] = useState(false);
  const [editingMoneda, setEditingMoneda] = useState<ExchangeCurrencyRecord | null>(null);

  const [monedasData, setMonedasData] = useState<ExchangeCurrencyRecord[]>([]);
  const [tasasActualesData, setTasasActualesData] = useState<ExchangeCurrentRatesResult | null>(null);
  const [monedaPrincipalPolicy, setMonedaPrincipalPolicy] = useState<string | null>(null);
  const [destinoMoneda, setDestinoMoneda] = useState('');
  const [cambiandoMoneda, setCambiandoMoneda] = useState(false);
  const [loadingMonedas, setLoadingMonedas] = useState(true);
  const [loadingTasas, setLoadingTasas] = useState(true);
  const [refreshKey, setRefreshKey] = useState(0);

  const fetchData = useCallback(async () => {
    setLoadingMonedas(true); setLoadingTasas(true);
    const [m, t, p] = await Promise.all([
      getMonedasAction(),
      getTasasActualesAction(),
      getAccountingPolicyStateAction(),
    ]);
    if (m.success) setMonedasData(m.data ?? []);
    if (t.success) setTasasActualesData(t.data);
    if (p.success && p.data) {
      setMonedaPrincipalPolicy(p.data.policy?.functionalCurrencyCode ?? null);
    }
    setLoadingMonedas(false); setLoadingTasas(false);
  }, []);

  useEffect(() => { fetchData(); }, [fetchData, refreshKey]);

  const monedas = useMemo(() => monedasData ?? [], [monedasData]);

  const tasasActualesList = useMemo<ExchangeCurrentRate[]>(() => {
    if (!tasasActualesData) {
      return [];
    }

    return tasasActualesData.tasas ?? [];
  }, [tasasActualesData]);

  const monedaPrincipal = monedas.find((moneda) => moneda.codigo === monedaPrincipalPolicy);
  const monedasDestino = monedas.filter(
    (moneda) => moneda.isActive && moneda.codigo !== monedaPrincipalPolicy,
  );
  const loadingGeneral = loadingMonedas || loadingTasas;

  const containerVariants = {
    hidden: { opacity: 0 },
    show: {
      opacity: 1,
      transition: {
        staggerChildren: shouldReduceMotion ? 0 : 0.07,
      },
    },
  };

  const itemVariants = {
    hidden: { opacity: 0, y: shouldReduceMotion ? 0 : 14 },
    show: {
      opacity: 1,
      y: 0,
      transition: {
        duration: shouldReduceMotion ? 0 : 0.3,
        ease: 'easeOut' as const,
      },
    },
  };

  /**
   * @description Refresca monedas y tasas en paralelo.
   * @returns {Promise<void>} Promesa de actualización.
   */
  const handleRefresh = async (): Promise<void> => {
    try {
      setRefreshKey(k => k + 1);
      toast.success('Datos actualizados correctamente');
    } catch (error) {
      console.error('Error al actualizar exchange:', error);
      toast.error('Error al actualizar los datos');
    }
  };

  /**
   * @description Abre el formulario de edición para la moneda seleccionada.
   * @param {any} moneda - Moneda a editar.
   * @returns {void} Sin retorno.
   */
  const handleEditMoneda = (moneda: any): void => {
    setEditingMoneda(moneda);
    setShowMonedaForm(true);
  };

  /**
   * @description Cierra el formulario de moneda y limpia edición.
   * @returns {void} Sin retorno.
   */
  const handleCloseMonedaForm = (): void => {
    setShowMonedaForm(false);
    setEditingMoneda(null);
  };

  /**
   * @description Cambia la moneda principal de la empresa mediante la política
   * contable. Solo disponible para planes con el feature; el servidor bloquea
   * el cambio si la empresa ya tiene movimientos contables.
   * @returns {Promise<void>} Actualiza el estado y notifica el resultado.
   */
  const handleChangeMonedaPrincipal = async (): Promise<void> => {
    if (!destinoMoneda) return;
    setCambiandoMoneda(true);
    try {
      const result = await cambiarMonedaPrincipalAction({ codigo: destinoMoneda });
      if (result.success) {
        toast.success('Moneda principal actualizada correctamente');
        setDestinoMoneda('');
        setRefreshKey((key) => key + 1);
      } else {
        toast.error(result.error?.message ?? 'No se pudo cambiar la moneda principal');
      }
    } catch (error) {
      console.error('Error al cambiar la moneda principal:', error);
      toast.error('No se pudo cambiar la moneda principal');
    } finally {
      setCambiandoMoneda(false);
    }
  };

  return (
    <motion.div
      className="space-y-6 p-6"
      variants={containerVariants}
      initial="hidden"
      animate="show"
    >
      <motion.div
        variants={itemVariants}
        className={cn(surfaceCardClass, 'flex flex-col gap-4 p-5 md:flex-row md:items-center md:justify-between')}
      >
        <div className="space-y-1">
          <h2 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
            Gestión de Exchange
          </h2>
          <p className="text-sm text-muted-foreground">
            Administra monedas, tasas vigentes e historial de conversiones.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={handleRefresh}
            disabled={loadingGeneral}
            className="border-slate-200/60 bg-white/80 shadow-sm hover:bg-slate-100/70 dark:border-slate-800/60 dark:bg-slate-950/70 dark:hover:bg-slate-900"
          >
            <RefreshCw className={cn('mr-2 h-4 w-4', loadingGeneral && 'animate-spin')} />
            Actualizar
          </Button>
          <Button
            size="sm"
            onClick={() => setShowConversionDialog(true)}
            className="bg-blue-600 text-white shadow-md transition-all hover:bg-blue-700 hover:shadow-lg"
          >
            <ArrowRightLeft className="mr-2 h-4 w-4" />
            Convertir monedas
          </Button>
        </div>
      </motion.div>

      <motion.div variants={itemVariants}>
        <Card className={surfaceCardClass}>
          <CardHeader>
            <CardTitle className="text-lg">Moneda principal activa</CardTitle>
            <CardDescription>
              Base para conversiones y reportes. Definida en la política contable de la empresa.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-4">
              {monedaPrincipalPolicy ? (
                <>
                  <div className="flex items-center gap-4">
                    <div className="rounded-xl bg-blue-100 p-3 text-blue-600 dark:bg-blue-900/10 dark:text-blue-300" />
                    <div>
                      <div className="text-lg font-semibold text-slate-900 dark:text-slate-100">
                        {monedaPrincipal?.nombre ?? monedaPrincipalPolicy}
                      </div>
                      <p className="text-sm text-muted-foreground">Código: {monedaPrincipalPolicy}</p>
                    </div>
                  </div>
                  <Badge
                    variant="outline"
                    className="border-blue-200 bg-blue-50 text-blue-700 dark:border-blue-900/60 dark:bg-blue-900/10 dark:text-blue-300"
                  >
                    Símbolo {monedaPrincipal?.simbolo ?? '—'}
                  </Badge>
                </>
              ) : (
                <p className="text-sm font-medium text-slate-600 dark:text-slate-300">
                  Sin moneda configurada
                </p>
              )}
            </div>

            {puedeCambiarMonedaPrincipal && monedaPrincipalPolicy && (
              <div className="flex flex-wrap items-end gap-3 border-t border-slate-200/70 pt-4 dark:border-slate-800/70">
                <div className="space-y-1">
                  <label
                    htmlFor="nueva-moneda-principal"
                    className="text-sm font-medium text-slate-900 dark:text-slate-100"
                  >
                    Nueva moneda principal
                  </label>
                  <select
                    id="nueva-moneda-principal"
                    value={destinoMoneda}
                    onChange={(event) => setDestinoMoneda(event.target.value)}
                    className="min-h-11 w-full rounded-lg border border-input bg-background px-3 text-base focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <option value="">Selecciona una moneda activa</option>
                    {monedasDestino.map((moneda) => (
                      <option key={moneda.codigo} value={moneda.codigo}>
                        {moneda.codigo} — {moneda.nombre}
                      </option>
                    ))}
                  </select>
                </div>
                <Button
                  type="button"
                  size="sm"
                  onClick={() => void handleChangeMonedaPrincipal()}
                  disabled={!destinoMoneda || cambiandoMoneda}
                  className="min-h-11 bg-blue-600 text-white shadow-md transition-all hover:bg-blue-700 hover:shadow-lg"
                >
                  {cambiandoMoneda ? 'Cambiando...' : 'Cambiar moneda principal'}
                </Button>
              </div>
            )}
          </CardContent>
        </Card>
      </motion.div>

      <motion.div variants={itemVariants}>
        <Tabs defaultValue="monedas" className="space-y-4">
          <TabsList className="grid w-full grid-cols-3 rounded-xl bg-slate-100/80 p-1 dark:bg-slate-900/10">
            <TabsTrigger value="monedas">Monedas</TabsTrigger>
            <TabsTrigger value="tasas">Tasas de cambio</TabsTrigger>
            <TabsTrigger value="historial">Historial</TabsTrigger>
          </TabsList>

          <TabsContent value="monedas" className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h3 className="text-lg font-semibold text-slate-900 dark:text-slate-100">
                Monedas disponibles
              </h3>
              {puedeGestionarCatalogoGlobal && (<Button onClick={() => setShowMonedaForm(true)}>
                <Plus className="mr-2 h-4 w-4" />
                Nueva moneda
              </Button>)}
            </div>

            <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
              {monedas.map((moneda, index) => (
                <motion.div
                  key={moneda.codigo}
                  initial={{ opacity: 0, y: shouldReduceMotion ? 0 : 10 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ delay: shouldReduceMotion ? 0 : index * 0.04 }}
                >
                  <Card className={interactiveCardClass}>
                    <CardHeader className="pb-3">
                      <div className="flex items-center justify-between">
                        <CardTitle className="text-base">{moneda.codigo}</CardTitle>
                        <div className="text-lg font-bold text-slate-900 dark:text-slate-100">
                          {moneda.simbolo}
                        </div>
                      </div>
                      <CardDescription>{moneda.nombre}</CardDescription>
                    </CardHeader>
                    <CardContent>
                      <div className="flex items-center justify-between">
                        <div className="flex flex-wrap items-center gap-2">
                          {moneda.codigo === monedaPrincipalPolicy && (
                            <Badge
                              variant="outline"
                              className="border-blue-200 bg-blue-50 text-blue-700 dark:border-blue-900/60 dark:bg-blue-900/20 dark:text-blue-300"
                            >
                              Principal
                            </Badge>
                          )}
                          {moneda.esPrincipal && moneda.codigo !== monedaPrincipalPolicy && (
                            <Badge
                              variant="outline"
                              className="border-slate-200 bg-slate-50 text-slate-600 dark:border-slate-700 dark:bg-slate-900/40 dark:text-slate-300"
                            >
                              Base de tasas
                            </Badge>
                          )}
                          {!moneda.isActive && (
                            <Badge
                              variant="outline"
                              className="border-red-200 bg-red-50 text-red-700 dark:border-red-900/60 dark:bg-red-900/20 dark:text-red-300"
                            >
                              Inactiva
                            </Badge>
                          )}
                        </div>
                        {puedeGestionarCatalogoGlobal && (<Button variant="ghost" size="sm" onClick={() => handleEditMoneda(moneda)}>
                          Editar
                        </Button>)}
                      </div>
                    </CardContent>
                  </Card>
                </motion.div>
              ))}
            </div>

            {monedas.length === 0 && !loadingMonedas && (
              <Card className={cn(surfaceCardClass, 'border-dashed')}>
                <CardContent className="flex flex-col items-center justify-center gap-4 py-10">
                  <p className="text-sm text-muted-foreground">No hay monedas configuradas.</p>
                  {puedeGestionarCatalogoGlobal && (<Button onClick={() => setShowMonedaForm(true)}>
                    <Plus className="mr-2 h-4 w-4" />
                    Crear primera moneda
                  </Button>)}
                </CardContent>
              </Card>
            )}
          </TabsContent>

          <TabsContent value="tasas" className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h3 className="text-lg font-semibold text-slate-900 dark:text-slate-100">
                Tasas de cambio actuales
              </h3>
              {puedeGestionarCatalogoGlobal && (<Button onClick={() => setShowTasaForm(true)}>
                <Plus className="mr-2 h-4 w-4" />
                Actualizar tasa
              </Button>)}
            </div>

            <div className="grid gap-4">
              {tasasActualesList.map((tasa: any, index) => {
                const id = tasa?.tasaId ?? `${tasa?.monedaOrigenId ?? tasa?.monedaOrigen}-${tasa?.monedaDestino ?? 'na'}`;
                const monedaOrigen = tasa?.monedaOrigenId ?? tasa?.monedaOrigen ?? 'N/A';
                const monedaDestino = tasa?.monedaDestino ?? tasa?.monedaDestinoId ?? 'N/A';
                const valor = Number(tasa?.tasa ?? tasa?.valor ?? 0);
                const creadoPor = tasa?.creadoPor ?? tasa?.creador ?? 'Sistema';
                const fecha = tasa?.fechaVigencia ?? tasa?.createdAt ?? null;

                return (
                  <motion.div
                    key={id}
                    initial={{ opacity: 0, y: shouldReduceMotion ? 0 : 10 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ delay: shouldReduceMotion ? 0 : index * 0.03 }}
                  >
                    <Card className={interactiveCardClass}>
                      <CardContent className="pt-6">
                        <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
                          <div className="space-y-1">
                            <div className="flex items-center gap-2 text-sm text-muted-foreground">
                              <ArrowRightLeft className="h-4 w-4" />
                              Par de conversión
                            </div>
                            <div className="text-lg font-semibold text-slate-900 dark:text-slate-100">
                              {monedaOrigen} → {monedaDestino}
                            </div>
                            <div className="text-sm text-muted-foreground">
                              Actualizado por: {creadoPor}
                            </div>
                          </div>
                          <div className="text-right">
                            <div className="text-2xl font-bold text-blue-600 dark:text-blue-300">
                              {valor.toFixed(4)}
                            </div>
                            <div className="text-xs text-muted-foreground">
                              {fecha ? new Date(fecha).toLocaleString() : 'Sin fecha'}
                            </div>
                          </div>
                        </div>
                      </CardContent>
                    </Card>
                  </motion.div>
                );
              })}
            </div>

            {tasasActualesList.length === 0 && !loadingTasas && (
              <Card className={cn(surfaceCardClass, 'border-dashed')}>
                <CardContent className="flex flex-col items-center justify-center gap-4 py-10">
                  <p className="text-sm text-muted-foreground">
                    No hay tasas de cambio configuradas.
                  </p>
                  {puedeGestionarCatalogoGlobal && (<Button onClick={() => setShowTasaForm(true)}>
                    <Plus className="mr-2 h-4 w-4" />
                    Configurar primera tasa
                  </Button>)}
                </CardContent>
              </Card>
            )}
          </TabsContent>

          <TabsContent value="historial">
            <Card className={surfaceCardClass}>
              <CardContent className="pt-6">
                <HistorialTasasTable refreshKey={refreshKey} />
              </CardContent>
            </Card>
          </TabsContent>
        </Tabs>
      </motion.div>

      {puedeGestionarCatalogoGlobal && showMonedaForm && (
        <MonedaForm
          moneda={editingMoneda}
          onClose={handleCloseMonedaForm}
          onSuccess={() => {
            handleCloseMonedaForm();
            setRefreshKey(k => k + 1);
          }}
        />
      )}

      {puedeGestionarCatalogoGlobal && showTasaForm && (
        <TasaCambioForm
          onClose={() => setShowTasaForm(false)}
          refreshKey={refreshKey}
          onSuccess={() => {
            setShowTasaForm(false);
            setRefreshKey(k => k + 1);
          }}
        />
      )}

      {showConversionDialog && (
        <ConversionDialog
          onClose={() => setShowConversionDialog(false)}
          refreshKey={refreshKey}
          onSuccess={handleRefresh}
        />
      )}
    </motion.div>
  );
}
