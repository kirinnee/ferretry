import { createHash } from 'node:crypto';
import type { FerretId, RootHandle } from '@ferretry/kernel/contract';
import type { AcpRecord, AppRef } from '@ferretry/plugin-acp/contract';
import { MAX_APP_BYTES } from '../../contract/index.ts';
import { APPS_FOLDER } from './home.ts';
import { identify } from './transcript.ts';

export const SHA256 = /^[0-9a-f]{64}$/u;

/** Why a stored app could not be served: each is a different sentence for the person and a different status. */
export type AppRefusal = 'missing' | 'too-large' | 'mismatch' | 'not-text';

export type AppRead =
  | { readonly ok: true; readonly html: string }
  | { readonly ok: false; readonly refusal: AppRefusal };

/**
 * The bytes of one stored MCP App, from THIS ferret's own home only (`apps/<sha256>.html`, the agent's content-addressed store).
 * The name is never taken from the caller: it is built from a hash that matched {@link SHA256}, resolved through the ferret's own
 * fenced root (no `..`, no link followed), the leaf must be a regular file (never a link, a device or a folder), and the bytes
 * are hashed AGAIN here whatever the agent wrote, so a file that was swapped, truncated or edited after the agent stored it is
 * refused, never served. At most {@link MAX_APP_BYTES}: a larger file is refused on its size before it is read, and the read itself
 * stops one byte past the bound.
 */
export async function readStoredApp(home: RootHandle, sha256: string): Promise<AppRead> {
  if (!SHA256.test(sha256)) return { ok: false, refusal: 'missing' };
  const at = home.resolve(`${APPS_FOLDER}/${sha256}.html`);
  if (!at.ok) return { ok: false, refusal: 'missing' };
  const stat = await home.lstat(at.value);
  if (stat?.kind !== 'file') return { ok: false, refusal: 'missing' };
  if (stat.size > MAX_APP_BYTES) return { ok: false, refusal: 'too-large' };
  const bytes = await home.readBytes(at.value, MAX_APP_BYTES + 1, { allowTruncated: true });
  if (bytes.byteLength > MAX_APP_BYTES) return { ok: false, refusal: 'too-large' };
  if (createHash('sha256').update(bytes).digest('hex') !== sha256) return { ok: false, refusal: 'mismatch' };
  try {
    return { ok: true, html: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes) };
  } catch {
    return { ok: false, refusal: 'not-text' };
  }
}

/**
 * The app a ferret's own record of what it did names by this hash, or `undefined`. The record is the runner's (written from the
 * agent's `_meta` for THIS ferret), so a hash another ferret produced is not in it: that is what binds an app, and with it the
 * MCP server a call may reach, to the ferret asked about. The newest record wins.
 */
export function appOf(records: readonly AcpRecord[], sha256: string): AppRef | undefined {
  let found: AppRef | undefined;
  for (const { record } of identify(records))
    if (record.kind === 'app' && record.app.sha256 === sha256) found = record.app;
  return found;
}

export const isFerretId = (value: string): value is FerretId => /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/u.test(value);
