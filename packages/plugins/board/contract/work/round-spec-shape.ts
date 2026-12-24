/**
 * THE BOARD WRITES THE FORM, THE LEAD DOES NOT HAVE TO (`round-spec.ts` is what the rounds read). When a make plan is written, the form the
 * rounds need is put on it BEFORE it is stored and shown to the owner, so the text the owner approves is the text the rounds read. A lead
 * that wrote plain prose, bold goal ids or a bare command is not sent back four times for the form.
 *
 * It only ever adds the missing form around the lead's own words; it never changes a word, a meaning or an order:
 *  - a top-level item under `Done when` without a goal id gets the next one (`G3: ...`); `**G1** ...` and `` `G1` ...`` become `G1: ...`;
 *  - a line under `Built check` that is only a command, in ticks or a plain known tool line, becomes `- run: <command>`;
 *  - the same command (or check name) listed twice is ONE line naming the goals of both;
 *  - checks that name no goal at all prove every goal (the strict reading: a goal is proved when every check passed). A goal that no
 *    check names while another check names goals is NOT guessed: the reader refuses it, as it did.
 * What cannot be read without a guess (a sentence among the goals, a check that is prose) is left as written and refused by the reader,
 * every fault at once, with the right line to copy (`copyLines`).
 *
 * Pure: markdown in, markdown and the list of what was done out.
 */
import { roundSpecRefusal } from './round-spec.ts';
import { specSectionLocated, type SpecLocatedLine } from './spec.ts';

export interface ShapedSpec {
  /** The plan in the form the rounds read: the same text as given when nothing needed doing. */
  readonly markdown: string;
  /** What was done, in sentences the lead can read in the task's history. Empty when nothing was. */
  readonly changes: readonly string[];
}

/** What the reader accepts as a goal: the id first (it reads a body wholly in one pair of ticks as what is inside them). */
const GOAL_LEAD = /^G[0-9]+\b/u;
/** A goal id written with emphasis or ticks: `**G1** words`, `**G1:** words`, `` `G1` words``. */
const DECORATED_GOAL = /^(\*\*|__|\*|_|`)(G[0-9]+):?\1[ \t]*[:.)]?[ \t]*(\S.*)$/u;
const ANY_GOAL_ID = /^(?:\*\*|__|\*|_|`)?G([0-9]+)/u;
const WHOLE_TICKS = /^`([^`]+)`$/u;
const CHECK_LINE = /^(run|check)\s*:\s*(\S.*)$/iu;
const PROVES = /^(.*?)\s*\(\s*proves\s+(G[0-9]+(?:\s*,\s*G[0-9]+)*)\s*\)\s*$/iu;
/** A line that is only a command the lead ran by hand: a known tool first, then words that look like arguments, nothing like a sentence. */
const TOOL = /^(?:bun|bunx|npm|npx|pnpm|yarn|node|task|make|cargo|go|pytest|tsc|biome|knip|\.\/\S+|scripts\/\S+)$/u;
const ARGUMENT = /^[A-Za-z0-9_./:=@%+~*-]+$/u;
const SENTENCE_WORDS = new Set([
  'passes',
  'pass',
  'passing',
  'works',
  'green',
  'tests',
  'with',
  'and',
  'the',
  'for',
  'should',
  'must',
  'is',
  'are',
  'ok',
  'then',
  'all',
]);
const MAX_COMMAND_WORDS = 12;

const tickedInside = (body: string): string => WHOLE_TICKS.exec(body)?.[1] ?? body;

const isBareCommand = (body: string): boolean => {
  const words = body.split(/\s+/u);
  const [first, ...rest] = words;
  return (
    first !== undefined &&
    words.length <= MAX_COMMAND_WORDS &&
    TOOL.test(first) &&
    rest.every(word => ARGUMENT.test(word) && !/[.,;:]$/u.test(word) && !SENTENCE_WORDS.has(word.toLowerCase()))
  );
};

interface Check {
  readonly word: string;
  readonly subject: string;
  readonly lead: string;
  readonly index: number;
  readonly source: string;
  proves: string[];
  converted: boolean;
  touched: boolean;
}

/** The checks of a `Built check` as written, in order; a line that is neither a check nor a bare command is not one (the reader refuses it). */
const readChecks = (lines: readonly SpecLocatedLine[], changes: string[]): Check[] => {
  const checks: Check[] = [];
  for (const line of lines) {
    if (line.commented || line.kind === 'detail' || (line.kind === 'item' && !line.top)) continue;
    const lead = line.kind === 'item' ? line.lead : `${/^\s*/u.exec(line.source)?.[0] ?? ''}- `;
    const written = CHECK_LINE.exec(line.body);
    const rest = written?.[2] ?? line.body;
    const converted = written === null;
    if (converted && !(WHOLE_TICKS.test(line.body) || isBareCommand(line.body))) continue;
    const proved = PROVES.exec(rest);
    const subject = (proved?.[1] ?? rest).trim();
    if (converted) changes.push(`wrote \`run:\` before the command ${subject}`);
    checks.push({
      word: written?.[1] ?? 'run',
      subject,
      lead,
      index: line.index,
      source: line.source,
      proves: proved?.[2] === undefined ? [] : proved[2].split(',').map(id => id.trim()),
      converted,
      touched: false,
    });
  }
  return checks;
};

/** The plan with its goals numbered and its checks in the form; `markdown` unchanged when there was nothing to put right. */
export const shapeMakeSpec = (markdown: string): ShapedSpec => {
  const edits = new Map<number, string | null>();
  const changes: string[] = [];

  // `Done when`: every top-level item starts with its goal id.
  const goalLines = specSectionLocated(markdown, 'Done when') ?? [];
  const items = goalLines.filter(
    line => line.kind === 'item' && line.top && !line.commented && line.body.trim() !== '',
  );
  let highest = items.reduce((most, item) => Math.max(most, Number(ANY_GOAL_ID.exec(item.body)?.[1] ?? 0)), 0);
  const goals: string[] = [];
  const numbered: string[] = [];
  const spelled: string[] = [];
  for (const item of items) {
    const plain = tickedInside(item.body);
    const own = GOAL_LEAD.exec(plain) ?? GOAL_LEAD.exec(item.body);
    if (own !== null) {
      goals.push(own[0]);
      continue;
    }
    const decorated = DECORATED_GOAL.exec(item.body);
    if (decorated?.[2] !== undefined && decorated[3] !== undefined) {
      edits.set(item.index, `${item.lead}${decorated[2]}: ${decorated[3]}`);
      goals.push(decorated[2]);
      spelled.push(decorated[2]);
      continue;
    }
    highest += 1;
    const id = `G${String(highest)}`;
    edits.set(item.index, `${item.lead}${id}: ${item.body}`);
    goals.push(id);
    numbered.push(id);
  }
  if (spelled.length > 0) changes.push(`wrote the goal ids of ${spelled.join(', ')} as \`G1: ...\``);
  if (numbered.length > 0) changes.push(`gave the goals without an id their ids: ${numbered.join(', ')}`);

  // `Built check`: every check a `run:` or `check:` line, a repeated one merged, and a check that names no goal proving them all.
  const checks = readChecks(specSectionLocated(markdown, 'Built check') ?? [], changes);
  const seen = new Map<string, Check>();
  const kept: Check[] = [];
  for (const check of checks) {
    const key = `${check.word.toLowerCase()}\u0000${check.subject}`;
    const first = seen.get(key);
    if (first === undefined) {
      seen.set(key, check);
      kept.push(check);
      continue;
    }
    for (const id of check.proves) if (!first.proves.includes(id)) first.proves.push(id);
    first.touched = true;
    edits.set(check.index, null);
    changes.push(`merged the check ${check.subject}, listed twice, into one line`);
  }
  if (goals.length > 0 && kept.length > 0 && kept.every(check => check.proves.length === 0)) {
    for (const check of kept) {
      check.proves = [...goals];
      check.touched = true;
    }
    changes.push('named every goal as proved by every check (no check named a goal)');
  }
  for (const check of kept) {
    if (!check.converted && !check.touched) continue;
    const proves = check.proves.length === 0 ? '' : ` (proves ${check.proves.join(', ')})`;
    edits.set(check.index, `${check.lead}${check.word}: ${check.subject}${proves}`);
  }

  if (edits.size === 0) return { markdown, changes: [] };
  const eol = markdown.includes('\r\n') ? '\r\n' : '\n';
  const lines = markdown.split(/\r?\n/u).flatMap((line, at) => {
    if (!edits.has(at)) return [line];
    const edit = edits.get(at);
    return edit === null || edit === undefined ? [] : [edit];
  });
  return { markdown: lines.join(eol), changes };
};

/** The lines to copy for what the shaper could not put right without a guess, one per line the reader will refuse. */
export const copyLines = (markdown: string): readonly string[] => {
  const out: string[] = [];
  const goals = specSectionLocated(markdown, 'Done when') ?? [];
  let next =
    goals.reduce(
      (most, line) => Math.max(most, line.kind === 'item' ? Number(ANY_GOAL_ID.exec(line.body)?.[1] ?? 0) : 0),
      0,
    ) + 1;
  for (const line of goals)
    if (line.kind === 'prose' && !line.commented) {
      out.push(`- G${String(next)}: ${line.body.slice(0, 120)}`);
      next += 1;
    }
  for (const line of specSectionLocated(markdown, 'Built check') ?? []) {
    if (line.commented || line.kind === 'detail' || (line.kind === 'item' && !line.top)) continue;
    if (CHECK_LINE.test(line.body)) continue;
    const command = /`([^`]+)`/u.exec(line.body)?.[1];
    out.push(`- run: ${command ?? '<the command that shows it>'} (proves G1)`);
  }
  return out.slice(0, 10);
};

export interface ReadyForRounds {
  /** The text to store: the plan in the form. */
  readonly markdown: string;
  readonly changes: readonly string[];
  /** Why the rounds still could not read it (every fault at once, with the lines to copy), or `undefined` when they can. */
  readonly refusal: string | undefined;
}

/** A make plan put in the form, and what is still wrong with it after that. */
export const readyForRounds = (markdown: string): ReadyForRounds => {
  const shaped = shapeMakeSpec(markdown);
  const refusal = roundSpecRefusal(shaped.markdown);
  if (refusal === undefined) return { ...shaped, refusal: undefined };
  const lines = copyLines(shaped.markdown);
  return {
    ...shaped,
    refusal:
      lines.length === 0
        ? refusal
        : `${refusal}\nLines to copy for what could not be written without a guess:\n${lines.join('\n')}`,
  };
};
