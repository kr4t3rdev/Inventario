'use client';

import { ConsultaRemota } from '@/features/crm/components/consulta-remota';
import { getCohortesAction, getSegmentoDistribucionAction } from '../actions';

// Cohortes persiste porcentajes 0–100 (no ratios). Null = mes aún no observable.
function porcentajeCohorte(valor: number | null): string {
  return valor === null || !Number.isFinite(valor) || valor < 0 || valor > 100
    ? 'Sin dato observable' : `${valor}%`;
}

export function AnaliticaFidelizacion() {
  return <div className="space-y-4">
    <p className="text-sm text-muted-foreground">Consulta de resultados calculados. La ejecución y programación de cálculos no están habilitadas en esta vista.</p>
    <ConsultaRemota titulo="Distribución RFM" consultar={() => getSegmentoDistribucionAction()}
      mostrar={segmentos => segmentos.length ? <ul>{segmentos.map(s =>
        <li key={s.segmento}>{s.segmento}: {s.count}</li>
      )}</ul> : <p>No hay segmentos calculados.</p>} />
    <ConsultaRemota titulo="Cohortes" consultar={() => getCohortesAction()}
      mostrar={cohortes => cohortes.length ? <ul className="space-y-2">{cohortes.map(c =>
        <li className="rounded-md border p-2" key={c.cohorteId}>
          <p className="font-medium">{c.periodo} · {c.canalAdquisicion ?? 'Todos los canales'} · {c.totalClientes} clientes</p>
          <ul className="grid gap-1 sm:grid-cols-3">
            <li>Mes 1: {porcentajeCohorte(c.retencionMes1)}</li>
            <li>Mes 2: {porcentajeCohorte(c.retencionMes2)}</li>
            <li>Mes 3: {porcentajeCohorte(c.retencionMes3)}</li>
          </ul>
        </li>
      )}</ul> : <p>No hay cohortes calculadas.</p>} />
  </div>;
}
