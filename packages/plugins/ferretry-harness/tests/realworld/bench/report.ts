// The run record and its two renderings: a Markdown table for the PR and a JSON file for machines.
import type { Usage } from './metrics.ts';

export interface RunRecord {
  readonly id: string; // `free/anthropic-api` or `baseline:claude-code/anthropic-api`
  readonly agent: 'ferretry' | 'claude-code' | 'codex';
  readonly mode?: 'free' | 'strict';
  readonly kind: string;
  readonly model?: string;
  readonly pass: boolean;
  readonly usage: Usage | null; // null = not reported by that agent (a baseline whose CLI gives no usage)
  readonly costUsd: number | null;
  readonly wallMs: number;
  readonly toolCalls: number;
  readonly compactions: number;
  readonly note?: string;
}

export interface Report {
  readonly generatedAt: string;
  readonly fake: boolean;
  readonly runs: readonly RunRecord[];
  readonly skipped: readonly { readonly id: string; readonly reason: string }[];
}

const n = (value: number | null | undefined): string => (value === null || value === undefined ? 'n/a' : String(value));
const usd = (value: number | null): string => (value === null ? 'n/a' : `$${value.toFixed(4)}`);

export function toMarkdown(report: Report): string {
  const lines = [
    `# Ferretry harness benchmark${report.fake ? ' (fake provider — not a measurement)' : ''}`,
    '',
    `Generated ${report.generatedAt}. Task: add a \`--json\` flag to a 40-line CLI and a test; a hidden test decides pass/fail.`,
    '',
    '| Run | Agent | Model | Pass | Input | Output | Cached | Cost | Wall (s) | Tool calls | Compactions |',
    '| --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |',
    ...report.runs.map(run =>
      [
        run.id,
        run.agent,
        run.model ?? 'n/a',
        run.pass ? 'pass' : 'FAIL',
        n(run.usage?.input),
        n(run.usage?.output),
        n(run.usage?.cached),
        usd(run.costUsd),
        (run.wallMs / 1000).toFixed(1),
        run.toolCalls,
        run.compactions,
      ]
        .join(' | ')
        .replace(/^/, '| ')
        .replace(/$/, ' |'),
    ),
  ];
  if (report.skipped.length > 0)
    lines.push('', '## Skipped', '', ...report.skipped.map(item => `- \`${item.id}\` — ${item.reason}`));
  const notes = report.runs.filter(run => run.note !== undefined);
  if (notes.length > 0) lines.push('', '## Notes', '', ...notes.map(run => `- \`${run.id}\` — ${run.note}`));
  return `${lines.join('\n')}\n`;
}

export const toJson = (report: Report): string => `${JSON.stringify(report, null, 2)}\n`;
