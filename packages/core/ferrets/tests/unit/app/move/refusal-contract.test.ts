/**
 * The card reads what the daemon really sends. These rows build an in-flight report the way the daemon does, describe it with the
 * daemon's own `describeInflight`, and read the result with the page's `moveCardOf`: a change to either side's words or shape that
 * would leave the card empty, or call a plain command a job, fails here.
 */
import { describe, expect, it } from 'bun:test';
import { describeInflight } from '../../../../daemon/lib/moves/inflight-describe.ts';
import { assembleInflightReport, type ProcessInfo } from '../../../../daemon/lib/moves/inflight-report.ts';
import { moveCardOf } from '../../../../app/features/move/move-model.ts';

const refusalOf = (...processes: readonly ProcessInfo[]) =>
  describeInflight(
    assembleInflightReport({
      status: 'running',
      turnState: 'working',
      turn: 4,
      openTools: [],
      processes: { kind: 'observed', processes },
      codexBackgroundTerminals: 0,
    }),
  );

const clone: ProcessInfo = {
  pid: 4101,
  argv: 'git clone https://example.test/repo.git',
  startedSecondsAgo: 30,
  verdict: 're_armable',
  toolShell: 4100,
  agentCommand: true,
};
const unkept: ProcessInfo = {
  pid: 4102,
  argv: 'bun run dev',
  startedSecondsAgo: 48,
  verdict: 'unknown',
  toolShell: 4100,
  unkeptJob: true,
};
const helper: ProcessInfo = {
  pid: 4103,
  argv: 'fy mcp serve',
  startedSecondsAgo: 9000,
  verdict: 'safe_to_kill',
  known: { kind: 'ferretry-tools', label: 'The Ferretry tools server' },
};
const kept = (jobEnded?: true): ProcessInfo => ({
  pid: 4104,
  argv: 'fy job attach abc123abc123',
  startedSecondsAgo: 180,
  verdict: 'safe_to_kill',
  known: {
    kind: 'job-attachment',
    label: `attachment to job build ${jobEnded === true ? '(the job has already ended; this attachment is just exiting)' : '(kept; re-attach after the move)'}`,
    attachment: { jobId: 'abc123abc123', jobName: 'build', ...(jobEnded === undefined ? {} : { jobEnded }) },
  },
});

describe('the card over the daemon’s real refusal', () => {
  it('reads a plain command and an unkept background command as commands that end, and the real fy job as going on', () => {
    const card = moveCardOf(refusalOf(clone, unkept, kept(), helper));

    expect(card.commands.map(command => [command.label, command.age, command.fate])).toEqual([
      // The daemon lists what blocks first (the unknown program), then what only ends.
      ['bun run', '48 s', 'ends'],
      ['git clone', '30 s', 'ends'],
      ['job build', '3 min', 'goes-on'],
    ]);
    expect(card.commands[1]?.whole).toBe('git clone https://example.test/repo.git');
    expect(card.ending).toBe(2);
    expect(card.unreadable).toBe(false);
    // The agent's own helper is counted for Details, never listed as a command.
    expect(card.commands.some(command => command.whole.includes('mcp serve'))).toBe(false);
  });

  it('leaves out a job that has already ended and a refusal of helpers alone', () => {
    expect(moveCardOf(refusalOf(kept(true), helper)).commands).toEqual([]);
  });
});
