import type { WardenAutoMoveTrigger, WardenConfig } from './protocol.ts';
import type { AgentJob } from './foreign.ts';
import type { AutoMoveSubject } from './auto-move.ts';
import { dayTimeOf } from './time.ts';
import { drivenMayRun } from './interactive-gate.ts';

/** Reasons that end an episode: nothing is tried again until the ferret is on another login or off its limit. */
export const STICKY_REASONS = ['failed', 'survivors', 'error'] as const;

export const TRIGGER_WORDS: Readonly<Record<WardenAutoMoveTrigger, (agent: string) => string>> = {
  rate_limited: agent => `${agent} hit its usage limit`,
  budget_exceeded: agent => `${agent} passed its hard spend budget on this machine`,
  login_ended: agent => `${agent} ended and needs signing in again`,
};

/**
 * A job as the OWNER's words name it — a notice that pings their phone, Recent actions a paired device reads, the
 * journal: its pid and its program, never its command line, which can carry a credential the vault does not know.
 * The ferret that started it is told the whole (redacted) command in its own turn ({@link moveNote}).
 */
const program = (job: AgentJob): string => job.command.trim().split(/\s+/u)[0]?.split('/').at(-1) || '?';

export const jobList = (jobs: readonly AgentJob[]): string =>
  jobs.map(job => `pid ${job.pid} (${program(job)})`).join(', ');

export const jobFacts = (jobs: readonly AgentJob[]) => jobs.map(job => ({ pid: job.pid, program: program(job) }));

const commandList = (jobs: readonly AgentJob[]): string =>
  jobs.map(job => `pid ${job.pid} (${job.command})`).join(', ');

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
export function moveNote(from: string, to: string, because: string, stopped: readonly AgentJob[]): string {
  const jobs =
    stopped.length === 0
      ? ''
      : ` To move you, it stopped these background jobs you had started: ${commandList(stopped)}. Start again any you still need.`;
  return `Ferretry's Warden moved you from ${from} to ${to} because ${because}.${jobs}`;
}
