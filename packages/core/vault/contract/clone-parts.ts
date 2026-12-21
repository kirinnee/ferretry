import { defineHook } from '@ferretry/kernel/contract';
import { z } from 'zod';
import type { SecretCloneAccountsAsk } from './secret-wire.ts';

/**
 * THE ACCOUNTS PART OF A SECRET COPY (docs/secrets.md › Copying secrets to another machine). The Vault owns the copy: the
 * key exchange, the passkey act (`clone-secrets`), the import id and the bundle. ACCOUNTS owns the accounts and the values
 * they seal. So the dependency is inverted, as for `input.saved`: the Vault declares the hook below, Accounts PROVIDES it,
 * and the Vault never imports Accounts. No provider bound (Accounts is off): a copy that asks for accounts is refused in
 * words, and a bundle that carries them is refused on the target, never half-filed.
 *
 * WHAT CROSSES THIS SEAM, in each direction:
 *
 * - SOURCE: the Vault hands the provider a {@link CloneSealer} bound to THAT import. The sealer can only seal to the target's
 *   key; it cannot open anything. The provider opens the accounts it was asked for inside Accounts' own holder, seals the
 *   bytes it built, and hands back CIPHERTEXT only. The browser that carries the bundle sees nothing else.
 * - TARGET: the Vault opens the part ONCE, inside the import's one-time open, and hands the provider the opened bytes with
 *   the handles and the seeds flag the bundle's authenticated header named. The provider files them create-only and answers
 *   handles; the Vault relays that and nothing else.
 */

/** One sealed part: the sealer's own nonce and ciphertext, unpadded base64url. */
export interface SealedPart {
  readonly nonce: string;
  readonly ciphertext: string;
}

/** Seals once, to one import's key. There is no `open` here, and a second call is refused. */
export interface CloneSealer {
  seal(plaintext: Uint8Array): Promise<SealedPart>;
}

/** A part the provider refuses to build or to file, in its own sentence. The Vault answers it as `accounts_refused` (or `unknown_account`). */
export class CloneAccountsRefused extends Error {
  constructor(
    readonly refusal: 'accounts_refused' | 'unknown_account',
    message: string,
  ) {
    super(message);
    this.name = 'CloneAccountsRefused';
  }
}

export interface SecretCloneAccounts {
  /** Opens `ask.ids` (and their seeds only when `ask.seeds`), seals them through `sealer` once and answers the ciphertext. */
  seal(ask: SecretCloneAccountsAsk, sealer: CloneSealer): Promise<SealedPart>;
  /** Files an opened part, create-only. Answers what the Vault relays (parsed against `CloneAccountsFiledSchema`). */
  file(opened: Uint8Array, ask: SecretCloneAccountsAsk): Promise<unknown>;
}

/** The one key `secrets.clone-parts` is provided under. */
export const CLONE_ACCOUNTS_KEY = 'accounts' as const;

/** Provided by Accounts and nobody else (`takers`): the accounts and the values they seal are Accounts'. */
export const SecretCloneParts = defineHook('secrets.clone-parts', {
  mode: 'provide',
  key: z.literal(CLONE_ACCOUNTS_KEY),
  value: z.custom<SecretCloneAccounts>(),
  takers: ['accounts'],
});
