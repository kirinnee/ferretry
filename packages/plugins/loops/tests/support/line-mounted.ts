/**
 * THE START LINE WITH THE REAL LOOPS DOOR, MOUNTED: the real Ferrets daemon half (public `@ferretry/core-ferrets/daemon`) and the real
 * Loops daemon half in the kernel's test host, FakeRunner, the host's own clock. Usage and the Board are small stand-ins on their
 * ports (what Usage has read of each member; the facts of the task). A run is a row of Loops' own store, a lead and its members are
 * real ferrets, the door is Loops' real money service reached through Ferrets' real `loop.start` hook.
 *
 * Time: one look of the line is 5 s of the host's clock (its timers fire); Loops' money look runs on every third one, as its job does.
 */
import ferrets from '@ferretry/core-ferrets/daemon';
import {
  AGENT_ORIGIN,
  FerretsPort,
  type FerretId,
  Harnesses,
  PERSON_ORIGIN,
  Runners,
  StartDecide,
  type StartDecideInput,
} from '@ferretry/core-ferrets/contract';
import { emptyChildEnvironment, FakeHarness, FakeRunner } from '@ferretry/core-ferrets/contract/testing';
import { ok } from '@ferretry/std';
import { StubAsksV2 } from '@ferretry/core-asks/contract/v2/testing';
import { FakeGate, ownerStanding, StandInAdmission } from '@ferretry/core-gate/contract/testing';
import { fakeBoard } from '@ferretry/plugin-board/contract/testing';
import { fakeUsage } from '@ferretry/plugin-usage/contract/testing';
import type { SessionSpend } from '@ferretry/plugin-usage/contract';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import { testHost } from '@ferretry/kernel/testing';
import { loopsDaemon } from '../../daemon/index.ts';
import { MONEY_JOB } from '../../daemon/lib/rounds/money-job.ts';
import { memoryDb } from './memory-db.ts';

const LOOK_MS = 5_000;
const START_QUEUE_JOB = 'ferrets.start-queue';
const TASK = 'F12';
const fakePlugin = (id: string) => ({ id, title: id, version: '5.0.0', api: 5 as const, core: false, kinds: [] });

const priced = (usd: number, at: number): SessionSpend => ({
  status: 'read',
  readAtMs: at,
  turns: 1,
  calls: 1,
  inputTokens: 1,
  cachedInputTokens: 0,
  outputTokens: 1,
  cost: { usdMicros: Math.round(usd * 1_000_000), unpricedCalls: 0 },
});

export interface MountedOptions {
  /** The project's money a day (the tightest limit); the defaults when absent. */
  readonly projectDayUsd?: number;
}

/** The vault of a launch: an empty child environment; anything else the test did not plan for fails loudly. */
const vault = new Proxy(
  { childEnvironment: async () => ok(emptyChildEnvironment()) },
  {
    get: (target, name) => {
      if (name in target) return (target as Record<string | symbol, unknown>)[name];
      throw new Error(`the line test did not plan for vault.${String(name)}`);
    },
  },
);

export async function mountedLine(options: MountedOptions = {}) {
  let hold = true;
  let nowForDb = 0;
  const heldFerrets: typeof ferrets = {
    ...ferrets,
    build: ctx =>
      ferrets.build!({
        ...ctx,
        kernel: {
          ...ctx.kernel,
          loop: {
            ...ctx.kernel.loop!,
            machineHold: () => ({ reason: 'memory', holdStarts: hold, shedOptional: hold }),
          },
        },
      }),
  };
  const runner = new FakeRunner();
  const db = memoryDb(() => nowForDb);
  /** What Usage has read of each member, by ferret id; a ferret not named here is "not read yet". Read ones follow the clock. */
  const spends = new Map<string, number>();
  let clockNow = (): number => 0;
  let boardUp = true;
  const board = fakeBoard();
  const card = async () =>
    boardUp
      ? ({
          id: TASK,
          title: 'An invented task',
          projectId: 'unfiled',
          owner: 'owner',
          links: { prs: [] },
          history: [],
          work: { stage: 'build' },
        } as never)
      : undefined;
  const usage = {
    ...fakeUsage(),
    sessionSpend: async (ids: readonly string[]) =>
      new Map(
        ids.map(id => {
          const usd = spends.get(id);
          return [
            id,
            usd === undefined
              ? ({ status: 'pending', note: 'Not read yet.' } as SessionSpend)
              : priced(usd, clockNow()),
          ] as const;
        }),
      ),
  };
  const host = await testHost({
    everyDirectory: true,
    plugins: [
      heldFerrets,
      implementDaemon(
        definePlugin({ ...fakePlugin('claude-code'), hooks: { takes: [{ hook: Harnesses, key: 'claude-code' }] } }),
        { build: () => ({ hooks: { 'harnesses:claude-code': new FakeHarness() } }) },
      ),
      implementDaemon(
        definePlugin({ ...fakePlugin('terminals'), hooks: { takes: [{ hook: Runners, key: 'tmux' }] } }),
        { build: () => ({ hooks: { 'runners:tmux': runner } }) },
      ),
      implementDaemon(definePlugin({ ...fakePlugin('packs'), hooks: { takes: [{ hook: StartDecide }] } }), {
        build: () => ({ hooks: { 'start.decide': async (_input: StartDecideInput) => ({ allow: true }) as never } }),
      }),
      loopsDaemon(async () => db),
    ],
    gate: new StandInAdmission(() => ownerStanding()),
    fakes: { gate: new FakeGate(), vault: vault as never, asks: new StubAsksV2() },
    uses: { usage, board: { ...board, card } },
    ...(options.projectDayUsd === undefined
      ? {}
      : { config: { 'loop-projects': { unfiled: { usdPerDay: options.projectDayUsd } } } }),
  });
  clockNow = () => host.clock.nowMs();
  const port = host.provided(FerretsPort, 'loops');
  const lead = await port.start({ folder: '/work/lead', by: 'owner' }, PERSON_ORIGIN);
  if (!lead.ok) throw new Error('the lead did not start');
  db.exec(
    "INSERT INTO round_runs (task, project, lead, state, config, started_at) VALUES (?, 'unfiled', ?, 'active', ?, 1)",
    [TASK, lead.value, JSON.stringify({ folder: '/work/lead', runtimes: { builder: 'b', reviewers: ['r'] } })],
  );
  await port.setLoopRun?.(lead.value, { task: TASK, generation: 1 });
  nowForDb = host.clock.nowMs();

  /** A helper start of the lead (it inherits the run's mark). */
  const helperRequest = { folder: '/work/helper', by: 'ferret' as const, parent: lead.value, prompt: 'do it' };
  const startHelper = async (): Promise<FerretId> => {
    const started = await port.start(helperRequest, AGENT_ORIGIN);
    if (!started.ok) throw new Error(`a helper was refused: ${JSON.stringify(started.error)}`);
    return started.value;
  };
  const words = async (id: FerretId): Promise<string | undefined> => (await port.get(id))?.waiting?.condition;
  const waits = async (id: FerretId): Promise<boolean> => (await port.get(id))?.waiting !== undefined;
  const told: string[] = [];
  let looks = 0;
  const look = async (): Promise<void> => {
    await host.clock.advance(LOOK_MS);
    looks += 1;
    if (looks % 3 === 0) await host.runJob(MONEY_JOB);
    await host.runJob(START_QUEUE_JOB);
  };
  const looksFor = async (n: number): Promise<void> => {
    for (let i = 0; i < n; i += 1) await look();
  };
  return {
    host,
    port,
    lead: lead.value,
    runner,
    db,
    spends,
    startHelper,
    words,
    waits,
    told,
    look,
    looksFor,
    /** The host's stop waits on a job that never answers here; five seconds are enough to end what a row started. */
    close: async (): Promise<void> => {
      await Promise.race([host.stop(), Bun.sleep(5_000)]);
    },
    stopFerret: async (id: FerretId): Promise<void> => {
      await port.stop(id, 'now', 'ended');
    },
    open: (): void => {
      hold = false;
    },
    hold: (): void => {
      hold = true;
    },
    boardOff: (): void => {
      boardUp = false;
    },
    boardOn: (): void => {
      boardUp = true;
    },
    read: (id: string, usd: number): void => {
      spends.set(id, usd);
    },
    unread: (id: string): void => {
      spends.delete(id);
    },
  };
}
export type MountedLine = Awaited<ReturnType<typeof mountedLine>>;
