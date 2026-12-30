import { commandLabel } from '@ferretry/std';
import { AGENT_COMMAND_SENTENCE, terminalsOf, UNKEPT_JOB_SENTENCE, unseenCodexTerminals } from './unkept-jobs.ts';
import type { InflightReport } from './inflight-report.ts';
import { age, escapeCell, truncate, verdictLabels } from './render-text.ts';

/** Compact terminal table, printed on a refusal and on a report-writing proceed. */
export function renderInflightCli(report: InflightReport): string {
  const lines: string[] = [
    `in-flight inventory — status ${report.status}, turn ${report.turn}, worst: ${verdictLabels[report.worstVerdict]}`,
  ];
  for (const tool of report.openTools)
    lines.push(`  tool  [${verdictLabels[tool.verdict]}] ${tool.name}: ${truncate(tool.summary, 90)}`);
  for (const entry of report.processes) {
    const attachment = entry.known?.attachment;
    if (attachment !== undefined)
      lines.push(
        `  kept  [${verdictLabels[entry.verdict]}] pid ${entry.pid}: ${entry.known?.label ?? `attachment to job ${attachment.jobName}`}`,
      );
    // The harness's own helpers (its tools server above all) are no reason for anything, so they stand in no list of reasons.
    else if (entry.known !== undefined) continue;
    else if (entry.unkeptJob === true || entry.agentCommand === true)
      lines.push(
        `  proc  [${verdictLabels[entry.verdict]}] pid ${entry.pid} (${age(entry.startedSecondsAgo)}): ${truncate(commandLabel(entry.argv) ?? entry.argv, 90)} — ${entry.unkeptJob === true ? UNKEPT_JOB_SENTENCE : AGENT_COMMAND_SENTENCE}`,
      );
    else
      lines.push(
        `  proc  [${verdictLabels[entry.verdict]}] pid ${entry.pid} (${age(entry.startedSecondsAgo)}): ${truncate(entry.argv, 90)}`,
      );
  }
  if (report.codexBackgroundTerminals > 0)
    lines.push(
      unseenCodexTerminals(report) === 0
        ? `  codex ${terminalsOf(report.codexBackgroundTerminals)}, all listed above`
        : `  codex ${terminalsOf(unseenCodexTerminals(report))} [UNKNOWN — no argv, unaccountable]`,
    );
  for (const blindSpot of report.blindSpots) lines.push(`  blind [UNKNOWN] ${blindSpot}`);
  if (report.midTurn)
    lines.push('  turn  [RE-ARMABLE] the agent is mid-turn; nothing open — the new session is told to pick it up');
  if (nothingObserved(report)) lines.push('  (no open tools or descendant processes observed)');
  return lines.join('\n');
}

function nothingObserved(report: InflightReport): boolean {
  return (
    report.openTools.length === 0 &&
    report.processes.every(entry => entry.known !== undefined && entry.known.attachment === undefined) &&
    report.codexBackgroundTerminals === 0 &&
    !report.midTurn &&
    report.blindSpots.length === 0
  );
}

export interface ReportMeta {
  readonly sessionId: string;
  readonly targetAgent: string;
  readonly targetModel?: string;
  readonly forced: boolean;
  /** ISO timestamp; the caller passes the clock reading so this module stays deterministic. */
  readonly at: string;
}

/**
 * The markdown written to the session's `move-inflight.md` — the handoff note AND the forensic
 * record of what a forced move destroyed.
 *
 * This half is written BEFORE the move is attempted, so it must never claim the move happened:
 * at this point the target is REQUESTED, not reached. The settled truth is appended afterwards by
 * `renderMoveOutcome`.
 */
export function renderInflightReport(report: InflightReport, meta: ReportMeta): string {
  const model = meta.targetModel ? ` (model \`${meta.targetModel}\`)` : '';
  const lines: string[] = [
    '# Move in-flight report',
    '',
    `- Session: \`${meta.sessionId}\``,
    `- Move requested onto: \`${meta.targetAgent}\`${model} — **PENDING at the time this section was ` +
      'written; see the Outcome section below for what actually happened.**',
    `- Requested at: ${meta.at}`,
    `- Status at move: ${report.status} (turn ${report.turn})`,
    `- Worst verdict: **${verdictLabels[report.worstVerdict]}**`,
  ];
  if (meta.forced)
    lines.push(
      '- **FORCED past a destructive/unknown refusal (`--force-inflight`).** The items below are killed by the ' +
        'relaunch if it proceeds.',
    );
  lines.push('', '## What was running', '');
  lines.push(
    ...openToolSection(report),
    ...processSection(report),
    ...keptJobsSection(report),
    ...unkeptJobsSection(report),
    ...codexSection(report),
    ...blindSpotSection(report),
    ...requesterSection(report),
  );
  if (nothingObserved(report)) lines.push('_No open tools or descendant processes were observed at move time._', '');
  lines.push(...guidance());
  return `${lines.join('\n')}\n`;
}

function openToolSection(report: InflightReport): readonly string[] {
  if (report.openTools.length === 0) return [];
  return [
    '### Open harness tools',
    '',
    '| verdict | tool | command / input |',
    '|---|---|---|',
    ...report.openTools.map(
      tool => `| ${verdictLabels[tool.verdict]} | ${escapeCell(tool.name)} | \`${escapeCell(tool.summary)}\` |`,
    ),
    '',
  ];
}

/** What the agent runs. Its harness and the helpers that belong to it start again with it: they are counted, never listed as work. */
function processSection(report: InflightReport): readonly string[] {
  const own = report.processes.filter(
    entry => entry.known !== undefined && entry.known.kind !== 'job-attachment',
  ).length;
  const helpers =
    own === 0 ? [] : [`_${own} of the agent's own helper processes started again with it and are not listed._`, ''];
  const listed = report.processes.filter(entry => entry.known === undefined || entry.known.kind === 'job-attachment');
  if (listed.length === 0) return helpers;
  return [
    '### Descendant processes (pane-pid tree)',
    '',
    '| verdict | pid | age | cwd | argv |',
    '|---|---|---|---|---|',
    ...listed.map(
      entry =>
        `| ${verdictLabels[entry.verdict]} | ${entry.pid} | ${age(entry.startedSecondsAgo)} | ` +
        `${entry.cwd ? `\`${escapeCell(entry.cwd)}\`` : '?'} | \`${escapeCell(entry.argv)}\` |`,
    ),
    '',
  ];
}

/** The kept jobs this ferret's attachments hold: they survive the move and are re-attached afterwards. */
function keptJobsSection(report: InflightReport): readonly string[] {
  const held = report.processes.flatMap(entry =>
    entry.known?.attachment === undefined || entry.known.attachment.jobEnded === true
      ? []
      : [{ pid: entry.pid, ...entry.known.attachment }],
  );
  if (held.length === 0) return [];
  return [
    '### Kept jobs (attachments)',
    '',
    "Ferretry keeps these jobs; only the agent's attachment to each is ended by the move. **Nothing was lost** — re-attach with the command shown.",
    '',
    ...held.map(
      job => `- job \`${escapeCell(job.jobName)}\` (attachment pid ${job.pid}): \`fy job attach ${job.jobId}\``,
    ),
    '',
  ];
}

/** Background jobs the agent started that Ferretry does not keep: they stop with the move. */
function unkeptJobsSection(report: InflightReport): readonly string[] {
  const jobs = report.processes.filter(entry => entry.unkeptJob === true);
  if (jobs.length === 0) return [];
  return [
    '### Background jobs Ferretry is not keeping',
    '',
    'These stop when the ferret moves. Re-run one only if still needed — with `fy job run` so it survives next time.',
    '',
    ...jobs.map(
      entry =>
        `- pid ${entry.pid} (${age(entry.startedSecondsAgo)}): \`${escapeCell(commandLabel(entry.argv) ?? entry.argv)}\``,
    ),
    '',
  ];
}

function codexSection(report: InflightReport): readonly string[] {
  const unseen = unseenCodexTerminals(report);
  if (unseen === 0) return [];
  return [
    `### Codex background terminals: ${unseen}`,
    '',
    'Their children are NOT under the pane pid and carry no argv — they are **unaccountable**. Treat as unknown: ' +
      'check the pane for what they were doing before re-running anything.',
    '',
  ];
}

/** What the inspection could not rule out. Absent from the source module; a refusal is unactionable
 *  without it, because "we could not look" needs different follow-up from "we looked and it is bad". */
function blindSpotSection(report: InflightReport): readonly string[] {
  if (report.blindSpots.length === 0) return [];
  return [
    '### Blind spots',
    '',
    'The inspection could not rule these out, so the work they might hide is **unaccounted for**:',
    '',
    ...report.blindSpots.map(blindSpot => `- ${escapeCell(blindSpot)}`),
    '',
  ];
}

/** The request's own call, which the gate left out: kept in the record so the exclusion is auditable. */
function requesterSection(report: InflightReport): readonly string[] {
  const call = report.requesterCall ?? [];
  const turn = report.midTurn
    ? [
        '### Mid-turn',
        '',
        'The session was mid-turn with no open tool, process or codex terminal: the turn is interrupted and the new session is told to re-read where it stopped and continue. **re-armable**.',
        '',
      ]
    : [];
  if (call.length === 0) return turn;
  return [
    ...turn,
    '### The call that asked for this move (not counted)',
    '',
    "The move was requested from this session's own tool call, proven from the process tree. The move ends that call, so it is not work the move interrupts:",
    '',
    ...call.map(entry => `- pid ${entry.pid}: \`${escapeCell(entry.argv)}\``),
    '',
  ];
}

function guidance(): readonly string[] {
  return [
    '## What to do now (per class)',
    '',
    '- **safe**: read-only/ephemeral (rg, ls, sleep …). Killed by the relaunch; ignore.',
    '- **re-armable**: idempotent (test suites, builds, linters …). Re-run only if still needed.',
    '- **DESTRUCTIVE**: state-mutating / non-idempotent (git commit/push/rebase, installs, nix/hms, tofu, kubectl, ' +
      'sops, rm/mv …). **Do NOT blindly re-run.** VERIFY state first — `git status`, half-applied changes, partial ' +
      'writes — then decide.',
    '- **UNKNOWN**: not recognized (incl. codex background terminals and blind spots). Inspect the pane/transcript ' +
      'before acting.',
    '',
  ];
}
