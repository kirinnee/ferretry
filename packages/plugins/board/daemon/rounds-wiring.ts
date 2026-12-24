/**
 * THE FACTS BEHIND ROUNDS THAT START BY THEMSELVES, read from the board's store, Asks, Ferrets, Usage and the round runner. The planner's pass
 * (`rounds-plan.ts`) and the order (`rounds-orders.ts`) ask the SAME `look`, so a start is decided and carried out on one reading of one rule.
 */
import { AGENT_ORIGIN, type FerretsApi, FerretIdSchema } from '@ferretry/core-ferrets/contract';
import { InstantSchema } from '@ferretry/std';
import {
  type AskRef,
  formatTaskRef,
  type RoundsTaker,
  type Task,
  type TaskId,
  type WorkConfig,
  type WorkDispatchTaker,
} from '../contract/index.ts';
import type { RoundsAsks } from './adapters/rounds-asks.ts';
import type { RoundsSwitch } from './adapters/store/rounds-switch.ts';
import type { BoardStore } from './lib/board/index.ts';
import { configDigestOf } from './lib/work/intent.ts';
import { leadResume } from './lib/work/lead-resume.ts';
import { type RoundsLead, RoundsOrders } from './lib/work/rounds-orders.ts';
import type { RoundsLook, RoundsPlanPorts } from './lib/work/rounds-plan.ts';
import { isWorkTask, type WorkTask } from './lib/work/to-scheduler.ts';

/** What starting rounds needs besides what the dispatcher has. */
export interface RoundsNeeds {
  readonly switched: Pick<RoundsSwitch, 'since' | 'follow'>;
  readonly asks: Pick<RoundsAsks, 'ask' | 'answered'>;
  /** How many open questions name the task; `undefined` when they could not all be read. */
  readonly questions: (task: TaskId) => Promise<number | undefined>;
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
}

export interface RoundsParts {
  readonly plan: RoundsPlanPorts;
  readonly orders: RoundsOrders;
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
        questions: (await needs.questions(id)) ?? 'unknown',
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
    const record = id.success ? await needs.ferrets.get(id.data) : undefined;
    const cause = record?.cause?.kind;
    return {
      ferret,
      state: leadResume({
        version,
        resumedFor: task.work.selfStart?.leadResumed,
        ended: record === undefined ? 'gone' : cause === 'stopped' || cause === 'completed' ? cause : 'crashed',
        causes: (id.success ? await needs.ferrets.causes?.(id.data) : undefined) ?? { kind: 'unavailable' },
        loginOut: record === undefined ? undefined : await loginOut(ferret),
      }),
    };
  };

  const on = (): boolean => needs.work().dispatch !== 'off';
  const orders = new RoundsOrders({
    now: () => Date.parse(needs.now()),
    enabled: on,
    config: () => configDigestOf(needs.work()),
    follow: async () => await needs.switched.follow(on(), InstantSchema.parse(needs.now())),
    look: async id => await look(id, await liveNow()),
    lead,
    begin: async order => (await taker()?.start(order)) ?? { said: 'unknown', why: NOBODY },
    resume: async (ferret, task) => {
      const words = `The plan of ${formatTaskRef(task)} is approved and its rounds start now. You lead them.`;
      const resumed = await needs.ferrets.resume(FerretIdSchema.parse(ferret), words, { origin: AGENT_ORIGIN });
      return resumed.ok ? undefined : resumed.error;
    },
    loginOut,
    ask: async (task, version, why) => {
      const topic = await needs.topicOf(task);
      if (topic !== null) await needs.asks.ask(task, version, topic, why);
    },
    answered: async (task, version) => await needs.asks.answered(task, version),
  });
  return {
    plan: { look, weigh: async project => (await taker()?.weigh(project)) ?? { why: NOBODY } },
    orders,
    leadRuns: async task => {
      const ferret = await leadOf(task);
      return ferret !== undefined && (await liveNow()).has(ferret);
    },
  };
};
