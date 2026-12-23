import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ejecutarAnalyticsProgramado } from '../jobs/analytics-programado';
import { convertirVentanaAnalytics } from '../jobs/analytics-ventana-cursor';
import { ejecutarTenantAnalyticsProgramado } from '../jobs/analytics-tenant-programado';
vi.mock('../jobs/analytics-tenant-programado',()=>({ejecutarTenantAnalyticsProgramado:vi.fn()}));
const ahora = new Date('2026-12-14T08:00:00Z'), ventana=convertirVentanaAnalytics(ahora)!;
const cero={clientesActualizados:0,basketParesActualizados:0,cohortesActualizadas:0,churnClientesActualizados:0};
const mock=vi.mocked(ejecutarTenantAnalyticsProgramado);
beforeEach(()=>{
  vi.resetAllMocks();vi.useFakeTimers({toFake:['Date']});vi.setSystemTime(ahora);
  vi.stubEnv('CRM_ANALYTICS_CRON_ENABLED','true');
  mock.mockImplementation(async tenantId=>({tenantId,...cero,estado:'exito',admitido:true,errores:[],duracionMs:1,clientesActualizados:1}));
});
afterEach(()=>{vi.unstubAllEnvs();vi.useRealTimers();});
it('límite 10 por invocación y cursor primero nunca admitidos, sin inanición',async()=>{
  const tenants=Array.from({length:12},(_,i)=>'t'+String(i).padStart(2,'0'));
  const cursores=tenants.slice(0,10).map(tenantId=>({tenantId,jornada:'2026-12-13',estado:'COMPLETO',intentos:1,
    ultimoIntentoEn:new Date(0),proximoIntentoEn:null,leaseVence:null}));
  const res=await ejecutarAnalyticsProgramado(tenants,cursores,ventana,ahora.getTime()+25000);
  expect(mock.mock.calls.slice(0,2).map(x=>x[0])).toEqual(['t10','t11']);
  expect(mock).toHaveBeenCalledTimes(10);
  expect(res).toMatchObject({status:207,admitidos:10,noAdmitidos:2,clientesActualizados:10});
});
it('no admite nuevos tenants tras presupuesto; falla parcial devuelve resultados confirmados',async()=>{
  mock.mockImplementationOnce(async tenantId=>{
    vi.setSystemTime(new Date(ahora.getTime()+25001));
    return {tenantId,...cero,estado:'parcial',admitido:true,errores:['basket'],duracionMs:25001,clientesActualizados:2};
  });
  expect(await ejecutarAnalyticsProgramado(['a','b'],[],ventana,ahora.getTime()+25000)).toMatchObject({
    status:207,admitidos:1,noAdmitidos:1,clientesActualizados:2,
  });
  expect(mock).toHaveBeenCalledTimes(1);
});
it('jornada ya completada responde sin volver a ejecutar',async()=>{
  const cursor={tenantId:'a',jornada:ventana.jornada,estado:'COMPLETO',intentos:1,ultimoIntentoEn:ahora,
    proximoIntentoEn:null,leaseVence:null};
  expect(await ejecutarAnalyticsProgramado(['a'],[cursor],ventana,ahora.getTime()+25000)).toMatchObject({status:200,admitidos:0,noAdmitidos:0,resultados:[]});
  expect(mock).not.toHaveBeenCalled();
});
