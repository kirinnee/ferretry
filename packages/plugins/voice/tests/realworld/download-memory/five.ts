// Throwaway: every pinned wheel of Google's, from its real address, through the program's own reader; each library checked by its pin.
import { createHash } from 'node:crypto';
import { GOOGLE_TARGETS } from '../../../daemon/lib/google/catalog.ts';
import { installLibrary } from '../../../daemon/lib/google/install.ts';
for (const { library } of GOOGLE_TARGETS) {
  const hash = createHash('sha256'); let size = 0; let counted = 0;
  const files = { size: async () => undefined, verify: async () => [], remove: async () => undefined, freeBytes: async () => undefined, put: async (_: unknown, chunks: AsyncIterable<Uint8Array>) => { for await (const chunk of chunks) { hash.update(chunk); size += chunk.byteLength; } } };
  const name = library.wheel.url.split('/').pop();
  try { await installLibrary({ request: async (url, init) => await fetch(url, { ...init, redirect: 'manual' }) }, files, n => { counted += n; }, library); console.log(`FIVE|${size === library.bytes && hash.digest('hex') === library.sha256 ? 'IS THE PIN' : 'WRONG'}|${name}|${library.wheel.entry}|${size} bytes|bar ${counted === library.bytes ? 'full' : counted}`); } catch (error) { console.log(`FIVE|FAILED|${name}|${String(error)}`); }
}
