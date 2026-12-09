import type { RedactionScope } from '@ferretry/kernel/contract';

/**
 * The scope's `lines` for text that may be large: a file or a diff is up to a mebibyte, and the synchronous `lines`
 * cannot hand the event loop back (it takes at most 64 KiB of joined text and throws above that), so a scope that
 * has the sliced `linesAsync` is asked through it. A scope without one (a provider with no such optimization) answers
 * `lines` as it always did.
 */
export async function scopeLines(
  scope: RedactionScope,
  lines: readonly string[],
  minimumValueLength?: number,
): Promise<readonly string[]> {
  return scope.linesAsync === undefined
    ? scope.lines(lines, minimumValueLength)
    : await scope.linesAsync(lines, minimumValueLength);
}
