"use client";

import { useEffect, useState } from 'react';
import { getValorInventarioFifoAction } from '@/features/reportes-financieros/actions';
import type { ValuacionInventario } from '@/features/reportes-financieros/lib/valoracion-fifo';

/** One report read; unavailable valuation is not a signal to substitute a price. */
export function useInventoryValuation() {
  const [valuacion, setValuacion] = useState<ValuacionInventario | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let vigente = true;
    getValorInventarioFifoAction().then((result) => {
      if (!vigente) return;
      if (result.success && result.data) setValuacion(result.data);
      else setError(!result.success ? result.error?.message ?? 'Valorización no disponible' : 'Valorización no disponible');
    }).catch(() => { if (vigente) setError('Valorización no disponible'); });
    return () => { vigente = false; };
  }, []);
  return { valuacion, valoracionError: error, loadingValuation: !valuacion && !error };
}
