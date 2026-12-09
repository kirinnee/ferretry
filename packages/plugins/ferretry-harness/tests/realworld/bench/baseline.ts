// Baselines: the SAME task on Claude Code and Codex where the same model exists. Opt-in three times over — the run needs
// FY_REALWORLD=1 and --baseline, and each CLI needs its own switch (FY_BENCH_BASELINE_CLAUDE=1, FY_BENCH_BASELINE_CODEX=1) —
// and personal logins only. Neither CLI reports provider usage in a stable shape here, so usage and cost are n/a, never guessed.
import type { RunRecord } from './report.ts';
import { TASK_PROMPT, createThrowawayRepo, judge } from './task-repo.ts';
import { rm } from 'node:fs/promises';

export type BaselineAgent = 'claude-code' | 'codex';

const SWITCH: Readonly<Record<BaselineAgent, string>> = {
  'claude-code': 'FY_BENCH_BASELINE_CLAUDE',
  codex: 'FY_BENCH_BASELINE_CODEX',
};

/** The baselines this run may start: none on the fake path, none without FY_REALWORLD=1, and only the CLIs switched on. */
export function selectBaselines(
  env: Readonly<Record<string, string | undefined>>,
  baseline: boolean,
  fake: boolean,
): readonly BaselineAgent[] {
  if (!baseline || fake || env.FY_REALWORLD !== '1') return [];
  return (Object.keys(SWITCH) as BaselineAgent[]).filter(agent => env[SWITCH[agent]] === '1');
}

/** Headless, non-interactive argv of each CLI. The runtime (login) is chosen by the owner's environment, not here. */
function baselineArgv(agent: BaselineAgent, model: string): readonly string[] {
  return agent === 'claude-code'
    ? ['claude', '-p', TASK_PROMPT, '--model', model, '--permission-mode', 'acceptEdits']
    : ['codex', 'exec', '--model', model, '--full-auto', TASK_PROMPT];
}

export async function runBaseline(
  agent: BaselineAgent,
  kind: string,
  model: string,
  env: Readonly<Record<string, string>>,
  timeoutMs: number,
): Promise<RunRecord> {
  const repo = await createThrowawayRepo();
  const started = Date.now();
  try {
    const child = Bun.spawn([...baselineArgv(agent, model)], {
      cwd: repo,
      env: { ...env },
      stdin: 'ignore',
      stdout: 'ignore',
      stderr: 'ignore',
    });
    const timer = setTimeout(() => child.kill(), timeoutMs);
    await child.exited;
    clearTimeout(timer);
    const verdict = await judge(repo);
    return {
      id: `baseline:${agent}/${kind}`,
      agent,
      kind,
      model,
      pass: verdict.pass,
      usage: null,
      costUsd: null,
      wallMs: Date.now() - started,
      toolCalls: 0,
      compactions: 0,
      note: 'usage not reported by the CLI',
    };
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
}
