import type { TimeKind } from '../../../contract/index.ts';
import { KIND_IN_SENTENCE, type LeftOut } from './left-out.ts';

/**
 * The line under Longest waits when the filter took waits out of the list: how many, and of which kinds, so nothing goes missing
 * without a word. `undefined` when none was taken out.
 */
export function waitsLeftOutLine(spans: readonly { readonly kind: TimeKind }[], leftOut: LeftOut): string | undefined {
  const kinds = new Map<TimeKind, number>();
  for (const span of spans) if (leftOut.has(span.kind)) kinds.set(span.kind, (kinds.get(span.kind) ?? 0) + 1);
  if (kinds.size === 0) return undefined;
  const count = [...kinds.values()].reduce((sum, n) => sum + n, 0);
  const words = [...kinds.keys()].map(kind => KIND_IN_SENTENCE[kind]).join(', ');
  return `${String(count)} ${count === 1 ? 'wait is' : 'waits are'} not listed: ${words} ${kinds.size === 1 ? 'is' : 'are'} left out in the filter.`;
}
