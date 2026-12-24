'use client';

import { useEffect, useState } from 'react';

type Quote = { amount: number; date: string };
type LoadQuote = (id: string) => Promise<{ success: boolean; data?: Quote }>;

export function useCashPaymentQuote(open: boolean, id: string | undefined, load: LoadQuote) {
  const [result, setResult] = useState<{ id: string; quote: Quote | null } | null>(null);
  useEffect(() => {
    let active = true;
    setResult(null);
    if (open && id) {
      load(id).then(response => {
        if (active) setResult({ id, quote: response.success && response.data && Number.isFinite(response.data.amount) && response.data.amount > 0 ? response.data : null });
      }).catch(() => { if (active) setResult({ id, quote: null }); });
    }
    return () => { active = false; };
  }, [open, id, load]);
  const current = open && result?.id === id ? result : null;
  return { quote: current?.quote ?? null, failed: current !== null && current.quote === null };
}
