'use client';

import { ConsultaRemota } from '@/features/crm/components/consulta-remota';
import { getWebhooksAction } from '../actions';
import { getEstadoAutomatizacionAction, getEjecucionesTriggerAction } from '../actions-observabilidad';

const ESTADOS: Record<string, string> = {
  PENDIENTE: 'Pendiente', ENVIADO: 'Enviado histórico', FALLIDO: 'Fallido',
  SIMULADO: 'Simulado (sin entrega)', OMITIDO: 'Omitido', DESCONOCIDO: 'Estado desconocido',
};

export function ObservabilidadFidelizacion({ conTriggers, conWebhooks }: { conTriggers: boolean; conWebhooks: boolean }) {
  return <div className="space-y-4">
    {(conTriggers || conWebhooks) && <ConsultaRemota titulo="Estado de eventos internos" consultar={() => getEstadoAutomatizacionAction()}
      mostrar={estado => <div className="space-y-1">
        <p>Retenidos: {estado.retenidos}</p>
        <p>Simulados: {estado.simulados}</p>
        <p>Entrega externa deshabilitada.</p>
        <p className="text-sm text-muted-foreground">Estos conteos no representan envíos.</p>
        {estado.entregas && <div className="border-t pt-2">
          <h4 className="font-medium">Entregas registradas por destino</h4>
          <p>Pendientes: {estado.entregas.pendientes} · En proceso: {estado.entregas.enProceso} · Reintentos: {estado.entregas.reintentos}</p>
          <p>Entregas confirmadas: {estado.entregas.enviados}</p>
          <p>Fallos terminales: {estado.entregas.fallosTerminales}</p>
          <p>Revisión de retención: {estado.entregas.enviadosParaRevision} entregadas, {estado.entregas.fallosParaRevision} fallidas.</p>
          <p className="text-sm text-muted-foreground">Solo revisión (30/90 días); no purga ni reenvío automático.</p>
        </div>}
      </div>} />}
    {conWebhooks && <ConsultaRemota titulo="Webhooks configurados" consultar={() => getWebhooksAction()}
      mostrar={webhooks => webhooks.length ? <ul className="space-y-2">{webhooks.map(w =>
        <li className="rounded-md border p-2" key={w.webhookId}>
          <p>{w.url ?? 'Origen no disponible'}</p>
          <p>Configuración {w.activo ? 'activa' : 'inactiva'} · Entrega deshabilitada</p>
          <p>Eventos configurados: {w.eventos.join(', ') || 'Ninguno'}</p>
        </li>
      )}</ul> : <p>No hay webhooks configurados.</p>} />}
    {conTriggers && <ConsultaRemota titulo="Ejecuciones registradas" consultar={() => getEjecucionesTriggerAction()}
      mostrar={ejecuciones => ejecuciones.length ? <div>
        <p className="text-sm text-muted-foreground">Hasta 20 registros. Los envíos históricos no habilitan nuevas entregas.</p>
        <ul className="space-y-2">{ejecuciones.map(e => <li className="rounded-md border p-2" key={e.ejecucionId}>
          <p>Regla: {e.triggerId} · Cliente: {e.clienteId}</p>
          <p>{ESTADOS[e.estado] ?? ESTADOS.DESCONOCIDO}</p>
          {e.estado === 'ENVIADO' && e.enviadoEn && <p>Fecha registrada: {new Date(e.enviadoEn).toLocaleString('es')}</p>}
          {e.estado === 'FALLIDO' && <p>La ejecución falló.</p>}
        </li>)}</ul>
      </div> : <p>No hay ejecuciones registradas.</p>} />}
  </div>;
}
