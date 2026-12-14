import { isIP } from 'node:net';

type RegistroDNS = { address: string; family: number };
export type ResolverDNS = (hostname: string) => Promise<RegistroDNS[]>;
export type DestinoFijado = { hostname: string; pathname: string; address: string; family: 4 | 6 };
const invalido = () => new Error('Destino webhook inválido');

/** Rechaza redes especiales/no enrutable global. IPv6 se limita a unicast global no transicional. */
export function ipPublica(ip: string): boolean {
  const familia = isIP(ip);
  if (familia === 4) {
    const [a, b, c] = ip.split('.').map(Number);
    return !(a === 0 || a === 10 || a === 127 || a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) || (a === 192 && (b === 168 ||
        (b === 0 && (c === 0 || c === 2)) || (b === 88 && c === 99))) ||
      (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
      (a === 203 && b === 0 && c === 113));
  }
  if (familia === 6 && !ip.includes('%')) {
    const [a, b] = ip.split(':').map(n => Number.parseInt(n || '0', 16));
    return a >= 0x2000 && a <= 0x3fff && a !== 0x2002 && a !== 0x3fff &&
      !(a === 0x2001 && (b <= 0x1ff || b === 0xdb8));
  }
  return false;
}

/** Solo HTTPS de hostname DNS explícito, sin credenciales/query/fragmentos ni puertos arbitrarios. */
export function urlWebhookValida(valor: string): URL {
  if (typeof valor !== 'string' || valor.length > 2048 || !/^https:\/\//i.test(valor) ||
    /[\s\\?#\u0000-\u001f\u007f]/.test(valor)) throw invalido();
  const url = new URL(valor);
  const host = url.hostname;
  const labels = host.split('.');
  if (url.protocol !== 'https:' || url.username || url.password || url.port || isIP(host) ||
    labels.length < 2 || host.length > 253 || labels.some(x => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(x)) ||
    /^(?:\d+)$/.test(labels.at(-1)!) || /(?:^|\.)(?:local|localhost|internal|invalid|test|example|onion|home\.arpa)$/.test(host)) {
    throw invalido();
  }
  return url;
}

export async function fijarDestinoWebhook(valor: string, resolver: ResolverDNS): Promise<DestinoFijado> {
  const url = urlWebhookValida(valor);
  const registros = await resolver(url.hostname);
  if (!registros.length || registros.some(r => isIP(r.address) !== r.family || !ipPublica(r.address))) throw invalido();
  const elegido = [...registros].sort((a, b) => a.family - b.family || a.address.localeCompare(b.address))[0];
  return { hostname: url.hostname, pathname: url.pathname, address: elegido.address, family: elegido.family as 4 | 6 };
}
