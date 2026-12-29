/**
 * What is sealed under an account's name: the access key and, when GitHub gave them, the renewal key and the instants both end (a key with an
 * end, "Expiring access tokens": 8 hours, renewed with a refresh key that counts ONCE). Both halves live in ONE sealed entry, so they are
 * written together and never one without the other. An entry written before keys had an end is the bare key; it is read as one with no end.
 * Nothing here is ever logged, returned from a route or put in an error.
 */
import { z } from 'zod';

export interface Credential {
  readonly access: string;
  /** The renewal key: present only when GitHub gave one. A classic key typed by hand never has one. */
  readonly refresh?: string;
  /** Epoch milliseconds the access key ends, and how long it lived when it was given (for the time to renew before the end). */
  readonly accessEndsAt?: number;
  readonly lifeMs?: number;
  readonly refreshEndsAt?: number;
  /** Set by a sign-in whose answer carried neither an end nor a renewal key: the key has no end date, and that is KNOWN (a bare key stored before this was recorded is not known to have none). */
  readonly noEnd?: true;
}

const Sealed = z.strictObject({
  v: z.literal(1),
  access: z.string().min(1).max(1024),
  refresh: z.string().min(1).max(1024).optional(),
  accessEndsAt: z.number().int().positive().optional(),
  lifeMs: z.number().int().positive().optional(),
  refreshEndsAt: z.number().int().positive().optional(),
  noEnd: z.literal(true).optional(),
});

/** The text to seal: the bare key when there is nothing but the key (as every entry was before), else the one JSON entry. */
export const sealCredential = (credential: Credential): string =>
  credential.refresh === undefined && credential.accessEndsAt === undefined && credential.noEnd === undefined
    ? credential.access
    : JSON.stringify({ v: 1, ...credential });

/** What a sealed text holds. A text that looks like the JSON entry but is not one is refused (never guessed at). */
export function openCredential(sealed: string): Credential {
  if (!sealed.startsWith('{')) return { access: sealed };
  let value: unknown;
  try {
    value = JSON.parse(sealed);
  } catch {
    throw new Error('a sealed Git credential is not readable');
  }
  const parsed = Sealed.safeParse(value);
  if (!parsed.success) throw new Error('a sealed Git credential is not readable');
  const { v: _version, ...credential } = parsed.data;
  return credential;
}
