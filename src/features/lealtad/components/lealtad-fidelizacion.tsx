'use client';

import { ConsultaRemota } from '@/features/crm/components/consulta-remota';
import { getClienteLealtadAction, getHistorialPuntosAction, getProgramaLealtadAction } from '../actions';

const etiquetaMovimiento = (tipo: string) => {
  switch (tipo) {
    case 'REVERSO_COMPRA': return 'Reversión de compra';
    case 'CASHBACK': return 'Cashback en puntos';
    case 'REVERSO_CASHBACK': return 'Reversión de cashback';
    default: return tipo;
  }
};

export function LealtadFidelizacion() {
  return <div className="space-y-4">
    <p className="text-sm text-muted-foreground">Solo consulta. La administración de programas y niveles, los canjes y ajustes no están habilitados en esta vista.</p>
    <ConsultaRemota titulo="Programa activo" consultar={() => getProgramaLealtadAction()}
      mostrar={programa => programa ? <div className="space-y-2">
        <p className="font-medium">{programa.nombre}</p>
        <p>Puntos por unidad monetaria: {programa.puntosPorPeso}</p>
        <p>Puntos mínimos configurados para canje: {programa.puntosMinimos}</p>
        <h3 className="font-medium">Niveles activos configurados</h3>
        {programa.tiers.length ? <ul>{programa.tiers.map(tier => <li key={tier.tierId}>
          {tier.nombre} · Umbral de gasto: {tier.umbralGasto} centavos
          {tier.umbralFrecuencia !== null && ` · Compras: ${tier.umbralFrecuencia}`}
        </li>)}</ul> : <p>No hay niveles activos.</p>}
      </div> : <p>No hay un programa de lealtad activo.</p>} />
    <ConsultaRemota titulo="Saldo del cliente" requiereCliente consultar={getClienteLealtadAction}
      mostrar={perfil => <div className="space-y-1">
        <p>Programa: {perfil.programa.nombre} ({perfil.programa.activo ? 'activo' : 'inactivo'})</p>
        <p>Saldo utilizable: {Math.max(0, perfil.saldoPuntos)} puntos</p>
        {perfil.saldoPuntos < 0 && <p>Puntos pendientes de compensar: {-perfil.saldoPuntos}</p>}
        <p>Ganados: {perfil.puntosGanados} · Canjeados: {perfil.puntosCanjeados}</p>
        <p>Nivel registrado: {perfil.tierActual ?? 'Sin nivel asignado'}</p>
      </div>} />
    <ConsultaRemota titulo="Historial de puntos" requiereCliente consultar={getHistorialPuntosAction}
      mostrar={historial => historial.length ? <div>
        <p className="text-sm text-muted-foreground">Últimos 50 movimientos como máximo.</p>
        <ul className="space-y-1">{historial.map(m => <li key={m.historialId}>
          {new Date(m.createdAt).toLocaleDateString('es')} · {etiquetaMovimiento(m.tipo)} · {m.puntos} puntos · Saldo registrado: {m.saldoAcumulado}
          {m.referenciaId && ` · Referencia de venta: ${m.referenciaId}`}
        </li>)}</ul>
      </div> : <p>Sin movimientos.</p>} />
  </div>;
}
