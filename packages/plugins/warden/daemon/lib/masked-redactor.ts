import type { Redaction } from '@ferretry/kernel/contract';
import type { WardenTextRedactor } from './triage.ts';

/**
 * The vault redactor a Jev snapshot passes through, over ONE `Redaction.read`. Each string goes through the scope's sliced
 * `textAsync` when it has one (the summary carries a flag's own reason, uncapped, so it can pass 64 KiB and the event loop gets
 * a turn while it is read); a scope without one answers `text`, as it always did. A redactor that fails rejects: nothing
 * unmasked is returned, and the sweep hands the flag on instead of sending it.
 */
export const maskedRedactor = (redaction: Redaction): WardenTextRedactor => ({
  batch: async work =>
    await redaction.read(
      async scope =>
        await work({
          text: async text => (scope.textAsync === undefined ? scope.text(text) : await scope.textAsync(text)),
        }),
    ),
});
