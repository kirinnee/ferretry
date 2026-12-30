import { commandLabel } from '@ferretry/std';
import { isCommandShell, isHarnessCommand, type KnownProcess } from './harness-provenance.ts';
import type { InflightReport, ProcessInfo } from './inflight-report.ts';
import type { ProcRow } from './process-table.ts';
import { age, truncate } from './render-text.ts';
import { verdictBlocksMove } from './verdict.ts';

const COMMAND_WIDTH = 160;

/**
 * The processes the agent started itself, through its own tool shell: for each one, the pid of that
 * shell.
 *
 * A harness runs every shell command it is asked for — a Claude `Bash` call, a codex `exec` — as a
 * `<shell> -c …` child of the CLI, and a job left running in the background is that shell, or what it
 * started, outliving the call. That is all this recognises: a command shell whose parent is the pane's
 * own process (the CLI, where it was launched directly) or a process {@link identifyKnownProcesses}
 * named the harness, together with everything below it.
 *
 * A shell that leads to a harness CLI is not one of these: there it is the wrapper the pane launched
 * the agent THROUGH, and asking the agent to stop it would be asking it to stop itself.
 *
 * A shell often gives its place to the last command it runs, and then the call IS that command: `calls` are the harness's children that
 * are no shell and whose output is a call's own file, so they count as their own shell.
 *
 * `rows` must list parents before children, which {@link descendantsOf} guarantees.
 */
export function identifyAgentJobs(
  rows: readonly ProcRow[],
  rootPid: number,
  known: ReadonlyMap<number, KnownProcess>,
  calls: ReadonlySet<number> = new Set(),
): ReadonlyMap<number, number> {
  const shellOf = new Map<number, number>();
  const leadsToHarness = new Set<number>();
  for (const row of rows) {
    const inherited = shellOf.get(row.ppid);
    if (inherited !== undefined) {
      shellOf.set(row.pid, inherited);
      if (isHarnessCommand(row.argv)) leadsToHarness.add(inherited);
      continue;
    }
    const harnessChild = row.ppid === rootPid || known.get(row.ppid)?.kind === 'harness';
    if (harnessChild && !known.has(row.pid) && (isCommandShell(row.argv) || calls.has(row.pid)))
      shellOf.set(row.pid, row.pid);
  }
  for (const [pid, shell] of shellOf) if (leadsToHarness.has(shell)) shellOf.delete(pid);
  return shellOf;
}

/** One background job that keeps a move from going ahead, as the agent is told about it. */
export interface AgentJob {
  readonly pid: number;
  readonly command: string;
  readonly age?: string;
}

/**
 * The agent's own jobs that BLOCK this move — what it is asked to stop. Empty when nothing it
 * started is in the way, which is also the answer when something else blocks: the ask is only offered
 * where stopping these is the whole remedy.
 */
export function blockingAgentJobs(report: InflightReport): readonly AgentJob[] {
  return report.processes.filter(entry => entry.toolShell !== undefined && verdictBlocksMove(entry.verdict)).map(toJob);
}

/**
 * What the Warden's READ may NAME before it holds a move: ONLY jobs the preflight POSITIVELY marked as background work
 * Ferretry is not keeping (`unkeptJob`) — a Codex app-server's command, or a Claude tool shell that
 * `withUnkeptJobs` proved outlived its call (every open call identified and none its own, or no turn running).
 * `toolShell` alone is NOT evidence: it proves which tool launched a process, not that it outlived the call, so a
 * foreground or uncertain tool shell (`agentCommand`, or no mark) is left out and reaches the move's own unforced gate,
 * the final authority. A job blocks when it or anything it started does: `cd app && bun run dev` is a shell that keeps nothing with a
 * server below it that does.
 *
 * The SAME list is what the Warden may stop ({@link jobsToStop}), so it names nothing it is not sure of.
 */
export function visibleAgentJobs(report: InflightReport): readonly AgentJob[] {
  return blockingUnkeptJobs(report).map(toJob);
}

/** The jobs the Warden may stop: the ones {@link visibleAgentJobs} names, each with its start and its whole command. */
export function jobsToStop(
  report: InflightReport,
): readonly { readonly job: AgentJob; readonly start: string | undefined }[] {
  return blockingUnkeptJobs(report).map(entry => {
    const line = entry.command ?? entry.argv;
    return { job: { ...toJob(entry), command: commandLabel(line) ?? line }, start: entry.start };
  });
}

function blockingUnkeptJobs(report: InflightReport): readonly ProcessInfo[] {
  const rootOf = new Map<number, number>();
  const blocking = new Set<number>();
  // Parents stand before their children.
  for (const entry of report.processes) {
    const above = entry.ppid === undefined ? undefined : rootOf.get(entry.ppid);
    const root = above ?? (entry.unkeptJob === true && entry.known === undefined ? entry.pid : undefined);
    if (root === undefined) continue;
    rootOf.set(entry.pid, root);
    if (verdictBlocksMove(entry.verdict)) blocking.add(root);
  }
  return report.processes.filter(entry => blocking.has(entry.pid));
}

const toJob = (entry: ProcessInfo): AgentJob => ({
  pid: entry.pid,
  command: truncate(entry.argv, COMMAND_WIDTH),
  ...(entry.startedSecondsAgo === undefined ? {} : { age: age(entry.startedSecondsAgo) }),
});

/**
 * The words the agent gets. Who sent it is the queue entry's `by`, never text here; the pids are named
 * so the agent can find them whichever way it started them.
 */
export function agentJobsMessage(jobs: readonly AgentJob[]): string {
  const lines = jobs.map(
    job => `- pid ${job.pid}${job.age === undefined ? '' : ` (running ${job.age})`}: ${job.command}`,
  );
  const one = jobs.length === 1;
  return [
    'Ferretry could not move this session to another account or model: its safety check refused because ' +
      `${one ? 'this job you started is' : 'these jobs you started are'} still running in the background:`,
    '',
    ...lines,
    '',
    `The owner asked Ferretry to ask you to stop ${one ? 'it' : 'them'}. Stop each one that is safe to stop — ` +
      'with the tool you started it from, or by killing its pid. If one has to keep running, say why instead. ' +
      'One that has already finished needs nothing. The owner will run the safety check again after that.',
  ].join('\n');
}

/**
 * The queue id for asking about exactly these jobs, so pressing the button twice asks once while a
 * different set of jobs is a new question.
 */
export function agentJobsMessageId(jobs: readonly AgentJob[]): string {
  const pids = [...new Set(jobs.map(job => job.pid))].sort((left, right) => left - right).join('-');
  // A queue id is at most 128 characters; a long list is named by a digest of the same words instead.
  return pids.length <= MAX_LISTED_ID ? `move-jobs-${pids}` : `move-jobs-h${fnv1a(pids)}`;
}

const MAX_LISTED_ID = 100;

/** FNV-1a, 32-bit, as hex: a stable name for a list, not a secret. */
function fnv1a(text: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index++) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}
