/**
 * Builds the round runner from kernel ports (E10): the one place that knows which plugin answers which question, so `index.ts`
 * adds a few lines and the runner, the service and the pure rules stay free of kernel types. A plugin that is off answers its port
 * with a throw (see `adapters.ts`), so a tick leaves its runs where they are rather than reading the absence as an answer.
 */
import type { FerretId, FerretsApi } from '@ferretry/core-ferrets/contract';
import type { BoardApi } from '@ferretry/plugin-board/contract';
import { clipAtWord, NOTICE_LINE_LENGTH, type AsksApiV2 } from '@ferretry/core-asks/contract/v2';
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
  ferretsAdapter,
  gitAdapter,
  limitsAdapter,
  makersAdapter,
  wakeAdapter,
} from './adapters.ts';
import { judgePassedOn } from './judged.ts';
import { Ledger } from './ledger.ts';
import type { WatchService } from '../watch/service.ts';
import { RoundDetailService } from './detail-service.ts';
import { RunStore } from './run-store.ts';
import { RoundRunner } from './runner.ts';
import { RunsService } from './runs-service.ts';
import type { UsageApi } from '@ferretry/plugin-usage/contract';
import type { RoundMoneySource } from '@ferretry/plugin-board/contract';
import { MoneyStore } from './money-store.ts';
import { MoneyService } from './money-service.ts';
import { moneyViews } from './money-view.ts';
import { moneyContinuation } from '../items/money-continuation.ts';
import { leadEndedItems } from '../items/lead-ended-items.ts';
import { moneyItems } from '../items/money-items.ts';
import { stuckRunItems } from '../items/stuck-run-items.ts';
import { endedLeads, leadNow } from './ended-leads.ts';
import { moneyRecovery } from './money-recovery.ts';
import { moneyJob } from './money-job.ts';
import { bounded, oneAtATime } from '../bounded.ts';
import { settingsItem } from '../items/settings-item.ts';
import { settingsFileBroken, settingsProblemOf } from './settings-problem.ts';

/** How often the runner looks at its runs. A step is one row; a kick (a start, a verdict) makes it look now. */
const ROUNDS_TICK_SECONDS = 15;
const ROUNDS_JOB = 'loops-rounds';
/** The most the rounds job waits for the owner's items at its end. */
const ITEMS_BOUND_MS = 15_000;

export interface RoundsWiring {
  readonly hasRunFor: (task: string, version: number) => Promise<'yes' | 'no' | 'unknown'>;
  readonly money: MoneyService;
  readonly recovery: ReturnType<typeof moneyRecovery>;
  readonly moneyView: RoundMoneySource;
  readonly service: RunsService;
  readonly runner: RoundRunner;
  readonly detail: RoundDetailService;
  /** Whether the judge passed a task on a commit, for the merge paths (`LoopsApi.judgePassed`). */
  readonly judged: (task: string, head: string) => Promise<boolean>;
  /** The runs the runner keeps: read by the board's scheduler orders (`board.work-dispatch`). */
  readonly runs: RunStore;
}

export function buildRounds(input: {
  readonly usage?: () => UsageApi | undefined;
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
}): RoundsWiring {
  const { kernel } = input;
  const warn = (what: string, detail: Readonly<Record<string, string | number | boolean | null | undefined>>): void =>
    kernel.log.warn(`loops: ${what}`, detail);
  const runs = new RunStore(input.store, input.db);
  const board = boardAdapter(input.board);
  const ferrets = ferretsAdapter(input.ferrets, () => kernel.clock.nowMs());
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
  const views = moneyViews({
    machine: () => kernel.config.file(LOOP_CEILING_CONFIG),
    project: project => kernel.config.collection(LOOP_PROJECTS_CONFIG).get(project),
  });
  const wake = wakeAdapter(input.conversation, warn);
  let recovery: ReturnType<typeof moneyRecovery>;
  let continuation: ReturnType<typeof moneyContinuation>;
  const items = moneyItems({
    asks: input.asks,
    displayZone: () => input.usage?.()?.reportedTimeZone(),
    recoveryPending: key => recovery.pending(key),
    continuation: key => continuation(key),
    // Keys that exist only in memory (a decided stop that cannot be written yet, a blind episode): their item stays open.
    inMemory: () => money.memoryKeys(),
  });
  const settingsItemOnce = settingsItem({
    asks: input.asks,
    warn,
    broken: file => settingsFileBroken(kernel.config, file),
  });
  const endedItems = leadEndedItems({
    asks: input.asks,
    leadNow: async lead => await leadNow(input.ferrets, lead),
    warn,
  });
  const stuckItems = stuckRunItems({ asks: input.asks, warn });
  let runner: RoundRunner;
  const moneyStore = new MoneyStore(input.store, input.db);
  const money = new MoneyService({
    store: moneyStore,
    runs,
    home: kernel.identity.daemonId,
    ferrets: input.ferrets,
    usage: input.usage ?? (() => undefined),
    facts: board.facts,
    limits: views.effective,
    nowMs: () => kernel.clock.nowMs(),
    hostTimeZone: () => Intl.DateTimeFormat().resolvedOptions().timeZone,
    after: (ms, fire) => kernel.clock.after(milliseconds(ms), fire),
    stopRun: async (run, sentence) => await runner.stopForMoney(run, sentence),
    tell: stops => items.reconcile(stops),
    // A settings file that cannot be read and has no last good version makes the limits UNKNOWN, never the usual amounts.
    settingsProblem: project => settingsProblemOf(kernel.config, project),
    settingsProblems: projects => [
      ...new Set(
        [undefined, ...projects].flatMap(project => {
          const file = settingsProblemOf(kernel.config, project);
          return file === undefined ? [] : [file];
        }),
      ),
    ],
    settingsItem: files => settingsItemOnce(files),
    warn,
    // Loops cannot save: the item is raised from memory under the key the stop will have (money-blind.ts).
    raise: async item => {
      const asks = input.asks();
      if (asks === undefined) throw new Error('Asks is not available');
      await asks.raise(
        {
          kind: 'reply',
          title: item.title,
          why: clipAtWord(item.why, NOTICE_LINE_LENGTH),
          context: item.context,
          urgency: 2,
          ...(item.task === undefined ? {} : { about: { kind: 'task' as const, ref: item.task } }),
          raisedBy: 'daemon',
        },
        { requestId: `money-item:${item.key}`, raiseKey: `loops.money:${item.key}` },
      );
    },
  });
  recovery = moneyRecovery({ money, store: moneyStore, runs, board, ferrets: input.ferrets });
  continuation = moneyContinuation({
    store: moneyStore,
    runs,
    board,
    tell: wake.send,
    leadStanding: ferret => ferrets.leadStanding(ferret),
    nowMs: () => kernel.clock.nowMs(),
  });
  runner = new RoundRunner({
    money,
    rounds: input.rounds,
    runs,
    ledger,
    board,
    ferrets,
    git,
    ci,
    commands,
    wake,
    limits,
    nowMs: () => kernel.clock.nowMs(),
    warn,
  });
  const service = new RunsService({
    money,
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
  // The bound lets go of a hung step after 15 s but cannot stop it: a new one starts only when the last one has ended, so a send that never
  // answers adds nothing every tick.
  const itemsOnce = oneAtATime({ nowMs: () => kernel.clock.nowMs(), warn: what => warn(what, {}) });
  kernel.jobs.add({
    id: ROUNDS_JOB,
    schedule: { every: seconds(ROUNDS_TICK_SECONDS) },
    run: async () => {
      await runner.tick();
      // The last allowance may leave no live/held money run to tick. Its item still waits for the task's second step.
      // Bounded like every other step of a look: a send that never answers stops the owner's items, never the rounds.
      await bounded(
        (ms, fire) => kernel.clock.after(milliseconds(ms), fire),
        ITEMS_BOUND_MS,
        'the money items',
        async () => await itemsOnce(async () => await items.reconcile(await moneyStore.stops())),
      ).catch((error: unknown) => warn('the money items could not be updated', { error: String(error) }));
      await bounded(
        (ms, fire) => kernel.clock.after(milliseconds(ms), fire),
        ITEMS_BOUND_MS,
        'the ended-lead items',
        async () =>
          await itemsOnce(async () => await endedItems.reconcile(await endedLeads({ ledger, ferrets: input.ferrets }))),
      ).catch((error: unknown) => warn('the ended-lead items could not be updated', { error: String(error) }));
      await bounded(
        (ms, fire) => kernel.clock.after(milliseconds(ms), fire),
        ITEMS_BOUND_MS,
        'the stuck-run items',
        async () =>
          await itemsOnce(async () => {
            const { stuck, recovered } = runner.stuckRuns();
            const active = await runs.active().then(
              list => new Set(list.map(each => each.task)),
              () => undefined,
            );
            await stuckItems.reconcile({ stuck, recovered, active });
          }),
      ).catch((error: unknown) => warn('the stuck-run items could not be updated', { error: String(error) }));
    },
  });
  // The money look has its own job: the rounds job above awaits a task's commands (up to ten minutes each).
  kernel.jobs.add(moneyJob({ money, warn: (what, detail) => warn(what, detail) }));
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
  return {
    service,
    runner,
    detail,
    runs,
    money,
    moneyView: views.view,
    recovery,
    hasRunFor: async (task, version) => {
      await moneyStore.backfill();
      return await moneyStore.hasRunFor(task, version);
    },
    judged: judgePassedOn({ runs, rounds: input.rounds, board, ledger }),
  };
}
