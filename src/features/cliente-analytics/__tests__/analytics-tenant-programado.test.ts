import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ejecutarTenantAnalyticsProgramado } from '../jobs/analytics-tenant-programado';
import { convertirVentanaAnalytics } from '../jobs/analytics-ventana-cursor';

const m = vi.hoisted(() => ({ transaction: vi.fn(), licencia: vi.fn(), reclamar: vi.fn(), finalizar: vi.fn(), job: vi.fn() }));
vi.mock('@/lib/prisma', () => ({ prisma: { $transaction: m.transaction } }));
vi.mock('../jobs/analytics-cursor-lease', () => ({ reclamarAnalytics: m.reclamar }));
vi.mock('../jobs/analytics-cursor-finalizar', () => ({ finalizarAnalytics: m.finalizar }));
vi.mock('../jobs/analytics-nightly-job', () => ({ ejecutarJobAnalyticsNocturno: m.job }));

const ahora = new Date('2026-12-14T08:00:00Z'), ventana = convertirVentanaAnalytics(ahora)!;
const tx = { tenantLicense: { findFirst: m.licencia } };
const licencia = { tenantId:'t1',tenantLicenseId:'l1',activa:true,inicio:new Date(0),expiracion:new Date('2027-01-01'),
  features:{'cliente-analytics':true},featureOverrides:null,plan:null };
const lease = { tenantId:'t1', jornada:ventana.jornada, intento:1, leaseToken:'lease', leaseVence:new Date(ahora.getTime()+45000) };
const resumen = { estado:'parcial',clientesActualizados:2,basketParesActualizados:0,cohortesActualizadas:1,churnClientesActualizados:0,
  etapas:{historial:'ok',rfm:'ok',basket:'error',cohortes:'ok',churn:'omitida'},errores:['fixture secreto'] };
beforeEach(() => {
  vi.resetAllMocks(); vi.useFakeTimers({toFake:['Date']}); vi.setSystemTime(ahora);
  vi.stubEnv('CRM_ANALYTICS_CRON_ENABLED','true');
  m.transaction.mockImplementation(fn=>fn(tx)); m.licencia.mockResolvedValue(licencia);
  m.reclamar.mockResolvedValue(lease); m.finalizar.mockResolvedValue(true); m.job.mockResolvedValue(resumen);
});
afterEach(()=>{vi.useRealTimers();vi.unstubAllEnvs();});
it('revalida licencia canónica, reclama y finaliza fuera del job en transacciones breves', async()=>{
  const resultado = await ejecutarTenantAnalyticsProgramado('t1',ventana,ahora.getTime()+25000);
  expect(resultado).toMatchObject({tenantId:'t1',estado:'parcial',admitido:true,clientesActualizados:2,errores:['basket']});
  expect(JSON.stringify(resultado)).not.toContain('fixture secreto');
  expect(m.reclamar).toHaveBeenCalledWith(tx,'t1',ventana,ahora);
  expect(m.job).toHaveBeenCalledExactlyOnceWith({tenantId:'t1'});
  expect(m.finalizar).toHaveBeenCalledExactlyOnceWith(tx,lease,ahora,resumen);
  expect(m.transaction).toHaveBeenCalledTimes(2);
});
it('sin presupuesto, licencia o lease no ejecuta job', async()=>{
  expect(await ejecutarTenantAnalyticsProgramado('t1',ventana,ahora.getTime())).toMatchObject({estado:'omitido',admitido:false});
  m.licencia.mockResolvedValueOnce({...licencia,featureOverrides:{'cliente-analytics':false}});
  expect(await ejecutarTenantAnalyticsProgramado('t1',ventana,ahora.getTime()+25000)).toMatchObject({estado:'omitido',admitido:false});
  expect(m.reclamar).not.toHaveBeenCalled();
  m.reclamar.mockResolvedValueOnce(null);
  expect(await ejecutarTenantAnalyticsProgramado('t1',ventana,ahora.getTime()+25000)).toMatchObject({estado:'omitido',admitido:false});
  expect(m.job).not.toHaveBeenCalled();
});
it('fallo de job se registra sin detalles; lease sustituido no promete resultado', async()=>{
  m.job.mockRejectedValueOnce(new Error('private db'));
  const fallo=await ejecutarTenantAnalyticsProgramado('t1',ventana,ahora.getTime()+25000);
  expect(fallo).toMatchObject({estado:'fallo',admitido:true,clientesActualizados:0});
  expect(JSON.stringify(fallo)).not.toContain('private db');
  m.finalizar.mockResolvedValueOnce(false);
  expect(await ejecutarTenantAnalyticsProgramado('t1',ventana,ahora.getTime()+25000)).toMatchObject({
    estado:'fallo',errores:['LEASE'],clientesActualizados:0,
  });
});
