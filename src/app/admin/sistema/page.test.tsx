import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/features/admin', () => ({ getAdminSystemHealthAction: vi.fn() }));

import { getAdminSystemHealthAction } from '@/features/admin';
import SistemaPage from './page';

const health = {
  users: { total: 37, byRole: [] },
  tenants: { total: 3 },
  sessions: { active: 19 },
  licenses: { total: 9, active: 8, expiringSoon: 2 },
  usersTrend: [],
  usersComparison: { current7DaysUsers: 0, previous7DaysUsers: 0 },
};

const success = (data = health) => ({ success: true as const, data });
const failure = {
  success: false as const,
  error: { message: 'Error de consulta', code: 'INTERNAL_ERROR' },
};

describe('/admin/sistema estados de consulta', () => {
  beforeEach(() => vi.resetAllMocks());

  it('distingue un fallo inicial de métricas válidas a cero', async () => {
    vi.mocked(getAdminSystemHealthAction).mockResolvedValueOnce(failure);
    render(<SistemaPage />);
    expect(await screen.findByRole('alert')).toHaveTextContent('No se pudieron cargar');
    expect(screen.queryAllByText('0')).toHaveLength(0);
    expect(screen.queryByText(/Última lectura recibida/i)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Actualizar' })).toBeEnabled();
  });

  it('finaliza la carga también cuando la consulta rechaza', async () => {
    vi.mocked(getAdminSystemHealthAction).mockRejectedValueOnce(new Error('transitorio'));
    render(<SistemaPage />);
    expect(await screen.findByRole('alert')).toHaveTextContent('No se pudieron cargar');
    expect(screen.getByRole('button', { name: 'Actualizar' })).toBeEnabled();
  });

  it('acepta un cero confirmado por una respuesta exitosa', async () => {
    const empty = {
      ...health,
      users: { total: 0, byRole: [] },
      sessions: { active: 0 },
      licenses: { total: 0, active: 0, expiringSoon: 0 },
    };
    vi.mocked(getAdminSystemHealthAction).mockResolvedValueOnce(success(empty));
    render(<SistemaPage />);
    await waitFor(() => expect(screen.queryAllByText('0').length).toBeGreaterThanOrEqual(4));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByText(/Última lectura recibida en el navegador:/i)).toBeInTheDocument();
  });

  it('declara la fuente de uso y los límites de medición sin inferir disponibilidad', async () => {
    vi.mocked(getAdminSystemHealthAction).mockResolvedValueOnce(success());
    render(<SistemaPage />);
    expect(await screen.findByText('37')).toBeInTheDocument();
    expect(screen.getByText('Fuente: métricas internas de uso de la plataforma')).toBeInTheDocument();
    expect(screen.getByText('Hora de medición del servidor: no informada')).toBeInTheDocument();
    expect(screen.getByText('Disponibilidad externa: no medida')).toBeInTheDocument();
  });

  it('explica los estados registrados de licencia y el subconjunto de vencimiento sin alterar conteos', async () => {
    vi.mocked(getAdminSystemHealthAction).mockResolvedValueOnce(success());
    render(<SistemaPage />);
    expect(await screen.findByText('37')).toBeInTheDocument();
    expect(screen.getByText('Licencias marcadas activas')).toBeInTheDocument();
    const card = within(screen.getByText('Estado registrado de licencias').closest('[data-slot="card"]') as HTMLElement);
    expect(card.getByText('Marcadas activas')).toBeInTheDocument();
    expect(card.getByText('8')).toBeInTheDocument();
    expect(card.getByText('Marcadas activas por vencer (30d)')).toBeInTheDocument();
    expect(card.getByText('2')).toBeInTheDocument();
    expect(card.getByText('Marcadas inactivas')).toBeInTheDocument();
    expect(card.getByText('1')).toBeInTheDocument();
    expect(card.getByText(/subconjunto de marcadas activas; no se suma/i)).toBeInTheDocument();
    expect(card.getByText(/no acredita vigencia ni cobro/i)).toBeInTheDocument();
    expect(screen.getByText('Registros de sesión activos')).toBeInTheDocument();
    expect(screen.getByText('19')).toBeInTheDocument();
    expect(screen.getByText(/no representan personas únicas/i)).toBeInTheDocument();
  });

  it('identifica la lectura anterior tras un refresh fallido y permite recuperarse', async () => {
    vi.mocked(getAdminSystemHealthAction)
      .mockResolvedValueOnce(success())
      .mockResolvedValueOnce(failure)
      .mockResolvedValueOnce(success({ ...health, users: { total: 38, byRole: [] } }));
    render(<SistemaPage />);
    expect(await screen.findByText('37')).toBeInTheDocument();
    const previousReceipt = screen.getByText(/Última lectura recibida/i).textContent;
    fireEvent.click(screen.getByRole('button', { name: 'Actualizar' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('No se pudieron cargar');
    expect(screen.getByText(/lectura anterior/i)).toBeInTheDocument();
    expect(screen.getByText('37')).toBeInTheDocument();
    expect(screen.getByText(/Última lectura recibida/i)).toHaveTextContent(previousReceipt!);
    fireEvent.click(screen.getByRole('button', { name: 'Actualizar' }));
    expect(await screen.findByText('38')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByText(/lectura anterior/i)).not.toBeInTheDocument();
  });

  it.each([
    success({ ...health, users: { total: 999, byRole: [] } }),
    failure,
  ])('ignora una respuesta anterior tardía sin reemplazar datos, estado ni hora', async olderResult => {
    let resolveOlder!: (value: typeof olderResult) => void;
    vi.mocked(getAdminSystemHealthAction)
      .mockImplementationOnce(() => new Promise(resolve => { resolveOlder = resolve; }))
      .mockResolvedValueOnce(success());
    render(<React.StrictMode><SistemaPage /></React.StrictMode>);
    await waitFor(() => expect(getAdminSystemHealthAction).toHaveBeenCalledTimes(2));
    expect(await screen.findByText('37')).toBeInTheDocument();
    const receipt = screen.getByText(/Última lectura recibida en el navegador/i).textContent;

    vi.useFakeTimers();
    vi.setSystemTime(new Date('2030-01-01T12:00:00Z'));
    try {
      await act(async () => { resolveOlder(olderResult); });
      expect(screen.getByText('37')).toBeInTheDocument();
      expect(screen.queryByText('999')).not.toBeInTheDocument();
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      expect(screen.getByText(/Última lectura recibida en el navegador/i)).toHaveTextContent(receipt!);
      expect(screen.getByRole('button', { name: 'Actualizar' })).toBeEnabled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('acredita únicamente conectividad observada durante la lectura administrativa exitosa', async () => {
    vi.mocked(getAdminSystemHealthAction).mockResolvedValueOnce(success());
    render(<SistemaPage />);
    expect(await screen.findByText('37')).toBeInTheDocument();
    expect(screen.getByText('PostgreSQL: conectividad observada durante esta lectura de métricas')).toBeInTheDocument();
    expect(screen.getByText(/no comprueba readiness independiente ni disponibilidad externa/i)).toBeInTheDocument();
    expect(screen.getByText(/Última lectura recibida en el navegador:/i)).toBeInTheDocument();
  });

  it('no atribuye un error de lectura inicial a una caída de PostgreSQL', async () => {
    vi.mocked(getAdminSystemHealthAction).mockResolvedValueOnce(failure);
    render(<SistemaPage />);
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.getByText('PostgreSQL: conectividad actual no comprobada')).toBeInTheDocument();
    expect(screen.queryByText(/conectividad observada durante esta lectura/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Última lectura recibida en el navegador:/i)).not.toBeInTheDocument();
  });

  it('distingue comprobación pendiente y fallo posterior de la última evidencia recibida', async () => {
    let resolveRefresh!: (value: typeof failure) => void;
    vi.mocked(getAdminSystemHealthAction)
      .mockResolvedValueOnce(success())
      .mockImplementationOnce(() => new Promise(resolve => { resolveRefresh = resolve; }));
    render(<SistemaPage />);
    expect(await screen.findByText('37')).toBeInTheDocument();
    const receipt = screen.getByText(/Última lectura recibida en el navegador:/i).textContent;

    fireEvent.click(screen.getByRole('button', { name: 'Actualizar' }));
    expect(screen.getByText('PostgreSQL: lectura en curso; conectividad actual no comprobada')).toBeInTheDocument();
    expect(screen.queryByText(/conectividad observada durante esta lectura/i)).not.toBeInTheDocument();
    await act(async () => { resolveRefresh(failure); });

    expect(screen.getByRole('alert')).toHaveTextContent('Mostrando la lectura anterior');
    expect(screen.getByText('PostgreSQL: conectividad actual no comprobada')).toBeInTheDocument();
    expect(screen.getByText(/Última lectura recibida en el navegador:/i)).toHaveTextContent(receipt!);
    expect(screen.getByText('37')).toBeInTheDocument();
  });

  it('distingue la finalización de lectura informada por servidor de la medición y la recepción', async () => {
    const data = {
      ...health,
      readEvidence: { source: 'admin_metrics', completedAt: '2026-12-28T15:00:00.000Z' },
    };
    vi.mocked(getAdminSystemHealthAction).mockResolvedValueOnce(success(data));
    render(<SistemaPage />);
    expect(await screen.findByText('37')).toBeInTheDocument();
    expect(screen.getByText('Finalización informada por servidor (lectura administrativa): 2026-12-28T15:00:00.000Z')).toBeInTheDocument();
    expect(screen.getByText('Hora de medición del servidor: no informada')).toBeInTheDocument();
    expect(screen.getByText(/Última lectura recibida en el navegador:/i)).toBeInTheDocument();
    expect(screen.getByText(/la finalización no indica cuándo se midieron los datos ni su vigencia actual/i)).toBeInTheDocument();
  });

  it.each([
    undefined,
    { source: 'other', completedAt: '2026-12-28T15:00:00.000Z' },
    { source: 'admin_metrics', completedAt: 'invalid' },
    { source: 'admin_metrics', completedAt: '2026-02-30T15:00:00.000Z' },
  ])('no inventa una finalización cuando la evidencia no es válida', async readEvidence => {
    const data = { ...health, readEvidence };
    vi.mocked(getAdminSystemHealthAction).mockResolvedValueOnce(success(data));
    render(<SistemaPage />);
    expect(await screen.findByText('37')).toBeInTheDocument();
    expect(screen.getByText('Finalización informada por servidor (lectura administrativa): no informada')).toBeInTheDocument();
  });

  it('conserva la finalización informada anterior sin atribuirla al refresh fallido', async () => {
    const data = {
      ...health,
      readEvidence: { source: 'admin_metrics', completedAt: '2026-12-28T15:00:00.000Z' },
    };
    vi.mocked(getAdminSystemHealthAction)
      .mockResolvedValueOnce(success(data)).mockResolvedValueOnce(failure);
    render(<SistemaPage />);
    expect(await screen.findByText('37')).toBeInTheDocument();
    const receipt = screen.getByText(/Última lectura recibida en el navegador:/i).textContent;
    fireEvent.click(screen.getByRole('button', { name: 'Actualizar' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Mostrando la lectura anterior');
    expect(screen.getByText('Finalización informada por servidor (lectura administrativa): 2026-12-28T15:00:00.000Z')).toBeInTheDocument();
    expect(screen.getByText('PostgreSQL: conectividad actual no comprobada')).toBeInTheDocument();
    expect(screen.getByText(/Última lectura recibida en el navegador:/i)).toHaveTextContent(receipt!);
  });

  it('refresca cada 60 segundos y deja de consultar al desmontar', async () => {
    vi.useFakeTimers();
    try {
      vi.mocked(getAdminSystemHealthAction).mockResolvedValue(success());
      const { unmount } = render(<SistemaPage />);
      await act(async () => {});
      expect(getAdminSystemHealthAction).toHaveBeenCalledTimes(1);
      await act(() => vi.advanceTimersByTimeAsync(59_999));
      expect(getAdminSystemHealthAction).toHaveBeenCalledTimes(1);
      await act(() => vi.advanceTimersByTimeAsync(1));
      expect(getAdminSystemHealthAction).toHaveBeenCalledTimes(2);
      unmount();
      await act(() => vi.advanceTimersByTimeAsync(180_000));
      expect(getAdminSystemHealthAction).toHaveBeenCalledTimes(2);
    } finally { vi.useRealTimers(); }
  });

  it('no consulta una pestaña oculta y actualiza al volver a verla', async () => {
    vi.useFakeTimers();
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    try {
      vi.mocked(getAdminSystemHealthAction).mockResolvedValue(success());
      render(<SistemaPage />);
      await act(async () => {});
      visibility.mockReturnValue('hidden');
      fireEvent(document, new Event('visibilitychange'));
      await act(() => vi.advanceTimersByTimeAsync(120_000));
      expect(getAdminSystemHealthAction).toHaveBeenCalledTimes(1);
      expect(screen.getByText('Estado de recepción: antigua (120 s o más)')).toBeInTheDocument();
      expect(screen.getByText('PostgreSQL: evidencia anterior; conectividad actual no comprobada')).toBeInTheDocument();
      visibility.mockReturnValue('visible');
      await act(async () => { fireEvent(document, new Event('visibilitychange')); });
      expect(getAdminSystemHealthAction).toHaveBeenCalledTimes(2);
      expect(screen.getByText('Estado de recepción: reciente (menos de 120 s)')).toBeInTheDocument();
    } finally { visibility.mockRestore(); vi.useRealTimers(); }
  });

  it('no solapa refrescos y la recepción caduca aunque la consulta siga pendiente', async () => {
    vi.useFakeTimers();
    try {
      let resolveRefresh!: (value: ReturnType<typeof success>) => void;
      vi.mocked(getAdminSystemHealthAction)
        .mockResolvedValueOnce(success())
        .mockImplementationOnce(() => new Promise(resolve => { resolveRefresh = resolve; }));
      render(<SistemaPage />);
      await act(async () => {});
      expect(screen.getByText('Estado de recepción: reciente (menos de 120 s)')).toBeInTheDocument();
      await act(() => vi.advanceTimersByTimeAsync(60_000));
      expect(getAdminSystemHealthAction).toHaveBeenCalledTimes(2);
      await act(() => vi.advanceTimersByTimeAsync(60_000));
      expect(getAdminSystemHealthAction).toHaveBeenCalledTimes(2);
      expect(screen.getByText('Estado de recepción: antigua (120 s o más)')).toBeInTheDocument();
      expect(screen.getByText('PostgreSQL: lectura en curso; conectividad actual no comprobada')).toBeInTheDocument();
      await act(async () => { resolveRefresh(success({ ...health, users: { total: 38, byRole: [] } })); });
      expect(screen.getByText('38')).toBeInTheDocument();
      expect(screen.getByText('Estado de recepción: reciente (menos de 120 s)')).toBeInTheDocument();
    } finally { vi.useRealTimers(); }
  });
});
