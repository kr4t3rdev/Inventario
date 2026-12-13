import { getCurrentUser } from '@/lib/server-actions';
import { hasFeature, hasPermission } from '@/lib/services/tenant-scope';
import { SegmentosCliente } from '@/features/crm/components/segmentos-cliente';
import { DuplicadosClientes } from '@/features/crm/components/duplicados-clientes';
import { EditarPerfilCdp } from '@/features/crm/components/editar-perfil-cdp';

export const metadata = { title: 'Perfil CDP de clientes - FinanceMDM' };

export default async function PerfilCdpPage() {
  const user = await getCurrentUser();
  const segmentos = !!user?.tenantId && hasFeature(user, 'crm-segmentacion');
  const cdp = !!user?.tenantId && hasFeature(user, 'crm-cdp');
  const editar = cdp && hasPermission(user!, 'operaciones.clientes.gestionar');

  return <main className="container mx-auto space-y-6 py-6">
    <h1 className="text-lg font-semibold">Perfil CDP de clientes</h1>
    {!segmentos && !cdp && <p>Tu plan no incluye CRM o no hay un tenant activo.</p>}
    {segmentos && <SegmentosCliente />}
    {cdp && <>
      <DuplicadosClientes />
      <EditarPerfilCdp permitido={editar} />
    </>}
  </main>;
}
