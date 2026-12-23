'use client';

import { ConsultaRemota } from '@/features/crm/components/consulta-remota';
import { getCuponesAction } from '../actions';

export function CuponesFidelizacion({ cashbackDisponible = false }: { cashbackDisponible?: boolean }) {
  return <ConsultaRemota titulo="Cupones configurados como activos" consultar={() => getCuponesAction()}
    mostrar={cupones => <div className="space-y-2">
      <p className="text-sm text-muted-foreground">Solo consulta. La vigencia, las condiciones y el cupo se verifican al registrar una venta. La administración no está habilitada en esta vista.</p>
      {cupones.length ? <ul className="space-y-2">{cupones.map(c => <li className="rounded-md border p-2" key={c.cuponId}>
        <p className="font-medium">{c.codigo} · {c.tipo}</p>
        {c.tipo === 'CASHBACK_PUNTOS' && <p>{cashbackDisponible ? 'Cashback en puntos: requiere validación en POS, sin descuento monetario.' : 'Cashback no habilitado.'}</p>}
        <p>Usos: {c.vecesUsado}{c.vecesMaximo == null ? ' (sin límite total configurado)' : ` de ${c.vecesMaximo}`}</p>
        <p>Vigencia configurada: {new Date(c.validoDesde).toLocaleDateString('es')}
          {c.validoHasta ? ` a ${new Date(c.validoHasta).toLocaleDateString('es')}` : ' (sin fecha final)'}</p>
      </li>)}</ul> : <p>No hay cupones configurados como activos.</p>}
    </div>} />;
}
