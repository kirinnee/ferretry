import type { FerretId, FerretsApi, FerretSummary } from '@ferretry/core-ferrets/contract';
import type { SessionSpend, UsageApi } from '@ferretry/plugin-usage/contract';
import { DEFAULT_MACHINE_LOOP_CEILING, DEFAULT_PROJECT_LOOP_SETTINGS, effectiveLimits } from '../../contract/index.ts';
import type { TaskFacts } from '../../daemon/lib/rounds/ports.ts';
import { MoneyService } from '../../daemon/lib/rounds/money-service.ts';
import { MoneyStore, type MoneyStop } from '../../daemon/lib/rounds/money-store.ts';
import { LoopsStore } from '../../daemon/lib/store.ts';
import type { RoundRunConfig } from '../../contract/index.ts';
import { rig } from './rounds-rig.ts';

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

/**
 * Let `ms` pass the way a running daemon sees it: a look every 30 s at most (time between two looks counts at most that long, so a
 * sleeping computer adds none). The LAST look is the caller's own, after this returns.
 */
export async function elapse(
  w: { readonly r: { readonly fakes: { advance(ms: number): void } } },
  ms: number,
  look: () => Promise<unknown>,
): Promise<void> {
  let left = ms;
  while (left > 30_000) {
    w.r.fakes.advance(30_000);
    await look();
    left -= 30_000;
  }
  w.r.fakes.advance(left);
}

/**
 * `sessionSpend`: the answer of Usage, when a test brings the REAL reader (scripts/test/loop-money/old-figure.ts); left out, the
 * invented Usage below answers from `spends`. `config`: the run's own settings, when a test needs others than the usual ones.
 */
export async function moneyWorld(
  options: { readonly sessionSpend?: UsageApi['sessionSpend']; readonly config?: RoundRunConfig } = {},
) {
  const r = await rig(options.config);
  const run = await r.run();
  if (run === undefined) throw new Error('no test run');
  const records = new Map<string, FerretSummary>();
  const spends = new Map<string, SessionSpend>();
  const stopped: string[] = [];
  /** Ferrets' proof that no launch ever opened a pane: only a ferret named here as `true` was never launched. */
  const proof = new Map<string, boolean | 'unknown'>();
  const cleared: string[] = [];
  const told: MoneyStop[][] = [];
  const store = new MoneyStore(new LoopsStore(r.w.db), r.w.db);
  /** The agents a member's harness started inside itself, as its files show (the newest time written in them). */
  const inner = new Map<string, { lastUsageAtMs?: number; files: number; unreadable?: true }>();
  const ferrets = {
    get: async (id: string) => records.get(id),
    reading: async (id: string) => ({ innerAgents: async () => inner.get(id) }),
    list: async () => [...records.values()],
    rosterComplete: async () => true,
    neverLaunched: async (id: string) => proof.get(id) ?? 'unknown',
    setLoopRun: async (id: string, membership: { task: string; generation: number } | undefined) => {
      const before = records.get(id);
      if (before === undefined) throw new Error('missing record');
      if (membership === undefined) {
        const { loopRun: _old, ...rest } = before;
        records.set(id, rest);
        cleared.push(id);
      } else records.set(id, { ...before, loopRun: membership });
    },
    stop: async (id: string) => {
      const before = records.get(id);
      if (before !== undefined)
        records.set(id, { ...before, state: 'stopped', stateAt: new Date(r.fakes.now).toISOString() as never });
      stopped.push(id);
    },
  } as unknown as FerretsApi;
  /** Ferrets whose read Usage does NOT keep fresh (a price list it cannot read, a reader that hangs): their figure ages with the clock. */
  const frozen = new Set<string>();
  const usage = {
    budgets: async () => ({ budgets: [], limits: {}, timeZone: 'America/Los_Angeles', etag: 'invented' }),
    // A healthy Usage re-reads a ferret that still runs every few seconds: its figure carries the time of NOW, as in the real reader.
    sessionSpend: async (ids: readonly string[], asked?: Parameters<UsageApi['sessionSpend']>[1]) =>
      options?.sessionSpend !== undefined
        ? await options.sessionSpend(ids, asked)
        : new Map(
            ids.map(id => {
              const spend = spends.get(id) ?? ({ status: 'pending', note: 'Not read yet.' } as SessionSpend);
              const fresh = 'cost' in spend && !frozen.has(id) && records.get(id)?.state !== 'stopped';
              return [id, fresh ? { ...spend, readAtMs: r.fakes.now } : spend];
            }),
          ),
  } as unknown as UsageApi;
  /** The settings file that cannot be read with no last good version (the limits unknown), as the daemon's config would say it. */
  const settings: { file: string | undefined } = { file: undefined };
  const deps = {
    settingsProblem: () => settings.file,
    store,
    runs: r.runs,
    ferrets,
    usage: () => usage,
    facts: r.fakes.board.facts,
    limits: (_facts?: Pick<TaskFacts, 'project' | 'specMarkdown'>) =>
      effectiveLimits({ budget: {}, stop: {} }, DEFAULT_PROJECT_LOOP_SETTINGS, DEFAULT_MACHINE_LOOP_CEILING),
    nowMs: () => r.fakes.now,
    hostTimeZone: () => 'America/Los_Angeles',
    after: (_ms: number, _fire: () => void) => () => {},
    stopRun: async (row: typeof run, sentence: string) => await r.runner.stopForMoney(row, sentence),
    tell: async (stops: readonly MoneyStop[]) => {
      told.push([...stops]);
    },
    warn: (_what: string, _detail: Readonly<Record<string, string>>) => {},
  };
  const money = new MoneyService(deps);
  const add = async (id: string, usd: number, parent?: string) => {
    records.set(id, {
      id: id as FerretId,
      name: 'Invented',
      role: 'helper',
      harness: 'fake',
      runner: 'tmux',
      folder: '/work/example',
      state: 'working',
      createdAt: new Date(r.fakes.now).toISOString(),
      stateAt: new Date(r.fakes.now).toISOString(),
      loopRun: { task: run.task, generation: run.generation },
      ...(parent === undefined ? {} : { parent }),
    } as FerretSummary);
    spends.set(id, priced(usd, r.fakes.now));
    await store.admit({
      id,
      task: run.task,
      generation: run.generation,
      project: run.project,
      startedAt: r.fakes.now,
      endedAt: null,
      live: true,
    });
  };
  return {
    r,
    run,
    records,
    spends,
    frozen,
    settings,
    inner,
    proof,
    stopped,
    cleared,
    told,
    store,
    ferrets,
    usage,
    deps,
    money,
    add,
  };
}
