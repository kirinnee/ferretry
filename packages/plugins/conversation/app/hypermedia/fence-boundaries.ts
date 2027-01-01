import { durianFences } from '../../contract/durian-fences.ts';

/** Durian normalises line endings (`document.ts`) before anything else; line numbers are the normalised text's. */
const normalizeText = (source: string): string => source.replace(/\r\n?/gu, '\n').split('\u{0}').join('\u{fffd}');

export const linesOf = (source: string): readonly string[] => normalizeText(source).split('\n');

/** Three backticks or tildes in a row: a text without them has no fence. */
const MAY_HOLD_FENCE = /`{3}|~{3}/u;

/** A run of backticks longer than any run of backticks or tildes in `lines`: nothing in them can close it. */
const longerThanAnyRun = (lines: readonly string[]): string => {
  const runs = lines.flatMap(line => line.match(/`+|~+/gu) ?? []);
  return '`'.repeat(Math.max(3, ...runs.map(run => run.length + 1)));
};

/**
 * THE TEXT DURIAN IS GIVEN: a fence it never closes would make it refuse the whole text, so from that fence on the text is one block of code, whatever
 * its lines look like. Nothing in it is drawn, and nothing in it runs.
 *
 * While a text is `arriving`, a closing line that is its last line is not one yet: the rest of the line may still come (` ``` ` becomes ` ```js `), so
 * that fence counts as open. Of a text that is whole, every line is read as written.
 */
export function settleFences(source: string, arriving = false): string {
  if (!MAY_HOLD_FENCE.test(source)) return source;
  const lines = linesOf(source);
  const last = arriving ? lines.length - 1 : -1;
  const open = durianFences(lines).find(found => found.close === null || found.close === last)?.open;
  if (open === undefined) return source;
  const bar = longerThanAnyRun(lines.slice(open));
  return [...lines.slice(0, open), bar, ...lines.slice(open), bar].join('\n');
}
