import type { BlockDef } from 'durian-markdown';
import { citedReferencesFence } from '../../contract/cited-references.ts';
import { DURIAN_FENCE, durianCloser, durianFences, plainFences } from '../../contract/durian-fences.ts';
import { linesOf } from './fence-boundaries.ts';
import { durianAsIs } from './fy-render-parse.ts';

/**
 * THE PARSER HALF OF THE PARTS HELD AS THE CODE THEY ARE, BEFORE DURIAN READS THEM (the renderer half, and the reasons, are
 * `held-fences.tsx`). No React in this file: it runs inside the Durian worker (`durian-worker.ts`) as well as in a unit test.
 *
 * THE WHOLE DEFENCE IS THAT THE PART IS NEVER READ BY DURIAN. Every fence Durian's own line scan would read as one of
 * these parts (any depth: top level, `:::tabs`, `:::accordion`, `:::human`, `:::llm`) has its fence word renamed to a host
 * block of ours, which Durian carries as data. It stays a PART to Durian, so an author's `:::llm` after it still attaches
 * (after a plain code fence Durian would refuse the whole message).
 */

/** The fence words held, and the host block each is renamed to. */
const HELD: Readonly<Record<string, string>> = {
  chart: 'fy-chart-held',
  codewalk: 'fy-codewalk-held',
  animation: 'fy-animation-awaiting',
};

/**
 * A `:::tabs` OR `:::accordion` CONTAINER IS HELD AS CODE TOO (r12 H11a), and is not a fence word: Durian reads it from its
 * own line scan (`:::` then the name, spaces allowed between, at column 0 to the next `:::`, a fence inside it skipped), so
 * {@link holdFences} finds it the same way and turns it into ONE fence of the host block for its name, which stays a part
 * to Durian (an author's `:::llm` after it still attaches). Its source, the opening and `:::` lines included, is what the
 * reader sees.
 */
const CONTAINERS_HELD: Readonly<Record<string, string>> = { tabs: 'fy-tabs-held', accordion: 'fy-accordion-held' };

const CONTAINER_OPEN = /^:::\s*([a-z][a-z0-9-]*)(.*)$/u;
const CONTAINER_CLOSE = /^:::\s*$/u;

/** The line that closes the container opened at `open`, read as Durian does (a fence inside is skipped); -1 when Durian refuses it. */
function containerClose(lines: readonly string[], open: number): number {
  for (let at = open + 1; at < lines.length; at++) {
    const line = lines[at] ?? '';
    const fence = DURIAN_FENCE.exec(line)?.[2];
    if (fence !== undefined) {
      const close = durianCloser(lines, at, fence);
      if (close > 0) {
        at = close;
        continue;
      }
    }
    if (CONTAINER_CLOSE.test(line)) return at;
    if (CONTAINER_OPEN.test(line)) return -1;
  }
  return -1;
}

/** The held containers (`:::tabs`, `:::accordion`) of a message as Durian's own line scan finds them: top level only (containers do not nest). */
function heldContainers(
  lines: readonly string[],
): readonly { readonly open: number; readonly close: number; readonly name: string }[] {
  const found: { open: number; close: number; name: string }[] = [];
  for (let at = 0; at < lines.length; at++) {
    const line = lines[at] ?? '';
    const fence = DURIAN_FENCE.exec(line)?.[2];
    if (fence !== undefined) {
      const close = durianCloser(lines, at, fence);
      if (close < 0) break;
      at = close;
      continue;
    }
    const open = CONTAINER_OPEN.exec(line);
    if (open === null) continue;
    const close = containerClose(lines, at);
    if (close < 0) break;
    const name = open[1] ?? '';
    if (Object.hasOwn(CONTAINERS_HELD, name)) found.push({ open: at, close, name });
    at = close;
  }
  return found;
}

/** Every held container of `lines` as one fence of its host block in {@link CONTAINERS_HELD}, longer than any run of backticks inside it. Line numbers do not move. */
function holdContainers(lines: string[]): boolean {
  const containers = heldContainers(lines);
  for (const { open, close, name } of containers) {
    let longest = 2;
    for (let at = open + 1; at < close; at++)
      for (const run of (lines[at] ?? '').matchAll(/`+/gu)) longest = Math.max(longest, run[0].length);
    const ticks = '`'.repeat(longest + 1);
    lines[open] = `${ticks}${CONTAINERS_HELD[name]}${CONTAINER_OPEN.exec(lines[open] ?? '')?.[2] ?? ''}`;
    lines[close] = ticks;
  }
  return containers.length > 0;
}

/** Every held fence word and the host block it is renamed to, for the renderer half to draw as code (a container is shown as Markdown source). */
export const HELD_BLOCKS: readonly (readonly [string, string])[] = [
  ...Object.entries(HELD),
  ...Object.values(CONTAINERS_HELD).map(name => ['md', name] as const),
];

/** The containers Durian knows. Any other `:::name` (`:::note`, a documentation site's own) is refused by Durian with an error block that hides its words. */
const KNOWN_CONTAINERS: ReadonlySet<string> = new Set(['human', 'llm', 'tabs', 'accordion']);

/**
 * A `:::name` DURIAN DOES NOT KNOW IS ORDINARY TEXT (review of PR 4301, everywhere Durian draws, the chat too): its opening and closing
 * lines get a backslash, so Durian does not see a container and the block's words stay Markdown. Read the way Durian reads (a fence
 * holds a `:::` line as text); the known containers are not touched. Line numbers do not move.
 */
function plainContainers(lines: string[]): boolean {
  let any = false;
  let inside = false;
  for (let at = 0; at < lines.length; at++) {
    const line = lines[at] ?? '';
    const fence = DURIAN_FENCE.exec(line)?.[2];
    if (fence !== undefined) {
      const close = durianCloser(lines, at, fence);
      if (close > 0) at = close;
      continue;
    }
    const open = CONTAINER_OPEN.exec(line);
    if (open !== null) {
      inside = !KNOWN_CONTAINERS.has(open[1] ?? '');
      if (inside) lines[at] = `\\${line}`;
    } else if (inside && CONTAINER_CLOSE.test(line)) {
      lines[at] = `\\${line}`;
      inside = false;
    } else continue;
    any = any || (lines[at] ?? '') !== line;
  }
  return any;
}

/**
 * `text` with every fence Durian reads as a held part renamed to its host block; `text` itself when it holds none. It reads
 * the fences the way Durian does (its own pattern and its own line scan), so it holds exactly the ones Durian would
 * evaluate, whatever CommonMark makes of them. Line numbers do not move.
 *
 * A fence word Durian made a part of since 0.6.2 stays the plain code block it was (`contract/durian-fences.ts`), and so does a
 * `references` fence the text cites nothing from (`contract/cited-references.ts`), or every one of them when `references` is false.
 */
export function holdFences(text: string, references = true): string {
  // `:::` alone is the container test: Durian allows spaces between it and the name, so the name is not part of the test.
  if (!text.includes('```') && !text.includes('~~~') && !text.includes(':::')) return text;
  const lines = [...linesOf(text)];
  // Containers first: what one holds is then inside one longer fence, which the scan below reads past, so a chart inside
  // it is shown exactly as written and is no second block.
  let held = holdContainers(lines);
  if (plainContainers(lines)) held = true;
  const cited = references ? citedReferencesFence(lines) : undefined;
  if (plainFences(lines, (open, word) => word === 'references' && open !== cited)) held = true;
  for (const { open } of durianFences(lines)) {
    const parts = DURIAN_FENCE.exec(lines[open] ?? '');
    const word = parts?.[3];
    const name = word !== undefined && Object.hasOwn(HELD, word) ? HELD[word] : undefined;
    if (parts === null || name === undefined) continue;
    const before = parts[0].length - (parts[3]?.length ?? 0) - (parts[4]?.length ?? 0);
    lines[open] = `${parts[0].slice(0, before)}${name}${parts[4] ?? ''}`;
    held = true;
  }
  return held ? lines.join('\n') : text;
}

/** What the parser hands the component: the fence body as written, and Durian's own `as-is` text for it. */
export interface HeldFenceData {
  readonly body: string;
  readonly generated: string | null;
}

/**
 * The parser half, for ONE message (`heldText` is what {@link holdFences} returned, which Durian is given). No `llm` hook,
 * as with `fy-render`: the author's `:::llm` after the fence stays on `block.llm` for the disclosure.
 */
export function heldFenceParseBlocks(heldText: string): readonly BlockDef<HeldFenceData>[] {
  const lines = linesOf(heldText);
  const asHeld = Object.values(HELD).map(
    (name): BlockDef<HeldFenceData> => ({
      name,
      parse: input => ({ body: input.body, generated: durianAsIs(lines[input.line - 1], input.body, input.attrs) }),
    }),
  );
  // A held container shows its own lines: what followed its name is read back from the fence it became.
  const containers = Object.entries(CONTAINERS_HELD).map(
    ([word, name]): BlockDef<HeldFenceData> => ({
      name,
      parse: input => {
        const opener = lines[input.line - 1];
        const rest = DURIAN_FENCE.exec(opener ?? '')?.[4] ?? '';
        return {
          body: `:::${word}${rest}\n${input.body}\n:::`,
          generated: durianAsIs(opener, input.body, input.attrs),
        };
      },
    }),
  );
  return [...asHeld, ...containers];
}
