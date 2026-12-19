import type { RedactionScope } from '@ferretry/kernel/contract';

/** Milliseconds a walk over many texts holds the thread before it hands the event loop a turn (a macrotask, as the Vault's own passes do). */
const SLICE_MS = 8;

/**
 * One mask for a whole walk over many texts (a JSON body's strings, a page's events, a ledger's records). A text may be
 * tens of megabytes, so each goes through the scope's sliced `textAsync` (the Vault's always has it; a scope without it
 * masks with its own `text`). The Vault paces ONE call; a walk of thousands of small texts would otherwise never hand the
 * event loop back, so this one also takes a turn once the walk has held the thread for {@link SLICE_MS}.
 *
 * Fails closed: a throw from the scope is the caller's throw, and no text is ever answered unmasked.
 */
export function pacedMask(scope: Pick<RedactionScope, 'text' | 'textAsync'>): (text: string) => Promise<string> {
  let turn = performance.now();
  return async text => {
    if (performance.now() - turn >= SLICE_MS) {
      await Bun.sleep(0);
      turn = performance.now();
    }
    return scope.textAsync === undefined ? scope.text(text) : await scope.textAsync(text);
  };
}
