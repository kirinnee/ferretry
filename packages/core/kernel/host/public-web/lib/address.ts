/** Conservative public-unicast policy. All translation/tunnel prefixes are refused, even with public embedded IPs. */
export function publicAddress(address: string): boolean {
  if (/^\d+\.\d+\.\d+\.\d+$/u.test(address)) {
    const octets = address.split('.').map(Number);
    if (octets.some((n, i) => n > 255 || String(n) !== address.split('.')[i])) return false;
    const [a, b, c] = octets as [number, number, number, number];
    return !(
      a === 0 ||
      a === 10 ||
      a === 127 ||
      a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && (b === 168 || (b === 0 && (c === 0 || c === 2)) || (b === 88 && c === 99))) ||
      (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
      (a === 203 && b === 0 && c === 113)
    );
  }
  if (!/^[0-9a-f:]+$/iu.test(address) || !address.includes(':')) return false;
  let canonical: string;
  try {
    canonical = new URL(`https://[${address}]/`).hostname.slice(1, -1);
  } catch {
    return false;
  }
  const words = canonical.split(':');
  const first = Number.parseInt(words[0] ?? '', 16);
  const second = Number.parseInt(words[1] || '0', 16);
  // Global unicast only: excludes unspecified, mapped/compatible, NAT64, ULA, link/site-local and multicast.
  if (!(first >= 0x2000 && first <= 0x3fff)) return false;
  if (first === 0x2001 && (second < 0x200 || second === 0xdb8)) return false;
  if (first === 0x2002) return false; // 6to4; no tunnel into a forbidden IPv4 destination.
  if (first >= 0x3ff0) return false; // Conservative reservation, including 3fff::/20 documentation.
  return true;
}

/** Peer spellings may be compressed IPv6 or the OS's IPv4-mapped representation of a checked IPv4. */
export function sameAddress(peer: string | undefined, checked: string): boolean {
  if (peer === undefined) return false;
  const normal = (ip: string): string => {
    if (ip.startsWith('::ffff:') && ip.slice(7).includes('.')) return ip.slice(7);
    try {
      return new URL(`https://${ip.includes(':') ? `[${ip}]` : ip}/`).hostname;
    } catch {
      return '';
    }
  };
  return normal(peer) !== '' && normal(peer) === normal(checked);
}
