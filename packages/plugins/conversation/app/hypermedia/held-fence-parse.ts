import type { BlockDef } from 'durian-markdown';
import { citedReferencesFence } from '../../contract/cited-references.ts';
import { DURIAN_FENCE, durianCloser, plainFences } from '../../contract/durian-fences.ts';
import { ownFences } from '../../contract/interactive.ts';
import { durianAsIs } from './durian-as-is.ts';
import { linesOf } from './fence-boundaries.ts';

/**
 * THE PARSER HALF OF WHAT IS HELD AS THE CODE IT IS: a container Durian cannot read, and a code walk with words nobody would see (the renderer half is
 * `held-fences.tsx`). No React in this file: it runs inside the Durian worker (`durian-worker.ts`) as well as in a unit test.
 *
 * It becomes a fence of a host block of ours, which Durian carries as data. It stays a PART to Durian, so an author's `:::llm` after it still
 * attaches (after a plain code fence Durian would refuse the whole message).
 */

/**
 * A `:::tabs` OR `:::accordion` IS DRAWN, and one Durian cannot read is held as code: only that one, never the message around it. Durian refuses
 * the WHOLE text for a container with words before its first heading, and draws an empty box for one with no heading at all.
 * {@link settleContainers} finds such a container the way Durian does (its own line scan: `:::` then the name, spaces allowed between, at
 * column 0 to the next `:::`, a fence inside it skipped) and turns it into ONE fence of the host block for its name, which stays a part
 * to Durian (an author's `:::llm` after it still attaches). Its source, the opening and `:::` lines included, is what the reader sees.
 */
const CONTAINERS_HELD: Readonly<Record<string, string>> = { tabs: 'fy-tabs-held', accordion: 'fy-accordion-held' };

/** A code walk that is code and has more on its opening line than its word: a code block shows no such words, so the walk is held with that line. */
const WALK = 'codewalk';
const WALK_HELD = 'fy-codewalk-held';

/** The host block of each held part, for the renderer half to draw as code: it is shown as it was written. */
export const HELD_BLOCKS: readonly string[] = [...Object.values(CONTAINERS_HELD), WALK_HELD];

/** The containers Durian knows. Any other `:::name` (`:::note`, a documentation site's own) is refused by Durian with an error block that hides its words. */
const KNOWN_CONTAINERS: ReadonlySet<string> = new Set(['human', 'llm', 'tabs', 'accordion', 'columns']);

const CONTAINER_OPEN = /^:::\s*([a-z][a-z0-9-]*)(.*)$/u;
const CONTAINER_CLOSE = /^:::\s*$/u;
/** A heading as Durian reads one in a container: level two to six. */
const HEADING = /^(#{2,6})\s/u;

/** The last line of the fence that opens at `at`, or `at` when no fence opens there or it never closes. */
function pastFence(lines: readonly string[], at: number): number {
  const fence = DURIAN_FENCE.exec(lines[at] ?? '')?.[2];
  return fence === undefined ? at : Math.max(at, durianCloser(lines, at, fence));
}

/** The line that closes the container opened at `open`, read as Durian does (a fence inside is skipped); -1 when Durian refuses it. */
function containerClose(lines: readonly string[], open: number): number {
  for (let at = open + 1; at < lines.length; at++) {
    const past = pastFence(lines, at);
    if (past > at) at = past;
    else if (CONTAINER_CLOSE.test(lines[at] ?? '')) return at;
    else if (CONTAINER_OPEN.test(lines[at] ?? '')) return -1;
  }
  return -1;
}

/**
 * Whether Durian can make tabs (or rows) of what stands between `open` and `close`: every heading at the HIGHEST level used in it starts one, so
 * there is such a heading, and nothing but empty lines before the first.
 */
function hasItems(lines: readonly string[], open: number, close: number): boolean {
  let level = 7;
  let first = close;
  for (let at = open + 1; at < close; at++) {
    const past = pastFence(lines, at);
    const depth = past > at ? undefined : HEADING.exec(lines[at] ?? '')?.[1]?.length;
    if (depth !== undefined && depth < level) {
      level = depth;
      first = at;
    }
    at = past;
  }
  return first < close && lines.slice(open + 1, first).every(line => line.trim() === '');
}

/** The container as one fence of its host block in {@link CONTAINERS_HELD}, longer than any run of backticks inside it, every line as `written`. */
function holdContainer(lines: string[], written: readonly string[], open: number, close: number): void {
  const [, name = '', rest = ''] = CONTAINER_OPEN.exec(lines[open] ?? '') ?? [];
  let longest = 2;
  for (let at = open + 1; at < close; at++) {
    lines[at] = written[at] ?? '';
    for (const run of (lines[at] ?? '').matchAll(/`+/gu)) longest = Math.max(longest, run[0].length);
  }
  const ticks = '`'.repeat(longest + 1);
  lines[open] = `${ticks}${CONTAINERS_HELD[name]}${rest}`;
  lines[close] = ticks;
}

/** A `:::` line with a backslash before it: Durian sees no container there, and the reader sees the line as it was written. */
const asWords = (line: string): string => `\\${line}`;

/**
 * A `:::name` Durian does not know is ordinary text (review of PR 4301, everywhere Durian draws, the chat too): its opening and closing lines
 * become words, so the block's own words stay Markdown. Line numbers do not move.
 */
function wordUnknownContainers(lines: string[]): void {
  let unknown = false;
  for (let at = 0; at < lines.length; at++) {
    const line = lines[at] ?? '';
    const past = pastFence(lines, at);
    const name = past > at ? undefined : CONTAINER_OPEN.exec(line)?.[1];
    if (name !== undefined && KNOWN_CONTAINERS.has(name)) unknown = false;
    else if (name !== undefined || (unknown && past === at && CONTAINER_CLOSE.test(line))) {
      unknown = name !== undefined;
      lines[at] = asWords(line);
    }
    at = past;
  }
}

/**
 * ONE CONTAINER NEVER COSTS THE TEXT AROUND IT. Durian refuses the WHOLE text for a container that is not closed (one still arriving in a
 * chat, too), for one inside another, and for a `:::` with nothing to close: such a line becomes the words it is, and what it stood around is
 * read as the Markdown it is. Tabs or rows Durian cannot read ({@link hasItems}) are held as code. Everything else is Durian's. It answers
 * whether a line changed; line numbers do not move.
 */
function settleContainers(lines: string[]): boolean {
  if (!lines.some(line => line.startsWith(':::'))) return false;
  const written = [...lines];
  wordUnknownContainers(lines);
  for (let at = 0; at < lines.length; at++) {
    const line = lines[at] ?? '';
    const past = pastFence(lines, at);
    const name = past > at ? undefined : CONTAINER_OPEN.exec(line)?.[1];
    if (name === undefined) {
      if (past === at && CONTAINER_CLOSE.test(line)) lines[at] = asWords(line);
      at = past;
      continue;
    }
    const close = containerClose(lines, at);
    if (close < 0) {
      lines[at] = asWords(line);
      continue;
    }
    if (Object.hasOwn(CONTAINERS_HELD, name) && !hasItems(lines, at, close)) holdContainer(lines, written, at, close);
    at = close;
  }
  return lines.some((line, at) => line !== written[at]);
}

/**
 * `text` with the container that opens on `line` (counted from 1) as the words it is, or `null` when none opens there. For the one refusal
 * {@link settleContainers} cannot foresee: a `:::llm` that follows no part (what is a part is Durian's own knowledge).
 */
export function wordContainer(text: string, line: number): string | null {
  const lines = [...linesOf(text)];
  const open = line - 1;
  if (!CONTAINER_OPEN.test(lines[open] ?? '')) return null;
  const close = containerClose(lines, open);
  for (const at of close < 0 ? [open] : [open, close]) lines[at] = asWords(lines[at] ?? '');
  return lines.join('\n');
}

/**
 * `text` with each code walk of `opens` (the lines, counted from 0, of the parts that are code) that says more on its opening line held with that
 * line, and the lines of the others. One that is not closed stays among them. Line numbers do not move.
 */
export function holdWalks(
  text: string,
  opens: readonly number[],
): { readonly text: string; readonly others: ReadonlySet<number> } {
  const lines = text.split('\n');
  const others = opens.filter(open => {
    const [, indent = '', ticks = '', word, rest = ''] = DURIAN_FENCE.exec(lines[open] ?? '') ?? [];
    if (word !== WALK || rest.trim() === '' || durianCloser(lines, open, ticks) < 0) return true;
    lines[open] = `${indent}${ticks}${WALK_HELD}${rest}`;
    return false;
  });
  return { text: lines.join('\n'), others: new Set(others) };
}

/**
 * `text` with every container Durian cannot read held as a fence of its host block; `text` itself when it holds none. It reads
 * the lines the way Durian does (its own pattern and its own line scan). Line numbers do not move.
 *
 * A fence word Durian made a part of since 0.6.2 stays the plain code block it was (`contract/durian-fences.ts`), and so does a
 * `references` fence the text cites nothing from (`contract/cited-references.ts`), or every one of them when `references` is false.
 */
export function holdFences(text: string, references = true): string {
  // `:::` alone is the container test: Durian allows spaces between it and the name, so the name is not part of the test.
  if (!text.includes('```') && !text.includes('~~~') && !text.includes(':::')) return text;
  const lines = [...linesOf(text)];
  // Containers first: what a held one holds is then inside one longer fence, which the scan below reads past, so a chart inside
  // it is shown exactly as written and is no second block.
  let held = settleContainers(lines);
  const cited = references ? citedReferencesFence(lines) : undefined;
  if (ownFences(lines)) held = true;
  if (plainFences(lines, (open, word) => word === 'references' && open !== cited)) held = true;
  return held ? lines.join('\n') : text;
}

/** What the parser hands the component: the language to colour it in, the part as written, and Durian's own `as-is` text for it. */
export interface HeldFenceData {
  readonly lang: string;
  readonly body: string;
  readonly generated: string | null;
}

/**
 * The parser half, for ONE message (`heldText` is what {@link holdFences} returned, which Durian is given). No `llm` hook,
 * as with the interactive part: the author's `:::llm` after the fence stays on `block.llm` for the disclosure.
 */
export function heldFenceParseBlocks(heldText: string): readonly BlockDef<HeldFenceData>[] {
  const lines = linesOf(heldText);
  // A held container shows its own lines: what followed its name is read back from the fence it became.
  const containers = Object.entries(CONTAINERS_HELD).map(
    ([word, name]): BlockDef<HeldFenceData> => ({
      name,
      parse: input => {
        const opener = lines[input.line - 1];
        const rest = DURIAN_FENCE.exec(opener ?? '')?.[4] ?? '';
        return {
          lang: 'md',
          body: `:::${word}${rest}\n${input.body}\n:::`,
          generated: durianAsIs(opener, input.body, input.attrs),
        };
      },
    }),
  );
  const walk: BlockDef<HeldFenceData> = {
    name: WALK_HELD,
    parse: input => {
      const opener = lines[input.line - 1];
      const [, , ticks = '', , rest = ''] = DURIAN_FENCE.exec(opener ?? '') ?? [];
      return {
        lang: WALK,
        body: `${ticks}${WALK}${rest}\n${input.body}\n${ticks}`,
        generated: durianAsIs(opener, input.body, input.attrs),
      };
    },
  };
  return [...containers, walk];
}
