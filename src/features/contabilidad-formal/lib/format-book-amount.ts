/** Canonical decimal strings retain four persisted decimal places without passing through IEEE-754. */
export function formatBookAmount(value: string, currency: string): string {
 const [integer, fraction = ''] = value.split('.');
 const negative = integer.startsWith('-');
 const grouped = new Intl.NumberFormat('es', { maximumFractionDigits: 0 }).format(BigInt(integer));
 const prefix = negative && BigInt(integer) === BigInt(0) ? '-' : '';
 const code = currency === 'XXX' ? 'moneda no configurada' : currency;
 return `${prefix}${grouped},${fraction.padEnd(2, '0')} ${code}`;
}
