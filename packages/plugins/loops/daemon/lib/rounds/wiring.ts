/**
 * Builds the round runner from kernel ports (E10): the one place that knows which plugin answers which question, so `index.ts`
 * adds a few lines and the runner, the service and the pure rules stay free of kernel types. A plugin that is off answers its port
 * with a throw (see `adapters.ts`), so a tick leaves its runs where they are rather than reading the absence as an answer.
 */
import type { FerretId, FerretsApi } from '@ferretry/core-ferrets/contract';
import type { BoardApi } from '@ferretry/plugin-board/contract';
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
import { RoundDetailService } from './detail-service.ts';
import { LoopNow } from './loop-now.ts';
import { RunFamily } from './run-family.ts';
import { RunStore } from './run-store.ts';
import { RoundRunner } from './runner.ts';
import { RunsService } from './runs-service.ts';
import type { LoopReadService } from '../rebuild/loop-read-service.ts';
import { buildLoopRead } from '../rebuild/loop-read-wiring.ts';
import { type RebuildWiring, buildRebuild } from '../rebuild/wiring.ts';
import type { UsageApi } from '@ferretry/plugin-usage/contract';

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
<<<<<<< b37bd356d2314bd131df995bc928a48b48b3f604
  readonly rebuild: RebuildWiring;
  readonly loopRead: LoopReadService;
}

/** A plugin that may be off, or come later: asked at each use. */
interface Late<Api> {
  current(): Api | undefined;
=======
  /** Where each task's loop is now, for the Board's cards (`board.loop-now`). */
  readonly loopNow: LoopNow;
>>>>>>> f8622e60b1fdb8b4d01cfbd426f77bbdeffd2282
}

export function buildRounds(input: {
  readonly kernel: KernelPorts;
  readonly watch: Pick<WatchService, 'show'>;
  readonly db: WorkerDb;
  readonly store: LoopsStore;
  readonly rounds: RoundStore;
  readonly reconciler: Reconciler;
  readonly needs: { readonly ferrets: FerretsApi };
  readonly uses: {
    readonly board: Late<BoardApi>;
    readonly asks: Late<AsksApiV2>;
    readonly pulls: Late<PullsApi>;
    readonly conversation: Late<ConversationApi>;
    readonly placement: Late<PlacementApi>;
    readonly runtimes: Late<RuntimesApi>;
    readonly usage: Late<UsageApi>;
  };
}): RoundsWiring {
  const { kernel, needs, uses } = input;
  const warn = (what: string, detail: Readonly<Record<string, string | number | boolean | null | undefined>>): void =>
    kernel.log.warn(`loops: ${what}`, detail);
  const runs = new RunStore(input.store, input.db);
<<<<<<< b37bd356d2314bd131df995bc928a48b48b3f604
  const board = boardAdapter(() => uses.board.current());
  const ferrets = ferretsAdapter(needs.ferrets);
=======
  const board = boardAdapter(input.board);
  const ferrets = ferretsAdapter(input.ferrets, {
    nowMs: () => kernel.clock.nowMs(),
    isMember: ferret => input.rounds.isActiveMember(ferret),
  });
>>>>>>> f8622e60b1fdb8b4d01cfbd426f77bbdeffd2282
  const limits = limitsAdapter({
    reconciler: input.reconciler,
    machine: () => kernel.config.file(LOOP_CEILING_CONFIG),
    project: project => kernel.config.collection(LOOP_PROJECTS_CONFIG).get(project),
  });
  const host = {
    spawn: kernel.spawn,
    clock: kernel.clock,
    work: (ferret: FerretId) => kernel.roots.root('work', { ferret }),
    placement: () => uses.placement.current(),
  };
  const commands = commandsAdapter(host);
  const ledger = new Ledger(input.store, input.db);
  const git = gitAdapter(host);
  const ci = ciAdapter(() => uses.pulls.current());
  // The rebuild loop over the same rows: the runs it owns are never stepped by the runner below.
  const rebuild = buildRebuild({ ...input, parts: { runs, ledger, board, git, commands, limits, ferrets } });
  const runner = new RoundRunner({
    rounds: input.rounds,
    runs,
    ledger,
    board,
    ferrets,
    git,
    ci,
    commands,
    wake: wakeAdapter(() => uses.conversation.current(), warn),
    limits,
<<<<<<< b37bd356d2314bd131df995bc928a48b48b3f604
    elsewhere: rebuild.elsewhere,
=======
    family: new RunFamily({
      ended: new EndedRuns(input.db),
      active: async () => await runs.active(),
      family: familyAdapter(input.ferrets),
      nowMs: () => kernel.clock.nowMs(),
      after: (ms, fire) => kernel.clock.after(milliseconds(ms), fire),
      info: (what, detail) => kernel.log.info(`loops: ${what}`, detail),
      warn,
    }),
>>>>>>> f8622e60b1fdb8b4d01cfbd426f77bbdeffd2282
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
    makers: makersAdapter(() => uses.runtimes.current()),
    runner,
    nowMs: () => kernel.clock.nowMs(),
    kick: () => kernel.jobs.kick(ROUNDS_JOB),
  });
  kernel.jobs.add({
    id: ROUNDS_JOB,
    schedule: { every: seconds(ROUNDS_TICK_SECONDS) },
    run: async () => {
      await runner.tick();
      kernel.jobs.kick(LOOP_NOW_JOB);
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
      (await uses.asks.current()?.find({ key, state: ['open', 'answered', 'dismissed', 'archived'], limit: 1 }))?.rows[0]
        ?.ref ?? null,
  });
<<<<<<< b37bd356d2314bd131df995bc928a48b48b3f604
  const loopRead = buildLoopRead({
    kernel,
    runner: { runs },
    records: { rounds: input.rounds },
    needs,
    uses,
    waitsFor: rebuild.waitsFor,
  });
  return { service, runner, detail, runs, rebuild, loopRead, judged: judgePassedOn({ runs, rounds: input.rounds, board, ledger }) };
=======
  return {
    service,
    runner,
    detail,
    runs,
    loopNow,
    judged: judgePassedOn({ runs, rounds: input.rounds, board, ledger }),
  };
>>>>>>> f8622e60b1fdb8b4d01cfbd426f77bbdeffd2282
}
