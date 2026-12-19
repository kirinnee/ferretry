import { defineHook } from '@ferretry/kernel/contract';
import { z } from 'zod';

/**
 * Daemon-only values to MASK, never to use. Labels are `login:<ID>:<field>` or `2fa:<ID>`;
 * these entries are not Vault secrets and must never enter names, child environments or OwnSecret.
 * What is retained, and what is not. THESE values (the provider's) are never retained (S20): Vault asks `values()` fresh for
 * every read and every run, and the snapshot lives only for that one read or run. The VAULT's own secrets are retained
 * only as a keyed matcher (owner decision Q1): one per vault version, holding a random per-boot key, one HMAC-SHA256 digest
 * per value (never of a part of one), one 32-bit rolling number per value over its first 12 characters, lengths and
 * names — no plaintext, no way to read a value back, and no regular expression runs over a vault value (no live object holds one after a build; garbage is not zeroed). A rotation or a new secret builds a new one before the next read masks; a launch still decrypts per use.
 * Declared gaps: a heap-holder (who also holds the key) can test a guess against a digest, so a value shorter than 12
 * characters or of low entropy is recoverable by brute force, and a longer one of n characters leaves that person ONE 32-bit
 * equation on its first 12 characters plus its full digest: about 1.3e14 x 95^(n-12) guesses for printable ASCII, so only
 * the characters after the 12th keep a value out of reach. Further equations, declared: a
 * value with a character above U+007F also holds an anchor on its first 12 UTF-8 bytes; a multi-line value's LF-only,
 * CRLF-only and no-trailing-break forms hold their own where a line break falls in the first 12 characters. A CUT
 * (truncated) output loses its last 11 characters, replaced by `…[cut]`, whatever they are: no hash of a short prefix is
 * kept, so a split value is hidden without knowing any value (a surviving prefix of 12 or more characters is named
 * whole, by its 32-bit anchor alone); the cost is up to 11 real characters at a cut.
 * A terminal capture is masked through `cellsAsync` and a transcript through `textAsync` / `dataAsync`, sliced by work like a
 * file (the synchronous `text`, `cells` and `lines` take at most 64 KiB and throw above it). A vault value's
 * file verdict does not cover one with U+FFFD in it, nor a multi-line value (a PEM key) in a file mixing LF and CRLF. A DECLARED provider that throws,
 * is unavailable or has been removed REFUSES the read or run (fail closed, S19), so turning Accounts off can never
 * leave a saved value unmasked; an UNDECLARED provider masks nothing.
 */
export interface MaskSource {
  values(): Promise<ReadonlyMap<string, string>>;
  /** Saved values only: excludes process-memory stages. Missing or unavailable refuses index masking; live reads still use `values`. */
  durableValues?(): Promise<ReadonlyMap<string, string>>;
  /**
   * The durable identity of the values this source holds (a digest of its sealed entries, never of a value; the same after a restart and
   * moved by any writer's add, change or delete). An index of masked text keys on it with the vault's, so it is made again when a
   * value is added here. Rejects when the source cannot name it: the caller refuses (fail closed, S19).
   */
  identity(): Promise<string>;
}

export const RedactionSources = defineHook('redaction.sources', {
  mode: 'provide',
  key: z.literal('source'),
  value: z.custom<MaskSource>(),
  takers: ['accounts'],
});
