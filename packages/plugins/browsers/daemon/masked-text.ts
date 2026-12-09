import type { Redaction, RedactionScope } from '@ferretry/kernel/contract';

/**
 * A page's words (a read up to 200,000 characters, the whole-page gate text up to 2,800,002) masked by the scope's sliced
 * `textAsync`, so the event loop gets a turn while a long page is masked. A scope without one (a test double) masks with
 * its `text`. The browsers address rule wraps BOTH (`scopeWithRule`), so this never skips it. A throw is the caller's:
 * nothing falls back to the raw text.
 */
export async function maskedPageText(scope: RedactionScope, text: string): Promise<string> {
  return scope.textAsync === undefined ? scope.text(text) : await scope.textAsync(text);
}

/**
 * The whole-page gate's mask (`SealedGate`, up to 2,800,002 characters of a page's text and frames): one read of the
 * daemon's redaction, with the page's words through {@link maskedPageText}.
 */
export function pageMask(redaction: Redaction): (text: string) => Promise<string> {
  return async text => await redaction.read(scope => maskedPageText(scope, text));
}
