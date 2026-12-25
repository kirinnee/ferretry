/**
 * WHAT A BOARD TASK SAYS, AS PLAIN VALUES.
 *
 * A task face is two lines (`board-design.md` §4.0): the title, and one meta line made of short
 * SEGMENTS — `&F412 · owner→assignee · ● 4m · PR ✓ · ⛓ 2 · subs 2/3`. This file decides which segments
 * a task has and what each one says; the component only draws them. Nothing here reads the clock (the
 * caller passes `now`) or the network, so every state of a task can be driven with plain values.
 *
 * LIVENESS IS THE DAEMON'S: `activity` arrives on the task and is only worded here. The one exception
 * the page honours is the To test lane — a task there waits for the OWNER, so it is never worded as
 * stale or idle, whatever the daemon derived.
 */

import { livePrs } from '../../contract/pr-selection.ts';
import {
  type TaskView,
  formatTaskRef,
  type LaneCategory,
  openNonCardBlocks,
  type PrLink,
  SNOOZE_KIND,
  snoozeLine,
  snoozeWhy,
  type WorkBadge,
} from '../../contract/index.ts';
import { displayCallsign } from './callsign.ts';
import { BADGE_TEXT, STAGE_LABEL, WORK_KIND_HINT, WORK_KIND_LABEL } from './board-work-lanes.ts';

/** How a segment is coloured; `quiet` is the plain meta text. */
type BoardTone = 'quiet' | 'ok' | 'warn' | 'err' | 'pend' | 'accent';

/** The glyph a segment or count wears: the task draws it from the app's icon set, so no emoji font is needed. */
export type BoardIconName =
  | 'active'
  | 'to-test'
  | 'test-steps'
  | 'stale'
  | 'waiting'
  | 'orphaned'
  | 'blocked'
  | 'subs'
  | 'pr-merged'
  | 'pr-closed'
  | 'pr-draft'
  | 'pr-pass'
  | 'pr-fail'
  | 'pr-pending';

export interface BoardSegment {
  /** Stable per kind, so a test and a style can name one. */
  readonly key:
    | 'ref'
    | 'kind'
    | 'stage'
    | `badge-${Exclude<WorkBadge, 'blocked'>}`
    | 'people'
    | 'activity'
    | 'test'
    | 'pr'
    | 'snooze'
    | 'blocked'
    | 'subs'
    | 'shipped'
    | 'machine';
  readonly text: string;
  /** Drawn before the text, or `null`. */
  readonly icon: BoardIconName | null;
  readonly tone: BoardTone;
  /** The full sentence behind the short text, for a tooltip and a screen reader. */
  readonly title: string;
  /** Dropped from the compact (`side`) density, which keeps one short line. */
  readonly optional: boolean;
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** `now`, `4m`, `2h`, `3d`: the coarsest unit that is at least one. `null` when there is no instant. */
export const ageLabel = (instant: string | null, now: number): string | null => {
  if (instant === null) return null;
  const at = Date.parse(instant);
  if (Number.isNaN(at)) return null;
  const elapsed = Math.max(0, now - at);
  if (elapsed < MINUTE) return 'now';
  if (elapsed < HOUR) return `${Math.floor(elapsed / MINUTE)}m`;
  if (elapsed < DAY) return `${Math.floor(elapsed / HOUR)}h`;
  return `${Math.floor(elapsed / DAY)}d`;
};

/** A session's short name: its callsign, else the start of its id. */
export type FerretNames = (sessionId: string) => string;

const SHORT_ID = 8;

export const fallbackFerretName = (sessionId: string): string => sessionId.slice(0, SHORT_ID);

/** Names every ferret by its callsign from `known`, else by the start of its id. */
export const ferretNamer =
  (known: ReadonlyMap<string, string>): FerretNames =>
  sessionId => {
    const callsign = displayCallsign(known.get(sessionId));
    return callsign === '' ? fallbackFerretName(sessionId) : callsign;
  };

/** Names recorded with acts survive a helper leaving the live roster. The current name still wins when known. */
export const taskFerretNamer = (task: Pick<TaskView, 'history' | 'createdBy'>, names: FerretNames): FerretNames => {
  const saved = new Map<string, string>();
  for (const actor of [task.createdBy, ...task.history.map(event => event.actor)]) {
    if (actor.kind === 'ferret' && actor.name !== actor.ferret) saved.set(actor.ferret, actor.name);
  }
  return id => {
    const current = names(id);
    return current === fallbackFerretName(id) ? displayCallsign(saved.get(id)) || current : current;
  };
};

export const peopleLabel = (task: Pick<TaskView, 'owner' | 'assignee'>, names: FerretNames): string => {
  const owner = names(task.owner);
  return task.assignee === null || task.assignee === task.owner ? owner : `${owner}→${names(task.assignee)}`;
};

const activitySegment = (task: TaskView, category: LaneCategory | null, now: number): BoardSegment => {
  const age = ageLabel(task.lastTouchedAt, now);
  const make = (text: string, icon: BoardIconName | null, tone: BoardTone, title: string): BoardSegment => ({
    key: 'activity',
    text,
    icon,
    tone,
    title,
    optional: false,
  });
  if (category === 'verify') return make('to test', 'to-test', 'accent', 'Waiting for you to try it');
  switch (task.activity) {
    case 'active':
      return make(age === null ? 'active' : age, 'active', 'ok', 'A ferret is working on it now');
    case 'idle':
      return make(age === null ? 'idle' : `idle ${age}`, null, 'quiet', 'Nobody is working on it right now');
    case 'stale':
      return make(
        age === null ? 'stale' : `stale ${age}`,
        'stale',
        'warn',
        'Idle for longer than its lane allows. Nudge it or move it.',
      );
    case 'orphaned':
      return make('orphaned', 'orphaned', 'err', 'No ferret is left on it. Start one.');
  }
};

/** The PR the task face names: an open one first, else the newest merged one, else the last linked. */
export const headlinePr = (prs: readonly PrLink[]): PrLink | null => {
  if (prs.length === 0) return null;
  const open = prs.find(pr => pr.state === 'open');
  if (open !== undefined) return open;
  const merged = prs
    .filter(pr => pr.state === 'merged')
    .sort((a, b) => (b.mergedAt ?? '').localeCompare(a.mergedAt ?? ''));
  return merged[0] ?? prs[prs.length - 1] ?? null;
};

/**
 * How far a card that ships PRs in SEVERAL repos has got: merged ones of those still in play (a closed PR is given up on,
 * so it is no longer owed). `null` for a card whose PRs sit in one repo: the one PR is the whole story.
 */
export const prSetOf = (prs: readonly Pick<PrLink, 'repo' | 'state'>[]): { merged: number; total: number } | null => {
  if (new Set(prs.map(pr => pr.repo.toLowerCase())).size < 2) return null;
  const owed = prs.filter(pr => pr.state !== 'closed');
  return { merged: owed.filter(pr => pr.state === 'merged').length, total: owed.length };
};

const prSegment = (prs: readonly PrLink[]): BoardSegment | null => {
  const pr = headlinePr(prs);
  if (pr === null) return null;
  const set = prSetOf(prs);
  const more = set === null && prs.length > 1 ? ` +${prs.length - 1}` : '';
  const make = (text: string, icon: BoardIconName | null, tone: BoardTone, title: string): BoardSegment => ({
    key: 'pr',
    // Short on purpose: a lane card on a laptop is ~160 px wide and clips whole items that do not fit; the tooltip says it in full.
    text: set === null ? `${text}${more}` : `${set.merged}/${set.total} PRs`,
    icon,
    tone,
    title: `${set === null ? '' : `${set.merged} of ${set.total} merged · `}${title} (${pr.repo}#${pr.number})`,
    optional: false,
  });
  if (pr.state === 'merged') return make('PR', 'pr-merged', 'ok', 'Merged');
  if (pr.state === 'closed') return make('PR', 'pr-closed', 'quiet', 'Closed without merging');
  if (pr.draft) return make('PR', 'pr-draft', 'quiet', 'A draft PR');
  if (pr.checks === 'failing') return make('PR', 'pr-fail', 'err', 'CI is red');
  if (pr.checks === 'pending') return make('PR', 'pr-pending', 'pend', 'CI is running');
  if (pr.checks === 'passing') return make('PR', 'pr-pass', 'ok', 'CI is green');
  return make('PR', null, 'quiet', 'A PR is linked');
};

/**
 * Whether the task says how the owner tests it: a small marker when it does, and a quiet "no test steps" on a task
 * waiting to be tested that does not, so the missing ones stand out to the lead.
 */
const testSegment = (task: Pick<TaskView, 'howToTest'>, category: LaneCategory | null): BoardSegment | null => {
  if (task.howToTest.trim() !== '') {
    return {
      key: 'test',
      text: 'How to test',
      icon: 'test-steps',
      tone: 'accent',
      title: 'The task says how to test it',
      optional: false,
    };
  }
  if (category !== 'verify') return null;
  return {
    key: 'test',
    text: 'no test steps',
    icon: null,
    tone: 'quiet',
    title: 'Nothing says how to test this yet',
    optional: false,
  };
};

/** How many of the children are finished: closed ones, of those not dropped. */
export const subsDone = (task: Pick<TaskView, 'rollup'>): number => task.rollup.byCategory.closed;

export interface SegmentContext {
  readonly names: FerretNames;
  readonly now: number;
  /** The category of the lane the task sits in; `null` when its lane is unknown. */
  readonly category: LaneCategory | null;
  /** The machine's name, set only when more than one machine is on the board. */
  readonly machine: string | null;
}

/** The meta line of a task, in priority order: when the row is too narrow the task drops whole items from the right. */
export const taskSegments = (task: TaskView, context: SegmentContext): readonly BoardSegment[] => {
  const segments: BoardSegment[] = [
    {
      key: 'ref',
      text: formatTaskRef({ id: task.id }),
      icon: null,
      tone: 'quiet',
      title: `${task.kind} ${formatTaskRef({ id: task.id })}`,
      optional: false,
    },
    activitySegment(task, context.category, context.now),
  ];
  // A Work task says what it IS and where it stands; then the badges it wears, so a narrow row drops the rest first.
  const work = task.work;
  const worn: BoardSegment[] = [];
  if (work !== undefined) {
    worn.push(
      {
        key: 'kind',
        text: WORK_KIND_LABEL[work.kind],
        icon: null,
        tone: 'accent',
        title: WORK_KIND_HINT[work.kind],
        optional: false,
      },
      {
        key: 'stage',
        text: STAGE_LABEL[work.stage],
        icon: null,
        tone: 'quiet',
        title: `Stage: ${STAGE_LABEL[work.stage]}`,
        optional: false,
      },
    );
  }
  for (const badge of task.badges ?? []) {
    if (badge === 'blocked') continue;
    const say = BADGE_TEXT[badge];
    worn.push({ key: `badge-${badge}`, text: say.text, icon: null, tone: say.tone, title: say.title, optional: false });
  }
  // In a lane waiting to be tested the activity only repeats the lane, so whether there are test steps comes first
  // there: a narrow column drops items from the right, and this is the one the lead needs to see.
  const test = testSegment(task, context.category);
  if (test !== null) segments.splice(context.category === 'verify' ? 1 : 2, 0, test);
  segments.splice(1, 0, ...worn);
  const pr = prSegment(livePrs(task));
  if (pr !== null) segments.push(pr);
  const snooze = task.work.snooze;
  if (snooze !== undefined) {
    segments.push({
      key: 'snooze',
      text: snoozeLine(snooze),
      icon: 'waiting',
      tone: 'quiet',
      title: snoozeWhy(snooze),
      optional: false,
    });
  }
  // The snooze has said its own line: "blocked" is only for what holds the task back besides it.
  const heldOtherwise = snooze === undefined || openNonCardBlocks(task).some(block => block.kind !== SNOOZE_KIND);
  if (task.blockedBy.length > 0) {
    segments.push({
      key: 'blocked',
      text: String(task.blockedBy.length),
      icon: 'blocked',
      tone: 'warn',
      title: `Blocked by ${task.blockedBy.map(ref => formatTaskRef(ref)).join(', ')}`,
      optional: false,
    });
  } else if (heldOtherwise && task.badges?.includes('blocked') === true) {
    // Held back by something that is not a task (an external wait): the badge says so, without a count.
    segments.push({
      key: 'blocked',
      text: BADGE_TEXT.blocked.text,
      icon: 'blocked',
      tone: 'warn',
      title: BADGE_TEXT.blocked.title,
      optional: false,
    });
  }
  if (task.rollup.children > 0) {
    segments.push({
      key: 'subs',
      text: `${subsDone(task)}/${task.rollup.children}`,
      icon: 'subs',
      tone: task.rollup.active > 0 ? 'ok' : 'quiet',
      title: `${subsDone(task)} of ${task.rollup.children} sub-tasks are closed, ${task.rollup.active} working now`,
      optional: false,
    });
  }
  segments.push({
    key: 'people',
    text: peopleLabel(task, context.names),
    icon: null,
    tone: 'quiet',
    title: `Owned by ${context.names(task.owner)}${
      task.assignee === null || task.assignee === task.owner ? '' : `, assigned to ${context.names(task.assignee)}`
    }`,
    optional: true,
  });
  if (task.shippedIn !== null) {
    segments.push({
      key: 'shipped',
      text: `in ${task.shippedIn.version}`,
      icon: null,
      tone: 'accent',
      title: `Shipped in ${task.shippedIn.version}`,
      optional: true,
    });
  }
  if (context.machine !== null) {
    segments.push({
      key: 'machine',
      text: context.machine,
      icon: null,
      tone: 'quiet',
      title: `On ${context.machine}`,
      optional: true,
    });
  }
  return segments;
};
