'use client';

import { useRef, useState, type FormEvent } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { actualizarPerfilCdpAction } from '../actions';
import { SelectorCliente } from './selector-cliente';

type Campo = 'email' | 'telefonoSecondary' | 'fechaNacimiento';
const TIPOS: Record<Campo, string> = { email: 'email', telefonoSecondary: 'tel', fechaNacimiento: 'date' };

/** Actualiza un dato explícito; los campos no editados no se envían ni se limpian. */
export function EditarPerfilCdp({ permitido }: { permitido: boolean }) {
  const [clienteId, setClienteId] = useState('');
  const [campo, setCampo] = useState<Campo>('email');
  const [valor, setValor] = useState('');
  const [guardando, setGuardando] = useState(false);
  const [estado, setEstado] = useState<{ ok: boolean; mensaje: string } | null>(null);
  const bloqueo = useRef(false);

  function cambiarCliente(id: string) {
    if (id.trim() !== clienteId.trim()) setValor('');
    setClienteId(id);
    setEstado(null);
  }

  async function guardar(e: FormEvent) {
    e.preventDefault();
    if (!permitido || bloqueo.current || !clienteId.trim() || !valor.trim()) return;
    bloqueo.current = true;
    setGuardando(true);
    setEstado(null);
    try {
      const r = await actualizarPerfilCdpAction({ clienteId: clienteId.trim(), [campo]: valor.trim() });
      setEstado(r.success ? { ok: true, mensaje: 'Dato actualizado' } : { ok: false, mensaje: r.error.message });
      if (r.success) setValor('');
    } catch {
      setEstado({ ok: false, mensaje: 'No se pudo actualizar el dato' });
    } finally {
      bloqueo.current = false;
      setGuardando(false);
    }
  }

  if (!permitido) return <p className="text-muted-foreground">Solo consulta.</p>;
  return <section className="space-y-3 rounded-md border p-4">
    <h2 className="font-medium">Actualizar perfil CDP</h2>
    <p className="text-sm text-muted-foreground">Actualiza un dato sin alterar los demás.</p>
    <SelectorCliente disabled={guardando} onSelect={cambiarCliente} />
    <form onSubmit={guardar} className="grid gap-3 sm:grid-cols-2">
      <label className="grid gap-1 text-sm">Cliente a actualizar
        <Input required disabled={guardando} value={clienteId} onChange={e => cambiarCliente(e.target.value)} />
      </label>
      <label className="grid gap-1 text-sm">Dato a actualizar
        <select className="rounded-md border bg-background px-3" disabled={guardando} value={campo}
          onChange={e => { setCampo(e.target.value as Campo); setValor(''); setEstado(null); }}>
          <option value="email">Correo electrónico</option>
          <option value="telefonoSecondary">Teléfono secundario</option>
          <option value="fechaNacimiento">Fecha de nacimiento</option>
        </select>
      </label>
      <label className="grid gap-1 text-sm">Nuevo valor
        <Input type={TIPOS[campo]} required disabled={guardando} value={valor}
          onChange={e => { setValor(e.target.value); setEstado(null); }} />
      </label>
      <Button type="submit" disabled={guardando || !clienteId.trim() || !valor.trim()} className="self-end">
        {guardando ? 'Guardando…' : 'Guardar dato'}
      </Button>
    </form>
    {estado && <p role={estado.ok ? 'status' : 'alert'}>{estado.mensaje}</p>}
  </section>;
}
