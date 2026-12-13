import { getCurrentUser } from '@/lib/server-actions';
import { hasFeature, hasPermission } from '@/lib/services/tenant-scope';
import { TriggersFidelizacion } from '@/features/automatizacion/components/triggers-fidelizacion';
import { ObservabilidadFidelizacion } from '@/features/automatizacion/components/observabilidad-fidelizacion';

export const metadata = { title: 'Automatización de fidelización - FinanceMDM' };

export default async function AutomatizacionPage() {
  const user = await getCurrentUser();
  const permitido = !!user?.tenantId && hasPermission(user, 'operaciones.clientes.gestionar');
  const triggers = permitido && hasFeature(user!, 'automatizacion-triggers');
  const webhooks = permitido && hasFeature(user!, 'automatizacion-webhooks');

  return <main className="container mx-auto space-y-6 py-6">
    <h1 className="text-lg font-semibold">Automatización de fidelización</h1>
    {!triggers && !webhooks ? <p>Automatización no disponible para tu acceso.</p> : <>
      <p className="text-sm text-muted-foreground">Entrega externa y configuración de destinos deshabilitadas en esta vista.</p>
      {triggers && <TriggersFidelizacion />}
      <ObservabilidadFidelizacion conTriggers={triggers} conWebhooks={webhooks} />
    </>}
  </main>;
}
