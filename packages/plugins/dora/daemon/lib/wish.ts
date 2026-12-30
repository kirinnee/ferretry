/**
 * ONE WISH, ADDED UP: the task and what hangs below it (Board), the ferrets on it (Board, Ferrets), what each of them did and cost (Usage)
 * and what the owner was asked (Asks), on one clock. Nothing is stored and nothing is measured here (`contract/wish.ts` says the rules).
 */
import type { AsksApiV2 } from '@ferretry/core-asks/contract/v2';
import { type FerretId, FerretIdSchema, type FerretSummary, type FerretsApi } from '@ferretry/core-ferrets/contract';
import { ApiError } from '@ferretry/kernel/contract';
import type { BoardApi, Task, TaskFamily, TaskId } from '@ferretry/plugin-board/contract';
import type { TimeBetween, TimeKind, UsageApi } from '@ferretry/plugin-usage/contract';
import {
  type Spend,
  type Wish,
  WISH_LIMITS,
  type WishFerret,
  type WishPart,
  WORK_PARTS,
} from '../../contract/index.ts';
import { readAsked } from './asked.ts';
import { crossed, joinRanges, oneClock, overlapOf, type Range, type Stretch, stripOf, totalsOf } from './clock.ts';
import { type Helper, namesOf, type Placed, placeHelpers, placeHolders } from './place.ts';
import {
  blockedOf,
  cameBackOf,
  endOf,
  type Hold,
  holdsOf,
  isWhole,
  noRoomOf,
  planReplacedOf,
  startOf,
} from './story.ts';
import { addUp, spendOfFerret } from './sums.ts';

export interface WishDeps {
  /** `undefined`: Board is off, so there is no task to ask about. */
  readonly board: () => Pick<BoardApi, 'card' | 'family' | 'tasksOf'> | undefined;
  readonly ferrets: Pick<FerretsApi, 'get'>;
  readonly asks: Pick<AsksApiV2, 'find' | 'show' | 'readAgenda'>;
  /** `undefined`: Usage is off, and only the clock is known. */
  readonly usage: () => Pick<UsageApi, 'timeBetween' | 'helpersUnder'> | undefined;
  readonly nowMs: () => number;
}

/** The most helpers looked at when it is asked who worked here; {@link WISH_LIMITS}.ferrets of all are read. */
const MAX_HELPERS = 200;

const USAGE_OFF = 'Usage is off, so what the ferrets did, their tokens and their cost are not known.';
const instant = (ms: number): string => new Date(ms).toISOString();

/** What a stretch of a ferret's own time is on the task's clock; `undefined`: it did nothing and waited for nobody. */
const partOf = (kind: TimeKind, work: WishPart): WishPart | undefined => {
  switch (kind) {
    case 'model':
      return work;
    case 'build':
      return 'tests';
    case 'command':
      return 'commands';
    case 'ci':
      return 'waiting-ci';
    case 'sleep':
      return 'waiting-timer';
    case 'ferret':
      return 'waiting-ferret';
    case 'you':
      return 'waiting-you';
    case 'none':
      return 'not-known';
    case 'idle':
      return undefined;
  }
};

const lengthOf = (ranges: readonly Range[]): number => ranges.reduce((sum, { from, to }) => sum + (to - from), 0);

interface OnIt {
  readonly placed: Placed;
  readonly summary: FerretSummary | undefined;
}

/** The ended wishes remembered: their clock stands, so only the first look at one reads its ferrets. */
const REMEMBERED = 100;

interface Looked {
  readonly wish: Wish;
  /** Everything it asked for was answered in full, so an ended one can be remembered. */
  readonly sure: boolean;
}

export class WishReader {
  readonly #ended = new Map<TaskId, { readonly story: string; readonly wish: Wish }>();
  readonly #reading = new Map<TaskId, Promise<Looked>>();

  constructor(private readonly deps: WishDeps) {}

  async read(id: TaskId): Promise<Wish> {
    const board = this.deps.board();
    if (board === undefined) throw new ApiError(503, 'Board is off, so there are no tasks.', 'plugin_unavailable');
    if (board.family === undefined || board.tasksOf === undefined)
      throw new ApiError(503, 'This Board cannot say what hangs below a task.', 'plugin_unavailable');
    const found = await board.family(id, { gone: true });
    if (found === undefined) throw new ApiError(404, `There is no task ${id}.`, 'not_found');
    // The newest event of every task in it: a move, a note or a new part makes the wish a new one to read.
    const story = [found.task, ...found.below].map(each => `${each.id}:${String(each.history.at(-1)?.seq)}`).join();
    const known = this.#ended.get(id);
    if (known?.story === story) return known.wish;
    const joined = this.#reading.get(id);
    if (joined !== undefined) return (await joined).wish;
    const reading = this.#read(id, found).finally(() => this.#reading.delete(id));
    this.#reading.set(id, reading);
    const { wish, sure } = await reading;
    if ((wish.end.kind === 'yes' || wish.end.kind === 'dropped') && sure) {
      this.#ended.delete(id);
      if (this.#ended.size >= REMEMBERED) this.#ended.delete(this.#ended.keys().next().value as TaskId);
      this.#ended.set(id, { story, wish });
    }
    return wish;
  }

  async #read(id: TaskId, found: TaskFamily): Promise<Looked> {
    const now = this.deps.nowMs();
    const { task } = found;
    const start = startOf(task);
    const notes: string[] = [];

    // Everything up to now first: where the clock stops is only known once the owner's answers are read.
    const upToNow: Range = { from: Math.min(start.at, now), to: now };
    const family = [task, ...found.below];
    const holds = this.#holds(family, upToNow, task.id);
    const others = await this.#others([...new Set(holds.map(({ ferret }) => ferret))], family, upToNow);
    const holders = placeHolders(holds, others.holds);
    const asked = await readAsked(this.deps.asks, {
      task: id,
      family: new Set(family.map(({ id: each }) => each)),
      ferrets: new Map(holders.map(({ ferret, here }) => [ferret, here] as const)),
      whole: upToNow,
    });
    const end = endOf(task, asked.replies, now);
    const whole: Range = { from: Math.min(start.at, end.at), to: end.at };

    const { onIt, cut: helpersCut } = await this.#ferrets(holders, family, holds, whole);
    const shown = onIt.slice(0, WISH_LIMITS.ferrets);
    const read = await this.#did(shown);
    const { stretches, ferrets, byPart, several } = this.#each(shown, read, whole);

    const still = task.dependsOn.length === 0 ? new Set<string>() : await this.#blockers(id);
    const clock = oneClock(
      [...stretches, ...asked.waits, ...noRoomOf(task, whole), ...blockedOf(task, still, whole)],
      whole,
    );

    if (start.from === 'task')
      notes.push('When it was asked for is not recorded, so the clock starts when the task was made.');
    if (end.kind === 'done')
      notes.push('It is done, and no yes of yours to the result is recorded, so the clock stops there.');
    if (read === undefined) notes.push(USAGE_OFF);
    if (!isWhole(task)) notes.push('Its story is long: only the newest sixty moves were read.');
    if (found.cut || others.cut)
      notes.push('It hangs together with more tasks than are read, so some work can be missing.');
    if ((found.unread ?? 0) + others.unread > 0)
      notes.push('Some tasks that belong to it can no longer be read, so time and cost can be wrong.');
    if (onIt.length > shown.length)
      notes.push(`${String(onIt.length - shown.length)} more ferrets worked on it and are not counted.`);
    if (helpersCut) notes.push('More helpers were started meanwhile than are looked at, so some work can be missing.');
    if (asked.short)
      notes.push('Not every question about it could be read, so the time it waited for you can be longer.');
    if (several !== null)
      notes.push('Some ferrets held several tasks at the same time. That part is said apart and not counted.');
    for (const text of new Set((read ?? []).flatMap(({ note }) => (note === undefined ? [] : [note]))))
      notes.push(text);

    const wish: Wish = {
      v: 1,
      task: id,
      computedAt: instant(now),
      start: { at: instant(start.at), from: start.from },
      end: { at: instant(end.at), kind: end.kind },
      wallMs: whole.to - whole.from,
      parts: totalsOf(clock).map(({ part, ms }) => ({ part, ms, spend: byPart.get(part) ?? null })),
      strip: stripOf(clock, whole),
      spend: addUp(ferrets.flatMap(({ spend }) => (spend === null ? [] : [spend]))),
      notPlaced: several,
      ferrets,
      ferretsTotal: onIt.length,
      cameBack: cameBackOf(task),
      planReplaced: planReplacedOf(task),
      status: (read ?? []).some(({ status }) => status === 'partial') ? 'partial' : 'read',
      notes: notes.slice(0, WISH_LIMITS.notes),
    };
    const sure = !asked.short && read !== undefined && read.every(({ status }) => status === 'read');
    return { wish, sure };
  }

  /** The tasks it still waits for, as Board says it now. */
  async #blockers(id: TaskId): Promise<ReadonlySet<string>> {
    const view = await this.deps.board()?.card(id);
    return new Set((view?.blockedBy ?? []).map(blocker => blocker.id));
  }

  /** The holds of these tasks. A part that is over is held by nobody after its end; the task itself is asked about over all of `whole`. */
  #holds(tasks: readonly Task[], whole: Range, root?: TaskId): readonly Hold[] {
    return tasks.flatMap(task => {
      if (task.id === root) return holdsOf(task, whole);
      const over = this.#overAt(task);
      return holdsOf(task, {
        from: Math.max(whole.from, Date.parse(task.createdAt)),
        to: over === undefined ? whole.to : Math.min(whole.to, over),
      });
    });
  }

  #overAt(task: Task): number | undefined {
    const end = endOf(task, [], Number.POSITIVE_INFINITY);
    return end.kind === 'open' || end.kind === 'built' ? undefined : end.at;
  }

  /** What the same ferrets held in other tasks at the time. */
  async #others(
    ferrets: readonly string[],
    family: readonly Task[],
    whole: Range,
  ): Promise<{ readonly holds: readonly Hold[]; readonly cut: boolean; readonly unread: number }> {
    const known = new Set(family.map(({ id }) => id));
    const read = await this.deps.board()?.tasksOf?.(ferrets as unknown as readonly FerretId[], { gone: whole });
    const rest = (read?.tasks ?? []).filter(({ id }) => !known.has(id));
    return { holds: this.#holds(rest, whole), cut: read?.cut === true, unread: read?.unread ?? 0 };
  }

  /** Who was on it: the holders, then their helpers, each with its record. */
  async #ferrets(
    holders: readonly Placed[],
    family: readonly Task[],
    holds: readonly Hold[],
    whole: Range,
  ): Promise<{ readonly onIt: readonly OnIt[]; readonly cut: boolean }> {
    const under = await this.deps.usage()?.helpersUnder?.(
      holders.map(({ ferret }) => ferret as FerretId),
      { ...whole, limit: MAX_HELPERS },
    );
    const records = new Map<string, FerretSummary | undefined>();
    const record = async (id: string): Promise<FerretSummary | undefined> => {
      if (!records.has(id)) {
        const known = FerretIdSchema.safeParse(id);
        records.set(id, known.success ? await this.deps.ferrets.get(known.data).catch(() => undefined) : undefined);
      }
      return records.get(id);
    };
    const helpers: Helper[] = [];
    for (const { ferret, parent } of under?.helpers ?? []) {
      const summary = await record(ferret);
      if (summary === undefined) continue;
      helpers.push({
        id: ferret,
        parent,
        createdAt: Date.parse(summary.createdAt),
        ...(summary.state === 'stopped' ? { endedAt: Date.parse(summary.finishedAt ?? summary.stateAt) } : {}),
        ...(summary.task === undefined ? {} : { task: summary.task }),
      });
    }
    const free = helpers.filter(({ task }) => task === undefined).map(({ id }) => id);
    const theirs =
      free.length === 0
        ? []
        : ((await this.deps.board()?.tasksOf?.(free as unknown as readonly FerretId[], { gone: whole }))?.tasks ?? []);
    const known = new Set<string>(family.map(({ id }) => id));
    const elsewhere = new Set(
      theirs
        .filter(({ id }) => !known.has(id))
        .flatMap(({ owner, assignee }) => [owner, ...(assignee === null ? [] : [assignee])]),
    );
    const byTask = new Map(family.map(({ id }) => [id as string, holds.filter(({ task }) => task === id)] as const));
    const placed = placeHelpers(holders, helpers, byTask, elsewhere, whole).map(each => ({
      ...each,
      here: overlapOf(each.here, [whole]),
      several: overlapOf(each.several, [whole]),
    }));
    const onIt = await Promise.all(
      placed
        .filter(({ here, several }) => here.length + several.length > 0)
        .map(async each => ({ placed: each, summary: await record(each.ferret) })),
    );
    return { onIt, cut: under?.cut === true };
  }

  /** What Usage says each did in its windows, in the same order; `undefined` while Usage is off or cannot say. */
  async #did(ferrets: readonly OnIt[]): Promise<readonly TimeBetween[] | undefined> {
    const usage = this.deps.usage();
    if (usage?.timeBetween === undefined) return undefined;
    return await usage.timeBetween(
      ferrets.map(({ placed }) => ({
        ferret: placed.ferret as FerretId,
        windows: joinRanges([...placed.here, ...placed.several]),
      })),
    );
  }

  #each(
    ferrets: readonly OnIt[],
    read: readonly TimeBetween[] | undefined,
    whole: Range,
  ): {
    readonly stretches: readonly Stretch[];
    readonly ferrets: readonly WishFerret[];
    readonly byPart: ReadonlyMap<WishPart, Spend>;
    readonly several: Spend | null;
  } {
    const stretches: Stretch[] = [];
    const rows: WishFerret[] = [];
    const parts = new Map<WishPart, Spend[]>();
    const several: Spend[] = [];
    for (const [index, { placed, summary }] of ferrets.entries()) {
      const reviews = summary?.purpose === 'review';
      const names = namesOf(placed.holds, whole, reviews);
      const work = (when: number): WishPart =>
        names.find(({ from, to }) => when >= from && when < to)?.part ?? 'other-work';
      const did = read?.[index];
      const alive: Range = {
        from: Math.max(whole.from, summary === undefined ? whole.from : Date.parse(summary.createdAt)),
        to: summary?.state === 'stopped' ? Date.parse(summary.finishedAt ?? summary.stateAt) : whole.to,
      };
      if (did === undefined || did.status === 'unreadable') {
        for (const range of overlapOf(joinRanges([...placed.here, ...placed.several]), [alive]))
          stretches.push({ part: 'not-known', ...range });
      }
      let workedMs = 0;
      const spans = did?.spans ?? [];
      const here = crossed(spans, placed.here).map(({ from, to, a }) => ({ from, to, kind: a.kind }));
      for (const { from, to, a, b } of crossed(here, names)) {
        const part = partOf(a.kind, b.part);
        if (part === undefined) continue;
        stretches.push({ part, from, to });
        if (WORK_PARTS.has(part)) workedMs += to - from;
      }
      for (const { from, to, a } of crossed(spans, placed.several))
        if (a.kind === 'model' || a.kind === 'build' || a.kind === 'command')
          stretches.push({ part: 'not-placed', from, to });
      const spend = did === undefined ? undefined : spendOfFerret(did, placed.here, placed.several, work);
      for (const { part, spend: each } of spend?.byPart ?? []) parts.set(part, [...(parts.get(part) ?? []), each]);
      if (spend?.several !== undefined && spend.several !== null) several.push(spend.several);
      if (lengthOf(placed.here) > 0)
        rows.push({
          id: placed.ferret,
          name: summary?.name ?? null,
          role: reviews ? 'reviewed' : 'worked',
          workedMs: Math.round(workedMs),
          spend: spend?.here ?? null,
          status: did?.status ?? 'unreadable',
        });
    }
    return {
      stretches,
      ferrets: rows.sort((a, b) => (b.spend?.usdMicros ?? -1) - (a.spend?.usdMicros ?? -1) || b.workedMs - a.workedMs),
      byPart: new Map(
        [...parts].flatMap(([part, spends]) => {
          const sum = addUp(spends);
          return sum === null ? [] : [[part, sum] as const];
        }),
      ),
      several: addUp(several),
    };
  }
}
