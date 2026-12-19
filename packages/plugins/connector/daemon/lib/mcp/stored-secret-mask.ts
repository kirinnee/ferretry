import type { Redaction } from '@ferretry/kernel/contract';
import type { StoredSecretMask } from './redaction.ts';

/**
 * The Vault's mask over `redaction`: the sliced `textAsync` (a tool's output or a caller's argument is up to 1 MiB, the
 * request body cap of `mcp-endpoint.ts`; an agenda item is up to 1,000,000 characters, `MAX_AGENDA_ITEM_LENGTH`), so the
 * event loop gets a turn while it works; or the scope's own `text` when it has none (a test double). A throw is the
 * guard's, which answers its fixed withheld sentence.
 */
export function storedSecretMask(redaction: Redaction): StoredSecretMask {
  return async text =>
    await redaction.read(scope => (scope.textAsync === undefined ? scope.text(text) : scope.textAsync(text)));
}
