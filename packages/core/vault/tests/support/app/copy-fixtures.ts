import type { SealedSecretBundle, SecretImportOffer } from '../../../contract/index.ts';
import type { VaultClient } from '../../../app/shell.tsx';

/** Three machines: this one, the picked one, and a stranger. Ids are well-formed and obviously fake. */
export const HERE = `fy_daemon_${'H'.repeat(43)}`;
export const DESK = `fy_daemon_${'D'.repeat(43)}`;
export const LAPTOP = `fy_daemon_${'L'.repeat(43)}`;
export const IMPORT_ID = `fy_secret_import_${'a'.repeat(22)}`;
export const OTHER_IMPORT_ID = `fy_secret_import_${'b'.repeat(22)}`;

/** The marker every fake bundle carries; no state, text or attribute of the page may ever hold it. */
export const CIPHER_MARKER = 'cipher-marker-7c1e';

export const NOW = Date.parse('2026-12-22T12:00:00.000Z');
export const iso = (ms: number): string => new Date(ms).toISOString();

export function offerOf(patch: Partial<Record<keyof SecretImportOffer, unknown>> = {}): SecretImportOffer {
  return {
    v: 2,
    importId: IMPORT_ID,
    daemonId: DESK,
    sourceDaemonId: HERE,
    scope: 'machine',
    names: ['API_KEY'],
    identityKey: 'AAAA',
    publicKey: 'BBBB',
    expiresAt: iso(NOW + 300_000),
    signature: 'CCCC',
    ...patch,
  } as SecretImportOffer;
}

export function bundleOf(patch: Partial<Record<keyof SealedSecretBundle, unknown>> = {}): SealedSecretBundle {
  return {
    v: 2,
    importId: IMPORT_ID,
    sourceDaemonId: HERE,
    targetDaemonId: DESK,
    expiresAt: iso(NOW + 300_000),
    names: ['API_KEY'],
    ephemeralKey: 'EEEE',
    nonce: 'NNNN',
    ciphertext: CIPHER_MARKER,
    ...patch,
  } as SealedSecretBundle;
}

/** What a daemon's refusal looks like once the client has made an error of it (`DaemonCallError`'s own fields). */
export class Refused extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly carrier?: true,
    readonly body?: unknown,
  ) {
    super(message);
  }
}

export const stepUp = (): Refused => new Refused(403, 'grant_step_up_required', 'Confirm it is you.');
export const dropped = (): Refused => new Refused(0, 'carrier_outage', 'The connection dropped.', true);

type Answer = unknown | ((init: { body?: unknown; params?: Record<string, string> } | undefined) => unknown);

/** A client that answers each route from a script and records every call, so a test can say what was NOT sent. */
export function scripted(
  routes: Record<string, Answer>,
): VaultClient & { readonly calls: { route: string; body?: unknown }[]; readonly subscribe: () => () => void } {
  const calls: { route: string; body?: unknown }[] = [];
  return {
    calls,
    subscribe: () => () => undefined,
    call: (async (route: string, init?: { body?: unknown; params?: Record<string, string> }) => {
      calls.push({ route, ...(init?.body === undefined ? {} : { body: init.body }) });
      const answer = routes[route];
      if (answer === undefined) throw new Error(`no script for ${route}`);
      const value = typeof answer === 'function' ? (answer as (i: typeof init) => unknown)(init) : answer;
      if (value instanceof Error) throw value;
      return await Promise.resolve(value);
    }) as VaultClient['call'],
  };
}

export const OPEN = 'POST /v1/secrets/imports';
export const SEAL = 'POST /v1/secrets/exports/:importId';
export const FILE = 'POST /v1/secrets/imports/:importId';
export const LIST = 'GET /v1/secrets';

export const listOf = (...names: string[]) => ({
  v: 1,
  health: 'ready',
  secrets: names.map(name => ({ name, createdAt: '2026-08-01T10:00:00.000Z', updatedAt: '2026-08-05T10:00:00.000Z' })),
  references: [],
});
