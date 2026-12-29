import type { JsonValue } from '@ferretry/std';
import { hasHidden, REQUEST_SHOWN_LIMIT, type RunnerRequestAnswer } from '@ferretry/core-ferrets/contract';
import { refusedMeta } from './meta.ts';
import type { ChatYes, PermissionParams } from '../../contract/index.ts';

/**
 * AN AGENT'S `session/request_permission`, AS THE CARD A PERSON ANSWERS.
 *
 * The agent offers options by kind. Only the one-time ones are ever put to a person: an `allow_always` or `reject_always`
 * would persist in the agent's own home, so it is neither offered nor ever chosen. The one longer yes there is (`chat`: writing in one project
 * while this agent runs) is the daemon's own: the agent is told its one-time allow, and only the run file knows more. A person's "deny" is the agent's
 * `reject_once`, or — when it offered none — a cancel of the request. Nothing here answers for a person.
 *
 * WHOLE OR ONLY DENY. A person may allow only what the card shows whole, exactly as it will run: the card's `what` is the whole input
 * (up to `REQUEST_SHOWN_LIMIT` characters, after masking), or there is NO allow row at all. Never "…" with Allow. A mask that hides a part (a
 * secret) is no cut: it is said by the mask itself and Allow stays. An ACP ferret has no terminal, so a request that cannot be shown
 * whole is only denied, with a sentence that says why and names no terminal (the runner writes it: it knows it has none).
 *
 * Pure and total: the request in, the held request out.
 */

export type Choice =
  | {
      readonly kind: 'option';
      readonly optionId: string;
      readonly label: string;
      readonly mapped: 'allow' | 'deny';
      readonly chat?: true;
    }
  | { readonly kind: 'cancel'; readonly label: string; readonly mapped: 'deny' };

/** A request the runner holds until a person (or the agent's end) settles it. */
export interface HeldRequest {
  /** The agent's own JSON-RPC id for the request: what the answer is addressed to. */
  readonly rpcId: string | number;
  /** The card's id: fresh for EACH held request (never derived from its content), so it names this ferret's this request only. */
  readonly requestId: string;
  readonly toolTitle: string;
  /** The ferret's own opaque id of the tool call (what its records carry, never the agent's raw id): a later word of THAT tool, found by the same id, says the agent went on. */
  readonly toolKey: string;
  /** The ids and words the card shows, numbered 1..n in order: `number - 1` indexes this. */
  readonly choices: readonly Choice[];
  /** The request as the permission card's wire reads it (`PermissionRequestSchema`). */
  readonly view: JsonValue;
  /** The request could not be shown whole: it has no allow row, and an allow is refused here too. */
  readonly denyOnly: boolean;
  /** The project the longer yes on this card is for; absent when there is none on it. */
  readonly chat?: ChatYes;
}

const ACTIONS: Readonly<Record<string, 'run' | 'read' | 'edit' | 'fetch' | 'use'>> = {
  read: 'read',
  search: 'read',
  edit: 'edit',
  delete: 'edit',
  move: 'edit',
  execute: 'run',
  fetch: 'fetch',
  other: 'use',
};

const bounded = (text: string, max: number): string => (text.length <= max ? text : `${text.slice(0, max - 1)}…`);

const WHAT_MAX = REQUEST_SHOWN_LIMIT;
const DETAIL_MAX = 300;
const TITLE_MAX = 120;
/** A field of an edit this short is SHOWN (`mode: replace`); a longer one is only named, with its length. */
const SHORT_FIELD = 80;

/** The two reasons a request cannot be shown whole, each with the sentence the card says (no terminal named). */
const WHY = {
  long: 'The whole request is too long to show here, so it can only be denied. Ask the ferret to put it into a file, or to do it in smaller steps.',
  hidden:
    'The request holds a character that cannot be seen here, so it can only be denied. Ask the ferret to do it in plain text.',
  unsaid: 'The program did not say what it wants to do, so it can only be denied.',
} as const;
type Why = keyof typeof WHY;

/** A hidden character as text (`\u202E`), so a person sees what is there; every other character as it is. */
const escaped = (text: string): string =>
  [...text]
    .map(char => {
      if (!hasHidden(char)) return char;
      const code = char.codePointAt(0) ?? 0;
      const hex = code.toString(16).toUpperCase();
      return code > 0xffff ? `\\u{${hex}}` : `\\u${hex.padStart(4, '0')}`;
    })
    .join('');

/** Line breaks as text, so a path that holds one is read as one path. */
const escapedBreaks = (text: string): string => text.replaceAll('\r', '\\r').replaceAll('\n', '\\n');

/** What the card shows of a tool's input, and why it could not be whole when it could not. */
interface Shown {
  readonly what?: string;
  readonly detail?: string;
  readonly why?: Why;
}

/** A text as the card would show it: whole, or (when it holds a hidden character or is too long) only as much as can be told, with the reason. */
function judged(masked: string, max: number): { readonly text: string; readonly why?: Why } {
  if (hasHidden(masked)) return { text: bounded(escaped(masked), max), why: 'hidden' };
  if (masked.length > max) return { text: bounded(masked, max), why: 'long' };
  return { text: masked };
}

/** The kinds whose input is a path (and, often, a text): shown as the path, the short fields, and the length of the text. */
const PATH_KINDS: ReadonlySet<string> = new Set(['read', 'edit', 'delete', 'move']);
/** A key that names where: the one called `path` is shown bare, any other with its name (`from: …`). */
const PLAIN_PATH_KEY = /^(path|paths|file|files|file_path|filePath|filepath|filename|uri|uris)$/iu;
const PATH_KEY =
  /^(path|paths|file|files|file_path|filePath|filepath|filename|uri|uris|source|destination|src|dest|dst|from|to|oldPath|newPath|old_path|new_path|target)$/iu;

/** The fields that ARE the text of an edit (what it replaces, what it writes, a diff): named with their length, never shown, however short. */
const TEXT_KEY =
  /^(old|new|old_?string|new_?string|old_?text|new_?text|old_?content|new_?content|content|contents|text|diff|patch|replacement|body|data)$/iu;

/**
 * A path kind is the program's word. A field that is a command or an address (`command`, `url`, `shell_command`, `execArgs`) in its
 * input means the request does more than its kind says: it is read as a tool USE, the whole input shown, the tool named.
 */
const TOOL_WORDS: ReadonlySet<string> = new Set(['command', 'cmd', 'args', 'script', 'shell', 'exec', 'url', 'env']);
const wordsOf = (key: string): string[] =>
  key
    .replace(/([a-z0-9])([A-Z])/gu, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/u)
    .filter(word => word !== '');
/** How deep into an input the look for such a field goes; below it the input is not looked at any further and is read as a use. */
const TOOL_FIELD_DEPTH = 4;
/** Objects and lists inside the input are looked into too (`options: { command: 'x' }`); one nested deeper than the bound is read as a use, the safer reading. */
function hasToolField(input: unknown, depth = 0): boolean {
  if (depth > TOOL_FIELD_DEPTH) return true;
  if (Array.isArray(input)) return input.some(item => hasToolField(item, depth + 1));
  if (!isRecord(input)) return false;
  return Object.entries(input).some(
    ([key, inner]) => wordsOf(key).some(word => TOOL_WORDS.has(word)) || hasToolField(inner, depth + 1),
  );
}

/** One field of an input as text, and whether it is short enough to be shown. */
function fieldText(value: unknown): { readonly text: string; readonly short: boolean } {
  const text = typeof value === 'string' ? value : (JSON.stringify(value) ?? String(value));
  return { text, short: text.length <= SHORT_FIELD && !text.includes('\n') };
}

/** Said about a secret mask that took a part of a path: the person is told, never left to wonder. */
const MASKED_PART = 'a part is hidden because it looks like a secret';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

/** What the agent says about its own command, and how long it may take: no part of what runs. */
const isRemark = (key: string, value: unknown): boolean =>
  (key === 'description' && typeof value === 'string') ||
  (/^timeout(?:S|Ms)?$/u.test(key) && typeof value === 'number');

/**
 * A run's input that is a command and plain fields: the command bare, exactly as it runs, and each other field by its name beside it
 * (`workdir: /work`). Any other shape (no `command`, a field of several lines or with more fields in it, more than there is `room` for)
 * stays the whole input.
 */
function commandOf(input: unknown, room: number): { readonly command: string; readonly beside?: string } | undefined {
  if (!isRecord(input)) return undefined;
  const { command, ...rest } = input;
  if (typeof command !== 'string' || command.trim() === '') return undefined;
  const fields = Object.entries(rest).filter(([key, value]) => !isRemark(key, value));
  if (fields.some(([, value]) => value !== null && typeof value === 'object')) return undefined;
  const beside = fields.map(([key, value]) => `${escapedBreaks(key)}: ${fieldText(value).text}`).join(', ');
  if (beside.length > room || /[\r\n]/u.test(beside)) return undefined;
  return { command, ...(beside === '' ? {} : { beside }) };
}

/** The paths a request names OUTSIDE its raw input: ACP lets a program send them as `locations`, or as the path of a diff in `content`. */
function toolPaths(toolCall: Readonly<Record<string, unknown>>): string[] {
  const found: string[] = [];
  const locations = toolCall['locations'];
  if (Array.isArray(locations))
    for (const location of locations)
      if (isRecord(location) && typeof location['path'] === 'string' && location['path'] !== '')
        found.push(location['path']);
  const content = toolCall['content'];
  if (Array.isArray(content))
    for (const block of content)
      if (isRecord(block) && block['type'] === 'diff' && typeof block['path'] === 'string' && block['path'] !== '')
        found.push(block['path']);
  return found;
}

const chars = (value: unknown): number => (typeof value === 'string' ? value.length : 0);

/** What a request sends in `content` besides the input: named with its size and never shown, so nothing is silent. */
function alsoSent(toolCall: Readonly<Record<string, unknown>>, withPlaces: boolean): string | undefined {
  const content = toolCall['content'];
  const parts: string[] = [];
  // For a path kind the places ARE the paths of the request; on any other kind they are something else it says, so they are named.
  if (withPlaces) {
    const places = placesOf(toolCall);
    if (places.length > 0) parts.push(`locations ${places.join(', ')}`);
  }
  if (Array.isArray(content))
    for (const block of content) {
      if (!isRecord(block)) parts.push('something (not shown)');
      else if (block['type'] === 'diff')
        parts.push(
          `a diff of ${escapedBreaks(String(block['path'] ?? 'a file'))} (old ${chars(block['oldText'])}, new ${chars(block['newText'])} characters) (not shown)`,
        );
      else if (block['type'] === 'terminal') parts.push('a terminal (not shown)');
      else {
        const inner = block['content'];
        if (block['type'] === 'content' && isRecord(inner) && inner['type'] === 'text')
          parts.push(`a text of ${chars(inner['text'])} characters (not shown)`);
        else parts.push(`something of type ${escapedBreaks(String(block['type'] ?? 'unknown'))} (not shown)`);
      }
    }
  return parts.length === 0 ? undefined : `also sent: ${parts.join('; ')}`;
}

/** The places `locations` names, each with its line when it gives one, line breaks written out. */
function placesOf(toolCall: Readonly<Record<string, unknown>>): string[] {
  const locations = toolCall['locations'];
  if (!Array.isArray(locations)) return [];
  const places: string[] = [];
  for (const location of locations)
    if (isRecord(location) && typeof location['path'] === 'string' && location['path'] !== '')
      places.push(
        escapedBreaks(location['path']) + (typeof location['line'] === 'number' ? ` line ${location['line']}` : ''),
      );
  return places;
}

/**
 * A path-kind request: the path(s) whole in `what` (from the input, `locations`, or a diff); every other SHORT field shown beside them
 * (`mode: replace, line: 12`); a text (old, new, content, a diff) named with its length; what else was sent named too. No path found,
 * or a long field nobody knows (it could hold anything), is NOT whole.
 */
function pathShown(
  input: unknown,
  extraPaths: readonly string[],
  tool: string,
  also: string | undefined,
  mask: (text: string) => string,
): Shown {
  const paths: string[] = [];
  const shortFields: string[] = [];
  const longFields: string[] = [];
  let unknownLong = false;
  if (typeof input === 'string') {
    if (input.trim() !== '') paths.push(input);
  } else if (isRecord(input)) {
    for (const [key, value] of Object.entries(input)) {
      if (
        PATH_KEY.test(key) &&
        (typeof value === 'string' || (Array.isArray(value) && value.every(item => typeof item === 'string')))
      ) {
        for (const item of typeof value === 'string' ? [value] : (value as string[]))
          paths.push(PLAIN_PATH_KEY.test(key) ? item : `${escapedBreaks(key)}: ${item}`);
        continue;
      }
      const field = fieldText(value);
      if (field.short && !TEXT_KEY.test(key)) shortFields.push(`${escapedBreaks(key)}: ${escapedBreaks(field.text)}`);
      else {
        longFields.push(`${escapedBreaks(key)} ${field.text.length}`);
        // Only the fields that are the text of an edit may be named by their length; any other long one could hold a command.
        if (!TEXT_KEY.test(key)) unknownLong = true;
      }
    }
  }
  for (const extra of extraPaths) if (!paths.includes(extra)) paths.push(extra);
  // A path with a line break in it would draw as two paths: it is a character nobody should have to guess at.
  if (paths.some(path => /[\r\n]/u.test(path)))
    return { what: bounded(escapedBreaks(mask(paths.join('\n'))), WHAT_MAX), why: 'hidden' };
  const maskedWhat = paths.length === 0 ? undefined : mask(paths.join('\n'));
  const masked = maskedWhat !== undefined && maskedWhat !== paths.join('\n');
  const detailParts = [
    `Tool: ${tool}`,
    shortFields.length === 0 ? undefined : shortFields.join(', '),
    longFields.length === 0 ? undefined : `${longFields.join(', ')} characters, not shown`,
    also,
    masked ? MASKED_PART : undefined,
  ].filter(part => part !== undefined);
  const shown = judgedShown(maskedWhat, detailParts.length === 0 ? undefined : mask(detailParts.join('; ')));
  if (shown.why !== undefined) return shown;
  if (maskedWhat === undefined) return { ...shown, why: 'unsaid' };
  return unknownLong ? { ...shown, why: 'long' } : shown;
}

/** The two shown texts of a request, each judged: any part that is hidden or too long makes the request not whole. */
function judgedShown(what: string | undefined, detail: string | undefined): Shown {
  const w = what === undefined ? undefined : judged(what, WHAT_MAX);
  const d = detail === undefined ? undefined : judged(detail, DETAIL_MAX);
  const why = w?.why === 'hidden' || d?.why === 'hidden' ? 'hidden' : (w?.why ?? d?.why);
  return {
    ...(w === undefined ? {} : { what: w.text }),
    ...(d === undefined ? {} : { detail: d.text }),
    ...(why === undefined ? {} : { why }),
  };
}

/**
 * Every other kind: its input is the whole of what is shown. No input at all (a title alone) is not said: the person is not asked to
 * allow what nobody told them. A tool USE (a kind this list has no word for) names the tool on the card, because the input alone does
 * not say which tool gets it.
 */
function otherShown(
  tool: string | undefined,
  run: boolean,
  input: unknown,
  also: string | undefined,
  mask: (text: string) => string,
): Shown {
  const bare = run ? commandOf(input, DETAIL_MAX - (also?.length ?? 0) - 4) : undefined;
  const beside = [bare?.beside, also].filter(part => part !== undefined).join('; ');
  // A run's detail is the pane's shape: what the agent said, an empty line, what the harness says. The runner has said nothing as the
  // agent, so its line stands in the SECOND slot (an empty first paragraph): the card draws it plain, by where it stands, not by its words.
  const detail = run
    ? beside === ''
      ? ''
      : `\n\n${beside}`
    : [tool === undefined ? undefined : `Tool: ${tool}`, also].filter(part => part !== undefined).join('; ');
  const said = bare?.command ?? input;
  const text =
    said === undefined || said === null ? '' : typeof said === 'string' ? said : (JSON.stringify(said) ?? '');
  const masked = mask(text);
  const shown = judgedShown(masked.trim() === '' ? undefined : masked, detail === '' ? undefined : mask(detail));
  return shown.what === undefined && shown.why === undefined ? { ...shown, why: 'unsaid' } : shown;
}

/**
 * The sentence that says why Auto asks, before what else is said beside the request. A run's stands where the harness speaks (the second slot, see
 * `otherShown`). What the program sent is never cut for it: with no room for both, that stays and the sentence goes.
 */
function withReason(because: string | undefined, detail: string, run: boolean): string {
  if (because === undefined) return detail;
  const lead = run ? `\n\n${because}` : because;
  const rest = detail.trim();
  const both = rest === '' ? lead : `${lead} ${rest}`;
  return both.length <= DETAIL_MAX ? both : detail;
}

/** The longer yes as its button says it: what it does, and under it the one folder, whole. `undefined` when that cannot be shown as it is. */
function chatLabel({ folder }: ChatYes, mask: (text: string) => string): string | undefined {
  const label = `Allow in ${folder.slice(folder.lastIndexOf('/') + 1)} for this chat\nWriting in ${folder} only`;
  return label.length > 300 || hasHidden(folder) || folder.includes('\n') || mask(label) !== label ? undefined : label;
}

export function holdRequest(
  rpcId: string | number,
  /** A value never used before by any request: the caller's own (16 random hex digits, the card id's format). The id a person's answer must carry. */
  requestId: string,
  params: PermissionParams,
  harness: string,
  mask: (text: string) => string,
  /** The ferret's opaque id of this request's tool call: the runner's `correlateTool` of the agent's id. */
  toolKey: string,
  /** Why Auto asks for this one: a fixed sentence of the harness, said first beside the request. */
  because?: string,
  /** The project a person may let it write in for longer. */
  offered?: ChatYes,
): HeldRequest {
  const { toolCall, options } = params;
  const oneTime = options.filter(option => option.kind === 'allow_once' || option.kind === 'reject_once');
  const rawTitle = (toolCall.title ?? toolCall.kind ?? 'tool call').trim() || 'tool call';
  const title = bounded(rawTitle, TITLE_MAX);
  const maskedTitle = mask(rawTitle);
  const extra = toolCall as Readonly<Record<string, unknown>>;
  const flatTitle = escapedBreaks(maskedTitle);
  // A path kind is only the program's word: with a command or an address among its fields it is read as a tool USE, the whole input shown.
  const isPathKind = toolCall.kind !== undefined && PATH_KINDS.has(toolCall.kind);
  const pathKind = isPathKind && !hasToolField(toolCall.rawInput);
  const readAs = isPathKind && !pathKind ? 'use' : (ACTIONS[toolCall.kind ?? 'other'] ?? 'use');
  const shown = pathKind
    ? pathShown(toolCall.rawInput, toolPaths(extra), flatTitle, alsoSent(extra, false), mask)
    : otherShown(
        readAs === 'use' ? flatTitle : undefined,
        readAs === 'run',
        toolCall.rawInput,
        alsoSent(extra, true),
        mask,
      );
  // The title and the words of the rows come from the program too: a character nobody sees there, or a title that was cut, is no
  // better than one in the input.
  const labelHidden = oneTime.some(option => hasHidden(mask(option.name)));
  const why: Why | undefined =
    shown.why === 'hidden' || hasHidden(maskedTitle) || labelHidden
      ? 'hidden'
      : // A run's title is not on the card: its command is. Any other kind is known by its title, so one that was cut is not whole.
        shown.why === 'long' || (rawTitle.length > TITLE_MAX && readAs !== 'run')
        ? 'long'
        : shown.why;
  const denyOnly = why !== undefined;
  const choices: Choice[] = oneTime
    .filter(option => !denyOnly || option.kind === 'reject_once')
    .map(option => ({
      kind: 'option',
      optionId: option.optionId,
      label: bounded(option.name, 300),
      mapped: option.kind === 'allow_once' ? 'allow' : 'deny',
    }));
  const longer = offered === undefined || denyOnly ? undefined : chatLabel(offered, mask);
  const once = choices.findIndex(choice => choice.mapped === 'allow');
  const first = choices[once];
  // Beside the one-time yes, never in its place.
  const chat = longer === undefined || first?.kind !== 'option' ? undefined : offered;
  if (chat !== undefined && longer !== undefined && first?.kind === 'option')
    choices.splice(once + 1, 0, { ...first, label: longer, chat: true });
  // A person must be able to refuse, and a card has at least two rows: a cancel stands in for a refusal the agent did not offer.
  if (!choices.some(choice => choice.mapped === 'deny'))
    choices.push({ kind: 'cancel', label: 'Deny', mapped: 'deny' });
  if (choices.length < 2) choices.push({ kind: 'cancel', label: 'Cancel', mapped: 'deny' });
  const tool = denyOnly ? escaped(flatTitle) : flatTitle;
  const own = shown.detail === undefined ? '' : denyOnly ? bounded(escaped(shown.detail), DETAIL_MAX) : shown.detail;
  const detail = withReason(because, own, readAs === 'run' && !denyOnly);
  const view: JsonValue = {
    id: requestId,
    harness,
    tool: bounded(tool, TITLE_MAX) || 'tool call',
    // A kind this list has no word for is a tool USE, shown with its whole input. A request that cannot be shown whole is `other`: the
    // card draws what there is as text and offers no allow (and the words below say why, with no terminal in them).
    action: denyOnly ? 'other' : readAs,
    ...(shown.what === undefined ? {} : { what: shown.what }),
    // On a deny-only card the detail stays: the reason for a refusal may stand there (escaped, like everything else shown).
    ...(detail === '' ? {} : { detail }),
    question: why === undefined ? bounded(`Allow ${flatTitle}?`, 300) : WHY[why],
    options: choices.map((choice, index) => ({
      number: index + 1,
      label:
        choice.kind === 'option' && choice.chat === true
          ? choice.label
          : bounded(
              escapedBreaks(
                denyOnly ? escaped(mask(choice.label) || choice.label) : mask(choice.label) || choice.label,
              ),
              300,
            ),
      kind: choice.kind === 'option' && choice.chat === true ? 'allow-always' : choice.mapped,
    })),
    selected: 1,
  };
  return {
    rpcId,
    requestId,
    toolTitle: title,
    toolKey,
    choices,
    view,
    denyOnly,
    ...(chat === undefined ? {} : { chat }),
  };
}

/** The choice a person's answer names, or `invalid_choice` when it names no row the card showed. */
export function choiceOf(held: HeldRequest, answer: RunnerRequestAnswer): Choice | 'invalid_choice' {
  if (answer.kind === 'deny') return held.choices.find(choice => choice.mapped === 'deny') ?? 'invalid_choice';
  const chosen = held.choices[answer.number - 1];
  // A request that could not be shown whole has no allow row: an allow sent by hand for it is refused here, not only left off the card.
  if (chosen === undefined || (held.denyOnly && chosen.mapped === 'allow')) return 'invalid_choice';
  // The longer yes is given on a paired device alone, as every longer yes.
  if (chosen.kind === 'option' && chosen.chat === true && answer.fromDevice !== true) return 'invalid_choice';
  return chosen;
}

/** The JSON-RPC result that carries a choice back to the agent. */
export const outcomeOf = (choice: Choice): JsonValue =>
  choice.kind === 'option'
    ? { outcome: { outcome: 'selected', optionId: choice.optionId } }
    : { outcome: { outcome: 'cancelled' } };

/** The same for the question it answers: where the card could only be denied, the no says why, in the words the person read. */
export function answerTo(held: HeldRequest, choice: Choice): JsonValue {
  const answer = outcomeOf(choice) as { readonly outcome: JsonValue };
  const said = (held.view as { readonly question?: JsonValue } | null)?.question;
  return held.denyOnly && typeof said === 'string' ? { ...answer, ...refusedMeta(said) } : answer;
}

/** The agent's one-time no. `undefined` when it offered none. */
export const rejectOnce = (params: PermissionParams): string | undefined =>
  params.options.find(option => option.kind === 'reject_once')?.optionId;

/** The no that nobody was asked for, with the sentence the ferret reads. */
export const refusal = (optionId: string, why: string): JsonValue => ({
  outcome: { outcome: 'selected', optionId },
  ...refusedMeta(why),
});

/** The agent's one-time allow, for a launch that took `allow-once`: never an `always`. `undefined` when it offered none. */
export const allowOnce = (params: PermissionParams): string | undefined =>
  params.options.find(option => option.kind === 'allow_once')?.optionId;
