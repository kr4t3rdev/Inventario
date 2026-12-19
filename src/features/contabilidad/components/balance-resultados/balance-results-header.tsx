import {
  CalendarDays,
  CheckCircle2,
  CircleDot,
  Clock3,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react';
import type { JSX } from 'react';

import { Button } from '@/components/ui/button';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { cn } from '@/lib/utils';

import { formatAccountingDate, getFunctionalCurrency } from './formatters';
import type { FinancialData } from './types';

interface BalanceResultsHeaderProps {
  data: FinancialData | null;
  lastUpdatedAt?: string | null;
  activeView: 'balance' | 'resultados';
  year: string;
  yearOptions: number[];
  currentYear: number;
  isLoading: boolean;
  onYearChange: (value: string) => void;
  onRetry: () => void;
}

/**
 * @description Encabezado editorial del reporte con período, moneda y procedencia visibles.
 * @param {BalanceResultsHeaderProps} props - Estado y controles del reporte.
 * @returns {JSX.Element} Encabezado de la pantalla financiera.
 */
export function BalanceResultsHeader({
  data,
  lastUpdatedAt,
  activeView,
  year,
  yearOptions,
  currentYear,
  isLoading,
  onYearChange,
  onRetry,
}: BalanceResultsHeaderProps): JSX.Element {
  const currency = data ? getFunctionalCurrency(data.balance.monedaFuncional) : 'Sin configurar';
  const isSnapshot = data?.reporte.origen === 'SNAPSHOT';
  const calculationState = data ? (isSnapshot ? 'Snapshot aprobado' : 'Corte provisional') : 'Pendiente';
  const reportDate = data ? formatAccountingDate(data.reporte.fechaCorte, true) : 'Sin cálculo';

  return (
    <header
      className="relative isolate overflow-hidden rounded-2xl border border-slate-200 bg-white px-5 py-6 text-slate-950 shadow-sm dark:border-slate-700 dark:bg-slate-950 dark:text-white sm:px-7 lg:px-9 lg:py-8"
    >
      <div className="relative z-10 flex flex-col gap-7 lg:flex-row lg:items-end lg:justify-between">
        <div className="max-w-2xl">
          <div className="mb-4 flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.16em] text-cyan-800 dark:text-cyan-300">
            <CircleDot className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Control financiero</span>
            <span className="text-slate-500">/</span>
            <span className="text-slate-600 dark:text-slate-300">Cierre y desempeño</span>
          </div>
          <h1 className="max-w-xl text-3xl font-semibold tracking-[-0.04em] sm:text-4xl lg:text-[3.25rem] lg:leading-[1.05]">
            Balance general <span className="text-cyan-800 dark:text-cyan-300">y resultados</span>
          </h1>
          <p className="mt-4 max-w-xl text-sm leading-6 text-slate-700 dark:text-slate-300 sm:text-base">
            Una lectura verificable de tus recursos, obligaciones y desempeño del período contable.
          </p>
        </div>

        <div className="w-full rounded-xl border border-slate-200 bg-slate-50 p-4 dark:border-white/10 dark:bg-white/[0.06] sm:w-auto sm:min-w-64">
          <div className="mb-3 flex items-center justify-between gap-4 text-xs font-semibold uppercase tracking-[0.12em] text-slate-700 dark:text-slate-300">
            <span className="flex items-center gap-2">
              <CalendarDays className="h-3.5 w-3.5 text-cyan-800 dark:text-cyan-300" aria-hidden="true" />
              {activeView === 'balance' ? 'Período del balance' : 'Período de resultados'}
            </span>
            <span className="text-cyan-800 dark:text-cyan-300">{isLoading ? 'Actualizando' : 'Listo'}</span>
          </div>
          <Select value={year} onValueChange={onYearChange} disabled={isLoading}>
            <SelectTrigger
              aria-label="Seleccionar período contable"
              className="h-11 w-full border-slate-300 bg-white text-base text-slate-950 shadow-none dark:border-white/15 dark:bg-slate-950 dark:text-white sm:w-56"
            >
              <SelectValue placeholder="Selecciona un período" />
            </SelectTrigger>
            <SelectContent>
              {yearOptions.map((availableYear) => (
                <SelectItem key={availableYear} value={String(availableYear)}>
                  <span>{availableYear}</span>
                  {availableYear === currentYear && (
                    <span className="ml-2 text-xs text-muted-foreground">En curso</span>
                  )}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <div className="mt-3 flex items-center justify-between gap-3 text-xs text-slate-700 dark:text-slate-300">
            <span className="flex items-center gap-1.5">
              {isSnapshot ? (
                <ShieldCheck
                  className="h-3.5 w-3.5 text-emerald-700 dark:text-emerald-300"
                  aria-hidden="true"
                />
              ) : (
                <Clock3
                  className="h-3.5 w-3.5 text-amber-800 dark:text-amber-300"
                  aria-hidden="true"
                />
              )}
              {calculationState}
            </span>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={onRetry}
              disabled={isLoading}
              aria-label="Actualizar reporte financiero"
              className="h-11 min-w-11 px-2 text-slate-700 hover:bg-slate-200 hover:text-slate-950 dark:text-slate-300 dark:hover:bg-white/10 dark:hover:text-white"
            >
              <RefreshCw className={cn('h-3.5 w-3.5', isLoading && 'animate-spin')} aria-hidden="true" />
              <span className="sr-only">Actualizar</span>
            </Button>
          </div>
        </div>
      </div>

      <div className="mt-7 grid gap-3 border-t border-slate-200 pt-4 text-sm text-slate-700 dark:border-white/10 dark:text-slate-300 sm:grid-cols-2 lg:grid-cols-4 lg:gap-5">
        <div className="flex items-center gap-2">
          <CheckCircle2 className="h-4 w-4 text-cyan-800 dark:text-cyan-300" aria-hidden="true" />
          <span>
            Moneda funcional <strong className="ml-1 font-semibold text-slate-950 dark:text-slate-100">{currency}</strong>
          </span>
        </div>
        <div className="flex items-center gap-2">
          <Clock3 className="h-4 w-4 text-cyan-800 dark:text-cyan-300" aria-hidden="true" />
          <span>
            Corte <strong className="ml-1 font-semibold text-slate-950 dark:text-slate-100">{reportDate}</strong>
          </span>
        </div>
        <div className="flex items-center gap-2">
          <RefreshCw className="h-4 w-4 text-cyan-800 dark:text-cyan-300" aria-hidden="true" />
          <span>
            Consultado{' '}
            <strong className="ml-1 font-semibold text-slate-950 dark:text-slate-100">
              {lastUpdatedAt ? formatAccountingDate(lastUpdatedAt, true) : 'Sin consulta'}
            </strong>
          </span>
        </div>
        <div className="flex items-center gap-2 sm:justify-end">
          <ShieldCheck className="h-4 w-4 text-cyan-800 dark:text-cyan-300" aria-hidden="true" />
          <span>
            Evidencia{' '}
            <strong className="ml-1 font-semibold text-slate-950 dark:text-slate-100">
              {data
                ? data.reporte.integridad === 'VALID'
                  ? 'íntegra'
                  : 'en revisión'
                : 'Pendiente'}
            </strong>
          </span>
        </div>
      </div>
    </header>
  );
}
