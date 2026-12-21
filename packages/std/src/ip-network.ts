/**
 * THE NETWORK ONE CALLER'S ADDRESS BELONGS TO, for every limit that must bound a person rather than an address.
 *
 * ONE SUBSCRIBER IS ONE /64. A single IPv6 customer is routinely given a whole /64 — 2^64 addresses — so keying a
 * limit by the full address would hand one caller that many buckets and bound nobody. An IPv4 address is its own
 * network. Direct and tunnel arrivals both key through this, so a limit reads the same on either carrier.
 */

const IPV4 = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/u;
const HEXTET = /^[0-9A-Fa-f]{1,4}$/u;
/** The longest text of an IP address (an IPv4-mapped IPv6 one). */
const LONGEST_ADDRESS = 45;

function ipv6Network(value: string): string | undefined {
  if (value.includes('.')) {
    const mapped = /^::ffff:(.+)$/iu.exec(value)?.[1];
    return mapped !== undefined && IPV4.test(mapped) ? mapped : undefined;
  }
  const halves = value.split('::');
  if (halves.length > 2) return undefined;
  const head = halves[0] === '' ? [] : (halves[0] ?? '').split(':');
  const tail = halves.length === 2 && halves[1] !== '' ? (halves[1] ?? '').split(':') : [];
  const missing = 8 - head.length - tail.length;
  if (halves.length === 1 ? missing !== 0 : missing < 1) return undefined;
  const groups = [...head, ...Array<string>(halves.length === 2 ? missing : 0).fill('0'), ...tail];
  if (!groups.every(group => HEXTET.test(group))) return undefined;
  return `${groups
    .slice(0, 4)
    .map(group => Number.parseInt(group, 16).toString(16))
    .join(':')}::/64`;
}

/**
 * An IPv4 address whole, an IPv6 address as its /64 network (an IPv4-mapped one as the IPv4 address it carries), or
 * `undefined` when the text is not an address — so a caller that garbles it falls into a bucket of its own choosing
 * rather than minting one.
 */
export function ipNetwork(value: string): string | undefined {
  if (value.length === 0 || value.length > LONGEST_ADDRESS) return undefined;
  if (IPV4.test(value)) return value;
  return value.includes(':') ? ipv6Network(value) : undefined;
}
