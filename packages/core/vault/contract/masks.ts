import { defineHook } from '@ferretry/kernel/contract';
import { z } from 'zod';

/**
 * Daemon-only values to MASK, never to use. Labels are `login:<ID>:<field>` or `2fa:<ID>`;
 * these entries are not Vault secrets and must never enter names, child environments or OwnSecret.
 * What is retained, and what is not. THESE values (the provider's) are never retained (S20): Vault asks `values()` fresh for
 * every read and every run, and the snapshot lives only for that one read or run. The VAULT's own secrets are retained
 * only as a keyed matcher (owner decision Q1): one per vault version, holding a random per-boot key, HMAC-SHA256 digests,
 * rolling-hash numbers, lengths and names — no plaintext, no way to read a value back. A rotation or a new secret builds a
 * new one before the next read masks; a launch still decrypts per use. Declared gaps: a heap-holder (who also holds the
 * key) can test a guess against a digest, so a value shorter than 12 characters or of low entropy is recoverable by
 * brute force. A CUT (truncated) output loses its last 11 characters, replaced by `…[cut]`, whatever they are: no hash of a
 * short prefix is kept, so a split value is hidden without knowing any value (a prefix of 12 or more characters is
 * additionally named whole); the cost is up to 11 real characters at a cut. A vault value's file verdict
 * does not cover a mixed LF/CRLF spelling or one with U+FFFD in it. A DECLARED provider that throws,
 * is unavailable or has been removed REFUSES the read or run (fail closed, S19), so turning Accounts off can never
 * leave a saved value unmasked; an UNDECLARED provider masks nothing.
 */
export interface MaskSource {
  values(): Promise<ReadonlyMap<string, string>>;
}

export const RedactionSources = defineHook('redaction.sources', {
  mode: 'provide',
  key: z.literal('source'),
  value: z.custom<MaskSource>(),
  takers: ['accounts'],
});
