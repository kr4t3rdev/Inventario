'use client';

import { useId, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { buscarClientesSelectorAction } from '../actions';

interface SelectorClienteProps {
  onSelect: (clienteId: string) => void;
  disabled?: boolean;
}

/** Busca clientes por nombre y entrega el identificador de la selección explícita. */
export function SelectorCliente({ onSelect, disabled = false }: SelectorClienteProps) {
  const id = useId();
  const version = useRef(0);
  const [texto, setTexto] = useState('');
  const [cargando, setCargando] = useState(false);
  const [error, setError] = useState('');
  const [clientes, setClientes] = useState<Array<{ clienteId: string; nombre: string }> | null>(null);

  async function buscar() {
    const actual = ++version.current;
    setCargando(true);
    setError('');
    setClientes(null);
    try {
      const respuesta = await buscarClientesSelectorAction(texto);
      if (version.current !== actual) return;
      if (respuesta.success) setClientes(respuesta.data);
      else setError(respuesta.error.message);
    } catch {
      if (version.current === actual) setError('No se pudieron buscar clientes.');
    } finally {
      if (version.current === actual) setCargando(false);
    }
  }

  return <div className="space-y-2">
    <label htmlFor={id} className="text-sm">Buscar cliente por nombre</label>
    <div className="flex flex-wrap gap-2">
      <Input id={id} value={texto} maxLength={100} disabled={disabled}
        onChange={event => {
          version.current += 1;
          onSelect('');
          setTexto(event.target.value);
          setClientes(null);
          setError('');
          setCargando(false);
        }} />
      <Button type="button" variant="outline" onClick={() => void buscar()}
        disabled={disabled || cargando || texto.trim().length < 2}>Buscar clientes</Button>
    </div>
    {cargando && <p role="status">Buscando clientes…</p>}
    {error && <p role="alert">{error}</p>}
    {clientes && (clientes.length === 0 ? <p>No se encontraron clientes.</p> : <>
      <p className="text-sm text-muted-foreground">Selecciona un cliente. Se muestran hasta 20 resultados.</p>
      <ul>{clientes.map(cliente => <li key={cliente.clienteId}>
        <button type="button" disabled={disabled} className="text-left underline"
          onClick={() => { onSelect(cliente.clienteId); setClientes(null); }}>
          {cliente.nombre} · {cliente.clienteId}
        </button>
      </li>)}</ul>
    </>)}
  </div>;
}
