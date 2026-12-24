/**
 * THE FACTS BEHIND ROUNDS THAT START BY THEMSELVES, read from the board's store, Asks, Ferrets, Usage and the round runner. The planner's pass
 * (`rounds-plan.ts`) and the order (`rounds-orders.ts`) ask the SAME `look`, so a start is decided and carried out on one reading of one rule.
 */
import { AGENT_ORIGIN, type FerretsApi, FerretIdSchema } from '@ferretry/core-ferrets/contract';
import { err, InstantSchema, ok, type Result } from '@ferretry/std';
import {
  type AskRef,
  formatTaskRef,
  openNonCardBlocks,
  type RoundsOrder,
  type RoundsTaker,
  type Task,
  type TaskId,
  CardIdSchema,
  type WorkConfig,
  type WorkDispatchTaker,
} from '../contract/index.ts';
import type { RoundsAsks } from './adapters/rounds-asks.ts';
import type { RoundsSwitch } from './adapters/store/rounds-switch.ts';
import { blockedBy, BoardIndex } from './lib/board/graph.ts';
import type { BoardStore } from './lib/board/index.ts';
import { pastDeadline } from './lib/work/deadline.ts';
import { configDigestOf, isOpen } from './lib/work/intent.ts';
import { endedAs, leadResume } from './lib/work/lead-resume.ts';
import {
  ROUNDS_GO_ON,
  ROUNDS_MINE,
  type RoundsPick,
  type RoundsQuestion,
  stillAsked,
} from './lib/work/rounds-choice.ts';
import { type RoundsLead, RoundsOrders } from './lib/work/rounds-orders.ts';
import type { RoundsLook, RoundsPlanPorts } from './lib/work/rounds-plan.ts';
import { roundsStart } from './lib/work/rounds-start.ts';
import { RoundsUnread } from './lib/work/rounds-unread.ts';
import { isWorkTask, type WorkTask } from './lib/work/to-scheduler.ts';

/** What starting rounds needs besides what the dispatcher has. */
export interface RoundsNeeds {
  readonly switched: Pick<RoundsSwitch, 'since' | 'follow' | 'unread' | 'keepUnread'>;
  readonly asks: Pick<RoundsAsks, 'ask' | 'closeOver' | 'askUnread' | 'closeUnread'>;
  /** How many open questions name the task; `undefined` when they could not all be read. */
  readonly questions: (task: Task) => Promise<number | undefined>;
  /** Why a login may not run now (its budget), or nothing. */
  readonly paused: (login: string) => string | undefined;
}

export interface RoundsWiringNeeds extends RoundsNeeds {
  readonly store: Pick<BoardStore, 'get' | 'childrenOf'>;
  readonly ferrets: Pick<FerretsApi, 'list' | 'get' | 'resume' | 'causes'>;
  readonly takers: () => readonly WorkDispatchTaker[];
  readonly topicOf: (task: Task) => Promise<AskRef | null>;
  readonly work: () => WorkConfig;
  readonly now: () => string;
  readonly machineId: () => string | undefined;
  /** Why a start that is out does not fit any more, or nothing: the planner's own answer. */
  readonly room: (task: TaskId) => Promise<string | undefined>;
}

export interface RoundsParts {
  readonly plan: RoundsPlanPorts;
  readonly orders: RoundsOrders;
  readonly unread: RoundsUnread;
  /** Whether the task's lead runs now: what a refusal about its lead waits for. */
  readonly leadRuns: (task: Task) => Promise<boolean>;
}

const NOBODY = 'nobody runs rounds on this machine';

export const roundsParts = (needs: RoundsWiringNeeds): RoundsParts => {
  const taker = (): RoundsTaker | undefined => needs.takers().find(each => each.rounds !== undefined)?.rounds;
  const liveNow = async (): Promise<ReadonlySet<string>> =>
    new Set((await needs.ferrets.list({ live: true })).map(ferret => ferret.id as string));
  const leadOf = async (task: Task): Promise<string | undefined> => (await needs.topicOf(task))?.ferret;
  const loginOut = async (ferret: string): Promise<string | undefined> => {
    const login = (await needs.ferrets.get(FerretIdSchema.parse(ferret)))?.login;
    return login === undefined ? undefined : needs.paused(login);
  };

  const holderOf = async (task: WorkTask, live: ReadonlySet<string>): Promise<RoundsLook['facts']['holder']> => {
    if (task.assignee === null) return 'nobody';
    if (task.assignee === (await leadOf(task))) return 'lead';
    // One that is gone works on nothing.
    return live.has(task.assignee) ? 'helper' : 'nobody';
  };

  /** What holds it back now, in words: read for the plan and again for an order that is out, whose task may have got something to wait for. */
  const waitsFor = async (task: WorkTask): Promise<string | undefined> => {
    if (pastDeadline(task, InstantSchema.parse(needs.now()))) return 'its deadline is over';
    if (openNonCardBlocks(task).length > 0) return 'a block on it is still open';
    const others = await Promise.all(task.dependsOn.map(async each => await needs.store.get(each.task.id)));
    // One that cannot be read here (gone, or a task of another machine) still holds it back.
    const index = new BoardIndex(
      others.filter(each => each !== undefined),
      needs.machineId() ?? '',
    );
    return blockedBy(task, index).length > 0 ? 'something it depends on is not done yet' : undefined;
  };

  const look = async (id: TaskId, live: ReadonlySet<string>): Promise<RoundsLook | undefined> => {
    const task = await needs.store.get(id);
    if (task === undefined || !isWorkTask(task)) return undefined;
    const version = task.work.spec?.version;
    const runner = taker();
    return {
      task,
      facts: {
        parent: (await needs.store.childrenOf([id])).length > 0,
        holder: await holderOf(task, live),
        lead: (await leadOf(task)) !== undefined,
        waitsFor: await waitsFor(task),
        questions: (await needs.questions(task)) ?? 'unknown',
        run: runner === undefined || version === undefined ? 'unknown' : await runner.ran(id, version),
        // Not kept yet: it goes on now, so every yes there is came before it.
        switchedOn: (await needs.switched.since()) ?? InstantSchema.parse(needs.now()),
      },
    };
  };

  const lead = async (task: WorkTask, version: number): Promise<RoundsLead | undefined> => {
    const ferret = await leadOf(task);
    if (ferret === undefined) return undefined;
    if ((await liveNow()).has(ferret)) return { ferret, state: 'running' };
    const id = FerretIdSchema.safeParse(ferret);
    const pick = task.work.selfStart?.pick;
    // A "Try again" was asked about the start: it says nothing about who stopped the ferret since.
    const saidAt = (said: RoundsPick): string | undefined =>
      pick?.version === version && pick.said === said && pick.about !== 'start' ? pick.at : undefined;
    const record = id.success ? await needs.ferrets.get(id.data) : undefined;
    return {
      ferret,
      state: leadResume({
        version,
        resumed: task.work.selfStart?.leadResumed,
        ended: record === undefined ? 'gone' : endedAs(record.cause?.kind),
        goOn: saidAt(ROUNDS_GO_ON),
        mine: saidAt(ROUNDS_MINE),
        // A read that fails tells nothing, as a record that cannot be read does: the owner is asked, once.
        causes: (id.success ? await needs.ferrets.causes?.(id.data).catch(() => undefined) : undefined) ?? {
          kind: 'unavailable',
        },
        loginOut: record === undefined ? undefined : await loginOut(ferret),
      }),
    };
  };

  const leadRuns = async (task: Task): Promise<boolean> => {
    const ferret = await leadOf(task);
    return ferret !== undefined && (await liveNow()).has(ferret);
  };
  /** A stopped lead is started again first, so it takes a place too, and keeps it until the rounds run. One that holds the task has a place already. */
  const leadTakesPlace = async (task: WorkTask): Promise<boolean> => {
    if (!(await leadRuns(task))) return true;
    const { selfStart, spec } = task.work;
    return (
      selfStart?.leadResumed !== undefined &&
      selfStart.leadResumed.version === spec?.version &&
      task.assignee !== (await leadOf(task))
    );
  };
  const on = (): boolean => needs.work().dispatch !== 'off';
  /** What the taker asks while it carries an order out: the same look and the same rule the order was decided on. */
  const still = async (order: RoundsOrder): Promise<Result<true, string>> => {
    if (!on()) return err('starting by itself was switched off');
    const seen = await look(CardIdSchema.parse(order.task), await liveNow());
    if (seen === undefined) return err('its task is gone');
    const { intent } = seen.task.work;
    if (!isOpen(intent) || intent.key !== order.key) return err('its order is not open any more');
    const may = roundsStart(seen.task, seen.facts);
    if (!may.start) return err(may.why);
    return may.version === order.version ? ok(true) : err('its plan has a newer version');
  };
  /** Nothing starts by its answer any more: another plan, a run that is there (by hand too), a task that is done or gone, or the switch is off. */
  const over = async ({ task, version }: RoundsQuestion): Promise<boolean> =>
    !on() || !stillAsked(await needs.store.get(task), version) || (await taker()?.ran(task, version)) === 'had';
  const orders = new RoundsOrders({
    now: () => Date.parse(needs.now()),
    enabled: on,
    config: () => configDigestOf(needs.work()),
    follow: async () => {
      await needs.switched.follow(on(), InstantSchema.parse(needs.now()));
      await needs.asks.closeOver(over);
    },
    look: async id => await look(id, await liveNow()),
    ran: async (task, version) => (await taker()?.ran(task, version)) ?? 'unknown',
    lead,
    begin: async order =>
      (await taker()?.start(order, async () => await still(order))) ?? { said: 'unknown', why: NOBODY },
    ready: async order => {
      const runner = taker();
      if (runner === undefined) return { said: 'unknown', why: NOBODY };
      return await runner.ready(order);
    },
    room: needs.room,
    resume: async (ferret, task) => {
      const words = `The plan of ${formatTaskRef(task)} is approved and its rounds start now. You lead them.`;
      const resumed = await needs.ferrets.resume(FerretIdSchema.parse(ferret), words, { origin: AGENT_ORIGIN });
      return resumed.ok ? undefined : resumed.error;
    },
    loginOut,
    ask: async (task, version, trouble) => {
      const topic = await needs.topicOf(task);
      if (topic === null) throw new Error('it has no topic');
      await needs.asks.ask(task, version, topic, trouble);
    },
  });
  return {
    plan: {
      look,
      weigh: async (id, project) => {
        const weight = (await taker()?.weigh(id, project)) ?? { why: NOBODY };
        const task = await needs.store.get(id);
        return 'ferrets' in weight && task !== undefined && isWorkTask(task) && (await leadTakesPlace(task))
          ? { ferrets: weight.ferrets + 1 }
          : weight;
      },
    },
    orders,
    unread: new RoundsUnread({
      now: () => InstantSchema.parse(needs.now()),
      kept: async () => await needs.switched.unread(),
      keep: async unread => await needs.switched.keepUnread(unread),
      ask: async (ids, reasons, since) => {
        const tasks = (await Promise.all(ids.map(async id => await needs.store.get(id)))).filter(
          each => each !== undefined,
        );
        const [first] = tasks;
        const topic = first === undefined ? null : await needs.topicOf(first);
        if (topic === null) throw new Error('none of them has a topic');
        await needs.asks.askUnread(tasks, topic, reasons, since);
      },
      close: async since => await needs.asks.closeUnread(since),
    }),
    leadRuns,
  };
};
