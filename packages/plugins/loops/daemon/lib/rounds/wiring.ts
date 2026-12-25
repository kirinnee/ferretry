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
import { LOOP_CEILING_CONFIG, LOOP_PROJECTS_CONFIG, type LoopsApi, type RoundRunRow } from '../../../contract/index.ts';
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
import { leadEndedItems } from '../items/lead-ended-items.ts';
import { stuckRunItems } from '../items/stuck-run-items.ts';
import { endedLeads, leadNow } from './ended-leads.ts';
import { RoundDetailService } from './detail-service.ts';
import { RunFamily } from './run-family.ts';
import { placementWords } from './lead-words.ts';
import { readPlacement } from './placement.ts';
import { LoopNow } from './loop-now.ts';
import { RunStore } from './run-store.ts';
import { RoundRunner } from './runner.ts';
import { RunsService } from './runs-service.ts';
import type { LoopReadService } from '../rebuild/loop-read-service.ts';
import { buildLoopRead } from '../rebuild/loop-read-wiring.ts';
import { ShortPlans } from '../rebuild/short-plan.ts';
import type { TriesFor } from '../rebuild/ports.ts';
import { besideWords } from '../rebuild/start.ts';
import { todaysStandstills } from '../rebuild/todays-standstills.ts';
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
  readonly judged: NonNullable<LoopsApi['judgePassed']>;
  /** The runs the runner keeps: read by the board's scheduler orders (`board.work-dispatch`). */
  readonly runs: RunStore;
  readonly rebuild: RebuildWiring;
  readonly loopRead: LoopReadService;
  /** Where each task's loop is now, for the Board's cards (`board.loop-now`). */
  readonly loopNow: LoopNow;
  /** Where a PASSED run's work lives, in words (`fy round show`): its branch, whether it is pushed, whether main has it. Undefined when the run did not pass or nothing is known. */
  readonly placed: (task: string, sha: string) => Promise<string | undefined>;
}

/** A plugin that may be off, or come later: asked at each use. */
interface Late<Api> {
  current(): Api | undefined;
}

export function buildRounds(input: {
  readonly kernel: KernelPorts;
  readonly watch: Pick<WatchService, 'show'>;
  readonly db: WorkerDb;
  readonly store: LoopsStore;
  readonly rounds: RoundStore;
  readonly reconciler: Reconciler;
  /** The tries in git (`adapters/rebuild/tries-adapter.ts`), handed in by the daemon's entry. */
  readonly tries: TriesFor;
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
  const runs = new RunStore(input.store, input.db, run =>
    warn('a run was written by a newer program and is left as it is', { ...run }),
  );
  // Every reader of a task's facts, the runner and the part "Loop" of the task page included, reads a tiny task's short plan through this door.
  const shortPlans = new ShortPlans(kernel.state);
  const board = shortPlans.over(boardAdapter(() => uses.board.current()));
  const ferrets = ferretsAdapter(needs.ferrets, {
    nowMs: () => kernel.clock.nowMs(),
    isMember: async ferret => (await input.rounds.isActiveMember(ferret)) || (await rebuild.repairs(ferret)),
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
    placement: () => uses.placement.current(),
  };
  const commands = commandsAdapter(host);
  const ledger = new Ledger(input.store, input.db);
  const git = gitAdapter(host);
  const ci = ciAdapter(() => uses.pulls.current());
  const family = new RunFamily({
    ended: new EndedRuns(input.db),
    active: async () => await runs.activeLeads(),
    family: familyAdapter(needs.ferrets),
    nowMs: () => kernel.clock.nowMs(),
    after: (ms, fire) => kernel.clock.after(milliseconds(ms), fire),
    info: (what, detail) => kernel.log.info(`loops: ${what}`, detail),
    warn,
  });
  // The rebuild loop over the same rows: the runs it owns are never stepped by the runner below.
  const rebuild = buildRebuild({
    ...input,
    plans: shortPlans,
    parts: { runs, ledger, board, git, commands, limits, ferrets, family },
  });
  const asks = () => uses.asks.current();
  // The item's title names the task by its own title (the owner reads only the agenda); a Board that is off leaves the plain sentence.
  const titleOf = async (task: string): Promise<string | undefined> => (await board.facts(task))?.title;
  const endedItems = leadEndedItems({
    asks,
    titleOf,
    leadNow: async lead => await leadNow(needs.ferrets, lead),
    warn,
  });
  const stuckItems = stuckRunItems({ asks, warn, titleOf });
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
    elsewhere: rebuild.elsewhere,
    family,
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
  let itemsRunning = false;
  kernel.jobs.add({
    id: ROUNDS_JOB,
    schedule: { every: seconds(ROUNDS_TICK_SECONDS) },
    run: async () => {
      await runner.tick();
      kernel.jobs.kick(LOOP_NOW_JOB);
      // The owner's items never stand in the way of the rounds: one pass at a time, not awaited by the tick.
      if (itemsRunning) return;
      itemsRunning = true;
      void (async () => {
        try {
          await endedItems.reconcile(await endedLeads({ ledger, ferrets: needs.ferrets }));
          const active = await runs.active().catch(() => undefined);
          await stuckItems.reconcile(todaysStandstills(runner.stuckRuns(), active, rebuild.elsewhere));
        } catch (error) {
          warn('the owner items of the rounds could not be updated', { error: String(error) });
        } finally {
          itemsRunning = false;
        }
      })();
    },
  });
  // A run of the rebuild loop is told by that loop's own source: named by both, the card would change its words at every look.
  const notElsewhere = (rows: readonly RoundRunRow[]): readonly RoundRunRow[] =>
    rows.filter(row => !rebuild.elsewhere.owns(row));
  const loopNow = new LoopNow({
    runs: {
      active: async () => notElsewhere(await runs.active()),
      endedSince: async since => notElsewhere(await runs.endedSince(since)),
    },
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
      (await uses.asks.current()?.find({ key, state: ['open', 'answered', 'dismissed', 'archived'], limit: 1 }))
        ?.rows[0]?.ref ?? null,
  });
  const loopRead = buildLoopRead({
    kernel,
    runner: { runs },
    records: { rounds: input.rounds },
    needs,
    uses,
    waitsFor: rebuild.waitsFor,
  });
  const placed = async (task: string, sha: string): Promise<string | undefined> => {
    const run = await runs.get(task);
    if (run?.state !== 'passed') return undefined;
    if (rebuild.elsewhere.owns(run)) return besideWords(sha);
    const words = placementWords(await readPlacement({ runs, board, git }, task, sha, false));
    return words === '' ? undefined : words;
  };
  return {
    service,
    runner,
    detail,
    runs,
    rebuild,
    loopRead,
    loopNow,
    placed,
    judged: judgePassedOn({ runs, rounds: input.rounds, board, ledger, ci }),
  };
}
