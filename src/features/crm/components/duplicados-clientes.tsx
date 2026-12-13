'use client';

import { buscarDuplicadosAction } from '../actions';
import { ConsultaRemota } from './consulta-remota';

export function DuplicadosClientes() {
  return <ConsultaRemota titulo="Duplicados potenciales" consultar={() => buscarDuplicadosAction()}
    mostrar={pares => pares.length
      ? <ul className="space-y-2">{pares.map(({ clienteA, clienteB, similitud, criteriosMatch }) =>
        <li className="rounded border p-2" key={JSON.stringify([clienteA.clienteId, clienteB.clienteId])}>
          <p>{clienteA.nombre} ({clienteA.clienteId}) / {clienteB.nombre} ({clienteB.clienteId})</p>
          <p className="text-sm text-muted-foreground">Similitud: {similitud}% · Criterios: {
            Object.entries(criteriosMatch).filter(([, coincide]) => coincide).map(([criterio]) => criterio).join(', ')
          }</p>
        </li>)}</ul>
      : <p>No se detectaron duplicados potenciales.</p>} />;
}
