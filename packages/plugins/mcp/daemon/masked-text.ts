import type { Redaction } from '@ferretry/kernel/contract';

/**
 * The Vault's mask for a text of a server's saying (a check's server and tool names, up to the 4 MiB body a check reads) or of
 * a project file's own (a command, its args and loader variables, up to 1 MiB): the sliced `textAsync`, so the event loop
 * gets a turn while it works, or the scope's own `text` when it has none (a test double). A throw is the caller's, which
 * shows nothing of the text (the check says "could not scrub"; the approval fails).
 */
export function maskedText(redaction: Redaction): (text: string) => Promise<string> {
  return async text =>
    await redaction.read(scope => (scope.textAsync === undefined ? scope.text(text) : scope.textAsync(text)));
}
