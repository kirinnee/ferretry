/**
 * THE ONE DOOR A TINY TASK'S SHORT PLAN COMES IN BY. Everything in the loop reads the plan through `board.facts(task)`, so the three
 * lines the lead gave at the start are put into those facts here and nothing behind the door changes. A plan on the Board always wins,
 * and a task that is no longer tiny, low in risk and free of review tags gets nothing: its run then stops with today's sentence.
 */
import type { StatePort } from '@ferretry/kernel/contract';
import { createHash } from 'node:crypto';
import { SHORT_PLANS, type ShortPlan } from '../../../contract/index.ts';
import type { RoundBoard, TaskFacts } from '../rounds/ports.ts';

/** Starts the digest of a short plan: it names no version of the Board's, so nothing may read a version from it. */
const SHORT_DIGEST = 'short:';
/** Why a pass of a tiny task is not moved by the loop: `passWords` says it without "move it yourself". */
export const TINY_MOVES = 'a tiny task moves by itself when you finish it';

const isShortDigest = (digest: string | undefined): boolean => digest?.startsWith(SHORT_DIGEST) === true;

/**
 * Judged tiny by somebody (`TaskFacts.judgedTiny`): the only task that may be built by three lines nobody was asked about. A task
 * the Board merely marked tiny when a ferret started or claimed it does not count, and neither does one whose `triaged` event has
 * left the window of history it is read from: that is the safe side, and the lead gets the ordinary refusal.
 */
export const isTiny = (facts: Pick<TaskFacts, 'judgedTiny'>): boolean => facts.judgedTiny;

/** The plan stands on the Board itself (a short plan put in by this door does not count). */
export const boardHasPlan = (facts: Pick<TaskFacts, 'specMarkdown' | 'specDigest'>): boolean =>
  facts.specMarkdown !== undefined && !isShortDigest(facts.specDigest);

/** The task as the loop reads it with this plan: its text, the digest that names it and the yes a plan nobody is asked about carries. */
export const withShortPlan = (facts: TaskFacts, text: string): TaskFacts => ({
  ...facts,
  specMarkdown: text,
  specDigest: `${SHORT_DIGEST}${createHash('sha256').update(text).digest('hex')}`,
  specApproved: true,
});

/** The small files of short plans, and the board that reads them in. */
export class ShortPlans {
  constructor(private readonly state: Pick<StatePort, 'read' | 'update'>) {}

  /** A damaged file THROWS: the loop of its own task waits and says so, and it is never read as "no plan". */
  async read(task: string): Promise<ShortPlan | undefined> {
    const read = await this.state.read(SHORT_PLANS, task);
    if (!read.ok) throw new Error(`the short plan of ${task} cannot be read (${read.error.reason})`);
    return read.value ?? undefined;
  }

  async put(task: string, plan: ShortPlan): Promise<void> {
    const done = await this.state.update(SHORT_PLANS, () => plan, task);
    if (!done.ok) throw new Error(`the short plan of ${task} cannot be written (${done.error.reason})`);
  }

  /** The loop's board: the same, except that a tiny task with no plan of the Board's has the short one, and a pass of it is not moved. */
  over(board: RoundBoard): RoundBoard {
    return {
      ...board,
      facts: async task => {
        const facts = await board.facts(task);
        if (facts === undefined || facts.specMarkdown !== undefined || !isTiny(facts)) return facts;
        const plan = await this.read(task);
        return plan === undefined ? facts : withShortPlan(facts, plan.text);
      },
      // The Board knows no version of a short plan, so asking it would throw and leave the pass owed for ever.
      built: async (task, sha, spec) =>
        isShortDigest(spec) ? { moved: false, reason: TINY_MOVES } : await board.built(task, sha, spec),
    };
  }
}
