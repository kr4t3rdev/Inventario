'use client';

import { ConsultaRemota } from '@/features/crm/components/consulta-remota';
import { getClientesChurnRiskAction, getTopClientesCLVAction } from '../actions';

function clvVisible(valor: number | null): string {
  return valor === null || !Number.isFinite(valor) ? 'Sin estimación' :
    valor.toLocaleString('es', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function riesgoVisible(valor: number | null): string {
  return valor === null || !Number.isFinite(valor) || valor < 0 || valor > 1
    ? 'Sin estimación' : `${Math.round(valor * 10000) / 100}%`;
}

export function ClientesRiesgoClv({ conChurn }: { conChurn: boolean }) {
  return <div className="space-y-4">
    <ConsultaRemota titulo="CLV histórico" consultar={() => getTopClientesCLVAction({ topN: 10 })}
      mostrar={clientes => clientes.length ? <div>
        <p className="text-sm text-muted-foreground">Hasta 10 clientes con CLV calculado, en unidades monetarias.</p>
        <ul>{clientes.map(c => <li key={c.clienteId}>{c.cliente.nombre} · {clvVisible(c.clv)}</li>)}</ul>
      </div> : <p>No hay datos CLV calculados.</p>} />
    {conChurn && <>
      <p className="text-sm text-muted-foreground">Serie histórica no disponible. Se consulta únicamente el riesgo estimado registrado.</p>
      <ConsultaRemota titulo="Riesgo estimado de abandono" consultar={() => getClientesChurnRiskAction({ riesgo: 'medio' })}
        mostrar={clientes => clientes.length ? <div>
          <p className="text-sm text-muted-foreground">Hasta 100 clientes con probabilidad estimada de abandono ≥ 25%.</p>
          <ul>{clientes.map(c => <li key={c.clienteId}>{c.cliente.nombre} · {riesgoVisible(c.probabilidadChurn)}</li>)}</ul>
        </div> : <p>No hay registros de riesgo estimado que cumplan el umbral.</p>} />
    </>}
  </div>;
}
