import type { Redaction } from '@ferretry/kernel/contract';

/**
 * One text masked by the scope's sliced `textAsync` when it has one: an Accounts reply can pass 64 KiB (a command's masked
 * stderr grows when a short value becomes its marker; a rejected call echoes the caller's own key names), and the event loop
 * gets a turn while it is read. A scope without one answers `text`, as it always did. A failure rejects: nothing unmasked is
 * returned.
 */
export const maskedText = async (redaction: Redaction, text: string): Promise<string> =>
  await redaction.read(async scope => (scope.textAsync === undefined ? scope.text(text) : await scope.textAsync(text)));
