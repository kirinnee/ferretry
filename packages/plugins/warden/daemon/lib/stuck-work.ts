/**
 * STUCK WORK: the way UP when reminders do not help. The board reminds the ferret of a stale task, and Agenda nudges a ferret that
 * stays silent on an item the owner replied to; neither says anything to anybody above when the ferret still does not answer
 * (the board reminds for ever, Agenda stops after seven). This module is the one place that does, in the same two steps the
 * Warden takes for an orphaned task (`orphans.ts`):
 *
 * 1. the ferret's LEAD hears, once: a live autonomous lead above it (`leadOf`), typed as a plain message. ONE message per lead per
 *    look, naming up to {@link MAX_NAMED_TO_LEAD} things and "and N more": a lead with thirty finished helpers gets one message;
 * 2. after one more reminder period the thing is a row of the ONE machine item "Stuck work" (`stuck-item.ts`), SILENTLY: the
 *    design buzzes the phone for owner-only things alone. A row leaves it when the thing moves, and the item closes when it is empty.
 *
 * A ferret with no live lead goes straight to step 2 when its time comes.
 *
 * WHEN. "Reminders do not help" is read by TIME from this module's own first look, never from the reminders' counters, which
 * belong to the board and to Agenda: a stale task's ferret is reminded once per lane threshold (the board's
 * `STALE_AFTER_MINUTES`), so two thresholds past the first look it has had two and did not move; an item that rests on its
 * ferret gets its third nudge about 3.5 h after it began, so after {@link ITEM_PERIOD_MS} twice over it has had them all.
 * Counting begins with the first look of this build, and NOTHING is told or listed in the first {@link FIRST_LOOK_GRACE_MS}:
 * sixty tasks that were already stale at boot make no message. An agenda item's time is the Warden's OWN first sight of it resting
 * (`since`), never the time it was raised: the item may be days old and have begun to rest on its ferret an hour ago.
 *
 * A thing the Warden has seen is forgotten as soon as the CARD itself moves (`stuck-unmoved.ts`: closed, dropped, blocked, an
 * event of its own in its history after it was first seen stuck: a change of lane is one) or the item no longer rests on a ferret. A task that is merely not stale for a
 * while (the board counts a reminder that wakes the focused ferret as a touch) is HELD: remembered as it was, nothing new is
 * said at that look, and a row it already is stays a row.
 *
 * Pure: the board, the open asks, the fleet and the memory arrive through the arguments.
 */
import {
  formatTaskRef,
  isUnbegun,
  type TaskView,
  workLaneName,
  workLaneStaleAfterMs,
} from '@ferretry/plugin-board/contract';
import { NOTICE_TITLE_LENGTH } from '@ferretry/core-asks/contract/v2';
import { leadOf } from './lead.ts';
import { clipAtWord } from './protocol.ts';
import { wardenTeammateToken } from './prompt.ts';
import { latestEventMs } from './stuck-unmoved.ts';
import { instantMs, pacificOf } from './time.ts';
import { isTerminalStatus, type WardenSessionView } from './types.ts';

/** Nothing is told or listed until this long after the first look: what was stale before this build is not news. */
export const FIRST_LOOK_GRACE_MS = 60 * 60_000;

/**
 * A board reminder counts for a woken task only while it is younger than one of the task's periods plus this: a ferret that works
 * again is not reminded again, so its mark gets old and nothing is said on it.
 */
const REMINDER_FRESH_SLACK_MS = 5 * 60_000;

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
  /** When its lead was told (or when nobody above could be: then there is no lead to name). */
  readonly lead?: string;
  /** The session its lead message went to: a row says "its lead :x was told" only for this one, and only when there is one. */
  readonly told?: string;
  /** When it became a row of the item. */
  readonly listed?: string;
}

/** Everything remembered: when this build first looked, and each stuck thing by key (`task:<id>` or `item:<id>`). */
export interface StuckMemory {
  readonly firstLook: string;
  readonly things: Readonly<Record<string, StuckSeen>>;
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

/** ONE message to a live lead about everything below it that is due, and the rows those things become when it cannot be typed. */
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
  /** Remembered tasks the board no longer calls stale whose card has NOT moved (`stuck-unmoved.ts`): kept, and said nothing new about. */
  readonly held: readonly TaskView[];
  /**
   * Tasks the board's sweep reminded whose card has not moved since (`stuck-unmoved.ts`), though the board no longer calls them
   * stale: a ferret that answers its reminder at once wakes within seconds. They go through the steps like a stale task.
   */
  readonly woken: readonly TaskView[];
  /** When the board's sweep last reminded each task's ferret, by key (`task:<id>`): what each step of a woken task waits for. */
  readonly reminders: Readonly<Record<string, string>>;
  /** Every open agenda item that rests on its ferret and is not snoozed. */
  readonly items: readonly RestingItem[];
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

const flatten = (value: string): string => value.replaceAll(/\s+/gu, ' ').trim();

/** One thing that is stuck now: its key, how long one reminder period is, and the words that name it. */
interface Stuck {
  readonly key: string;
  readonly kind: 'task' | 'item';
  readonly ferret: string;
  readonly periodMs: number;
  /** `&F12` or `^A12`. */
  readonly ref: string;
  readonly title: string;
  /** A task: when the board last saw it touched, and the lane it stands in (both empty for an item). */
  readonly idleSince: string;
  readonly laneName: string;
  /** A remembered task the board no longer calls stale whose card has not moved: nothing NEW is said about it. */
  readonly held: boolean;
  /** A task the board no longer calls stale that its sweep reminded: each of its steps waits for a reminder of its own. */
  readonly woken: boolean;
  /** When the newest event of the card's own history happened (an item has none). */
  readonly lastEventMs: number;
}

/** What is remembered of a thing, less the step that put it on the item: the Warden is off, so the item is closed. */
const withoutListed = ({ listed: _listed, ...kept }: StuckSeen): StuckSeen => kept;

/** The ferret a task is for: its assignee, else its owner (Board's rule). */
const taskFerret = (view: Pick<TaskView, 'owner' | 'assignee'>): string => view.assignee ?? view.owner;

const stuckTasks = (tasks: readonly TaskView[], held: boolean, woken = false): readonly Stuck[] =>
  tasks.flatMap(view => {
    // One that nobody has begun rests on Triage's clock, as Board reads it.
    const periodMs = workLaneStaleAfterMs(isUnbegun(view) ? 'new' : view.lane);
    if ((!held && !woken && view.activity !== 'stale') || periodMs === null) return [];
    return [
      {
        key: `task:${view.id}`,
        held,
        woken,
        lastEventMs: latestEventMs(view),
        kind: 'task' as const,
        ferret: taskFerret(view),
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
    woken: false,
    lastEventMs: Number.NEGATIVE_INFINITY,
    kind: 'item' as const,
    ferret: item.ferret,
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
 * earlier (a reminder that woke its ferret is a touch, so the last touch slides forward and only the first sight is true).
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

/** The facts of a row, in the words of the owner: who has it, since when, and (only when it really happened) that its lead was told. */
const rowOf = (
  thing: Stuck,
  seen: StuckSeen,
  fleet: ReadonlyMap<string, WardenSessionView>,
  ended: boolean,
): StuckRow => {
  const who = ferretRef(thing.ferret, fleet);
  const told =
    seen.lead === undefined || seen.told === undefined
      ? ''
      : ` Its lead ${ferretRef(seen.told, fleet)} was told at ${when(seen.lead)}.`;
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
    line: lineOf(thing.ref, thing.title, `: ${facts}${told}`),
    since: seen.since,
  };
};

/** One line of the message to a lead: the thing, its ferret (id for the commands) and what stands. */
const leadLine = (
  thing: Stuck,
  seen: StuckSeen,
  fleet: ReadonlyMap<string, WardenSessionView>,
  ended: boolean,
): string => {
  const callsign = fleet.get(thing.ferret)?.config.teammate;
  const who = `${callsign === undefined ? '' : `${wardenTeammateToken(callsign)} `}(id ${thing.ferret})`;
  const facts =
    thing.kind === 'task'
      ? ended
        ? `your ferret ${who} has ended, and the task is still open.`
        : `your ferret ${who} has not moved it ${taskSince(thing, seen)}, and reminders did not help.`
      : ended
        ? `your ferret ${who} has ended, and the owner’s answer waits for it.`
        : `your ferret ${who} has not gone on with it since at least ${when(seen.since)}, and reminders did not help.`;
  return lineOf(thing.ref, thing.title, `: ${facts}`);
};

/** The ONE message a lead is typed: what stands under it, and the ways out. */
const leadMessage = (lines: readonly string[], hidden: number, cli: string): string =>
  [
    lines.length + hidden === 1 ? 'One thing under you is stuck:' : 'Things under you are stuck:',
    ...lines.map(line => `- ${line}`),
    ...(hidden > 0 ? [`…and ${String(hidden)} more.`] : []),
    `If the work is done, move the task on. Otherwise ask a ferret what stands in the way (\`${cli} send <id> "<message>"\`), start an ended one again (\`${cli} resume <id>\`), or take the work over.`,
  ].join('\n');

/** The title of the machine item: the one thing by its name, or how many and the oldest, so nobody presses Got it without knowing for what. */
export const stuckTitle = (rows: readonly Pick<StuckRow, 'title' | 'name'>[]): string =>
  rows.length === 1
    ? (rows[0]?.title ?? '')
    : titleOf(rows[0]?.name ?? '', ` and ${String(rows.length - 1)} more are stuck`);

/**
 * Whom to tell about each stuck thing this sweep, which rows the machine item lists, and what to remember. Deterministic: the
 * same inputs give the same plan in the same order. A thing joins the memory at its first look; its lead is told after two of its
 * periods, the item lists it after three (one more period after the lead), and it is forgotten the moment it is not stuck.
 */
export function planStuckWork(input: StuckPlanInput): StuckPlan {
  const nowMs = instantMs(input.now) ?? 0;
  const fleet = new Map(input.fleet.map(session => [session.config.id, session]));
  const firstLook = input.memory?.firstLook ?? input.now;
  const quiet = nowMs - (instantMs(firstLook) ?? nowMs) < FIRST_LOOK_GRACE_MS;
  const things: Record<string, StuckSeen> = {};
  const list: StuckRow[] = [];
  /** Per lead, in the order met: what is due now (a message is made from it once every thing is read). */
  const due = new Map<string, { thing: Stuck; seen: StuckSeen; ended: boolean }[]>();
  /** The live autonomous lead to type to, none when the owner does not let the Warden type alone (then the owner is the lead). */
  const leadFor = (ferret: string): string | undefined => (input.mayNudge ? leadOf(ferret, fleet) : undefined);
  const alive = (id: string): boolean => {
    const session = fleet.get(id);
    return session !== undefined && !isTerminalStatus(session.state.status);
  };
  for (const thing of [
    ...stuckTasks(input.tasks, false),
    ...stuckTasks(input.held, true),
    ...stuckTasks(input.woken, false, true),
    ...stuckItems(input.items),
  ]) {
    // A woken task counts only while its ferret is alive: a ferret that ended hands its card back through the board (or orphans it),
    // and that way, not this one, tells the owner.
    if (thing.woken && !alive(thing.ferret)) continue;
    const remembered = input.memory?.things[thing.key];
    // A card with an event of its own after the Warden first saw it stuck (a change of lane is one) has MOVED: it is a new thing.
    const kept =
      remembered !== undefined && thing.lastEventMs > (instantMs(remembered.since) ?? Number.POSITIVE_INFINITY)
        ? undefined
        : remembered;
    const seen: StuckSeen = kept ?? { since: input.now };
    const sinceMs = instantMs(seen.since) ?? nowMs;
    // Off: what was listed is not any more (the item is closed), so it is news again when the Warden is switched on.
    things[thing.key] = input.enabled ? seen : withoutListed(seen);
    if (!input.enabled || quiet) continue;
    const ended = !alive(thing.ferret);
    const remindedMs = instantMs(input.reminders[thing.key] ?? '');
    /** The board's reminder, while it is fresh: the only thing a woken task's steps wait for. */
    const reminder =
      remindedMs !== undefined && nowMs - remindedMs < thing.periodMs + REMINDER_FRESH_SLACK_MS
        ? remindedMs
        : undefined;
    // Listed already: it stays a row while it stays stuck.
    if (seen.listed !== undefined) {
      list.push(rowOf(thing, seen, fleet, ended));
      continue;
    }
    // Remembered and not stale for a while, its card unmoved: nothing NEW is said, nothing is counted from this look.
    if (thing.held) continue;
    if (seen.lead === undefined) {
      // A task whose ferret has ended is due at once (nothing is waited for); an item whose ferret has ended waits an hour from
      // the first sight (the owner may have answered just now); a live ferret gets two periods, the reminders there are.
      const waited = nowMs - sinceMs;
      const lastWord = thing.kind === 'item' && ended ? ENDED_ITEM_WAIT_MS : 2 * thing.periodMs;
      // A woken task's lead step waits for a fresh reminder one period or more after the first sight, not for the clock.
      if (
        thing.woken
          ? reminder === undefined || reminder < sinceMs + thing.periodMs
          : !(thing.kind === 'task' && ended) && waited < lastWord
      )
        continue;
      // The live autonomous lead above it; none when the line ends at the owner (a top-level ferret, or a lead the owner drives
      // in an interactive chat, where a typed message would land in the middle of their conversation).
      const lead = leadFor(thing.ferret);
      if (lead !== undefined) {
        due.set(lead, [...(due.get(lead) ?? []), { thing, seen, ended }]);
        continue;
      }
      // Nobody above can be told: the owner is the lead, so it is a row of the item now.
      const stamped = { ...seen, lead: input.now };
      things[thing.key] = stamped;
      list.push(rowOf(thing, stamped, fleet, ended));
      continue;
    }
    // The lead was told: one more period, and it is the owner's to read. A thing nobody above can be told about is the owner's at once
    // (a row whose item was refused is tried again at the next look, not left waiting for a period).
    // A woken task's owner step waits for a fresh reminder later than the one the lead was told on.
    const leadMs = instantMs(seen.lead) ?? nowMs;
    if (
      thing.woken
        ? reminder !== undefined && reminder > leadMs
        : leadFor(thing.ferret) === undefined || nowMs - leadMs >= thing.periodMs
    )
      list.push(rowOf(thing, seen, fleet, ended));
  }
  const tell: StuckMessage[] = [];
  for (const [sessionId, group] of due) {
    const ordered = [...group].sort(
      (left, right) => left.seen.since.localeCompare(right.seen.since) || left.thing.key.localeCompare(right.thing.key),
    );
    const lines = ordered
      .slice(0, MAX_NAMED_TO_LEAD)
      .map(entry => leadLine(entry.thing, entry.seen, fleet, entry.ended));
    tell.push({
      keys: ordered.map(entry => entry.thing.key),
      sessionId,
      message: leadMessage(lines, ordered.length - lines.length, input.clientName),
      fallbacks: ordered.map(entry => rowOf(entry.thing, entry.seen, fleet, entry.ended)),
    });
  }
  return {
    tell,
    list: list.sort((left, right) => left.since.localeCompare(right.since) || left.key.localeCompare(right.key)),
    memory: { firstLook, things },
  };
}
