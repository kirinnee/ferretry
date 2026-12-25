/**
 * STUCK WORK: the way UP when reminders do not help. The board reminds the ferret of a stale task, and Agenda nudges a ferret that
 * stays silent on an item the owner replied to; neither says anything to anybody above when the ferret still does not answer
 * (the board reminds for ever, Agenda stops after seven). This module is the one place that does, in the same two steps the
 * Warden takes for an orphaned task (`orphans.ts`):
 *
 * 1. the ferret's LEAD hears, once: a live autonomous lead above it (`leadOf`), typed as a plain message;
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
 * sixty tasks that were already stale at boot make no message.
 *
 * Pure: the board, the open asks, the fleet and the memory arrive through the arguments.
 */
import { formatTaskRef, type TaskView, workLaneName, workLaneStaleAfterMs } from '@ferretry/plugin-board/contract';
import { leadOf } from './lead.ts';
import { AGENDA_PUSH_BODY_LENGTH, clipAtWord } from './protocol.ts';
import { instantMs } from './time.ts';
import { isTerminalStatus, type WardenSessionView } from './types.ts';

/** Nothing is told or listed until this long after the first look: what was stale before this build is not news. */
export const FIRST_LOOK_GRACE_MS = 60 * 60_000;

/**
 * How long an item that rests on its ferret waits for each step: Agenda's third nudge falls about 3.5 h after the rest began
 * (30 min, then 1 h, then 2 h), so by 4 h the ferret has had the reminders there are; the same again after the lead was told.
 */
export const ITEM_PERIOD_MS = 4 * 60 * 60_000;

/** One open agenda item that rests on its ferret, as the way up reads it (the part of an Asks row it needs). */
export interface RestingItem {
  readonly id: string;
  /** `^A12`. */
  readonly ref: string;
  readonly title: string;
  /** The ferret the item rests on (the ferret that raised it). */
  readonly ferret: string;
  /** When the item began to rest on it. */
  readonly at: string;
}

/** What the way up remembers about one stuck thing: since when the Warden has seen it stuck, and each step already taken. */
interface StuckSeen {
  readonly since: string;
  /** When its lead was told (or `none`: there was no lead to tell). */
  readonly lead?: string;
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
  readonly line: string;
  readonly since: string;
}

/** A message to a live lead, and the row the thing becomes when the message cannot be typed. */
interface StuckMessage {
  readonly key: string;
  readonly sessionId: string;
  readonly message: string;
  readonly fallback: StuckRow;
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
  /** Every open agenda item that rests on its ferret and is not snoozed. */
  readonly items: readonly RestingItem[];
  /** Every session this daemon holds, live and finished. */
  readonly fleet: readonly WardenSessionView[];
  readonly memory: StuckMemory | undefined;
  readonly now: string;
  /** Whether the Warden is on: off, nobody is told and nothing is listed, but what recovered is still forgotten. */
  readonly enabled: boolean;
  /** The CLI a ferret or a person actually types. */
  readonly clientName: string;
}

const flatten = (value: string): string => value.replaceAll(/\s+/gu, ' ').trim();

/** How long, in words a person reads: under an hour, then hours, then days. Whole units, so a line changes at most hourly. */
export const howLong = (ms: number): string => {
  const hours = Math.floor(Math.max(0, ms) / 3_600_000);
  if (hours < 1) return 'under an hour';
  if (hours < 48) return hours === 1 ? '1 hour' : `${String(hours)} hours`;
  return `${String(Math.floor(hours / 24))} days`;
};

/** The ferret a task is for: its assignee, else its owner (Board's rule). */
const taskFerret = (view: Pick<TaskView, 'owner' | 'assignee'>): string => view.assignee ?? view.owner;

/** One thing that is stuck now: its key, the words that name it, how long one reminder period is, and its ferret. */
interface Stuck {
  readonly key: string;
  readonly ferret: string;
  readonly periodMs: number;
  readonly name: string;
  /** When it last moved (a task's last touch, an item's rest began): how long it has stood is read from it. */
  readonly idleSince: string;
  /** What is said once the time is known: the sentence after the name, without its ending. */
  readonly detail: (idle: string) => string;
}

const stuckTasks = (tasks: readonly TaskView[]): readonly Stuck[] =>
  tasks.flatMap(view => {
    const periodMs = workLaneStaleAfterMs(view.lane);
    if (view.activity !== 'stale' || periodMs === null) return [];
    const ferret = taskFerret(view);
    return [
      {
        key: `task:${view.id}`,
        ferret,
        periodMs,
        name: `${formatTaskRef(view)} “${flatten(view.title)}”`,
        idleSince: view.lastTouchedAt ?? view.createdAt,
        detail: idle =>
          `has had no activity for ${idle} in ${workLaneName(view.lane)}; its ferret did not move it when reminded`,
      },
    ];
  });

const stuckItems = (items: readonly RestingItem[]): readonly Stuck[] =>
  items.map(item => ({
    key: `item:${item.id}`,
    ferret: item.ferret,
    periodMs: ITEM_PERIOD_MS,
    name: `the agenda item ${item.ref} “${flatten(item.title)}”`,
    idleSince: item.at,
    detail: idle => `has waited ${idle} on its ferret, which did not answer when reminded`,
  }));

/** The row a stuck thing is on the item: one line that fits a push body, with the ending kept. */
const rowOf = (thing: Stuck, since: string, nowMs: number): StuckRow => {
  const tail = ` ${thing.detail(howLong(nowMs - (instantMs(thing.idleSince) ?? nowMs)))}.`;
  const room = Math.max(24, AGENDA_PUSH_BODY_LENGTH - tail.length);
  return { key: thing.key, line: flatten(`${clipAtWord(thing.name, room)}${tail}`), since };
};

/** The message a lead is typed: what stands, and the ways out. */
const leadMessage = (thing: Stuck, cli: string, nowMs: number): string =>
  `${clipAtWord(thing.name, 200)} ${thing.detail(howLong(nowMs - (instantMs(thing.idleSince) ?? nowMs)))}. You lead that ferret, so look at it: ask it what stands in the way, or take it over (\`${cli} ps\` shows it).`;

/** The title of the machine item: one thing, or how many. */
export const stuckTitle = (count: number): string =>
  count === 1 ? 'One thing is stuck' : `${String(count)} things are stuck`;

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
  const tell: StuckMessage[] = [];
  const list: StuckRow[] = [];
  const alive = (id: string): boolean => {
    const session = fleet.get(id);
    return session !== undefined && !isTerminalStatus(session.state.status);
  };
  for (const thing of [...stuckTasks(input.tasks), ...stuckItems(input.items)]) {
    const kept = input.memory?.things[thing.key];
    const seen: StuckSeen = kept ?? { since: input.now };
    const sinceMs = instantMs(seen.since) ?? nowMs;
    things[thing.key] = seen;
    if (!input.enabled || quiet) continue;
    // Listed already: it stays a row while it stays stuck.
    if (seen.listed !== undefined) {
      list.push(rowOf(thing, seen.since, nowMs));
      continue;
    }
    // A ferret that has ended cannot answer a reminder: nothing is waited for, the lead step is due now.
    const ended = !alive(thing.ferret);
    if (seen.lead === undefined) {
      if (!ended && nowMs - sinceMs < 2 * thing.periodMs) continue;
      // The live autonomous lead above it; none when the line ends at the owner (a top-level ferret, or a lead the owner drives
      // in an interactive chat, where a typed message would land in the middle of their conversation).
      const lead = leadOf(thing.ferret, fleet);
      if (lead !== undefined) {
        tell.push({
          key: thing.key,
          sessionId: lead,
          message: leadMessage(thing, input.clientName, nowMs),
          fallback: rowOf(thing, seen.since, nowMs),
        });
        continue;
      }
      // Nobody above can be told: the owner is the lead, so it is a row of the item now.
      things[thing.key] = { ...seen, lead: input.now };
      list.push(rowOf(thing, seen.since, nowMs));
      continue;
    }
    // The lead was told: one more period, and it is the owner's to read. A thing nobody above can be told about is the owner's at once
    // (a row whose item was refused is tried again at the next look, not left waiting for a period).
    if (leadOf(thing.ferret, fleet) === undefined || nowMs - (instantMs(seen.lead) ?? nowMs) >= thing.periodMs)
      list.push(rowOf(thing, seen.since, nowMs));
  }
  return {
    tell,
    list: list.sort((left, right) => left.since.localeCompare(right.since) || left.key.localeCompare(right.key)),
    memory: { firstLook, things },
  };
}
