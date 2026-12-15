'use client';

import { useId, useRef, useState, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import type { ActionResponse } from '@/lib/server-actions';
import { SelectorCliente } from './selector-cliente';

interface Props<T> {
  titulo: string;
  requiereCliente?: boolean;
  consultar: (clienteId: string) => Promise<ActionResponse<T>>;
  mostrar: (datos: T) => ReactNode;
}

/** Consulta explícita; no reutiliza datos de otro identificador ni confunde error con vacío. */
export function ConsultaRemota<T>({ titulo, requiereCliente = false, consultar, mostrar }: Props<T>) {
  const inputId = useId();
  const [clienteId, setClienteId] = useState('');
  const [resultado, setResultado] = useState<ActionResponse<T> | null>(null);
  const [cargando, setCargando] = useState(false);
  const bloqueo = useRef(false);

  async function ejecutar() {
    const id = clienteId.trim();
    if (bloqueo.current || (requiereCliente && !id)) return;
    bloqueo.current = true;
    setCargando(true);
    setResultado(null);
    try {
      setResultado(await consultar(id));
    } catch {
      setResultado({ success: false, error: { message: 'No se pudo completar la consulta' } });
    } finally {
      bloqueo.current = false;
      setCargando(false);
    }
  }

  return <section className="space-y-3 rounded-md border p-4" aria-busy={cargando}>
    <h2 className="font-medium">{titulo}</h2>
    {requiereCliente && <SelectorCliente disabled={cargando} onSelect={id => {
      setClienteId(id);
      setResultado(null);
    }} />}
    <form className="flex flex-wrap items-end gap-2" onSubmit={e => { e.preventDefault(); void ejecutar(); }}>
      {requiereCliente && <div className="space-y-1">
        <label className="text-sm" htmlFor={inputId}>Identificador del cliente</label>
        <Input id={inputId} value={clienteId} disabled={cargando}
          onChange={e => { setClienteId(e.target.value); setResultado(null); }} />
      </div>}
      <Button type="submit" variant="outline" disabled={cargando || (requiereCliente && !clienteId.trim())}>
        Consultar {titulo.toLowerCase()}
      </Button>
    </form>
    {cargando && <p role="status">Cargando…</p>}
    {resultado?.success === false && <p role="alert" className="text-destructive">{resultado.error.message}</p>}
    {resultado?.success === true && mostrar(resultado.data)}
  </section>;
}
