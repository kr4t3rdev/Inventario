import { getCurrentUser } from '@/lib/server-actions';
import { hasFeature, hasPermission } from '@/lib/services/tenant-scope';
import { LealtadFidelizacion } from '@/features/lealtad/components/lealtad-fidelizacion';
import { CuponesFidelizacion } from '@/features/cupones/components/cupones-fidelizacion';

export const metadata = { title: 'Lealtad y cupones - FinanceMDM' };

export default async function LealtadPage() {
  const user = await getCurrentUser();
  const lealtad = !!user?.tenantId && hasFeature(user, 'lealtad-programa');
  const licenciaCupones = !!user?.tenantId && hasFeature(user, 'cupones-promociones');
  const cupones = licenciaCupones && hasPermission(user, 'operaciones.cupones.gestionar');
  return <main className="container mx-auto space-y-6 py-6">
    <h1 className="text-lg font-semibold">Lealtad y cupones</h1>
    {!lealtad && !cupones && <p>{licenciaCupones
      ? 'No tienes permiso para consultar cupones.'
      : 'Tu plan no incluye lealtad ni cupones o no hay un tenant activo.'}</p>}
    {lealtad && <LealtadFidelizacion />}
    {cupones && <CuponesFidelizacion cashbackDisponible={lealtad && process.env.CRM_CASHBACK_PUNTOS_ENABLED === 'true'} />}
  </main>;
}
