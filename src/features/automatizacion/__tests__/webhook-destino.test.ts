import { expect, it, vi } from 'vitest';
import { fijarDestinoWebhook, ipPublica, urlWebhookValida } from '../services/webhook-destino';

it.each(['0.0.0.0','10.0.0.1','100.64.0.1','127.0.0.1','169.254.169.254','172.16.0.1','192.168.1.1',
  '192.0.0.1','192.0.2.1','198.18.0.1','198.51.100.1','203.0.113.1','224.0.0.1','255.255.255.255',
  '::','::1','::ffff:127.0.0.1','64:ff9b::7f00:1','fc00::1','fe80::1','ff02::1','2001:db8::1','2002:7f00:1::','3fff::1'])
('rechaza IP no global %s', ip => expect(ipPublica(ip)).toBe(false));
it.each(['8.8.8.8','1.1.1.1','2606:4700::1111','2001:4860:4860::8888'])
('acepta IP pública %s', ip => expect(ipPublica(ip)).toBe(true));
it.each(['http://public.example.com/x','https://localhost/x','https://127.1/x','https://0x7f000001/x',
  'https://[::1]/x','https://8.8.8.8/x','https://user:pass@public.example.com/x','https://public.example.com:444/x',
  'https://public.example.com/x?token=secret','https://public.example.com/x#fragment','https://service.local/x',
  'https://service.internal/x','https://router.home.arpa/x','https://public.example.com./x','https://public.example.com\\@localhost/x'])
('rechaza URL antes de resolver %s', async url => {
  const resolver = vi.fn();
  expect(() => urlWebhookValida(url)).toThrow();
  await expect(fijarDestinoWebhook(url, resolver)).rejects.toThrow();
  expect(resolver).not.toHaveBeenCalled();
});
it('resuelve una vez, fija una dirección validada y conserva hostname TLS', async () => {
  const resolver = vi.fn().mockResolvedValue([{ address: '8.8.8.8', family: 4 }, { address: '1.1.1.1', family: 4 }]);
  expect(await fijarDestinoWebhook('https://public.example.com/hooks', resolver)).toEqual({
    hostname: 'public.example.com', pathname: '/hooks', address: '1.1.1.1', family: 4,
  });
  expect(resolver).toHaveBeenCalledExactlyOnceWith('public.example.com');
});
it.each([[], [{ address: '127.0.0.1', family: 4 }],
  [{ address: '8.8.8.8', family: 4 }, { address: '10.1.2.3', family: 4 }],
  [{ address: '::1', family: 6 }], [{ address: '8.8.8.8', family: 6 }]])
('rechaza toda resolución mixta o inválida %j', async (...respuesta) => {
  // Vitest expande filas; reconstruir el array de registros del resolver.
  await expect(fijarDestinoWebhook('https://public.example.com/hooks', async () => respuesta as never)).rejects.toThrow();
});
