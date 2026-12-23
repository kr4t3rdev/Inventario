'use client';

import { getSegmentosDeClienteAction } from '../actions';
import { ConsultaRemota } from './consulta-remota';

export function SegmentosCliente() {
  return <ConsultaRemota titulo="Segmentos" requiereCliente consultar={getSegmentosDeClienteAction}
    mostrar={datos => datos.length
      ? <ul>{datos.map(({ id, segmento }) => <li key={id}>{segmento.nombre}</li>)}</ul>
      : <p>No hay segmentos asignados.</p>} />;
}
