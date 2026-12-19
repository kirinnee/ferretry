// The benchmark's orchestration, shared by `scripts/bench/ferretry-harness.ts` and the tests.
// Both paths start the REAL agent — `fy acp` with FY_AGENT_MODE free|strict — and differ only in the model on the other end:
// the fake path points it at a loopback fake provider (no network, no key); the real path at the named login's provider.
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PROVIDER_PLAN_FILE, ProviderPlanSchema, type ProviderPlan } from '../../../contract/index.ts';
import { runBaseline, selectBaselines } from './baseline.ts';
import { startFakeProvider } from './fake-provider.ts';
import { cellId, parseRuntimes, select, type Cell, type LoginKind } from './matrix.ts';
import { parsePriceTable, type PriceTable } from './metrics.ts';
import type { Report, RunRecord } from './report.ts';
import { runCell, type CellLaunch } from './runner.ts';

/** The repo's own `fy` entry: `bun <entry> acp` is what the compiled `fy acp` runs. */
const FY_ENTRY = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..', '..', 'cli', 'bin', 'fy.ts');
/** Names only — a value is read from the process environment at launch and never printed. */
const BASE_ENV = ['PATH', 'HOME', 'TMPDIR', 'LANG'] as const;
const FAKE_KEY_VAR = 'FY_BENCH_FAKE_KEY';
const FAKE_BASE_VAR = 'FY_BENCH_FAKE_BASE';
/** Not a credential: the fake provider checks no key, the agent only insists it is set. */
const FAKE_KEY = 'fake-provider-key-not-a-secret';

export interface BenchOptions {
  readonly fake: boolean;
  readonly baseline: boolean;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly timeoutMs?: number;
  readonly now?: () => Date;
}

const kindKey = (kind: LoginKind): string => kind.toUpperCase().replace(/-/g, '_');

async function writePlan(home: string, plan: ProviderPlan): Promise<void> {
  await mkdir(home, { recursive: true });
  await writeFile(join(home, PROVIDER_PLAN_FILE), JSON.stringify(plan));
}

/**
 * PLACEHOLDER until the daemon half can start a named runtime from a script: the cell's provider plan is
 * `FY_BENCH_PLAN_<KIND>`, a JSON provider plan (variable NAMES, never values), and which variables its `fy acp` child gets is
 * `FY_BENCH_ENV_<KIND>`, a comma list of variable NAMES forwarded from this process (e.g. ANTHROPIC_API_KEY).
 * A missing or invalid plan fails the cell with one sentence, never a value.
 */
async function realLaunch(
  env: Readonly<Record<string, string | undefined>>,
  cell: Cell,
  home: string,
): Promise<CellLaunch> {
  const key = kindKey(cell.kind);
  const raw = env[`FY_BENCH_PLAN_${key}`];
  let parsed: ProviderPlan | undefined;
  try {
    const result = ProviderPlanSchema.safeParse(JSON.parse(raw ?? ''));
    parsed = result.success ? result.data : undefined;
  } catch {
    parsed = undefined;
  }
  if (parsed === undefined) throw new Error(`FY_BENCH_PLAN_${key} is missing or is not a provider plan`);
  const model = parseRuntimes(env.FY_BENCH_MODELS).get(cell.kind);
  await writePlan(home, model === undefined ? parsed : { ...parsed, defaultModel: model });
  const forwarded: Record<string, string> = {};
  for (const name of [...BASE_ENV, ...(env[`FY_BENCH_ENV_${key}`] ?? '').split(',').map(part => part.trim())]) {
    const value = env[name];
    if (name !== '' && value !== undefined) forwarded[name] = value;
  }
  return {
    argv: [env.FY_BENCH_FY ?? 'fy', 'acp'],
    env: { ...forwarded, FY_AGENT_MODE: cell.mode, FY_AGENT_HOME: home },
    ...(model === undefined ? {} : { model }),
  };
}

async function fakeLaunch(cell: Cell, home: string, baseUrl: string, path: string): Promise<CellLaunch> {
  await writePlan(home, {
    wire: 'openai-chat',
    keyVar: FAKE_KEY_VAR,
    baseUrlVar: FAKE_BASE_VAR,
    defaultModel: 'fake-model',
  });
  return {
    argv: ['bun', FY_ENTRY, 'acp'],
    env: {
      PATH: path,
      HOME: home,
      FY_AGENT_MODE: cell.mode,
      FY_AGENT_HOME: home,
      [FAKE_KEY_VAR]: FAKE_KEY,
      [FAKE_BASE_VAR]: baseUrl,
    },
    model: `fake-${cell.mode}`,
  };
}

const FAKE_PRICES: PriceTable = Object.fromEntries(
  ['anthropic-api', 'openai-api', 'deepseek-api', 'glm-endpoint', 'minimax-api'].map(kind => [
    kind,
    { input: 3, output: 15, cached: 0.3 },
  ]),
);

export async function runBench(options: BenchOptions): Promise<Report> {
  const { env } = options;
  const selection = select(env, options.fake);
  const priceFile = env.FY_BENCH_PRICES;
  const prices = options.fake
    ? FAKE_PRICES
    : priceFile === undefined
      ? {}
      : parsePriceTable(await Bun.file(priceFile).text());
  const home = await mkdtemp(join(tmpdir(), 'fyh-bench-home-'));
  const fake = options.fake ? startFakeProvider() : undefined;
  const runs: RunRecord[] = [];
  try {
    for (const cell of selection.cells)
      runs.push(
        await runCell(cell, {
          launch: async (c, repo) => {
            const cellHome = join(home, cellId(c).replace('/', '-'));
            if (fake === undefined) return await realLaunch(env, c, cellHome);
            fake.aim(repo, env.FY_BENCH_FAKE === 'wrong');
            return await fakeLaunch(c, cellHome, fake.baseUrl, env.PATH ?? '/usr/bin:/bin');
          },
          prices,
          timeoutMs: options.timeoutMs ?? 15 * 60_000,
        }),
      );
    const baselineEnv = Object.fromEntries(
      BASE_ENV.flatMap(name => (env[name] === undefined ? [] : [[name, env[name] as string]])),
    );
    for (const [kind, model] of parseRuntimes(env.FY_BENCH_BASELINE_MODELS))
      for (const agent of selectBaselines(env, options.baseline, options.fake))
        runs.push(await runBaseline(agent, kind, model, baselineEnv, options.timeoutMs ?? 15 * 60_000));
  } finally {
    await fake?.stop();
    await rm(home, { recursive: true, force: true });
  }
  return {
    generatedAt: (options.now?.() ?? new Date()).toISOString(),
    fake: options.fake,
    runs,
    skipped: selection.skipped.map(item => ({ id: cellId(item.cell), reason: item.reason })),
  };
}
