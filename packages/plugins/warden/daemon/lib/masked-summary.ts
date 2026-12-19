import type { Redaction } from '@ferretry/kernel/contract';

/**
 * An investigator's summary, masked before it is filed. It is a `signal done` message (up to the 48.9 MB body limit), so it goes
 * through the scope's sliced `textAsync` when the scope has one, the event loop handed a turn while it is read; a scope without
 * one answers `text`, as it always did. A redactor that fails rejects: the summary is never filed unmasked.
 */
export const maskedSummary = async (redaction: Redaction, summary: string): Promise<string> =>
  await redaction.read(async scope =>
    scope.textAsync === undefined ? scope.text(summary) : await scope.textAsync(summary),
  );
