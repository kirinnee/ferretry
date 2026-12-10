import type { Redaction, RedactionScope } from '@ferretry/kernel/contract';

/**
 * One text masked by the scope's sliced `textAsync` when it has one: a `summary.md` (a `signal done` message, up to the 48.9 MB
 * body limit) or a table excerpt (up to 1 MiB a row) can be large, and the event loop gets a turn while it is read. A scope
 * without one answers `text`, as it always did. A failure fails the read: nothing unmasked is returned.
 */
export const maskedText = async (scope: RedactionScope, text: string): Promise<string> =>
  scope.textAsync === undefined ? scope.text(text) : await scope.textAsync(text);

/** Many texts under ONE redaction read, each masked in turn (the order is kept). */
export const maskedTexts = async (redaction: Redaction, texts: readonly string[]): Promise<string[]> =>
  await redaction.read(async scope => {
    const out: string[] = [];
    for (const text of texts) out.push(await maskedText(scope, text));
    return out;
  });
