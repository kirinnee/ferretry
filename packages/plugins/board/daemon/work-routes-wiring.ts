/**
 * The work readings the board's daemon serves: the planner (who would run, who waits or failed), the work units, the merge
 * trains and the join read, and the one kick that makes a burst of board writes a single run of the planner job. `index.ts`
 * calls this once and adds the job where it lists its jobs.
 */
import type { ConfigFileDef, KernelPorts } from '@ferretry/kernel/contract';
import type { DaemonContext } from '@ferretry/kernel/manifest';
import { milliseconds } from '@ferretry/std';
import type { BoardConfig, TaskRef } from '../contract/index.ts';
import { RoundRoles, WorkDispatch } from '../contract/index.ts';
import type manifest from '../manifest.ts';
import { HandOverSender } from './adapters/hand-over-send.ts';
import { ConversationMessages } from './adapters/messages.ts';
import { RoundsAsks } from './adapters/rounds-asks.ts';
import { RoundsSwitch } from './adapters/store/rounds-switch.ts';
import type { BoardDefs, BoardWorld } from './wiring.ts';
import { KickGate } from './lib/work/kick-gate.ts';
import { dispatchLine } from './lib/work/reconciler.ts';
import { WORK_PLAN_INTERVAL_MS, WORK_PLAN_JOB } from './lib/work/plan-job.ts';
import { WorkTrainsRead } from './lib/work/trains-read.ts';
import { WorkUnitsRead } from './lib/work/units-read.ts';
import { workJoinRead } from './work-join-wiring.ts';
import { boardTell, workPlanner } from './work-wiring.ts';
import { machineIdOf } from './wiring.ts';

type Context = DaemonContext<typeof manifest>;

export interface WorkReadings {
  readonly planner: ReturnType<typeof workPlanner>;
  readonly units: WorkUnitsRead;
  readonly trains: WorkTrainsRead;
  readonly join: ReturnType<typeof workJoinRead>;
  /** Wakes the planner: a burst of calls is ONE run of its job, a moment later. */
  readonly kick: () => void;
  /** The planner's own job: the caller adds it to the kernel's jobs, in its place among the others. */
  readonly planJob: Parameters<KernelPorts['jobs']['add']>[0];
}

export const buildWorkReadings = (input: {
  readonly ctx: Context;
  readonly world: BoardWorld;
  readonly config: ConfigFileDef<BoardConfig>;
  /** Since when rounds start by themselves (`state/board/rounds-switch.json`). */
  readonly roundsSwitch: BoardDefs['roundsSwitch'];
}): WorkReadings => {
  const { ctx, world, config } = input;
  const { kernel } = ctx;
  const defs = { config };
  const roundsAsks = new RoundsAsks(ctx.needs.asks, world.leadLines.press);
  const planner = workPlanner(
    {
      kernel,
      store: world.store,
      ferrets: ctx.needs.ferrets,
      machineId: () => machineIdOf(kernel),
      config: () => kernel.config.file(defs.config),
      usage: () => ctx.uses.usage.current(),
      projects: () => ctx.uses.projects.current(),
      // Loops (the round runner) contributes the live round ferrets through Board's own hook `board.round-roles`; Board never imports it.
      roundRoles: () => ctx.hooks.contributions(RoundRoles).map(contribution => contribution.item),
      zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    },
    {
      ferrets: ctx.needs.ferrets,
      focus: async (ferret, task) => {
        await world.focus.setFocus(ferret, { id: task.id } as TaskRef, task.title, { anchor: true });
      },
      tell: boardTell(
        new ConversationMessages(() => ctx.uses.conversation.current(), ctx.needs.ferrets, world.helpers, {
          warn: message => kernel.log.warn(message),
        }),
      ),
      // A unit's next step goes straight to its agent as one durable send, read back from the Mailbox's own ledger (E6h item 7).
      handOver: new HandOverSender(() => ctx.uses.conversation.current(), {
        warn: message => kernel.log.warn(message),
      }),
      // Loops (the round runner, the watch timer) contributes the takers of the orders for work no single ferret holds.
      takers: () => ctx.hooks.contributions(WorkDispatch).map(contribution => contribution.item),
      rounds: {
        switched: new RoundsSwitch(kernel.state, input.roundsSwitch, { warn: message => kernel.log.warn(message) }),
        asks: roundsAsks,
        questions: async task => await world.askLinks.openOn(task.id, async () => await roundsAsks.open(task.id)),
        paused: login =>
          ctx.uses.usage
            .current()
            ?.pauses()
            .find(each => each.login === login)?.phrase,
      },
      bin: 'fy',
    },
  );
  // A burst of board writes and ferret changes is ONE run of the job, a moment later: never one run each, back to back.
  const gate = new KickGate({
    kick: () => kernel.jobs.kick(WORK_PLAN_JOB),
    sleep: async (ms, signal) => await kernel.clock.sleep(milliseconds(ms), signal),
    onError: error => kernel.log.warn(`the planner kick failed: ${String(error)}`),
  });
  kernel.lifecycle.onStop(() => gate.stop());
  const units = new WorkUnitsRead({
    store: world.store,
    now: () => kernel.clock.now() as string,
  });
  // ── the merge trains: which ready units merge together (W3: a reading) ───────────────────────────────────
  const trains = new WorkTrainsRead({
    store: world.store,
    projects: world.projectBoards,
    machineId: () => machineIdOf(kernel),
    now: () => kernel.clock.now() as string,
  });
  const join = workJoinRead({
    roundRoles: () => ctx.hooks.contributions(RoundRoles).map(contribution => contribution.item),
    standing: (caller, task) => world.service.standing(caller, task),
    store: world.store,
    projects: world.projectBoards,
    machineId: () => machineIdOf(kernel),
    running: async () => new Set((await ctx.needs.ferrets.list({ live: true })).map(ferret => ferret.id as string)),
    now: () => kernel.clock.now() as string,
  });
  const planJob: WorkReadings['planJob'] = {
    id: WORK_PLAN_JOB,
    schedule: { every: milliseconds(WORK_PLAN_INTERVAL_MS) },
    run: async () => {
      // In every mode: a ferret that runs again gets what the owner decided meanwhile.
      await world.leadLines.look();
      const line = dispatchLine((await planner.tick()).dispatch);
      if (line !== undefined) kernel.log.info(line);
    },
  };
  return { planner, units, trains, join, kick: () => gate.request(), planJob };
};
