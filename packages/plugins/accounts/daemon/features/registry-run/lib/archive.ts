import { gunzipSync } from 'node:zlib';

const BLOCK = 512;
const MANIFEST = 'package/package.json';
const decoder = new TextDecoder('utf-8', { fatal: true });
const field = (bytes: Uint8Array): string =>
  decoder.decode(bytes.subarray(0, bytes.indexOf(0) < 0 ? bytes.length : bytes.indexOf(0)));
const octal = (bytes: Uint8Array): number | undefined => {
  const value = field(bytes).trim();
  return /^[0-7]+$/u.test(value) ? Number.parseInt(value, 8) : undefined;
};

/**
 * Accept a deliberately small, unambiguous npm-pack format before opening a token. npm's publishConfig can set
 * transport and authentication options, so even an empty one is refused. Never extract or execute archive members.
 * Ordinary ustar regular files/directories only: no links, PAX/GNU extensions, duplicates, traversal or trailing archive.
 */
export function publishableArchive(bytes: Uint8Array): boolean {
  try {
    const tar = gunzipSync(bytes, { maxOutputLength: 128 * 1024 * 1024 });
    if (tar.length % BLOCK !== 0) return false;
    const paths = new Set<string>();
    let found = false;
    for (let offset = 0; offset + BLOCK <= tar.length; ) {
      const header = tar.subarray(offset, offset + BLOCK);
      if (header.every(byte => byte === 0))
        return found && tar.length - offset >= 2 * BLOCK && tar.subarray(offset).every(byte => byte === 0);
      if (paths.size >= 10_000 || field(header.subarray(257, 263)) !== 'ustar') return false;
      const checksum = octal(header.subarray(148, 156));
      const actual = header.reduce((sum, byte, at) => sum + (at >= 148 && at < 156 ? 32 : byte), 0);
      if (checksum !== actual) return false;
      const size = octal(header.subarray(124, 136));
      const type = header[156];
      if (size === undefined || (type !== 0 && type !== 48 && type !== 53)) return false;
      const name = field(header.subarray(0, 100));
      const prefix = field(header.subarray(345, 500));
      const path = `${prefix === '' ? '' : `${prefix}/`}${name}`;
      const canonical = type === 53 && path.endsWith('/') ? path.slice(0, -1) : path;
      const parts = canonical.split('/');
      if (
        parts[0] !== 'package' ||
        parts.some(part => part === '' || part === '.' || part === '..' || part.includes('\\')) ||
        paths.has(canonical)
      )
        return false;
      paths.add(canonical);
      const start = offset + BLOCK;
      const next = start + Math.ceil(size / BLOCK) * BLOCK;
      if (next > tar.length || (type === 53 && size !== 0)) return false;
      if (canonical === MANIFEST) {
        if (type === 53 || size > 1024 * 1024) return false;
        const manifest: unknown = JSON.parse(decoder.decode(tar.subarray(start, start + size)));
        if (
          manifest === null ||
          typeof manifest !== 'object' ||
          Array.isArray(manifest) ||
          Object.hasOwn(manifest, 'publishConfig')
        )
          return false;
        found = true;
      }
      offset = next;
    }
    return false;
  } catch {
    return false;
  }
}
