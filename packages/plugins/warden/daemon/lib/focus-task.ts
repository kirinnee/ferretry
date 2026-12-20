/**
 * THE TASK A RESUMED FERRET CONTINUES (`board-design.md` §3.4): when the Warden starts a dead ferret again —
 * an auto-revive, or a verdict's resume or restart — the turn it hands over names the ferret's focus task,
 * so the successor carries on the same task rather than rediscovering what it was doing.
 *
 * The block says what the task is (id, title, lane), what the owner asked for in their own words (the ask
 * and every clarification, verbatim), where the work is (its links) and what happened to it last (the
 * newest history lines, in the words `fy task show` uses).
 *
 * Pure: the task arrives already read (`WardenBoardPort.focusCard`).
 */
import type { KeptJob } from '@ferretry/core-ferrets/contract';
import {
  type TaskView,
  describeTaskEvent,
  formatTaskRef,
  type LaneSet,
  type PrLink,
  prHistory,
} from '@ferretry/plugin-board/contract';

/** A ferret's focus task, with the lanes of its board so the lane reads by name. */
export interface WardenFocusTask {
  readonly task: TaskView;
  readonly laneSet: LaneSet | null;
  /** The ferret was started by another ferret: it may not move tasks, so the brief does not tell it to. */
  readonly subFerret?: boolean;
  /** The "Your jobs" section (`keptJobsSection`): the background jobs Ferretry kept running for it. Absent when it has none. */
  readonly jobs?: string;
}

/** How many of the newest history lines a resumed ferret is shown. */
export const FOCUS_HISTORY_LINES = 5;

const laneName = (laneSet: LaneSet | null, id: string): string =>
  laneSet?.lanes.find(lane => lane.id === id)?.name ?? id;

const prLine = (pr: PrLink): string => `PR #${String(pr.number)} ${pr.url} (${pr.draft ? 'draft' : pr.state})`;

const secondsSince = (start: string, nowMs: number): number | undefined => {
  const at = Date.parse(start);
  return Number.isFinite(at) ? Math.max(0, Math.floor((nowMs - at) / 1000)) : undefined;
};

/** `3 min`, `2 h`: how long a job has run, in the words Ferrets' own hand-over uses. */
const ageOf = (seconds: number | undefined): string => {
  if (seconds === undefined) return 'for some time';
  if (seconds < 90) return `${String(seconds)} s`;
  if (seconds < 5400) return `${String(Math.round(seconds / 60))} min`;
  return `${String(Math.round(seconds / 3600))} h`;
};

/**
 * THE JOBS A RESUMED FERRET MUST RE-ATTACH TO (docs/jobs.md, Warden › Jobs case 1: "handed over"). Ferrets hands a move's kept jobs
 * over in the turn it writes itself (`jobsHandover`), but a resume or restart the Warden asks for is a different turn that says
 * nothing of them, so a ferret revived with a dev server still running would not know it is there. The section names each RUNNING job
 * with the exact line to re-attach it. A job that has ended is not listed: the keeper's own completion backstop tells the ferret of
 * its end, once, and listing it here without marking it told would have it said twice. `undefined` when nothing runs.
 */
export function keptJobsSection(jobs: readonly KeptJob[], nowMs: number): string | undefined {
  const running = jobs.filter(job => job.state === 'running');
  if (running.length === 0) return undefined;
  return [
    'Your jobs',
    '',
    'Ferretry kept these background jobs running through the restart:',
    ...running.map(
      job =>
        `- \`${job.name}\` (id ${job.id}, running ${ageOf(secondsSince(job.startedAt, nowMs))}): ` +
        `re-attach: run \`fy job attach ${job.id}\` as a background Bash`,
    ),
  ].join('\n');
}

/** The task, as the block a resumed ferret reads. Session ids stay ids: the Warden holds no directory. */
export function focusTaskBrief(boardTask: WardenFocusTask): string {
  const { task, laneSet } = boardTask;
  const ref = formatTaskRef(task);
  const lines = [
    `Your task: ${ref} — ${task.title}`,
    `Lane: ${laneName(laneSet, task.laneId)}`,
    '',
    `The ask, verbatim (${task.ask.source}):`,
    task.ask.text,
  ];
  for (const clarification of task.clarifications)
    lines.push('', `Clarified, verbatim (${clarification.source}):`, clarification.text);
  const links = [
    ...prHistory(task).map(prLine),
    ...(task.links.branch === null ? [] : [`branch ${task.links.branch}`]),
    ...task.links.commits.map(commit => `commit ${commit}`),
    ...task.links.docs.map(doc => `doc ${doc}`),
  ];
  if (links.length > 0) lines.push('', 'Links:', ...links.map(link => `- ${link}`));
  const recent = task.history.slice(-FOCUS_HISTORY_LINES);
  lines.push(
    '',
    'Last on the task:',
    ...recent.map(
      event =>
        `- ${event.at}  ${describeTaskEvent(
          event,
          id => laneName(laneSet, id),
          id => id,
        )}`,
    ),
    '',
    ...(boardTask.jobs === undefined ? [] : [boardTask.jobs, '']),
    boardTask.subFerret === true
      ? `Carry on with ${ref}: your task moves itself (start, PR, merge, \`fy signal done\`); note why if you stop.`
      : `Carry on with ${ref}: move it as you work (\`fy task move ${task.id} <lane>\`), and note why if you stop.`,
  );
  return lines.join('\n');
}

/** Why the Warden started the ferret again, as the first line of its turn. */
export type WardenResumeAct = 'resume' | 'restart';

/**
 * The turn a verdict's resume or restart hands a ferret that has a focus task. A ferret with none is
 * resumed with the resume domain's own default turn, as before.
 */
export function wardenResumeMessage(act: WardenResumeAct, reason: string, task: WardenFocusTask): string {
  const did = act === 'restart' ? 'restarted you with your conversation intact' : 'resumed you';
  const why = reason.trim().replace(/\.$/u, '');
  return (
    `Ferretry's Warden ${did}: ${why}. Re-read your last turn, then continue from where you stopped, on the task below.\n\n` +
    focusTaskBrief(task)
  );
}
