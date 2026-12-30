/**
 * Builds the round runner from kernel ports (E10): the one place that knows which plugin answers which question, so `index.ts`
 * adds a few lines and the runner, the service and the pure rules stay free of kernel types. A plugin that is off answers its port
 * with a throw (see `adapters.ts`), so a tick leaves its runs where they are rather than reading the absence as an answer.
 */
import type { FerretId, FerretsApi } from '@ferretry/core-ferrets/contract';
import type { BoardApi } from '@ferretry/plugin-board/contract';
import type { PlacesApi } from '@ferretry/core-asks/contract';
import type { AsksApiV2 } from '@ferretry/core-asks/contract/v2';
import type { ConversationApi } from '@ferretry/plugin-conversation/contract';
import type { PullsApi } from '@ferretry/plugin-pulls/contract';
import type { RuntimesApi } from '@ferretry/plugin-runtimes/contract';
import type { PlacementApi } from '@ferretry/plugin-terminals/contract';
import type { KernelPorts } from '@ferretry/kernel/contract';
import type { WorkerDb } from '@ferretry/kernel/worker-db';
import { milliseconds, seconds } from '@ferretry/std';
import { LOOP_CEILING_CONFIG, LOOP_PROJECTS_CONFIG } from '../../../contract/index.ts';
import type { Reconciler } from '../reconcile.ts';
import type { RoundStore } from '../round-store.ts';
import type { LoopsStore } from '../store.ts';
import {
  boardAdapter,
  ciAdapter,
  commandsAdapter,
  familyAdapter,
  ferretsAdapter,
  gitAdapter,
  limitsAdapter,
  makersAdapter,
  wakeAdapter,
} from './adapters.ts';
import { EndedRuns } from './ended-runs.ts';
import { judgePassedOn } from './judged.ts';
import { Ledger } from './ledger.ts';
import type { WatchService } from '../watch/service.ts';
import { stuckRunItems } from '../items/stuck-run-items.ts';
import { owedWord, stuckWord } from '../items/words.ts';
import { endedLeads } from './ended-leads.ts';
import { RoundDetailService } from './detail-service.ts';
import { RunFamily } from './run-family.ts';
import { placementWords } from './lead-words.ts';
import { readPlacement } from './placement.ts';
import { LoopNow } from './loop-now.ts';
import { RunStore } from './run-store.ts';
import { RoundRunner } from './runner.ts';
import { RunsService } from './runs-service.ts';

/** How often the runner looks at its runs. A step is one row; a kick (a start, a verdict) makes it look now. */
const ROUNDS_TICK_SECONDS = 15;
const ROUNDS_JOB = 'loops-rounds';
/** Tells the Board where each loop is. Its own job: a step of the runner may take minutes, and the cards go on meanwhile. */
const LOOP_NOW_JOB = 'loops-now';

export interface RoundsWiring {
  readonly service: RunsService;
  readonly runner: RoundRunner;
  readonly detail: RoundDetailService;
  /** Whether the judge passed a task on a commit, for the merge paths (`LoopsApi.judgePassed`). */
  readonly judged: (task: string, head: string) => Promise<boolean>;
  /** The runs the runner keeps: read by the board's scheduler orders (`board.work-dispatch`). */
  readonly runs: RunStore;
  /** Where each task's loop is now, for the Board's cards (`board.loop-now`). */
  readonly loopNow: LoopNow;
  /** Where a PASSED run's work lives, in words (`fy round show`): its branch, whether it is pushed, whether main has it. Undefined when the run did not pass or nothing is known. */
  readonly placed: (task: string, sha: string) => Promise<string | undefined>;
}

export function buildRounds(input: {
  readonly kernel: KernelPorts;
  readonly watch: Pick<WatchService, 'show'>;
  readonly db: WorkerDb;
  readonly store: LoopsStore;
  readonly rounds: RoundStore;
  readonly ferrets: FerretsApi;
  readonly reconciler: Reconciler;
  readonly board: () => BoardApi | undefined;
  readonly asks: () => AsksApiV2 | undefined;
  readonly pulls: () => PullsApi | undefined;
  readonly conversation: () => ConversationApi | undefined;
  readonly placement: () => PlacementApi | undefined;
  readonly runtimes: () => RuntimesApi | undefined;
  readonly places: () => PlacesApi | undefined;
}): RoundsWiring {
  const { kernel } = input;
  const warn = (what: string, detail: Readonly<Record<string, string | number | boolean | null | undefined>>): void =>
    kernel.log.warn(`loops: ${what}`, detail);
  const runs = new RunStore(input.store, input.db, run =>
    warn('a run was written by a newer program and is left as it is', { ...run }),
  );
  const board = boardAdapter(input.board);
  const ferrets = ferretsAdapter(input.ferrets, {
    nowMs: () => kernel.clock.nowMs(),
    isMember: ferret => input.rounds.isActiveMember(ferret),
  });
  const limits = limitsAdapter({
    reconciler: input.reconciler,
    machine: () => kernel.config.file(LOOP_CEILING_CONFIG),
    project: project => kernel.config.collection(LOOP_PROJECTS_CONFIG).get(project),
  });
  const host = {
    spawn: kernel.spawn,
    clock: kernel.clock,
    work: (ferret: FerretId) => kernel.roots.root('work', { ferret }),
    placement: input.placement,
  };
  const commands = commandsAdapter(host);
  const ledger = new Ledger(input.store, input.db);
  const git = gitAdapter(host);
  const ci = ciAdapter(input.pulls);
  // The item's title names the task by its own title (the owner reads only the agenda); a Board that is off leaves the plain sentence.
  const titleOf = async (task: string): Promise<string | undefined> => (await board.facts(task))?.title;
  const stuckItems = stuckRunItems({ asks: input.asks, warn, titleOf });
  const runner = new RoundRunner({
    rounds: input.rounds,
    runs,
    ledger,
    board,
    ferrets,
    git,
    ci,
    commands,
    wake: wakeAdapter(input.conversation, warn),
    limits,
    border: async (task, project) => await input.places()?.border({ kind: 'task', id: task, project }, 'review'),
    family: new RunFamily({
      ended: new EndedRuns(input.db),
      active: async () => await runs.activeLeads(),
      family: familyAdapter(input.ferrets),
      nowMs: () => kernel.clock.nowMs(),
      after: (ms, fire) => kernel.clock.after(milliseconds(ms), fire),
      info: (what, detail) => kernel.log.info(`loops: ${what}`, detail),
      warn,
    }),
    nowMs: () => kernel.clock.nowMs(),
    warn,
  });
  const service = new RunsService({
    runs,
    rounds: input.rounds,
    board,
    ferrets,
    limits,
    commands,
    makers: makersAdapter(input.runtimes),
    runner,
    nowMs: () => kernel.clock.nowMs(),
    kick: () => kernel.jobs.kick(ROUNDS_JOB),
  });
  let itemsRunning = false;
  /** What could not be said, and why: the same is logged once, for this looks again every few seconds. */
  const failed = new Set<string>();
  /** One thing to say that cannot be said now holds back no other. */
  const each = async (act: () => Promise<void>): Promise<void> => {
    try {
      await act();
    } catch (error) {
      const why = String(error);
      if (!failed.has(why)) warn('what stands still in the rounds could not be said', { error: why });
      if (failed.size > 100) failed.clear();
      failed.add(why);
    }
  };
  kernel.jobs.add({
    id: ROUNDS_JOB,
    schedule: { every: seconds(ROUNDS_TICK_SECONDS) },
    run: async () => {
      await runner.tick();
      kernel.jobs.kick(LOOP_NOW_JOB);
      // What is said never stands in the way of the rounds: one pass at a time, not awaited by the tick.
      if (itemsRunning) return;
      itemsRunning = true;
      void each(async () => {
        await each(async () => {
          const { owed, unread } = await endedLeads({ ledger, ferrets: input.ferrets });
          const now = kernel.clock.nowMs();
          const words = owed.map(one => owedWord(one, now));
          await input.board()?.say?.('loop-result', words, unread);
        });
        const { stuck, recovered } = runner.stuckRuns();
        const active = await runs.active().then(
          list => new Set(list.map(run => run.task)),
          () => undefined,
        );
        await each(async () => {
          // A standstill is known only after it was seen for a while: a daemon that has just started has seen none, and none is over by that.
          const notSeen = (task: string): boolean =>
            active === undefined || (active.has(task) && !recovered.includes(task));
          const words = stuck.filter(({ cause }) => cause !== 'disk').map(stuckWord);
          await input.board()?.say?.('loop-stuck', words, notSeen);
        });
        await each(async () => await stuckItems.reconcile({ stuck, recovered, active }));
      }).finally(() => {
        itemsRunning = false;
      });
    },
  });
  const loopNow = new LoopNow({
    runs,
    rounds: input.rounds,
    ferrets,
    limits,
    nowMs: () => kernel.clock.nowMs(),
    warn,
  });
  kernel.jobs.add({
    id: LOOP_NOW_JOB,
    schedule: { every: seconds(ROUNDS_TICK_SECONDS) },
    run: async () => await loopNow.look(),
  });
  const detail = new RoundDetailService({
    rounds: input.rounds,
    runs,
    ledger,
    board,
    ferrets,
    git,
    ci,
    limits,
    nowMs: () => kernel.clock.nowMs(),
    watch: task => input.watch.show(task),
    ask: async key =>
      (await input.asks()?.find({ key, state: ['open', 'answered', 'dismissed', 'archived'], limit: 1 }))?.rows[0]
        ?.ref ?? null,
  });
  const placed = async (task: string, sha: string): Promise<string | undefined> => {
    if ((await runs.get(task))?.state !== 'passed') return undefined;
    const words = placementWords(await readPlacement({ runs, board, git }, task, sha, false));
    return words === '' ? undefined : words;
  };
  return {
    service,
    runner,
    detail,
    runs,
    loopNow,
    placed,
    judged: judgePassedOn({ runs, rounds: input.rounds, board, ledger }),
  };
}
