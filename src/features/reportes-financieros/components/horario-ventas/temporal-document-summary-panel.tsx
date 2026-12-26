'use client';

import { useState, type FormEvent } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { getReporteFinancieroAction } from '../../actions';
import { parseTemporalReportRequest } from '../../lib/temporal-report-request';
import type { buildTemporalDocumentSummary } from '../../lib/temporal-document-summary';
import { TemporalDocumentSummaryView } from './temporal-document-summary-view';

type Report = ReturnType<typeof buildTemporalDocumentSummary>;

export function TemporalDocumentSummaryPanel() {
  const [start, setStart] = useState('');
  const [endExclusive, setEndExclusive] = useState('');
  const [report, setReport] = useState<Report | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  function change(setDate: (value: string) => void, value: string) {
    setDate(value);
    setReport(null);
    setError(null);
  }

  async function consult(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (loading) return;
    setReport(null);
    setError(null);
    let request;
    try {
      request = parseTemporalReportRequest({ start, endExclusive });
    } catch (cause) {
      setError(cause instanceof RangeError ? cause.message : 'Rango civil inválido');
      return;
    }
    setLoading(true);
    try {
      const result = await getReporteFinancieroAction({ tipo: 'temporal-documental', ...request });
      if (!result.success || !('tipo' in result.data) || result.data.tipo !== 'temporal-documental') {
        setError('No se pudo consultar el resumen documental');
        return;
      }
      setReport(result.data);
    } catch {
      setError('No se pudo consultar el resumen documental');
    } finally {
      setLoading(false);
    }
  }

  return (
    <section aria-label="Consulta documental por fechas" className="space-y-4 rounded-2xl border p-4">
      <h2 className="font-semibold">Analítica temporal documental</h2>
      <p className="text-sm text-muted-foreground">Consulta hasta 365 días civiles en la zona contable de la empresa.</p>
      <form onSubmit={consult} className="flex flex-wrap items-end gap-3">
        <label className="space-y-1 text-sm">
          <span>Desde</span>
          <Input type="date" required value={start} disabled={loading}
            onChange={event => change(setStart, event.target.value)} />
        </label>
        <label className="space-y-1 text-sm">
          <span>Hasta (fin excluido)</span>
          <Input type="date" required value={endExclusive} disabled={loading}
            onChange={event => change(setEndExclusive, event.target.value)} />
        </label>
        <Button type="submit" disabled={loading}>
          {loading ? 'Consultando…' : 'Consultar resumen documental'}
        </Button>
      </form>
      {loading && <p role="status" className="text-sm text-muted-foreground">Consultando documentos...</p>}
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      {report && <TemporalDocumentSummaryView report={report} />}
    </section>
  );
}
