import { getCurrentUser } from '@/lib/server-actions';
import { hasFeature } from '@/lib/services/tenant-scope';
import { AnaliticaFidelizacion } from '@/features/cliente-analytics/components/analitica-fidelizacion';
import { ClientesRiesgoClv } from '@/features/cliente-analytics/components/clientes-riesgo-clv';

export const metadata = { title: 'Analítica de fidelización - FinanceMDM' };

export default async function AnaliticaPage() {
  const user = await getCurrentUser();
  const analytics = !!user?.tenantId && hasFeature(user, 'cliente-analytics');
  const churn = analytics && hasFeature(user!, 'cliente-churn');

  return <main className="container mx-auto space-y-6 py-6">
    <h1 className="text-lg font-semibold">Analítica de fidelización</h1>
    {!analytics ? <p>Tu plan no incluye analítica de clientes o no hay un tenant activo.</p> : <>
      <AnaliticaFidelizacion />
      <ClientesRiesgoClv conChurn={churn} />
    </>}
  </main>;
}
