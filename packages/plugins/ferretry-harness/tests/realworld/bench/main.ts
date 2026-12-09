// The benchmark's orchestration, shared by `scripts/bench/ferretry-harness.ts` and the tests.
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runBaseline, type BaselineAgent } from './baseline.ts';
import { cellId, parseRuntimes, select, type Cell, type LoginKind } from './matrix.ts';
import { parsePriceTable, type PriceTable } from './metrics.ts';
import type { Report, RunRecord } from './report.ts';
import { runCell, type CellLaunch } from './runner.ts';

const FAKE_AGENT = join(dirname(fileURLToPath(import.meta.url)), 'fake-agent.ts');
/** Names only — a value is read from the process environment at launch and never printed. */
const BASE_ENV = ['PATH', 'HOME', 'TMPDIR', 'LANG'] as const;

export interface BenchOptions {
  readonly fake: boolean;
  readonly baseline: boolean;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly timeoutMs?: number;
  readonly now?: () => Date;
}

const kindKey = (kind: LoginKind): string => kind.toUpperCase().replace(/-/g, '_');

/**
 * PLACEHOLDER until A/B/H/G land: which variables a cell's `fy acp` child gets is `FY_BENCH_ENV_<KIND>`, a comma list of
 * variable NAMES forwarded from this process (e.g. ANTHROPIC_API_KEY). Once the Vault's `ChildEnvironment` for a named
 * runtime is reachable from a script, this becomes "start the named runtime" and the list goes away.
 */
function realLaunch(env: Readonly<Record<string, string | undefined>>, cell: Cell, home: string): CellLaunch {
  const forwarded: Record<string, string> = {};
  for (const name of [
    ...BASE_ENV,
    ...(env[`FY_BENCH_ENV_${kindKey(cell.kind)}`] ?? '').split(',').map(part => part.trim()),
  ]) {
    const value = env[name];
    if (name !== '' && value !== undefined) forwarded[name] = value;
  }
  const model = parseRuntimes(env.FY_BENCH_MODELS).get(cell.kind);
  return {
    argv: [env.FY_BENCH_FY ?? 'fy', 'acp'],
    env: { ...forwarded, FY_AGENT_MODE: cell.mode, FY_AGENT_HOME: home },
    ...(model === undefined ? {} : { model }),
  };
}

const fakeLaunch = (cell: Cell, env: Readonly<Record<string, string | undefined>>): CellLaunch => ({
  argv: ['bun', FAKE_AGENT],
  env: {
    PATH: env.PATH ?? '/usr/bin:/bin',
    ...(env.FY_BENCH_FAKE === undefined ? {} : { FY_BENCH_FAKE: env.FY_BENCH_FAKE }),
  },
  model: `fake-${cell.mode}`,
});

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
  const runs: RunRecord[] = [];
  try {
    for (const cell of selection.cells)
      runs.push(
        await runCell(cell, {
          launch: c =>
            options.fake ? fakeLaunch(c, env) : realLaunch(env, c, join(home, cellId(c).replace('/', '-'))),
          prices,
          timeoutMs: options.timeoutMs ?? 15 * 60_000,
        }),
      );
    if (options.baseline && !options.fake)
      for (const [kind, model] of parseRuntimes(env.FY_BENCH_BASELINE_MODELS))
        for (const agent of ['claude-code', 'codex'] as const satisfies readonly BaselineAgent[])
          if (env[`FY_BENCH_BASELINE_${agent === 'codex' ? 'CODEX' : 'CLAUDE'}`] === '1')
            runs.push(
              await runBaseline(
                agent,
                kind,
                model,
                Object.fromEntries(BASE_ENV.flatMap(n => (env[n] === undefined ? [] : [[n, env[n] as string]]))),
                options.timeoutMs ?? 15 * 60_000,
              ),
            );
  } finally {
    await rm(home, { recursive: true, force: true });
  }
  return {
    generatedAt: (options.now?.() ?? new Date()).toISOString(),
    fake: options.fake,
    runs,
    skipped: selection.skipped.map(item => ({ id: cellId(item.cell), reason: item.reason })),
  };
}
