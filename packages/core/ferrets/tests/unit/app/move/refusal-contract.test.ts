/**
 * The card reads what the daemon really sends. These rows build an in-flight report the way the daemon does, describe it with the
 * daemon's own `describeInflight`, and read the result with the page's `moveCardOf`: a change to either side's words or shape that
 * would leave the card empty, or call a plain command a job, fails here.
 */
import { describe, expect, it } from 'bun:test';
import { describeInflight } from '../../../../daemon/lib/moves/inflight-describe.ts';
import { assembleInflightReport, type ProcessInfo } from '../../../../daemon/lib/moves/inflight-report.ts';
import { moveCardOf } from '../../../../app/features/move/move-model.ts';

const refusalOf = (...processes: readonly ProcessInfo[]) => refusalWithFooter(0, processes);
const refusalWithFooter = (footer: number, processes: readonly ProcessInfo[]) =>
  describeInflight(
    assembleInflightReport({
      status: 'running',
      turnState: 'working',
      turn: 4,
      openTools: [],
      processes: { kind: 'observed', processes },
      codexBackgroundTerminals: footer,
    }),
  );

/**
 * A command as the process table really has it: Claude runs it as a TOOL SHELL with the program below it, and that program's
 * own children below that. Every one of them is a row, and every one carries the shell as `toolShell`.
 */
const wrapper = (command: string): string =>
  `/bin/zsh -c source /home/w/.claude/shell-snapshots/s.sh 2>/dev/null || true && eval '${command}' < /dev/null && pwd -P >| /tmp/claude-1a2b-cwd`;
const commandBelow = (shell: number, command: string, ...below: readonly string[]): readonly ProcessInfo[] => [
  {
    pid: shell,
    ppid: 100,
    argv: wrapper(command),
    startedSecondsAgo: 30,
    verdict: 'unknown',
    toolShell: shell,
    claudeTaskId: `t${shell}`,
    agentCommand: true,
  },
  {
    pid: shell + 1,
    ppid: shell,
    argv: command,
    startedSecondsAgo: 29,
    verdict: 'unknown',
    toolShell: shell,
  },
  ...below.map(
    (argv, index): ProcessInfo => ({
      pid: shell + 2 + index,
      ppid: shell + 1 + index,
      argv,
      startedSecondsAgo: 28 - index,
      verdict: 'safe_to_kill',
      toolShell: shell,
    }),
  ),
];
const clone = commandBelow(
  4100,
  'git clone https://example.test/repo.git',
  'git remote-https origin https://example.test/repo.git',
);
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
  it('reads ONE command as one line, though the shell, the program and its child are three rows of the table', () => {
    const card = moveCardOf(refusalOf(...clone));

    expect(clone).toHaveLength(3);
    expect(card.commands.map(command => [command.label, command.age, command.fate])).toEqual([
      ['git clone', '30 s', 'ends'],
    ]);
    expect(card.commands[0]?.whole).toBe('git clone https://example.test/repo.git');
    expect(card.ending).toBe(1);
    expect(card.unreadable).toBe(false);
  });

  it('reads two shells as two commands, the longest-running age and the worst verdict of each', () => {
    const second = commandBelow(4200, 'bun run dev', 'node server.js');
    const refusal = refusalOf(...clone, ...second);

    expect(refusal.items.filter(item => item.kind === 'process')).toHaveLength(2);
    expect(moveCardOf(refusal).commands.map(command => command.label)).toEqual(['git clone', 'bun run']);
    expect(moveCardOf(refusal).ending).toBe(2);
  });

  it('keeps a real fy job as one line that goes on, beside a command that ends, and leaves a helper out', () => {
    const card = moveCardOf(refusalOf(...clone, kept(), helper));

    expect(card.commands.map(command => [command.label, command.fate])).toEqual([
      ['git clone', 'ends'],
      ['job build', 'goes-on'],
    ]);
    expect(card.ending).toBe(1);
    expect(card.commands.some(command => command.whole.includes('mcp serve'))).toBe(false);
  });

  it('reads a Codex command and what it started as one line', () => {
    const codexCommand: ProcessInfo = {
      pid: 5100,
      ppid: 100,
      argv: 'bun run dev',
      startedSecondsAgo: 60,
      verdict: 'unknown',
      unkeptJob: true,
    };
    const below: ProcessInfo = {
      pid: 5101,
      ppid: 5100,
      argv: 'node server.js',
      startedSecondsAgo: 59,
      verdict: 'safe_to_kill',
    };
    expect(moveCardOf(refusalOf(codexCommand, below)).commands.map(command => command.label)).toEqual(['bun run']);
  });

  it('makes no line of Codex’s footer when every background terminal is listed already, and one of the ones nothing names', () => {
    const codexCommand: ProcessInfo = {
      pid: 5100,
      ppid: 100,
      argv: 'bun run dev',
      startedSecondsAgo: 60,
      verdict: 'unknown',
      unkeptJob: true,
    };
    const listed = moveCardOf(refusalWithFooter(1, [codexCommand]));
    expect(listed.commands.map(command => command.label)).toEqual(['bun run']);
    expect(listed.ending).toBe(1);

    const oneUnseen = moveCardOf(refusalWithFooter(2, [codexCommand]));
    expect(oneUnseen.commands.map(command => command.label)).toEqual(['bun run', 'a background terminal']);
    const threeUnseen = moveCardOf(refusalWithFooter(4, [codexCommand]));
    expect(threeUnseen.commands.map(command => command.label)).toEqual(['bun run', '3 background terminals']);
    expect(threeUnseen.ending).toBe(2);
  });

  it('leaves out a job that has already ended and a refusal of helpers alone', () => {
    expect(moveCardOf(refusalOf(kept(true), helper)).commands).toEqual([]);
  });
});
