/** THE LAST WEEKS OF ONE PROJECT (`contract/weeks.ts`): its finished wishes, each with the start and the end its own page says. */
import type { AsksApiV2 } from '@ferretry/core-asks/contract/v2';
import { ApiError } from '@ferretry/kernel/contract';
import type { BoardApi, Task, TaskId } from '@ferretry/plugin-board/contract';
import { type Week, type Weeks, WEEKS_LIMITS } from '../../contract/index.ts';
import { readAsked } from './asked.ts';
import { cameBackOf, endOf, startOf } from './story.ts';

export interface WeeksDeps {
  /** `undefined`: Board is off, so there is no task to ask about. */
  readonly board: () => Pick<BoardApi, 'card' | 'doneSince'> | undefined;
  readonly asks: Pick<AsksApiV2, 'find' | 'show' | 'readAgenda'>;
  readonly nowMs: () => number;
}

/** One finished wish, as the figures need it. */
export interface Ended {
  readonly id: string;
  readonly title: string;
  readonly at: number;
  readonly ms: number;
  readonly approved: boolean;
  readonly cameBack: boolean;
  readonly repair: boolean;
}

const WEEK_MS = 7 * 24 * 3_600_000;
/** Tasks whose items are read at one moment: each reads a few of its own, and Asks answers "busy" to a crowd. */
const AT_ONCE = 2;
/** The most finished wishes remembered: one that is done and not written again ends where it ended. */
const REMEMBERED = 1_000;

const instant = (ms: number): string => new Date(ms).toISOString();

/** Half of the values are at most this; `null` of none. */
export const medianOf = (values: readonly number[]): number | null => {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  const high = sorted[middle] as number;
  return sorted.length % 2 === 1 ? high : Math.round(((sorted[middle - 1] as number) + high) / 2);
};

export const weeksOf = (ended: readonly Ended[], now: number): readonly Week[] =>
  Array.from({ length: WEEKS_LIMITS.weeks }, (_, back): Week => {
    const to = now - back * WEEK_MS;
    const from = to - WEEK_MS;
    const mine = ended.filter(({ at }) => at > from && at <= to);
    const repairs = mine.filter(({ repair }) => repair);
    return {
      from: instant(from),
      to: instant(to),
      finished: mine.length,
      approved: mine.filter(({ approved }) => approved).length,
      medianMs: medianOf(mine.map(({ ms }) => ms)),
      cameBack: mine.filter(({ cameBack }) => cameBack).length,
      repairs: repairs.length,
      repairMedianMs: medianOf(repairs.map(({ ms }) => ms)),
      slowest: [...mine]
        .sort((a, b) => b.ms - a.ms)
        .slice(0, WEEKS_LIMITS.slowest)
        .map(({ id, title, ms }) => ({ id, title, ms })),
    };
  });

export class WeeksReader {
  readonly #known = new Map<string, Ended>();

  constructor(private readonly deps: WeeksDeps) {}

  async read(id: TaskId): Promise<Weeks> {
    const board = this.deps.board();
    if (board === undefined) throw new ApiError(503, 'Board is off, so there are no tasks.', 'plugin_unavailable');
    if (board.doneSince === undefined)
      throw new ApiError(503, 'This Board cannot list what was finished.', 'plugin_unavailable');
    const project = (await board.card(id))?.projectId;
    if (project === undefined) throw new ApiError(404, `There is no task ${id}.`, 'not_found');
    const now = this.deps.nowMs();
    const done = await board.doneSince(project, now - WEEKS_LIMITS.weeks * WEEK_MS);
    const wishes = done.tasks.filter(({ parent }) => parent === null);
    const ended: Ended[] = [];
    let short = false;
    let lost = 0;
    let next = 0;
    const worker = async (): Promise<void> => {
      for (let at = next++; at < wishes.length; at = next++) {
        const read = await this.#one(wishes[at] as Task, now);
        if (read.ended !== undefined) ended.push(read.ended);
        if (read.lost === true) lost += 1;
        short ||= read.short;
      }
    };
    await Promise.all(Array.from({ length: Math.min(AT_ONCE, wishes.length) }, worker));
    return {
      v: 1,
      project,
      computedAt: instant(now),
      weeks: weeksOf(ended, now),
      notes: [
        ...(done.cut ? ['More tasks were finished than are read, so the oldest weeks can be short.'] : []),
        ...(lost === 0
          ? []
          : [
              `${String(lost)} more ${lost === 1 ? 'was' : 'were'} finished, but the history is deleted, so nobody knows when.`,
            ]),
        ...(short ? ['Not every question about them could be read, so a yes of yours can be missing.'] : []),
      ],
    };
  }

  /** `ended`: `undefined` when it was dropped, or moved on meanwhile: nothing of it was finished. `lost`: nobody can say when it ended. */
  async #one(
    task: Task,
    now: number,
  ): Promise<{ readonly ended: Ended | undefined; readonly short: boolean; readonly lost?: boolean }> {
    const key = `${task.id}:${String(task.history.at(-1)?.seq ?? 0)}`;
    const known = this.#known.get(key);
    if (known !== undefined) return { ended: known, short: false };
    const start = startOf(task).at;
    const { replies, short } = await readAsked(this.deps.asks, {
      task: task.id,
      family: new Set([task.id]),
      ferrets: new Map(),
      whole: { from: Math.min(start, now), to: now },
    });
    const end = endOf(task, replies, now);
    // Its history was deleted (`retention.yaml`): that it is done is known, when it was is not, so it gets no length.
    if (!task.history.some(event => event.type === 'staged' && event.to === 'done'))
      return { ended: undefined, short, lost: task.dropped === null && task.work.stage === 'done' };
    if (end.kind !== 'yes' && end.kind !== 'done') return { ended: undefined, short };
    const ended: Ended = {
      id: task.id,
      title: task.title,
      at: end.at,
      ms: Math.max(0, end.at - start),
      approved: end.kind === 'yes',
      cameBack: cameBackOf(task) > 0,
      repair: task.kind === 'bug',
    };
    // What could not be read whole is asked for again; so is one with no yes yet, for the yes can still come.
    if (!short && ended.approved) {
      if (this.#known.size >= REMEMBERED) this.#known.delete(this.#known.keys().next().value as string);
      this.#known.set(key, ended);
    }
    return { ended, short };
  }
}
