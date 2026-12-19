import type { StatePort } from '@ferretry/kernel/contract';
import { type SealedDocumentsApi, type SealedName, SealedNameSchema } from '@ferretry/core-vault/contract';
import { CHATGPT_TOKENS } from '../../contract/index.ts';
import type { SealedTokens } from '../lib/ports.ts';

/**
 * Refresh and ID tokens: this plugin's OWN sealed document (`state/chatgpt-signin/tokens.json`, AES-GCM under the Vault's
 * key, `0600`), opened over this plugin's own state port. Held by nothing but the sign-in service, which opens ONE named
 * value at a time and sends it only to the issuer. No route lists or returns a value from here.
 */
export function sealedTokens(sealed: SealedDocumentsApi, own: StatePort): SealedTokens {
  const document = sealed.open(own, CHATGPT_TOKENS);
  const name = (value: string): SealedName => SealedNameSchema.parse(value);
  return {
    put: async (key, value) => await document.put(name(key), value),
    get: async key => await document.get(name(key)),
    remove: async key => await document.delete(name(key)),
  };
}
