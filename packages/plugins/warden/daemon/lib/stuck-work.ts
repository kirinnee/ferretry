/**
 * STUCK WORK: the way UP. The Warden looks at work that is stuck: a task the board calls stale, and an item the owner replied to whose
 * ferret stays silent though Agenda nudged it. The board itself reminds nobody. Everybody above the ferret hears of it before the
 * owner does:
 *
 * 1. the task's LEAD hears, once, and the ferret itself does not: the ferret whose task it is, where that is another one that lives and
 *    neither stands above the other; else the nearest one above it that lives (`leadOf`), also one the owner
 *    drives (the mailbox types no message into a box that holds words), typed as a plain message. ONE message per lead per look, naming
 *    up to {@link MAX_NAMED_TO_LEAD} things and "and N more": a lead with thirty finished helpers gets one message. A ferret that nobody
 *    leads hears of its own tasks itself, while it lives;
 * 2. a lead has TEN MINUTES of its own time (`lead.ts`) to say that it has the task, to give it to a ferret or to drop it; then the one
 *    ABOVE it hears the same way, and so on up. Of an agenda item, which nobody can say that of, it is one more period;
 * 3. after the last of them the thing is a row of the ONE machine item "Stuck work" (`stuck-item.ts`), SILENTLY: the
 *    design buzzes the phone for owner-only things alone. A row leaves it when the thing moves, and the item closes when it is empty.
 *
 * One that cannot be typed to (it stands at a dialog, it refuses) is told nothing: the thing is a row at that look.
 * Every reason to stay silent is the BOARD's (its `why-stands.ts`): it never calls a task stale that waits for something, that
 * waits its turn while its ferret works on another one, whose ferret said that it waits, that a ferret says it has, or whose lead was told
 * and has its time. The Warden names it what it told ({@link leadsHeard}) before each look, and judges none of that again. When the word
 * of a ferret that it has the task is over, the next to hear is the lead above THAT ferret (`stuck-take.ts`). A task that waits its turn is remembered from the start
 * ({@link StuckPlanInput.held}), so that it is told at once when the board's day for that is over.
 *
 * WHEN. Time is counted from this module's own first look, and only time in which looks were taken: a night asleep makes nothing
 * older (`stuck-awake.ts`). A task's period is its lane's threshold (the board's
 * `STALE_AFTER_MINUTES`), so the first one told hears two thresholds past the first look; an item that rests on its
 * ferret gets its third nudge about 3.5 h after it began, so after {@link ITEM_PERIOD_MS} twice over it has had them all.
 * Counting begins with the first look of this build, and NOTHING is told or listed in the first {@link FIRST_LOOK_GRACE_MS}:
 * sixty tasks that were already stale at boot make no message. An agenda item's time is the Warden's OWN first sight of it resting
 * (`since`), never the time it was raised: the item may be days old and have begun to rest on its ferret an hour ago.
 *
 * A thing the Warden has seen is forgotten as soon as the CARD itself moves (`stuck-unmoved.ts`: closed, dropped, blocked, an
 * event of its own in its history after it was first seen stuck: a change of lane is one) or the item no longer rests on a ferret. A task that is merely not stale for a
 * while (its ferret answered a message and moved nothing) is HELD: remembered as it was, nothing new is
 * said at that look, and a row it already is stays a row.
 *
 * Pure: the board, the open asks, the fleet and the memory arrive through the arguments.
 */
import {
  type Asleep,
  awakeMs,
  formatTaskRef,
  isOwnerBlock,
  isUnbegun,
  type LeadTold,
  openNonCardBlocks,
  type Take,
  type TaskView,
  workLaneName,
  workLaneStaleAfterMs,
} from '@ferretry/plugin-board/contract';
import { NOTICE_TITLE_LENGTH } from '@ferretry/core-asks/contract/v2';
import type { FerretLetter } from './ferret-letters.ts';
import { asleepAt, stillNeeded } from './stuck-awake.ts';
import { leadOf, leadTime } from './lead.ts';
import { clipAtWord } from './protocol.ts';
import { wardenTeammateToken } from './prompt.ts';
import { NO_ANSWER, takeSince } from './stuck-take.ts';
import { latestEventMs } from './stuck-unmoved.ts';
import { instantMs, isoFromMs, pacificOf } from './time.ts';
import { isTerminalStatus, type WardenSessionView } from './types.ts';

/** Nothing is told or listed until this long after the first look: what was stale before this build is not news. */
export const FIRST_LOOK_GRACE_MS = 60 * 60_000;

/**
 * How long an item that rests on its ferret waits for each step: Agenda's third nudge falls about 3.5 h after the rest began
 * (30 min, then 1 h, then 2 h), so by 4 h the ferret has had the reminders there are; the same again after the lead was told.
 */
export const ITEM_PERIOD_MS = 4 * 60 * 60_000;

/**
 * An item whose ferret has ended waits this long from the Warden's first sight of it: the owner may just have answered and the
 * ferret be waking up, and an ended ferret is never reminded, so the reminders' time is no yardstick.
 */
const ENDED_ITEM_WAIT_MS = 60 * 60_000;

/** So long a time without a look is kept, whatever is stuck: longer than the board lets any ferret have a task. */
const ASLEEP_KEPT_MS = 2 * 24 * 60 * 60_000;

/** The most things one message to a lead names: the rest is "and N more". */
const MAX_NAMED_TO_LEAD = 10;

/** The longest one row of the item may be: only its title gives way, with its closing quote kept. */
export const MAX_ROW_LENGTH = 300;

/** One open agenda item that rests on its ferret, as the way up reads it (the part of an Asks row it needs). */
export interface RestingItem {
  readonly id: string;
  /** `^A12`. */
  readonly ref: string;
  readonly title: string;
  /** The ferret the item rests on (the ferret that raised it). */
  readonly ferret: string;
}

/** What the way up remembers about one stuck thing: since when the Warden has seen it stuck, and each step already taken. */
interface StuckSeen {
  readonly since: string;
  /** When the last one was told: one above the ferret, or the ferret itself where nobody leads it (or when nobody could be: then there is none to name). */
  readonly lead?: string;
  /** The session that message went to: a row says who was told only for this one, and only when there is one. */
  readonly told?: string;
  /** The end of the first turn of that one since, once it was seen (`lead.ts`). */
  readonly turned?: string;
  /** When it became a row of the item. */
  readonly listed?: string;
}

/** Everything remembered: when this build first looked, and each stuck thing by key (`task:<id>` or `item:<id>`). */
export interface StuckMemory {
  readonly firstLook: string;
  readonly things: Readonly<Record<string, StuckSeen>>;
  /** When the last look was taken, and the times without one that still matter (`stuck-awake.ts`). */
  readonly lastLook?: string;
  readonly asleep?: readonly Asleep[];
}

/** One row of the machine item "Stuck work". */
export interface StuckRow {
  readonly key: string;
  /** What is stuck and with whom: the item's title while it is the only one. */
  readonly title: string;
  /** What is stuck, alone: the oldest stands in the title of several. */
  readonly name: string;
  readonly line: string;
  readonly since: string;
}

/** ONE message to a ferret nobody leads about its own tasks, or to a live lead about everything below it that is due, and the rows those things become when it cannot be typed. */
interface StuckMessage {
  /** Every thing the message names or counts: each of them has had its lead step. */
  readonly keys: readonly string[];
  readonly sessionId: string;
  readonly message: string;
  readonly fallbacks: readonly StuckRow[];
}

export interface StuckPlan {
  readonly tell: readonly StuckMessage[];
  /** The rows of the item now (every thing that is listed this sweep, oldest first). */
  readonly list: readonly StuckRow[];
  /** The memory to keep, before any message is recorded as landed. */
  readonly memory: StuckMemory;
}

export interface StuckPlanInput {
  /** Every task as the board derives it: only the ones it calls stale count. */
  readonly tasks: readonly TaskView[];
  /**
   * Remembered tasks the board no longer calls stale whose card has NOT moved (`stuck-unmoved.ts`), and the ones past their time that
   * wait their turn: kept, and said nothing new about.
   */
  readonly held: readonly TaskView[];
  /** Every open agenda item that rests on its ferret and is not snoozed. */
  readonly items: readonly RestingItem[];
  /** What leads were told of a ferret itself, that it rests or hangs: they are not told of its tasks beside that. */
  readonly letters: readonly FerretLetter[];
  /** Every session this daemon holds, live and finished. */
  readonly fleet: readonly WardenSessionView[];
  readonly memory: StuckMemory | undefined;
  readonly now: string;
  /** Whether the Warden is on: off, nobody is told and nothing is listed, and nothing stays listed (the item is closed). */
  readonly enabled: boolean;
  /** Whether the owner lets the Warden type to a ferret alone (`mayActAlone.nudge`): when not, nobody is told, and the owner is the lead. */
  readonly mayNudge: boolean;
  /** The CLI a ferret or a person actually types. */
  readonly clientName: string;
}

/** What the key of a task begins with, before its id. */
const TASK_KEY = 'task:';

const flatten = (value: string): string => value.replaceAll(/\s+/gu, ' ').trim();

/** One thing that is stuck now: its key, how long one reminder period is, and the words that name it. */
interface Stuck {
  readonly key: string;
  readonly kind: 'task' | 'item';
  readonly ferret: string;
  /** Whose task it is: the ferret that leads it, also where another one has it. */
  readonly owner: string;
  readonly periodMs: number;
  /** `&F12` or `^A12`. */
  readonly ref: string;
  readonly title: string;
  /** A task: when the board last saw it touched, and the lane it stands in (both empty for an item). */
  readonly idleSince: string;
  readonly laneName: string;
  /** It says that it waits for the owner. The board calls such a task stale only while no question about it is open. */
  readonly nobodyAsked: boolean;
  /** A remembered task the board no longer calls stale whose card has not moved: nothing NEW is said about it. */
  readonly held: boolean;
  /** When the newest event of the card's own history happened (an item has none). */
  readonly lastEventMs: number;
  /** The ferret, or `by` alone, that said last that it has the task, after `since` and after all that happened on it. */
  readonly takeAfter: (since: string | undefined, by?: string) => Take | undefined;
}

/** The time the lead that was told of a task has, in time that was looked at; one that has ended has the ten minutes to come back in. */
const timeOf = (
  { lead, turned }: { readonly lead: string; readonly turned?: string | undefined },
  told: WardenSessionView | undefined,
  stoodMs: (fromMs: number) => number,
) => {
  const at = instantMs(lead) ?? 0;
  const lives = told !== undefined && !isTerminalStatus(told.state.status);
  return { lives, ...leadTime(lives ? told : undefined, { at, turned: instantMs(turned) }, stoodMs) };
};

/** When nobody looked, up to a look at `now`. */
const asleepUntil = (memory: StuckMemory | undefined, now: string): readonly Asleep[] =>
  asleepAt(memory?.asleep ?? [], memory?.lastLook, now);

/**
 * The tasks whose lead was told, as the board is told of them: while it lives and has its time that stands as a reason. One that has
 * ended does nothing about it any more.
 */
export const leadsHeard = (
  memory: StuckMemory | undefined,
  fleet: readonly WardenSessionView[],
  now: string,
): { readonly told: readonly LeadTold[]; readonly asleep: readonly Asleep[] } => {
  const byId = new Map(fleet.map(each => [each.config.id, each]));
  const asleep = asleepUntil(memory, now);
  const nowMs = instantMs(now) ?? 0;
  const told = Object.entries(memory?.things ?? {}).flatMap(([key, { lead, told: to, turned }]) => {
    if (!key.startsWith(TASK_KEY) || lead === undefined || to === undefined) return [];
    const { lives, has } = timeOf({ lead, turned }, byId.get(to), fromMs => awakeMs(fromMs, nowMs, asleep));
    return [{ task: key.slice(TASK_KEY.length), to, at: lead, ...(lives && has ? { hasTime: true as const } : {}) }];
  });
  return { told, asleep };
};

/** What is remembered of a thing, less the step that put it on the item: the Warden is off, so the item is closed. */
const withoutListed = ({ listed: _listed, ...kept }: StuckSeen): StuckSeen => kept;

/** The ferret a task is for: its assignee, else its owner (Board's rule). */
const taskFerret = (view: Pick<TaskView, 'owner' | 'assignee'>): string => view.assignee ?? view.owner;

const stuckTasks = (tasks: readonly TaskView[], held: boolean): readonly Stuck[] =>
  tasks.flatMap(view => {
    // One that nobody has begun rests on Triage's clock, as Board reads it.
    const periodMs = workLaneStaleAfterMs(isUnbegun(view) ? 'new' : view.lane);
    if ((!held && view.activity !== 'stale') || periodMs === null) return [];
    return [
      {
        key: `${TASK_KEY}${view.id}`,
        held,
        nobodyAsked: openNonCardBlocks(view).some(isOwnerBlock),
        lastEventMs: latestEventMs(view),
        takeAfter: (since: string | undefined, by?: string) => takeSince(view, since, by),
        kind: 'task' as const,
        ferret: taskFerret(view),
        owner: view.owner,
        periodMs,
        ref: formatTaskRef(view),
        title: flatten(view.title),
        idleSince: view.lastTouchedAt ?? view.createdAt,
        laneName: workLaneName(view.lane),
      },
    ];
  });

const stuckItems = (items: readonly RestingItem[]): readonly Stuck[] =>
  items.map(item => ({
    key: `item:${item.id}`,
    held: false,
    nobodyAsked: false,
    lastEventMs: Number.NEGATIVE_INFINITY,
    takeAfter: () => undefined,
    kind: 'item' as const,
    ferret: item.ferret,
    owner: item.ferret,
    periodMs: ITEM_PERIOD_MS,
    ref: item.ref,
    title: flatten(item.title),
    idleSince: '',
    laneName: '',
  }));

/** A ferret as a reference a reader's client can prove and link: its callsign, else words (never an id). */
const ferretRef = (sessionId: string, fleet: ReadonlyMap<string, WardenSessionView>): string => {
  const teammate = fleet.get(sessionId)?.config.teammate;
  return teammate === undefined ? 'a ferret without a name' : wardenTeammateToken(teammate);
};

/** An instant the way the owner reads it (Pacific); a value that does not parse is "a while ago". */
const when = (value: string | undefined): string => {
  const ms = instantMs(value);
  return ms === undefined ? 'a while ago' : pacificOf(ms);
};

/**
 * How long a task has not moved, in words: since its last touch, or "since at least" the Warden's first sight of it when that is
 * earlier (a message that woke its ferret is a touch, so the last touch slides forward and only the first sight is true).
 */
const taskSince = (thing: Stuck, seen: StuckSeen): string => {
  const touched = instantMs(thing.idleSince);
  const first = instantMs(seen.since);
  return first !== undefined && (touched === undefined || first < touched)
    ? `since at least ${when(seen.since)}`
    : `since ${when(thing.idleSince)}`;
};

/** `ref “title”` + `ending`, with only the title giving way when the whole would pass {@link MAX_ROW_LENGTH}. */
const lineOf = (ref: string, title: string, ending: string): string => {
  const room = Math.max(24, MAX_ROW_LENGTH - ref.length - ending.length - 3);
  return `${ref} “${clipAtWord(title, room)}”${ending}`;
};

/** `“name”` + `ending` as a title of the machine item: only the name gives way, with its closing quote kept. */
const titleOf = (name: string, ending: string): string =>
  `“${clipAtWord(name, Math.max(8, NOTICE_TITLE_LENGTH - ending.length - 2))}”${ending}`;

/** Who was told last, and when; nothing while nobody was. */
const toldWords = (thing: Stuck, seen: StuckSeen, fleet: ReadonlyMap<string, WardenSessionView>): string => {
  if (seen.lead === undefined || seen.told === undefined) return '';
  const who = seen.told === thing.ferret ? 'It' : `Its lead ${ferretRef(seen.told, fleet)}`;
  return ` ${who} was told at ${when(seen.lead)}.`;
};

/** The facts of a row, in the words of the owner: who has it, since when, and (only when it really happened) that its lead was told. */
const rowOf = (
  thing: Stuck,
  seen: StuckSeen,
  fleet: ReadonlyMap<string, WardenSessionView>,
  ended: boolean,
): StuckRow => {
  const who = ferretRef(thing.ferret, fleet);
  const facts =
    thing.kind === 'task'
      ? ended
        ? `${who} has ended, and nobody has worked on it since ${when(thing.idleSince)} (in ${thing.laneName}).`
        : `${who} has not moved it ${taskSince(thing, seen)} (in ${thing.laneName}).`
      : ended
        ? `you replied, but ${who} has ended.`
        : `you replied, and ${who} has not gone on with it since at least ${when(seen.since)}.`;
  const short = fleet.get(thing.ferret)?.config.teammate === undefined ? 'its ferret' : who;
  const title = titleOf(thing.title, ended ? ` waits: ${short} has ended` : ` waits for ${short}`);
  return {
    key: thing.key,
    title,
    name: thing.title,
    line: lineOf(thing.ref, thing.title, `: ${facts}${toldWords(thing, seen, fleet)}`),
    since: seen.since,
  };
};

/** Said to whoever can still ask. */
const askedWords = ({ nobodyAsked }: Stuck): string =>
  nobodyAsked ? ' It waits for the owner, but no question is open, so nobody was asked.' : '';

/** One line of the message to a lead: the thing, its ferret (id for the commands; `own`: it stands below that lead) and what stands. */
const leadLine = (
  thing: Stuck,
  seen: StuckSeen,
  fleet: ReadonlyMap<string, WardenSessionView>,
  ended: boolean,
  own: boolean,
): string => {
  const callsign = fleet.get(thing.ferret)?.config.teammate;
  const who = `${own ? 'your' : 'the'} ferret ${callsign === undefined ? '' : `${wardenTeammateToken(callsign)} `}(id ${thing.ferret})`;
  const facts =
    thing.kind === 'task'
      ? ended
        ? `${who} has ended, and the task is still open.`
        : `${who} has not moved it ${taskSince(thing, seen)}.`
      : ended
        ? `${who} has ended, and the owner’s answer waits for it.`
        : `${who} has not gone on with it since at least ${when(seen.since)}, and reminders did not help.`;
  return lineOf(thing.ref, thing.title, `: ${facts}${askedWords(thing)}${toldWords(thing, seen, fleet)}`);
};

/** One line of the message to the ferret that has the task. */
const ownLine = (thing: Stuck, seen: StuckSeen): string =>
  lineOf(
    thing.ref,
    thing.title,
    `: it has not moved ${taskSince(thing, seen)} (in ${thing.laneName}).${askedWords(thing)}`,
  );

/** What a message is made of: a line for each thing, how many more there are, the command, and the ids of the tasks among them. */
type Wording = (lines: readonly string[], hidden: number, cli: string, tasks: readonly string[]) => string;

/** How a ferret says that it has them. The line is written out, for a word in its chat reaches nobody. */
const sayHaveIt = (tasks: readonly string[], cli: string): string =>
  `If you have ${tasks.length === 1 ? 'it' : 'them'}, type \`${cli} notice take ${tasks.join(' ')}\`: then nobody asks again while you work, for a day at most.`;

/** The ONE message a ferret nobody leads is typed about its own tasks: the choice is its own. */
const ownMessage: Wording = (lines, hidden, cli, tasks) =>
  [
    lines.length + hidden === 1 ? 'A task of yours stands still:' : 'Tasks of yours stand still:',
    ...lines.map(line => `- ${line}`),
    ...(hidden > 0 ? [`…and ${String(hidden)} more.`] : []),
    sayHaveIt(tasks, cli),
    `Else move it to where it stands (\`${cli} task stage <id> <stage>\`), or say what it waits for (\`${cli} task block <id> "<what>"\`).`,
  ].join('\n');

/** The ONE message a lead is typed: what stands under it, and the ways out. */
const leadMessage: Wording = (lines, hidden, cli, tasks) =>
  [
    lines.length + hidden === 1 ? 'One thing under you is stuck:' : 'Things under you are stuck:',
    ...lines.map(line => `- ${line}`),
    ...(hidden > 0 ? [`…and ${String(hidden)} more.`] : []),
    ...(tasks.length === 0 ? [] : [sayHaveIt(tasks, cli)]),
    `If the work is done, move the task on. Otherwise ask a ferret what stands in the way (\`${cli} send <id> "<message>"\`), start an ended one again (\`${cli} resume <id>\`), or give the task to another (\`${cli} task assign <id> <ferret>\`).`,
    ...(tasks.length === 0 ? [] : [NO_ANSWER]),
  ].join('\n');

/** The title of the machine item: the one thing by its name, or how many and the oldest, so nobody presses Got it without knowing for what. */
export const stuckTitle = (rows: readonly Pick<StuckRow, 'title' | 'name'>[]): string =>
  rows.length === 1
    ? (rows[0]?.title ?? '')
    : titleOf(rows[0]?.name ?? '', ` and ${String(rows.length - 1)} more are stuck`);

/**
 * Whom to tell about each stuck thing this sweep, which rows the machine item lists, and what to remember. Deterministic: the
 * same inputs give the same plan in the same order. A thing joins the memory at its first look; its lead is told after two of its
 * periods (the ferret itself where nobody leads it), each one above when the one before had its time, the item lists it after the last of them, and it is forgotten the moment it is not stuck.
 */
export function planStuckWork(input: StuckPlanInput): StuckPlan {
  const nowMs = instantMs(input.now) ?? 0;
  const fleet = new Map(input.fleet.map(session => [session.config.id, session]));
  const firstLook = input.memory?.firstLook ?? input.now;
  const asleep = asleepUntil(input.memory, input.now);
  /** How long something has stood since `fromMs`, in time that was looked at. */
  const stoodMs = (fromMs: number): number => awakeMs(fromMs, nowMs, asleep);
  const quiet = stoodMs(instantMs(firstLook) ?? nowMs) < FIRST_LOOK_GRACE_MS;
  const things: Record<string, StuckSeen> = {};
  const list: StuckRow[] = [];
  /** Per lead, in the order met: what is due now (a message is made from it once every thing is read). */
  const due = new Map<string, { thing: Stuck; seen: StuckSeen; ended: boolean }[]>();
  /** The live lead to type to, none when the owner does not let the Warden type alone (then the owner is the lead). */
  const leadFor = (ferret: string): string | undefined => (input.mayNudge ? leadOf(ferret, fleet) : undefined);
  /** Whether `above` stands somewhere above `ferret`: in its line of living leads. */
  const standsAbove = (above: string, ferret: string): boolean => {
    const seen = new Set<string>();
    let next = leadOf(ferret, fleet);
    while (next !== undefined && next !== above && !seen.has(next)) {
      seen.add(next);
      next = leadOf(next, fleet);
    }
    return next === above;
  };
  /** The ferret whose task it is, where another one has it and neither stands above the other: that one leads the task from beside. */
  const leadBeside = (thing: Stuck): string | undefined =>
    thing.owner !== thing.ferret &&
    alive(thing.owner) &&
    !standsAbove(thing.owner, thing.ferret) &&
    !standsAbove(thing.ferret, thing.owner)
      ? thing.owner
      : undefined;
  /** Who hears of a thing first; nobody where the owner does not let the Warden type alone. */
  const firstLead = (thing: Stuck): string | undefined =>
    input.mayNudge ? (leadBeside(thing) ?? leadFor(thing.ferret)) : undefined;
  /** What a ferret nobody leads hears of its own tasks. */
  const own = new Map<string, { thing: Stuck; seen: StuckSeen; ended: boolean }[]>();
  const alive = (id: string): boolean => {
    const session = fleet.get(id);
    return session !== undefined && !isTerminalStatus(session.state.status);
  };
  /**
   * The next to hear of a thing is `lead`. One that was told of the ferret itself, that it rests or hangs, and nothing has happened on the
   * task since, HAS its message: it has its time for that one, and then the one above it is next. A word that was handed on up stands with the
   * last lead that got it, and whoever is below that one heard it before. With nobody left it is a row.
   */
  const goTo = (
    lead: string | undefined,
    entry: { thing: Stuck; seen: StuckSeen; ended: boolean },
    passed: readonly string[] = [],
  ): void => {
    const { thing, seen, ended } = entry;
    const letter = input.letters.findLast(
      each =>
        each.ferret === thing.ferret &&
        lead !== undefined &&
        (each.to === lead || standsAbove(each.to, lead)) &&
        !passed.includes(each.to) &&
        (instantMs(each.at) ?? 0) > thing.lastEventMs &&
        thing.takeAfter(each.at) === undefined,
    );
    if (lead !== undefined && (thing.kind !== 'task' || letter === undefined)) {
      due.set(lead, [...(due.get(lead) ?? []), entry]);
      return;
    }
    if (lead === undefined || letter === undefined) {
      list.push(rowOf(thing, seen, fleet, ended));
      return;
    }
    const { turned, has } = timeOf({ lead: letter.at }, fleet.get(letter.to), stoodMs);
    const { turned: _ofAnother, ...rest } = seen;
    const told = {
      ...rest,
      lead: letter.at,
      told: letter.to,
      ...(turned === undefined ? {} : { turned: isoFromMs(turned) }),
    };
    things[thing.key] = told;
    if (!has) goTo(leadFor(letter.to), { thing, seen: told, ended }, [...passed, letter.to]);
  };
  /** Whether a step is due for a thing that has waited since `fromMs`. */
  const isDue = (fromMs: number, usualMs: number): boolean => stoodMs(fromMs) >= usualMs;
  for (const thing of [
    ...stuckTasks(input.tasks, false),
    ...stuckTasks(input.held, true),
    ...stuckItems(input.items),
  ]) {
    const remembered = input.memory?.things[thing.key];
    // A card with an event of its own after the Warden first saw it stuck (a change of lane is one) has MOVED: it is a new thing.
    const kept =
      remembered !== undefined && thing.lastEventMs > (instantMs(remembered.since) ?? Number.POSITIVE_INFINITY)
        ? undefined
        : remembered;
    const known: StuckSeen = kept ?? { since: input.now };
    // What a ferret has is no row any more, for as long as the board says so; a word that holds nothing leaves the row as it is.
    const rowTake = known.listed === undefined || !thing.held ? undefined : thing.takeAfter(known.listed);
    const time =
      known.lead === undefined || known.told === undefined
        ? undefined
        : timeOf({ lead: known.lead, turned: known.turned }, fleet.get(known.told), stoodMs);
    const seen: StuckSeen = {
      ...(rowTake === undefined ? known : withoutListed(known)),
      ...(time?.turned === undefined ? {} : { turned: isoFromMs(time.turned) }),
    };
    const sinceMs = instantMs(seen.since) ?? nowMs;
    // Off: what was listed is not any more (the item is closed), so it is news again when the Warden is switched on.
    things[thing.key] = input.enabled ? seen : withoutListed(seen);
    if (!input.enabled || quiet) continue;
    const ended = !alive(thing.ferret);
    // Listed already: it stays a row while it stays stuck.
    if (seen.listed !== undefined) {
      list.push(rowOf(thing, seen, fleet, ended));
      continue;
    }
    // Remembered and not stale for a while, its card unmoved: nothing NEW is said, nothing is counted from this look.
    if (thing.held) continue;
    const take = thing.takeAfter(seen.lead, seen.told);
    if (take !== undefined && input.mayNudge) {
      goTo(take.by === thing.ferret ? firstLead(thing) : leadFor(take.by), { thing, seen, ended });
      continue;
    }
    if (seen.lead === undefined) {
      // A task whose ferret has ended is due at once (nothing is waited for); an item whose ferret has ended waits an hour from
      // the first sight (the owner may have answered just now); a live ferret gets two periods.
      const lastWord = thing.kind === 'item' && ended ? ENDED_ITEM_WAIT_MS : 2 * thing.periodMs;
      if (!(thing.kind === 'task' && ended) && !isDue(sinceMs, lastWord)) continue;
      // Its live lead; none when the line ends at the owner (a top-level ferret with a task of its own).
      const lead = firstLead(thing);
      if (lead !== undefined) {
        goTo(lead, { thing, seen, ended });
        continue;
      }
      // Nobody leads it: it hears of its own task itself, while it lives.
      if (thing.kind === 'task' && !ended && input.mayNudge) {
        own.set(thing.ferret, [...(own.get(thing.ferret) ?? []), { thing, seen, ended }]);
        continue;
      }
      // Nobody can be told: the owner is the lead, so it is a row of the item now.
      const stamped = { ...seen, lead: input.now };
      things[thing.key] = stamped;
      list.push(rowOf(thing, stamped, fleet, ended));
      continue;
    }
    // Somebody was told: one more period, and it goes on. A thing nobody could be told about is the owner's at once
    // (a row whose item was refused is tried again at the next look, not left waiting for a period).
    const leadMs = instantMs(seen.lead) ?? nowMs;
    const waits =
      thing.kind === 'task' && time !== undefined
        ? time.has
        : (seen.told !== undefined || firstLead(thing) !== undefined) && !isDue(leadMs, thing.periodMs);
    if (waits) continue;
    // The next one above the one that was told, while there is one: the owner is the last to hear of it.
    const above =
      seen.told === undefined ? undefined : seen.told === thing.ferret ? firstLead(thing) : leadFor(seen.told);
    goTo(above, { thing, seen, ended });
  }
  const tell: StuckMessage[] = [];
  const messageOf = (
    sessionId: string,
    group: readonly { thing: Stuck; seen: StuckSeen; ended: boolean }[],
    toLead: boolean,
  ): StuckMessage => {
    const ordered = [...group].sort(
      (left, right) => left.seen.since.localeCompare(right.seen.since) || left.thing.key.localeCompare(right.thing.key),
    );
    const lines = ordered
      .slice(0, MAX_NAMED_TO_LEAD)
      .map(({ thing, seen, ended }) =>
        toLead ? leadLine(thing, seen, fleet, ended, standsAbove(sessionId, thing.ferret)) : ownLine(thing, seen),
      );
    return {
      keys: ordered.map(entry => entry.thing.key),
      sessionId,
      message: (toLead ? leadMessage : ownMessage)(
        lines,
        ordered.length - lines.length,
        input.clientName,
        ordered.flatMap(({ thing }) => (thing.kind === 'task' ? [thing.key.slice(TASK_KEY.length)] : [])),
      ),
      fallbacks: ordered.map(entry => rowOf(entry.thing, entry.seen, fleet, entry.ended)),
    };
  };
  for (const [ferret, group] of own) tell.push(messageOf(ferret, group, false));
  for (const [lead, group] of due) tell.push(messageOf(lead, group, true));
  return {
    tell,
    list: list.sort((left, right) => left.since.localeCompare(right.since) || left.key.localeCompare(right.key)),
    memory: {
      firstLook,
      things,
      lastLook: input.now,
      asleep: stillNeeded(asleep, [
        ...(quiet ? [firstLook] : []),
        ...Object.values(things).map(seen => seen.since),
        // The day of a ferret that says it has a task may have begun before the Warden saw anything stuck.
        isoFromMs(nowMs - ASLEEP_KEPT_MS),
      ]),
    },
  };
}
