'use client';

import { ConsultaRemota } from '@/features/crm/components/consulta-remota';
import { getTriggersAction } from '../actions';

export function TriggersFidelizacion() {
  return <ConsultaRemota titulo="Reglas de automatización" consultar={() => getTriggersAction()}
    mostrar={reglas => <div className="space-y-2">
      <p className="text-sm text-muted-foreground">Solo consulta. No implica ejecución de las acciones configuradas.</p>
      {reglas.length ? <ul className="space-y-2">{reglas.map(r => <li key={r.triggerId} className="rounded-md border p-2">
        <p className="font-medium">{r.nombre} · {r.evento}</p>
        <p>Acción configurada: {r.accion} · Canal: {r.canal}</p>
        <p>Configuración {r.activo ? 'activa' : 'inactiva'}</p>
        <p>Límite por cliente: {r.vecesMaximo ?? 'Sin límite configurado'}</p>
      </li>)}</ul> : <p>No hay reglas configuradas.</p>}
    </div>} />;
}
