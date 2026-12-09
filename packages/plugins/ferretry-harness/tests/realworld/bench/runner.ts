// One benchmark cell: a fresh throwaway repo, one prompt through an ACP child, then the hidden test decides.
import { runPrompt } from './acp-client.ts';
import type { Cell } from './matrix.ts';
import { costOf, type PriceTable } from './metrics.ts';
import type { RunRecord } from './report.ts';
import { cellId } from './matrix.ts';
import { TASK_PROMPT, createThrowawayRepo, judge } from './task-repo.ts';
import { rm } from 'node:fs/promises';

export interface CellLaunch {
  readonly argv: readonly string[];
  readonly env: Readonly<Record<string, string>>;
  readonly model?: string;
}

export interface RunDeps {
  readonly launch: (cell: Cell, repo: string) => CellLaunch | Promise<CellLaunch>;
  readonly prices: PriceTable;
  readonly timeoutMs: number;
  readonly now?: () => number;
}

export async function runCell(cell: Cell, deps: RunDeps): Promise<RunRecord> {
  const now = deps.now ?? Date.now;
  const repo = await createThrowawayRepo();
  const started = now();
  try {
    const launch = await deps.launch(cell, repo);
    const run = await runPrompt({
      argv: launch.argv,
      cwd: repo,
      env: launch.env,
      prompt: TASK_PROMPT,
      timeoutMs: deps.timeoutMs,
    });
    const verdict = await judge(repo, Object.values(launch.env));
    return {
      id: cellId(cell),
      agent: 'ferretry',
      mode: cell.mode,
      kind: cell.kind,
      ...(launch.model === undefined ? {} : { model: launch.model }),
      pass: verdict.pass && run.stopReason === 'end_turn',
      usage: run.usage,
      costUsd: costOf(run.usage, deps.prices[cell.kind]),
      wallMs: now() - started,
      toolCalls: run.toolCalls,
      compactions: run.compactions,
      ...(verdict.pass ? {} : { note: verdict.detail.replace(/\s+/g, ' ').slice(-300) }),
    };
  } catch (error) {
    return {
      id: cellId(cell),
      agent: 'ferretry',
      mode: cell.mode,
      kind: cell.kind,
      pass: false,
      usage: null,
      costUsd: null,
      wallMs: now() - started,
      toolCalls: 0,
      compactions: 0,
      note: error instanceof Error ? error.message.slice(0, 300) : 'failed',
    };
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
}
