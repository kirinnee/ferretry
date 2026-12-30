import { commandLabel } from '@ferretry/std';
import type { WardenAutoMoveTrigger, WardenConfig } from './protocol.ts';
import type { AgentJob } from './foreign.ts';
import type { AutoMoveSubject, StoppedJob } from './auto-move.ts';
import { dayTimeOf } from './time.ts';
import { drivenMayRun } from './interactive-gate.ts';

/** Reasons that end an episode: nothing is tried again until the ferret is on another login or off its limit. */
export const STICKY_REASONS = ['failed', 'survivors', 'error'] as const;

export const TRIGGER_WORDS: Readonly<Record<WardenAutoMoveTrigger, (agent: string) => string>> = {
  rate_limited: agent => `${agent} hit its usage limit`,
  budget_exceeded: agent => `${agent} passed its hard spend budget on this machine`,
  login_ended: agent => `${agent} ended and needs signing in again`,
};

const WORD = String.raw`(?:'[^']*'|"(?:\\.|[^"\\])*"|\\.|[^\s'"\\;&|(\x60])`;
/** What stands before the program of a command: the folder it goes to first, and variables, whose values are nobody's to read. */
const BEFORE_THE_PROGRAM = new RegExp(`^(?:cd ${WORD}+\\s*(?:&&|;|\\n)\\s*|[A-Za-z_]\\w*=${WORD}*\\s+|env\\s+)+`, 'u');

/**
 * A job as the OWNER's words name it — a notice that pings their phone, Recent actions a paired device reads, the
 * journal: its pid and its program, never its command line, which can carry a credential the vault does not know.
 * The ferret that started it is told the whole (redacted) command in its own turn ({@link moveNote}).
 */
export const programOf = (job: AgentJob): string => {
  const command = (commandLabel(job.command) ?? job.command).trim().replace(BEFORE_THE_PROGRAM, '');
  const word = command.split(/\s/u)[0] ?? '';
  // The WHOLE word is a plain name or path, or nothing of it is shown: the piece behind a slash can be the end of a value.
  return /^[\w.+@~/-]+$/u.test(word) ? (word.split('/').at(-1) ?? '') || '?' : '?';
};

export const jobList = (jobs: readonly AgentJob[]): string =>
  jobs.map(job => `pid ${job.pid} (${programOf(job)})`).join(', ');

export const jobFacts = (jobs: readonly AgentJob[]) => jobs.map(job => ({ pid: job.pid, program: programOf(job) }));

/** A command longer than this is not written out: the ferret knows what it started by its first words. */
const COMMAND_MAX = 600;
const quoted = (command: string): string => `'${command.replaceAll("'", `'\\''`)}'`;
/** A name `fy job run` takes, from the program: letters, digits and dashes, a letter first. */
const jobName = (job: AgentJob): string => {
  const stem = programOf(job)
    .replace(/\.[A-Za-z0-9]{1,4}$/u, '')
    .toLowerCase()
    .replaceAll(/[^a-z0-9-]+/gu, '-')
    .replaceAll(/^[^a-z]+|-+$/gu, '')
    .slice(0, 24);
  return stem === '' ? 'job' : stem;
};
/** A command that keeps jobs by itself, one after the other: the first lives on, so the whole line is not the one to give back. */
const KEEPS_ITS_OWN = /\bjob run\b/u;
/** The line that starts a stopped job again, where it outlives the next move. Started with the mask in it, a command would run with the mask. */
const startAgain = (job: StoppedJob): string =>
  (job.command.length > COMMAND_MAX
    ? `fy job run --name ${jobName(job)} -- '<its command>' (it began with ${quoted(job.command.slice(0, 120))})`
    : KEEPS_ITS_OWN.test(job.command)
      ? `what is left of ${quoted(job.command)} (a job it had kept may still run: \`fy job ls\` shows it, so do not start that one twice)`
      : `fy job run --name ${jobName(job)} -- ${quoted(job.command)}`) +
  (job.masked === true ? ' (a secret in it is not shown: write it as you did)' : '');

const list = (jobs: readonly StoppedJob[]): string => jobs.map(job => `- ${startAgain(job)}`).join('\n');
const count = (jobs: readonly AgentJob[]): string =>
  jobs.length === 1 ? 'a background job' : `${String(jobs.length)} background jobs`;

/** What a moved ferret is told of the jobs the Warden stopped for it: that they are over, and how to start each again. Empty for none. */
const stoppedJobsWords = (jobs: readonly StoppedJob[]): string =>
  jobs.length === 0
    ? ''
    : ` To move you, it stopped ${count(jobs)} you had started. Nothing started ${jobs.length === 1 ? 'it' : 'them'} again. What you still need, start this way, and it stays through a move:\n${list(jobs)}`;

/** The same for a ferret that is where it was, because the move was refused after its jobs were stopped. Empty for none. */
export const notMovedWords = (jobs: readonly StoppedJob[]): string =>
  jobs.length === 0
    ? ''
    : ` It had stopped ${count(jobs)} of yours to move you, and the move did not happen. What you still need, start this way, and it stays through a move:\n${list(jobs)}\n`;

/** What happens to a ferret that has nowhere to go: it waits, and when it carries on by itself. */
export function stayPutWords(subject: AutoMoveSubject, config: WardenConfig, nowMs: number): string {
  // An interactive ferret is a person's own terminal: the Warden never starts it. It sends ONE message a minute after the reset,
  // and only if the limit still stops it then (Claude usually goes on by itself first), so it says exactly that and promises no more.
  if (subject.mode === 'interactive' && subject.resetAt !== undefined)
    return config.mayActAlone.resume && drivenMayRun('go-on-at-reset', subject.mode)
      ? `It stays where it is; sent one message if still stopped a minute after ${dayTimeOf(subject.resetAt)}.`
      : `It stays where it is; you can resume it yourself after ${dayTimeOf(subject.resetAt)}.`;
  if (subject.resetAt === undefined || !config.mayActAlone.resume)
    return 'It stays where it is; resume it yourself when the limit is over.';
  return subject.resetAt > nowMs
    ? `It stays where it is and resumes on its own at ${dayTimeOf(subject.resetAt)}.`
    : 'It stays where it is and is being resumed now, its limit has reset.';
}

export const HOUR_MS = 60 * 60_000;

/** When its limit resets, and whether the Warden resumes it by itself then: only what a reading gave, and only still ahead. */
export function resetFacts(
  subject: AutoMoveSubject,
  config: WardenConfig,
  nowMs: number,
): { readonly resetAt?: number; readonly resumesItself?: boolean } {
  if (subject.resetAt === undefined || subject.resetAt <= nowMs) return {};
  return {
    resetAt: subject.resetAt,
    ...(config.mayActAlone.resume && (subject.mode === 'auto' || drivenMayRun('go-on-at-reset', subject.mode))
      ? { resumesItself: true }
      : {}),
  };
}

/** The sentence a verdict's move reads under: the investigation found it stuck. */
export const verdictWords = (agent: string): string => `the Warden's investigation found it stuck on ${agent}`;

/** What a refused `failoverTarget` says when no login could take the ferret, minus its first words. */
export const NO_LOGIN = /^no login could take it\. (.*)$/su;

export const failureMessage = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** The opening of the turn a moved ferret is handed: where it is now, why, and what was stopped. */
export function moveNote(from: string, to: string, because: string, stopped: readonly StoppedJob[]): string {
  return `Ferretry's Warden moved you from ${from} to ${to} because ${because}.${stoppedJobsWords(stopped)}`;
}
