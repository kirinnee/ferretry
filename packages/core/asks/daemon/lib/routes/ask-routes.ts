import { createHash } from 'node:crypto';
import { type ApiActor, ferretOf, isHumanAdminActor, parseActor } from '@ferretry/core-gate/contract';
import { clipText } from '../../../contract/v2/text.ts';
import { describedOptions } from '../agenda/option-words.ts';
import {
  answerWhenChanged,
  type ApiResponse,
  type CallContext,
  decodeParameter,
  jsonResponse,
  NoEffectError,
  queryValue,
  type RouteHandler,
} from '@ferretry/kernel/contract';
import { InstantSchema } from '@ferretry/std';
import { z, ZodError } from 'zod';
import {
  type AgendaActionRequest,
  AgendaActionRequestSchema,
  AgendaIdSchema,
  type AgendaItem,
  type AgendaSnapshot,
  isMachineAgendaId,
  MAX_AGENDA_TABS,
  readsAgendaHeaders,
  type ResolvedAgendaItem,
} from '../../../contract/index.ts';
import { agendaListSnapshot, listedBoard } from '../../../contract/snapshot/agenda-list.ts';
import { ANSWER_ON_ITEM } from '../../../contract/snapshot/agenda-message.ts';
import {
  AgendaConversationPageSchema,
  AgendaConversationQuerySchema,
  type AgendaVersionList,
} from '../../../contract/snapshot/agenda-versions.ts';
import {
  AskConflictError,
  AskForbiddenError,
  type AskRow,
  encodeOffset,
  AskNotFoundError,
  AskQueryError,
  AskRefusedError,
  DEFAULT_HOW_TO_RESOLVE,
  LINKS_TAB_NAME,
  linksText,
  MAX_CONTEXT,
  MAX_WHY,
  NOTICE_BUZZ_URGENCY,
  RaiseKeySchema,
  toldKey,
  WARDEN_RAISER,
  AskDocumentSchema,
  answerOfResponse,
  answerSendId,
  requestAnswerId,
  type AskKind,
  type RaiseInput,
  shownNoMore,
  type AskId,
  AskIdSchema,
  isOwner,
} from '../../../contract/v2/index.ts';
import { lintAgendaWriting } from '../agenda/writing-lint.ts';
import type { AsksService } from '../service.ts';
import { AskUnavailableError } from '../store/ports.ts';
import type { AskDb } from '../store/rows.ts';
import { type AgendaOn, refuseWhileOff } from '../agenda-off.ts';
import {
  fieldLines,
  optionLines,
  type RaisedWords,
  type RefuseRaise,
  raiseRefusal,
  wordsOfParts,
} from '../background-raise.ts';
import type { SubFerretDirectory } from '../sub-ferret/index.ts';
import { parseBody } from './body.ts';
import { openItems } from './open-items.ts';
import { type Dismissers, itemOf, resolvedOf, snapshotOf } from './project.ts';
import { NOT_ABOVE } from '../topics/closing-items.ts';
import { asTypist, type TypedIn, typedCalls } from './typed-calls.ts';
import { type Cover, coverOf, type FerretReach, onBoard, projectedRow } from './visibility.ts';

/** The actions of the old board that no longer exist: refused before any handler (the schema still names some of them). */
const REMOVED_ACTIONS: ReadonlySet<string> = new Set([
  'edit',
  'progress',
  'needs-info',
  'discuss',
  'surface',
  'rest',
  'log',
  'merge',
  'split',
]);

/** What the routes read of the daemon beyond the store: who exists, who leads whom, the focus task. */
export interface AskRouteContext {
  readonly sessions: { has(ferret: string): Promise<boolean> };
  readonly subFerrets: SubFerretDirectory;
  readonly focus: { focusOf(ferret: string): Promise<{ readonly id: string } | null> };
  readonly reach: FerretReach;
  /** The ferret in whose terminal a call was typed: what is written there is its own. Absent: everybody is who the token says. */
  readonly typedIn?: TypedIn;
  /** The near check on a ferret's add. On unless a rig that raises one item many times says `false`. */
  readonly near?: boolean;
  /** An item that was joined into another: what a ferret that acts on it reads (where to write now), and what the owner still says on it, taken there. */
  readonly joinedItem?: {
    readonly sentence: (ref: never) => Promise<string | undefined>;
    readonly say: (
      ref: never,
      words: string,
      meta: { requestId: string; by: string },
    ) => Promise<{ readonly send?: string }>;
  };
  /** `done --result` on an agenda (an object, not an old-kind item): the Topics part writes the Got it through its one door. */
  /** Whether agenda mode is on for a ferret: off, its own new item is refused (never a notice, an input or an approval). */
  readonly agendaOn?: AgendaOn;
  /** Refuses what a helper or a background ferret puts before the owner, and hands the words to its lead; absent, the plain refusal of a helper. */
  readonly refuseRaise?: RefuseRaise;
  /**
   * A lead above a ferret closes an item of that ferret: the Topics part writes the close, its
   * line and its Undo in ONE commit. Absent (the Topics plugin is off): the write stays refused as it always was.
   */
  readonly closeItem?: (
    ref: never,
    by: string,
    input: { readonly why?: string },
  ) => Promise<{ readonly closed: boolean; readonly notes: readonly string[] }>;
  /** The owner gives an item without a ferret to one. */
  readonly give?: (ref: AskId, ferret: string, meta: { requestId: string }) => Promise<void>;
  readonly finishAgenda?: (
    ref: never,
    result: string,
    meta: { requestId: string; by: string },
    ack?: boolean,
  ) => Promise<{ readonly hint?: string }>;
}

/** The kinds that ask the owner something: a bare done on one nobody answered is refused. */
const QUESTION_KINDS: ReadonlySet<string> = new Set(['choice', 'yesno', 'form', 'reply', 'review']);
/** What a ferret may raise with its agenda off: a notice, and what blocks it (a value to type, an approval). */
const BESIDE_THE_AGENDA: ReadonlySet<AskKind> = new Set<AskKind>(['notice', 'input', 'permission']);
/** What a ferret cannot go on without: a value to type, an approval. A background ferret may raise these too. */
const BLOCKS_THE_FERRET: ReadonlySet<AskKind> = new Set<AskKind>(['input', 'permission']);
/** The kinds of a ferret's own that a near check compares. */
const NEAR_COMPARED: ReadonlySet<AskKind> = new Set<AskKind>(['choice', 'yesno', 'form', 'reply']);

/** How many closed asks a board read carries (v4's `MAX_AGENDA_RESOLUTIONS`). */
const CLOSED_LIMIT = 100;
/** One wire fragment of a conversation entry (UTF-16 units). */

type Call = CallContext;

/** The most child pages a conversation's message count walks (of up to 100 messages each): the count is bounded, never a drain. */
const COUNT_PAGES = 5;

/** How many messages a thread holds, counted over at most {@link COUNT_PAGES} child pages; `truncated` when the thread goes on past them (the count is then a floor). */
async function countMessages(
  asks: ReturnType<AsksService['view']>,
  id: string,
): Promise<{ total: number; truncated: boolean }> {
  let total = 0;
  let cursor: string | undefined;
  for (let pages = 0; pages < COUNT_PAGES; pages += 1) {
    const page = await asks.child(id as never, 'messages', { limit: 100, ...(cursor === undefined ? {} : { cursor }) });
    total += page.rows.length;
    if (page.next === null) return { total, truncated: false };
    cursor = page.next;
  }
  return { total, truncated: true };
}

/** The same body for an ask that is not there and one the caller may not know of: no existence oracle. */
const notThere = (): never => {
  throw new NoEffectError(404, 'agenda item not found', 'not-found');
};

/** The path's ferret id, decoded; the machine agenda is not a ferret. */
function pathFerret(call: Call): string {
  const decoded = decodeParameter(call.params.get('ferretId') ?? '');
  if (decoded === undefined)
    throw new NoEffectError(400, 'the ferret id in the path is not usable', 'invalid_session_id');
  if (isMachineAgendaId(decoded))
    throw new NoEffectError(404, 'the machine agenda is available only at /v1/machine/agenda', 'not-found');
  return decoded;
}

function pathAsk(call: Call): string {
  const parsed = AgendaIdSchema.safeParse(decodeParameter(call.params.get('id') ?? ''));
  if (!parsed.success) throw new NoEffectError(400, 'the item id in the path is not an agenda id', 'invalid');
  return parsed.data;
}

/**
 * Who is acting, as the store names them: a ferret by its id, the host's admin token as `host`, a paired device as
 * `device:<holder>`. Anything else is refused: unrecognised provenance never inherits the owner's authority.
 */
export function actorId(call: Call): string {
  const ferret = ferretOf(call);
  if (ferret !== undefined) return ferret;
  const actor = call.actor as ApiActor | undefined;
  const { kind, id } = parseActor(actor ?? '');
  if (kind === 'device' && id !== undefined && id.trim() !== '')
    return `device:${call.credential?.tokenClass === 'device' ? String(call.credential.principal.holder) : id}`;
  if (isHumanAdminActor(actor)) return 'host';
  throw new NoEffectError(403, 'agenda mutations require established human or session provenance', 'forbidden');
}

/**
 * The id the kernel keeps a request once by; a client always sends one, so a missing one is a fresh one. One that is present but
 * unusable is refused: a silent fresh id would turn the client's retry into a second ask.
 */
export const requestIdOf = (call: Call): string => {
  const header = call.request.headers.get('x-fy-request-id');
  if (header == null) return crypto.randomUUID();
  if (!/^[A-Za-z0-9_.:-]{1,128}$/u.test(header))
    throw new NoEffectError(400, 'x-fy-request-id must be 1 to 128 letters, digits or _ . : -', 'invalid_request_id');
  return header;
};

const STATUS: Readonly<Record<string, number>> = {
  ask_changed: 409,
  stale: 409,
  closed: 409,
  full: 409,
  busy: 409,
  source_refused: 409,
  source_busy: 409,
  source_timeout: 503,
  invalid: 400,
};

/** A store or domain refusal as its HTTP answer. */
export function refusal(error: unknown): never {
  if (error instanceof NoEffectError) throw error;
  if (error instanceof AskNotFoundError) return notThere();
  if (error instanceof AskForbiddenError) throw new NoEffectError(403, error.message, 'forbidden');
  if (error instanceof AskConflictError) throw new NoEffectError(409, error.message, error.code);
  if (error instanceof AskQueryError) throw new NoEffectError(400, error.message, 'invalid');
  if (error instanceof AskRefusedError) throw new NoEffectError(STATUS[error.code] ?? 409, error.message, error.code);
  if (error instanceof AskUnavailableError) throw new NoEffectError(503, error.message, 'unavailable');
  if (error instanceof ZodError)
    throw new NoEffectError(400, `the request is invalid — ${error.issues.map(i => i.message).join('; ')}`, 'invalid');
  throw error;
}

/**
 * Whether the caller may read `board` at all: the owner and a device read every board; a ferret reads its own and its sub-ferrets'
 * (self or a lead chain). A reach that cannot answer counts as no: a lineage that cannot be read is no lineage.
 */
async function mayRead(ctx: AskRouteContext, call: Call, board: string): Promise<boolean> {
  const caller = ferretOf(call);
  return caller === undefined || (await ctx.reach.mayTouch(caller, board).catch(() => false));
}

/**
 * What a ferret caller reads of an item, resolved once per row. An `archived` row (closed and old) is served to a READ
 * (`reading`: show, versions, conversation) and is "not there" to an act, which closed asks refuse anyway.
 */
async function readable(
  ctx: AskRouteContext,
  call: Call,
  board: string,
  row: AskDb | undefined,
  reading = false,
): Promise<{ readonly row: AskDb; readonly cover: Cover } | undefined> {
  // A board the caller may not read answers like an absent id (no existence oracle), before the row is even looked at.
  if (!(await mayRead(ctx, call, board))) return undefined;
  if (row === undefined || (row.state === 'archived' && !reading) || !onBoard(row, board)) return undefined;
  const cover = await coverOf(ctx.reach, ferretOf(call), board, row);
  return cover === 'omit' ? undefined : { row, cover };
}

const shown = (found: { row: AskDb; cover: Cover }): AskDb =>
  found.cover === 'project' ? projectedRow(found.row) : found.row;

const itemOfRow = (
  row: AskDb,
  now: string,
  dismissers?: Dismissers,
  notes?: Dismissers,
): AgendaItem | ResolvedAgendaItem => (row.state === 'open' ? itemOf(row, now) : resolvedOf(row, dismissers, notes));

/** A board as the CALLER reads it: every ask through the one visibility rule, so no route has a copy of it. */
async function boardOf(ctx: AskRouteContext, service: AsksService, call: Call, ferret: string, now: string) {
  // A ferret that may not read this board reads exactly what a board with no asks reads like.
  const { open, closed } = (await mayRead(ctx, call, ferret))
    ? await service.board(ferret, CLOSED_LIMIT)
    : { open: [], closed: [] };
  const rows = [...open, ...closed];
  const covers = await Promise.all(rows.map(async row => await coverOf(ctx.reach, ferretOf(call), ferret, row)));
  const keep = (row: AskDb): AskDb | undefined => {
    const cover = covers[rows.indexOf(row)];
    return cover === 'omit' ? undefined : cover === 'project' ? projectedRow(row) : row;
  };
  // An input card's words about its target stay on the one-item read: a board never carries the secret's name.
  const bare = (row: AskDb): AskDb => (row.kind === 'input' ? { ...row, context: null } : row);
  const visible = (list: readonly AskDb[]): AskDb[] => list.flatMap(row => keep(row) ?? []).map(bare);
  const seen = [...visible(open), ...visible(closed)];
  const updatedAt =
    seen.reduce(
      (newest, row) =>
        row.raised_at > newest
          ? row.raised_at
          : (row.closed_at ?? row.raised_at) > newest
            ? (row.closed_at ?? row.raised_at)
            : newest,
      '',
    ) || now;
  const shownClosed = visible(closed);
  const dismissers = await service.dismissers(shownClosed.filter(row => row.state === 'dismissed').map(row => row.id));
  const notes = await service.closeNotes(
    shownClosed.filter(row => row.close_reason !== null && row.raiser !== WARDEN_RAISER).map(row => row.id),
  );
  return snapshotOf(ferret, visible(open), shownClosed, now, updatedAt, dismissers, notes);
}

/** Who raised a listed row and about whom, in the store's own words. */
const raisedOf = ({ raiser, raisedBy, from, about }: AskRow): Parameters<typeof coverOf>[3] => ({
  raiser: raiser ?? '',
  raised_by: raisedBy,
  from_ferret: from ?? null,
  about_kind: about.kind,
  about_ref: 'ref' in about ? about.ref : null,
});

const servedList = (call: Call, snapshot: AgendaSnapshot) =>
  readsAgendaHeaders(call.request.headers) ? agendaListSnapshot(snapshot) : snapshot;

/** The v2 kind a request asks for: the `kind` it names, else the one its ask implies. */
function kindOf(request: Extract<AgendaActionRequest, { action: 'add' }>): AskKind {
  if (request.notice === true) return 'notice';
  const named = request.kind;
  if (named !== undefined) return named === 'info' ? 'notice' : (named as AskKind);
  switch (request.ask?.kind) {
    case 'permission':
      return 'permission';
    case 'multiple-choice': {
      const labels = request.ask.options.map(option => option.label.trim().toLowerCase());
      return labels.length === 2 && labels.includes('yes') && labels.includes('no') ? 'yesno' : 'choice';
    }
    case 'answer-review':
      return 'review';
    case 'task':
      return 'task';
    default:
      return request.fields === undefined ? 'reply' : 'form';
  }
}

/** The situation, the facts around it and what was decided or is still open, as the one context a v2 ask carries. */
function contextOf(request: Extract<AgendaActionRequest, { action: 'add' }>): { context?: string } {
  const parts = [
    request.premise,
    request.context === null ? undefined : request.context,
    request.decided === undefined ? undefined : `Decided: ${request.decided}`,
    request.stillOpen === undefined ? undefined : `Still open: ${request.stillOpen}`,
  ].filter((part): part is string => part !== undefined && part.trim() !== '');
  return parts.length === 0 ? {} : { context: parts.join('\n\n') };
}

/**
 * The heading and the ask. A v2 ask has one title, so the item's short `--title` (its topic) is the title and the one-line ask, which
 * is a sentence, opens what the owner is asked to do. A notice asks nothing, and an item with no title of its own (an older client)
 * has only the one line: both keep it as the title.
 */
function headingOf(
  kind: AskKind,
  request: Extract<AgendaActionRequest, { action: 'add' }>,
): { title: string; howToResolve: string } {
  const title = request.title?.trim() ?? '';
  if (kind === 'notice' || title === '' || title === request.subject)
    return { title: request.subject, howToResolve: request.howToResolve };
  const how = request.howToResolve === DEFAULT_HOW_TO_RESOLVE ? [] : [request.howToResolve];
  const howToResolve = [request.subject, ...how].join('\n\n');
  // No word of either is cut: instructions that leave no room for the ask keep it as the title.
  return howToResolve.length > MAX_WHY
    ? { title: request.subject, howToResolve: request.howToResolve }
    : { title, howToResolve };
}

type AddRequest = Extract<AgendaActionRequest, { action: 'add' }>;

/** A numbered Markdown list; a step of several lines keeps its later lines under its number. */
const numbered = (lines: readonly string[]): string =>
  lines.map((line, at) => `${at + 1}. ${line.trim().replaceAll('\n', '\n   ')}`).join('\n');

/** One question as a line of the list: its words, the pick the ferret suggests, and why. */
function questionLine(question: NonNullable<AddRequest['questions']>[number], lone: boolean): string {
  const suggested = question.recommended === undefined || lone ? '' : ` (suggested: ${question.recommended.trim()})`;
  const why = question.why === undefined ? '' : ` — ${question.why.trim()}`;
  return `${question.question.trim()}${suggested}${why}`;
}

/** A label and its words: a list or several lines start on their own line under the label. */
const labelled = (label: string, text: string): string =>
  text.includes('\n') || text.startsWith('- ') ? `${label}\n${text.trim()}` : `${label} ${text.trim()}`;

/** The time a ferret needs the answer by, in Pacific time: "Fri 25 Dec, 5:00 PM Pacific". */
function pacific(instant: string): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Los_Angeles',
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: 'numeric',
    minute: '2-digit',
  }).formatToParts(new Date(instant));
  const at = (type: string): string => parts.find(part => part.type === type)?.value ?? '';
  return `${at('weekday')} ${at('day')} ${at('month')}, ${at('hour')}:${at('minute')} ${at('dayPeriod')} Pacific`;
}

/** What the page draws of an item is the words of a v2 ask; these two are where the ferret's own steps and reasons are written down. */
const STEPS_HEADING = 'What to do, in full';
const WHY_HEADING = 'Why, in full';

/**
 * Words that fit in a part of the item the page always draws, or else stand in full in the background (the item's context) under a
 * heading, with one sentence in the part that says where. Nothing is cut: past what the background holds, the request is refused.
 */
function fitted(
  base: string,
  extra: string | undefined,
  max: number,
  heading: string,
): { text: string; spill?: string } {
  if (extra === undefined) return { text: base };
  const joined = base === '' ? extra : `${base}\n\n${extra}`;
  if (joined.length <= max) return { text: joined };
  const pointer = `The rest is written in full in the background, under "${heading}".`;
  const text = base === '' ? pointer : `${base}\n\n${pointer}`;
  if (text.length > max)
    throw new NoEffectError(
      400,
      `the item's own words leave no room for one more sentence (at most ${max} characters): shorten ${heading === WHY_HEADING ? '--why' : '--resolve'}`,
      'invalid',
    );
  return { text, spill: `${heading}:\n\n${extra}` };
}

/**
 * The title and the words the page always draws (why, what to do) with what a v2 ask has no field of its own for written into them,
 * in a fixed place: the steps and the questions as numbered lists after what to do; what happens if nobody answers, by when and the
 * detail after why. The urgency is words ("before the 14:00 deploy"), not the store's number, which only a notice that asks the phone to
 * buzz sets. `spill` holds what did not fit, for the background.
 */
function wordsOf(
  kind: AskKind,
  request: AddRequest,
): { title: string; howToResolve: string; why: string; spill: string[] } {
  const { title, howToResolve } = headingOf(kind, request);
  const toDo = [
    request.steps === undefined ? undefined : `Steps:\n${numbered(request.steps)}`,
    request.questions === undefined
      ? undefined
      : `Questions:\n${numbered(request.questions.map(each => questionLine(each, request.questions?.length === 1)))}`,
  ].filter((part): part is string => part !== undefined);
  const toKnow = [
    request.impact === undefined ? undefined : labelled('If nobody answers:', request.impact),
    request.urgency === undefined ? undefined : labelled('By when:', request.urgency),
    request.neededBy === undefined ? undefined : `Needed by: ${pacific(request.neededBy)}`,
    request.blockingNow === true ? 'This stops the ferret until you answer.' : undefined,
    request.willBlock === undefined ? undefined : labelled('This will block:', request.willBlock),
    request.detail === undefined ? undefined : `In detail:\n\n${request.detail.trim()}`,
  ].filter((part): part is string => part !== undefined);
  // The page leaves a why out that only says the title again, or opens the ask below it: the new words then stand alone.
  const same = squash(request.why) === squash(title) || squash(howToResolve).startsWith(squash(request.why));
  const doing = fitted(howToResolve, toDo.length === 0 ? undefined : toDo.join('\n\n'), MAX_WHY, STEPS_HEADING);
  const knowing = fitted(
    same && toKnow.length > 0 ? '' : request.why,
    toKnow.length === 0 ? undefined : toKnow.join('\n\n'),
    MAX_WHY,
    WHY_HEADING,
  );
  return {
    title,
    howToResolve: doing.text,
    why: knowing.text,
    spill: [doing.spill, knowing.spill].filter((part): part is string => part !== undefined),
  };
}

/** Everything an `add` says, for the lead of a ferret that may not raise it. */
function wordsOfAdd(request: AddRequest): RaisedWords {
  const kind = kindOf(request);
  const { title, why, howToResolve, spill } = wordsOf(kind, request);
  const { recommendation, ask, fields } = request;
  const pick = [recommendation?.decision, recommendation?.why].filter(part => part !== undefined).join(', because ');
  return wordsOfParts(kind === 'notice' ? 'notice' : 'item', title, [
    why,
    howToResolve === DEFAULT_HOW_TO_RESOLVE ? undefined : howToResolve,
    contextOf(request).context,
    ...spill,
    optionLines(ask?.kind === 'multiple-choice' ? describedOptions(ask.options, request.optionDetails) : undefined),
    fieldLines(fields),
    pick === '' ? undefined : `My pick: ${pick}`,
    ...(tabsOf(request).tabs ?? []).map(tab => `## ${tab.name}\n\n${tab.body}`),
  ]);
}

/** What has no place in an item yet: refused in one plain sentence each, so that the command never says it worked and drops it. */
function unplacedRefusal(request: AddRequest): string | null {
  const sentences = [
    request.offerClose === undefined
      ? undefined
      : '--offer-close is not shown yet: write into --resolve that marking it done closes the task',
    request.stage === undefined ? undefined : '--stage is not shown yet: say what you need from the owner in --resolve',
  ].filter((sentence): sentence is string => sentence !== undefined);
  return sentences.length === 0 ? null : sentences.join('; ');
}

/**
 * The links given beside the text (`--link`) that no part the page always draws open, AS TEXT, holds already: where things stand, why, and
 * what the owner is asked to do. A title, a recommendation and an answer are plain words (an address in them is no link), a notice's ask is
 * not drawn, and the background and the ferret's further tabs may be folded: a link that stands only there is listed.
 */
function linksBeside(request: Extract<AgendaActionRequest, { action: 'add' }>) {
  const kind = kindOf(request);
  const { title, howToResolve, why: whyText } = wordsOf(kind, request);
  // The page leaves a why out that only says the title again, or opens the ask below it.
  const why = squash(whyText);
  const repeated = why === squash(title) || squash(howToResolve).startsWith(why);
  const shown = [request.whereWeAre, repeated ? undefined : whyText, kind === 'notice' ? undefined : howToResolve]
    .filter(text => text !== undefined)
    .join('\n');
  return (request.links ?? []).filter(link => !holds(shown, link.target));
}

const squash = (text: string): string => text.replaceAll(/\s+/gu, ' ').trim().toLowerCase();

/** Whether the text names this very target: `&F1` is not in `&F12`, nor is `/pull/1` in `/pull/12`. */
function holds(text: string, target: string): boolean {
  for (let at = text.indexOf(target); at >= 0; at = text.indexOf(target, at + 1))
    if (!/^(?:[\p{L}\p{N}_/?&=%-]|[.#:][\p{L}\p{N}])/u.test(text.slice(at + target.length))) return true;
  return false;
}

/** The ferret's own tabs, with the main tab and the full picture written as the first two, and the links its text does not hold. */
function tabsOf(request: Extract<AgendaActionRequest, { action: 'add' }>): { tabs?: { name: string; body: string }[] } {
  const own = ownTabsOf(request);
  const links = linksText(linksBeside(request));
  if (links === '') return own.length === 0 ? {} : { tabs: own };
  // A ferret's own tab of that name keeps its words, with the links after them; an item with no room for one more tab gets them on its first.
  const named = own.findIndex(tab => tab.name.toLowerCase() === LINKS_TAB_NAME.toLowerCase());
  const at = named >= 0 ? named : own.length >= MAX_AGENDA_TABS ? 0 : -1;
  return {
    tabs:
      at < 0
        ? [...own, { name: LINKS_TAB_NAME, body: links }]
        : own.map((tab, index) => (index === at ? { ...tab, body: `${tab.body}\n\n${links}` } : tab)),
  };
}

function ownTabsOf(request: Extract<AgendaActionRequest, { action: 'add' }>): { name: string; body: string }[] {
  return [
    ...(request.whereWeAre === undefined ? [] : [{ name: 'Where we are', body: request.whereWeAre }]),
    ...(request.body === undefined ? [] : [{ name: 'Full picture', body: request.body }]),
    ...(request.tabs ?? []).map(tab => ({ name: tab.name, body: tab.body })),
  ];
}

/** How many yeses the answer of a close names: a ferret with more reads its tasks. */
const MOST_SAID = 5;

/**
 * The per-ferret agenda routes, answered from `asks.sqlite` (A1b-1): `/v1/ferrets/:ferretId/agenda…`. They are the projection of
 * the machine's one agenda onto the v4 snapshot the app and `fy agenda` still read (until G1). Every call that names an ask
 * checks it is on THIS ferret's board first, and answers a stranger exactly as it answers an id that was never raised.
 *
 * `service` acts as the `asks` transport: `by` is the actor the route resolved, believed by the store for every verb Asks'
 * own routes carry (`TRANSPORT_VERBS.asks`). The store's own rules (owner or lead answers, the raiser's close, a ferret raises
 * only as itself) are the last word; the route adds board membership, visibility and sub-ferret limits in front of them.
 */
export function askRoutes(service: AsksService, ctx: AskRouteContext, clock: { now(): string }) {
  const asks = service.view('asks');
  const guarded =
    (handle: (call: Call) => Promise<ApiResponse>): RouteHandler =>
    async call => {
      pathFerret(call);
      try {
        return await handle(call);
      } catch (error) {
        return refusal(error);
      }
    };

  const snapshotFor = async (call: Call, ferret: string) => await boardOf(ctx, service, call, ferret, clock.now());

  /** The open items of `ferret` as the caller may read them. A ferret that may not read this board reads an empty one. */
  const openFor = async (call: Call, ferret: string) =>
    (await mayRead(ctx, call, ferret))
      ? await openItems(
          query => asks.find(query),
          ferret,
          async row => await coverOf(ctx.reach, ferretOf(call), ferret, raisedOf(row)),
        )
      : { items: [], open: 0, putOff: 0 };

  /** A write by a ferret is to its own board only; the owner and a device write any board. */
  const requireOwnBoard = (call: Call, ferret: string): void => {
    const caller = ferretOf(call);
    if (caller !== undefined && caller !== ferret)
      throw new NoEffectError(403, 'a ferret writes only its own agenda', 'forbidden');
  };

  const list: RouteHandler = guarded(async call => {
    const ferret = pathFerret(call);
    // `?list=open`: every open item of the ferret, for `fy agenda ls`. `?count=open`: how many that are, for what a command says after an act.
    const wantsList = queryValue(call.request, 'list') === 'open';
    if (wantsList || queryValue(call.request, 'count') === 'open') {
      const { items, ...count } = await openFor(call, ferret);
      return jsonResponse(wantsList ? { items, ...count } : count);
    }
    const build = async (): Promise<ApiResponse> =>
      jsonResponse(servedList(call, listedBoard(await snapshotFor(call, ferret))));
    // A ferret reads a board cut by whose asks it may see (lineage), which no store version names: only the owner's and a
    // device's read is conditional (the app's poll).
    if (ferretOf(call) !== undefined) return await build();
    const version = (await asks.find({ in: `ferret:${ferret}`, limit: 1 })).version;
    const tag = `"${createHash('sha256')
      .update(JSON.stringify([ferret, version, readsAgendaHeaders(call.request.headers)]))
      .digest('base64url')}"`;
    return await answerWhenChanged(call.request, tag, build);
  });

  const item: RouteHandler = guarded(async call => {
    const ferret = pathFerret(call);
    const found = await readable(ctx, call, ferret, await service.row(pathAsk(call)), true);
    if (found === undefined) return notThere();
    const notes = found.row.raiser === WARDEN_RAISER ? undefined : await service.closeNotes([found.row.id]);
    return jsonResponse(itemOfRow(shown(found), clock.now(), await service.dismissers([found.row.id]), notes));
  });

  const conversation: RouteHandler = guarded(async call => {
    const ferret = pathFerret(call);
    const query = AgendaConversationQuerySchema.safeParse({
      index: queryValue(call.request, 'index'),
      offset: queryValue(call.request, 'offset'),
      version: queryValue(call.request, 'version'),
    });
    if (!query.success)
      throw new NoEffectError(
        400,
        'conversation cursor must use nonnegative integers and a positive version',
        'invalid',
      );
    const id = pathAsk(call);
    const found = await readable(ctx, call, ferret, await service.row(id), true);
    if (found === undefined) return notThere();
    // A Warden ask's conversation is not a ferret's to read; the page of an empty thread is what it gets.
    const { index, offset } = query.data;
    const warden = found.cover === 'project';
    const { total, truncated } = warden ? { total: 0, truncated: false } : await countMessages(asks, id);
    // The entry is ONE child page of one row, read by its key: a message's `seq` is its index plus one (messages are never
    // deleted), so the cursor after `index` names the message at `index`, whatever a child page holds. No thread is drained.
    const read = warden
      ? undefined
      : await asks.child(id as never, 'messages', { limit: 1, cursor: encodeOffset(index) });
    const entry = read?.rows[0];
    // With no message at `index` the page is the end of the thread, which only a count that was not cut short can vouch for.
    const outside = entry === undefined ? truncated || index !== total || offset !== 0 : offset > entry.text.length;
    if (outside) throw new NoEffectError(400, 'conversation cursor is outside the thread', 'invalid');
    // A cut-short count is a floor (`truncated`): the page still says it, and the message is served.
    const counted = { total: Math.max(total, index + 1), ...(truncated ? { truncated: true as const } : {}) };
    if (entry === undefined) return jsonResponse(AgendaConversationPageSchema.parse({ total, index, offset }));
    // A message is at most 2 KiB (the store's cap), so it is always one page: the cursor only walks from message to message.
    const text = entry.text.slice(offset);
    const by =
      entry.who === 'host' || entry.who.startsWith('device:')
        ? 'owner'
        : entry.who === found.row.from_ferret
          ? 'ferret'
          : 'daemon';
    const next = read?.next === null ? undefined : { index: index + 1, offset: 0 };
    return jsonResponse(
      AgendaConversationPageSchema.parse({
        ...counted,
        index,
        offset,
        entry: { at: entry.at, by, text: text === '' ? ' ' : text, via: 'answer' },
        ...(next === undefined ? {} : { next }),
      }),
    );
  });

  const versionBy = (row: AskDb): 'owner' | 'ferret' | 'daemon' =>
    row.raised_by === 'agent' ? 'ferret' : row.raised_by === 'human' ? 'owner' : 'daemon';

  const versions: RouteHandler = guarded(async call => {
    const ferret = pathFerret(call);
    const id = pathAsk(call);
    const found = await readable(ctx, call, ferret, await service.row(id), true);
    if (found === undefined) return notThere();
    const kept = found.cover === 'project' ? [] : (await asks.child(id as never, 'versions', { limit: 200 })).rows;
    const latest = kept.at(-1)?.v ?? 0;
    const closed = found.row.state !== 'open';
    const body: AgendaVersionList = {
      sessionId: ferret,
      id,
      latest,
      versions: kept.map(each => ({
        version: each.v,
        at: each.at,
        by: versionBy(found.row),
        change: each.v === 1 ? 'created' : 'edited',
        lifecycle: closed && each.v === latest ? 'addressed' : 'active',
      })),
    };
    return jsonResponse(body);
  });

  const version: RouteHandler = guarded(async call => {
    const ferret = pathFerret(call);
    const id = pathAsk(call);
    const number = Number(decodeParameter(call.params.get('version') ?? ''));
    if (!Number.isSafeInteger(number) || number < 1)
      throw new NoEffectError(400, 'the version in the path is not a version number', 'invalid');
    const found = await readable(ctx, call, ferret, await service.row(id), true);
    if (found === undefined) return notThere();
    const kept = (await service.versionContent(id, number)) as
      | { at: string; content: Record<string, unknown> }
      | undefined;
    if (kept === undefined) return notThere();
    // A Warden ask a ferret may read is the same fixed sentences in every version: what the investigator wrote is never kept in view.
    if (found.cover === 'project') kept.content = {};
    const c = kept.content as {
      title?: string;
      why?: string;
      recommendation?: string;
      howToResolve?: string;
      context?: string;
      options?: unknown;
      kind?: string;
      fields?: unknown;
    };
    const row = shown(found);
    const then: AskDb = {
      ...row,
      title: c.title ?? row.title,
      why: c.why ?? row.why,
      recommendation: c.recommendation ?? row.recommendation,
      how_to_resolve: c.howToResolve ?? row.how_to_resolve,
      context: c.context ?? row.context,
      options_json: c.options === undefined ? row.options_json : JSON.stringify(c.options),
      // Each version is drawn as the shape it had: a version that says its kind keeps it after the item was finished into a Got it.
      kind: (c.kind ?? row.kind) as AskDb['kind'],
      fields_json: c.fields === undefined ? row.fields_json : c.fields === null ? null : JSON.stringify(c.fields),
    };
    const all = (await asks.child(id as never, 'versions', { limit: 200 })).rows;
    const latest = all.at(-1)?.v ?? number;
    // The answer this version got: the owner's act written while it was the newest version, whatever the item is now. It shows what he
    // said and the version is closed, never active.
    const from = kept.at;
    const until = all.find(each => each.v > number)?.at;
    const acts = (await service.answerActs(id)).filter(
      each => each.at >= from && (until === undefined || each.at < until),
    );
    // The finishing row names the row it finished and the answer it carried: exact, whatever the clock said.
    const stamped = await service.stampedAnswer(id, number, all.find(each => each.v > number)?.v);
    const act = stamped !== undefined ? { at: stamped.at ?? from, json: stamped.json } : acts.at(-1);
    const answeredHere = act !== undefined;
    const closed = answeredHere || (found.row.state !== 'open' && number === latest);
    return jsonResponse({
      version: number,
      at: kept.at,
      by: versionBy(found.row),
      change: number === 1 ? 'created' : 'edited',
      lifecycle: closed ? 'addressed' : 'active',
      item: closed
        ? resolvedOf(
            act === undefined ? then : { ...then, state: 'answered', answer_json: act.json, closed_at: act.at },
            await service.dismissers([found.row.id]),
          )
        : itemOf({ ...then, state: 'open', closed_at: null }, clock.now()),
    });
  });

  /** An act on an item that is the ferret's in whose terminal it was typed; an answer there stays what it is from any shell. */
  const actor = async (given: Call, raw: { readonly action?: string | undefined }): Promise<Call> => {
    if (raw.action === 'snooze' || raw.action === 'unsnooze') return given;
    const typist = await asTypist(given, ctx.typedIn);
    if (raw.action !== 'resolve' || typist === given) return typist;
    // Done is its own act on its own item; with a choice in it, or on another's item, it is an answer.
    const { id, response } = raw as { readonly id?: unknown; readonly response?: unknown };
    const row = response === undefined && typeof id === 'string' ? await service.row(id) : undefined;
    return row?.from_ferret != null && row.from_ferret === ferretOf(typist) ? typist : given;
  };

  const apply: RouteHandler = guarded(async given => {
    const ferret = pathFerret(given);
    const raw = await parseBody(given.request, z.looseObject({ action: z.string().optional() }));
    const call = await actor(given, raw);
    const by = actorId(call);
    // A ferret writes its own board only. ONE act is the exception: a dismiss on another ferret's board is a close by a lead, decided by the
    // Topics part (who may, what stays, the line and the Undo); every other verb on that board stays refused here, as before.
    const foreignClose =
      ctx.closeItem !== undefined &&
      ferretOf(call) !== undefined &&
      ferretOf(call) !== ferret &&
      raw.action === 'dismiss';
    if (!foreignClose) requireOwnBoard(call, ferret);
    const meta = { requestId: requestIdOf(call), by };
    // `fy agenda answer` is gone: the answer travels with the rewrite (`answer:` in the item file, `fy agenda put`).
    if (raw.action === 'edit' && typeof (raw as { questionAnswer?: unknown }).questionAnswer === 'string')
      throw new NoEffectError(
        410,
        `\`fy agenda answer\` is gone: answer the owner by rewriting the item, ${ANSWER_ON_ITEM}: fy agenda show <id> --yaml > f, edit f, fy agenda put <id> --file f`,
        'gone',
      );
    // The verbs of the old board are not verbs of this build: refused as an invalid request (never reaching a handler), whatever the body says.
    if (raw.action !== undefined && REMOVED_ACTIONS.has(raw.action))
      throw new NoEffectError(400, `"${raw.action}" is not a verb of this build`, 'invalid_request');
    // The owner gives an item that has no ferret to this one. Read here and not in the contract's union: a shape there closes every open page.
    if (raw.action === 'give') {
      const id = AskIdSchema.safeParse((raw as { readonly id?: unknown }).id);
      if (!id.success) throw new NoEffectError(400, 'name the item to give, like A12', 'invalid_request');
      if (!isOwner(by) || ctx.give === undefined)
        throw new NoEffectError(403, 'only the owner gives an item to a ferret', 'forbidden');
      await ctx.give(id.data, ferret, meta);
      return jsonResponse(await snapshotFor(call, ferret));
    }
    const parsed = AgendaActionRequestSchema.safeParse(raw);
    if (!parsed.success)
      throw new NoEffectError(
        400,
        `the request body is invalid — ${parsed.error.issues.map(i => `${i.path.join('.') || 'body'}: ${i.message}`).join('; ')}`,
        'invalid_request',
      );
    const request = parsed.data;
    if (foreignClose && request.action === 'dismiss')
      return await closeForLead(call, ferret, ferret, request.id, request.note, by);
    // A lead types `fy agenda dismiss A7 --note why` on its OWN board: where A7 is an item of another ferret, the close goes the same way, found by the
    // item. Whoever may not close it is answered as if the item was not there.
    if (request.action === 'dismiss' && ferretOf(call) !== undefined && ctx.closeItem !== undefined) {
      const other = await service.row(request.id);
      // An item on this ferret's own board (it raised it, or one is about it) is answered the way it always was.
      if (other?.from_ferret != null && !onBoard(other, ferret))
        return await closeForLead(call, other.from_ferret, ferret, request.id, request.note, by).catch(
          (error: unknown) => {
            // Only "you are not above it" reads as absent: a lead above reads why it is refused (no note, a Request, a question of the program).
            if (error instanceof AskForbiddenError && error.cause === NOT_ABOVE) return notThere();
            throw error;
          },
        );
    }
    if (request.action === 'add') return await add(call, ferret, request, meta);
    const row = await service.row(request.id);
    // Visibility FIRST: a stranger's ask answers like an absent one, whatever the verb.
    const found = await readable(ctx, call, ferret, row);
    const ref = request.id as never;
    if (found === undefined) {
      // An item that was joined into another: a ferret that may read it is told where to write now, and what the owner typed beside "Not needed" on a
      // page from before the join goes to where it went.
      const went =
        (await readable(ctx, call, ferret, row, true)) === undefined ? undefined : await ctx.joinedItem?.sentence(ref);
      if (went === undefined) return notThere();
      const typed = request.action === 'dismiss' ? (request.note ?? '').trim() : '';
      if (ferretOf(call) !== undefined || typed === '' || ctx.joinedItem === undefined)
        throw new NoEffectError(409, went, 'closed');
      const { send } = await ctx.joinedItem.say(ref, typed, meta);
      return jsonResponse({ ...(await snapshotFor(call, ferret)), ...(send === undefined ? {} : { send }) });
    }
    const target = found.row;
    const own = ferretOf(call) !== undefined && target.from_ferret === by;
    /** The send a ferret is told of this answer by: made of who gives it, so only this side knows it for sure. */
    let send: { readonly send?: string; readonly did?: string } = {};
    const waited = own ? await service.waitsOn(ref) : [];
    const told: string[] = [];
    if (request.action === 'resolve') {
      if (target.kind === 'input')
        throw new NoEffectError(
          400,
          'an input is answered in its own form: open it and type the value there',
          'use_input_form',
        );
      if (request.ack !== undefined && request.result === undefined)
        throw new NoEffectError(400, '--ack and --no-ack go with --result: say what came out', 'invalid_request');
      if (request.result !== undefined) {
        // The ferret that raised it finishes it: the result and a Got it, never a quiet close.
        if (!own)
          throw new NoEffectError(403, 'only the ferret that raised an item finishes it with --result', 'forbidden');
        if (target.kind === 'agenda' && ctx.finishAgenda !== undefined) {
          const { hint } = await ctx.finishAgenda(ref, request.result, meta, request.ack);
          if (hint !== undefined) told.push(hint);
        } else if (request.ack !== undefined)
          throw new NoEffectError(
            400,
            'an item of the older kind takes no --ack or --no-ack: raise what the owner must see as an item (fy agenda add --file f)',
            'invalid_request',
          );
        else await service.finish(ref, request.result, meta);
      } else if (own) {
        // A bare done on a question nobody answered takes it back, and the ferret is told what the owner sees then.
        if (QUESTION_KINDS.has(target.kind) && target.state === 'open' && (request.note ?? '').trim() === '')
          told.push(
            `${request.id}: the owner sees it as taken back, with no word of why. Next time say what came out: fy agenda done <id> --result "<what came out>"`,
          );
        await asks.close(
          ref,
          { reason: 'withdrawn', ...(request.note === undefined ? {} : { note: request.note }) },
          meta,
        );
      } else {
        const { did } = await service.answer(
          'asks',
          ref,
          answerOfResponse(request.response, request.note, request.askVersion),
          meta,
        );
        send = {
          send: answerSendId(requestAnswerId(by, meta.requestId)),
          ...(did === undefined ? {} : { did }),
        };
      }
    } else if (request.action === 'dismiss') {
      const closing = {
        reason: own ? ('withdrawn' as const) : ('dismissed' as const),
        ...(request.note === undefined ? {} : { note: request.note }),
      };
      if (request.askVersion === undefined) await asks.close(ref, closing, meta);
      else {
        // The receipt of a request keeps whether it took effect: the same request again answers as it first did, and an old version of an item
        // that moved or was closed elsewhere is refused every time.
        const done = await service.closeIfRevisionOutcome('asks', ref, request.askVersion, closing, meta);
        if (!done.landed && !done.consumed)
          throw new NoEffectError(
            409,
            'the item changed since you read it: read it again, then dismiss',
            'ask_changed',
          );
      }
      if (!own) send = { send: answerSendId(requestAnswerId(by, meta.requestId)) };
    } else if (request.action === 'snooze') {
      await asks.snooze(ref, { until: InstantSchema.parse(request.until) }, meta);
    } else {
      // Only `unsnooze` arrives here: the nine removed verbs the schema still names were refused above, before parsing
      // (a whole body of each, on a put-off item, is pinned by a row in ask-routes.test.ts).
      await asks.snooze(ref, { until: null }, meta);
    }
    const notes = [...told, ...(await service.onNoItem(waited)).slice(0, MOST_SAID).map(shownNoMore)];
    return jsonResponse({
      ...(await snapshotFor(call, ferret)),
      ...send,
      ...(notes.length === 0 ? {} : { notes }),
    });
  });

  /** A lead's close of an item that is on another ferret's board: nothing is answered of an item that is not there. */
  async function closeForLead(
    call: Call,
    ferret: string,
    board: string,
    id: string,
    why: string | undefined,
    by: string,
  ): Promise<ApiResponse> {
    const row = await service.row(id);
    if (row === undefined || row.from_ferret !== ferret || ctx.closeItem === undefined) return notThere();
    const done = await ctx.closeItem(id as never, by, why === undefined ? {} : { why });
    return jsonResponse({
      ...(await snapshotFor(call, board)),
      ...(done.notes.length === 0 ? {} : { notes: [...done.notes] }),
    });
  }

  async function add(
    call: Call,
    ferret: string,
    request: Extract<AgendaActionRequest, { action: 'add' }>,
    meta: { requestId: string; by: string },
  ): Promise<ApiResponse> {
    const caller = ferretOf(call);
    if (!(await ctx.sessions.has(ferret).catch(() => false)))
      throw new NoEffectError(404, 'no such ferret', 'not-found');
    if (caller !== undefined) {
      const refuse = ctx.refuseRaise ?? raiseRefusal({ subFerrets: ctx.subFerrets });
      await refuse(caller, () => wordsOfAdd(request), { blocks: BLOCKS_THE_FERRET.has(kindOf(request)) });
    }
    const unplaced = unplacedRefusal(request);
    if (unplaced !== null) throw new NoEffectError(400, unplaced, 'not_shown');
    const kind = kindOf(request);
    if (caller !== undefined && !BESIDE_THE_AGENDA.has(kind)) await refuseWhileOff(ctx.agendaOn, caller);
    if (request.ack === false && request.notice !== true)
      throw new NoEffectError(
        400,
        'only a notice can say that it needs no Got it (fy notify --no-ack)',
        'invalid_request',
      );
    // What makes the phone ring must not leave by a look.
    if (request.ack === false && request.ping === true)
      throw new NoEffectError(
        400,
        'a notice that buzzes the phone waits for a Got it: leave out --buzz or --no-ack',
        'invalid_request',
      );
    const focused = caller === undefined ? null : await ctx.focus.focusOf(ferret).catch(() => null);
    const task = request.task?.id ?? focused?.id;
    const words = wordsOf(kind, request);
    const background = [contextOf(request).context, ...words.spill].filter(part => part !== undefined).join('\n\n');
    if (background.length > MAX_CONTEXT)
      throw new NoEffectError(
        400,
        `the background of this item is ${background.length} characters; the most is ${MAX_CONTEXT}. Nothing is cut: shorten the steps, the questions, the impact or the detail`,
        'invalid',
      );
    // One question with its own pick (--question with --option and --recommend): the pick is the item's recommendation, so the page marks it.
    const [only] = request.questions?.length === 1 ? request.questions : [];
    const recommendation =
      request.recommendation ??
      (only?.recommended === undefined
        ? undefined
        : { decision: only.recommended, ...(only.why === undefined ? {} : { why: only.why }) });
    const input: RaiseInput = {
      kind,
      title: words.title,
      howToResolve: words.howToResolve,
      why: words.why,
      ...(background === '' ? {} : { context: background }),
      ...(recommendation === undefined
        ? {}
        : {
            recommendation: clipText(
              [recommendation.decision, recommendation.why].filter(part => part !== undefined).join(' — '),
              2_048,
            ),
          }),
      ...tabsOf(request),
      // `fy notify --buzz` is a notice that asks for the phone: its urgency is the line Access buzzes from.
      ...(kind === 'notice' && request.ping === true ? { urgency: NOTICE_BUZZ_URGENCY } : {}),
      ...(kind === 'choice' && request.ask?.kind === 'multiple-choice'
        ? {
            options: describedOptions(request.ask.options, request.optionDetails).map(option => ({
              label: option.label,
              ...(option.description === undefined ? {} : { description: option.description }),
            })),
          }
        : {}),
      ...(kind === 'form' && request.fields !== undefined ? { fields: request.fields } : {}),
      about:
        task === undefined ? { kind: 'ferret', ref: ferret } : ({ kind: 'task', ref: task } as RaiseInput['about']),
      ...(caller === undefined ? { raisedBy: 'human' } : { raisedBy: 'agent', from: caller }),
    } as RaiseInput;
    // A ferret's question is compared with its own open ones; notices, approvals, inputs, tasks and reviews never are, and a plugin's raise (a raise
    // key) never comes through here.
    const near =
      ctx.near !== false && caller !== undefined && NEAR_COMPARED.has(kind)
        ? { isNew: request.newItem !== undefined, reason: request.newItem?.reason }
        : undefined;
    // A notice that only tells is known by its raise key alone (`told-rows.ts`): nothing new is stored for it.
    const told = request.ack === false ? { raiseKey: RaiseKeySchema.parse(toldKey(ferret, meta.requestId)) } : {};
    // The very same question is open already: nothing new is made, and the ferret is told which one it is.
    const twin = near?.isNew !== false ? undefined : await service.openTwin(meta.by, input);
    if (twin !== undefined)
      return jsonResponse({
        ...(await snapshotFor(call, ferret)),
        added: twin.id,
        warnings: [
          `^${twin.id} asks this already, word for word, and is open, so no second one was made. Is there something new? fy agenda show ${twin.id} --yaml > f; edit f; fy agenda put ${twin.id} --file f`,
        ],
      });
    const ref = await service.raise('asks', input, { ...meta, ...told }, near);
    const snapshot = await snapshotFor(call, ferret);
    const created = snapshot.items.find(each => each.id === ref);
    const warnings =
      created === undefined || caller === undefined
        ? []
        : lintAgendaWriting({ ...created, ...(request.links === undefined ? {} : { links: request.links }) });
    return jsonResponse({ ...snapshot, added: ref, ...(warnings.length === 0 ? {} : { warnings }) });
  }

  /** The item as the one document its raiser or the owner edits: `fy agenda show --yaml`. */
  const documentRead: RouteHandler = guarded(async call => {
    const ferret = pathFerret(call);
    const by = actorId(call);
    const id = pathAsk(call);
    if ((await readable(ctx, call, ferret, await service.row(id))) === undefined) return notThere();
    const read = await service.document(by, id as never);
    return read === undefined ? notThere() : jsonResponse(read);
  });

  /** Replaces the open item with the document (`fy agenda put --file`): read-before-write by its etag, once per request id. */
  const documentWrite: RouteHandler = guarded(async call => {
    const ferret = pathFerret(call);
    const document = await parseBody(call.request, AskDocumentSchema);
    const by = actorId(call);
    requireOwnBoard(call, ferret);
    const id = pathAsk(call);
    if ((await readable(ctx, call, ferret, await service.row(id))) === undefined) return notThere();
    const { etag, changed } = await service.patch(
      'asks',
      id as never,
      document,
      { requestId: requestIdOf(call), by },
      undefined,
      { ferret: ferretOf(call) !== undefined },
    );
    const after = await service.row(id);
    const warnings =
      after === undefined || ferretOf(call) === undefined || after.state !== 'open'
        ? []
        : lintAgendaWriting(itemOf(after, clock.now()));
    return jsonResponse({ etag, changed, ...(warnings.length === 0 ? {} : { warnings }) });
  });

  const routes = {
    'GET /v1/ferrets/:ferretId/agenda/:id': item,
    'GET /v1/ferrets/:ferretId/agenda': list,
    'POST /v1/ferrets/:ferretId/agenda': apply,
    'GET /v1/ferrets/:ferretId/agenda/:id/document': documentRead,
    'PUT /v1/ferrets/:ferretId/agenda/:id': documentWrite,
    'GET /v1/ferrets/:ferretId/agenda/:id/conversation': conversation,
    'GET /v1/ferrets/:ferretId/agenda/:id/versions': versions,
    'GET /v1/ferrets/:ferretId/agenda/:id/versions/:version': version,
  } as const;
  // The one that acts on an item settles who types by what it does (`actor`).
  return ctx.typedIn === undefined ? routes : typedCalls(routes, ctx.typedIn, ['POST /v1/ferrets/:ferretId/agenda']);
}
