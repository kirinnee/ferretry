import { basename, dirname } from 'node:path';
import type { RootsPort } from '@ferretry/kernel/contract';

/** Snapshot a bounded regular gzip archive through the kernel fence, before any credential is opened. */
export async function readArchive(roots: RootsPort, absolute: string): Promise<Uint8Array | undefined> {
  try {
    const root = roots.root('imports', { subfolder: dirname(absolute) });
    const path = root.resolve(basename(absolute));
    if (!path.ok) return undefined;
    const stat = await root.lstat(path.value);
    if (stat?.kind !== 'file' || stat.links !== 1 || stat.size > 64 * 1024 * 1024) return undefined;
    const bytes = await root.readBytes(path.value, 64 * 1024 * 1024);
    return bytes[0] === 0x1f && bytes[1] === 0x8b ? bytes : undefined;
  } catch {
    return undefined;
  }
}
