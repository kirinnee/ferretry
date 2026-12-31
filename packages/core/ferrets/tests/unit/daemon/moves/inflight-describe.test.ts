import { describe, it } from 'bun:test';
import should from 'should';
import { describeInflight, refusalSentence } from '../../../../daemon/lib/moves/inflight-describe.ts';
import {
  assembleInflightReport,
  type AssembleInflightReportInput,
  type ProcessInfo,
} from '../../../../daemon/lib/moves/inflight-report.ts';

const report = (input: Partial<AssembleInflightReportInput>) =>
  assembleInflightReport({
    status: 'waiting',
    turnState: 'working',
    turn: 13,
    openTools: [],
    processes: { kind: 'observed', processes: [] },
    codexBackgroundTerminals: 0,
    ...input,
  });

const seen = (...processes: readonly ProcessInfo[]) => ({ kind: 'observed' as const, processes });

const ownTools: ProcessInfo = {
  pid: 26_965,
  argv: 'fy mcp serve',
  startedSecondsAgo: 86_400,
  verdict: 'safe_to_kill',
  known: { kind: 'ferretry-tools', label: 'The Ferretry tools server' },
};
const stranger: ProcessInfo = { pid: 7, argv: 'some-vendor-tool --watch', startedSecondsAgo: 120, verdict: 'unknown' };
const push: ProcessInfo = {
  pid: 8,
  argv: 'git push origin main',
  startedSecondsAgo: 5,
  verdict: 'destructive_to_interrupt',
};
const build: ProcessInfo = { pid: 9, argv: 'bun test', startedSecondsAgo: 30, verdict: 're_armable' };
const peek: ProcessInfo = { pid: 10, argv: 'sleep 1', startedSecondsAgo: 1, verdict: 'safe_to_kill' };

describe('the in-flight inventory, in plain words', () => {
  it('should list an unknown program as the blocker and count the agent’s own processes apart', () => {
    // Act
    const actual = describeInflight(report({ status: 'running', processes: seen(ownTools, stranger, build, peek) }));

    // Assert
    should(actual).deepEqual({
      status: 'running',
      turn: 13,
      blockedBy: 'unknown',
      restartsWithCli: 1,
      items: [
        {
          kind: 'process',
          verdict: 'unknown',
          title: 'A program Ferretry doesn’t recognise is running',
          detail: 'some-vendor-tool --watch',
          age: '2m',
          blocks: true,
        },
        {
          kind: 'process',
          verdict: 're_armable',
          title: 'A build, test or check is running — it can simply be run again',
          detail: 'bun test',
          age: '30s',
          blocks: false,
        },
        {
          kind: 'process',
          verdict: 'safe_to_kill',
          title: 'A short read-only command is running',
          detail: 'sleep 1',
          age: '1s',
          blocks: false,
        },
      ],
    });
  });

  it('should call destructive work destructive, ahead of anything merely unknown', () => {
    // Act
    const actual = describeInflight(report({ processes: seen(stranger, push) }));

    // Assert
    should(actual.blockedBy).equal('destructive');
    should(actual.items.map(item => item.title)).deepEqual([
      'A command that changes things is running — stopping it could leave work half-done',
      'A program Ferretry doesn’t recognise is running',
    ]);
  });

  it('should explain a blind spot without ps jargon, and keep the daemon’s reason as detail', () => {
    // Act
    const ps = describeInflight(
      report({ processes: { kind: 'unobservable', reason: 'the process table could not be read: ps exited 1' } }),
    );
    // A harness-reported subprocess the walk cannot find (a busy status alone is now a re-armable turn).
    const quiet = describeInflight(report({ status: 'running', subprocessSince: '2026-07-31T00:00:00.000Z' }));
    const other = describeInflight(report({ processes: { kind: 'unobservable', reason: 'tmux would not answer' } }));

    // Assert
    should(ps.blockedBy).equal('unreadable');
    should(ps.items[0]).match({
      kind: 'unreadable',
      title: 'Ferretry couldn’t list the agent’s processes on this machine (ps failed)',
      detail: 'the process table could not be read: ps exited 1',
    });
    should(quiet.items[0]?.title).equal('The agent says it is working, but Ferretry can’t see what it is running');
    should(other.items[0]?.title).equal('Ferretry couldn’t check what the agent is running');
  });

  it('should describe open tools and background terminals', () => {
    // Act
    const actual = describeInflight(
      report({
        openTools: [
          { toolUseId: 't1', name: 'Bash', summary: 'deploy.sh', verdict: 'unknown' },
          { toolUseId: 't2', name: 'Bash', summary: 'git commit -m x', verdict: 'destructive_to_interrupt' },
          { toolUseId: 't3', name: 'Read', summary: '/etc/hosts', verdict: 'safe_to_kill' },
        ],
        codexBackgroundTerminals: 1,
      }),
    );
    const plural = describeInflight(report({ codexBackgroundTerminals: 3 }));

    // Assert
    should(actual.items.map(item => item.title)).deepEqual([
      'The agent is in the middle of a Bash call that changes things',
      'The agent is in the middle of a Bash call Ferretry can’t classify',
      'Codex has 1 background terminal Ferretry can’t see into — a background job Ferretry is not keeping; it stops when the ferret moves. Start long jobs with `fy job run` so they survive.',
      'The agent is in the middle of a Read call',
    ]);
    should(plural.items[0]?.title).equal(
      'Codex has 3 background terminals Ferretry can’t see into — background jobs Ferretry is not keeping; they stop when the ferret moves. Start long jobs with `fy job run` so they survive.',
    );
  });

  it('should say the blocker and how many more there are in one sentence', () => {
    // Act
    const one = refusalSentence(report({ processes: seen(stranger) }));
    const several = refusalSentence(report({ processes: seen(stranger, push, { ...push, pid: 18 }) }));
    const none = refusalSentence(report({ processes: seen(peek) }));

    // Assert
    should(one).equal('A program Ferretry doesn’t recognise is running — some-vendor-tool --watch');
    should(several).equal(
      'A command that changes things is running — stopping it could leave work half-done — git push origin main (and 2 more)',
    );
    should(none).equal('something the agent is running could not be ruled out');
  });

  it('should let the agent’s own tools server through the gate on a busy session', () => {
    // Arrange — the owner's refusal: status running, turn 13, only `fy mcp serve` below the pane.
    const actual = report({ status: 'running', turn: 13, processes: seen(ownTools) });

    // Assert — the helper is not counted as something the turn was doing, so the session is mid-turn (re-armable) and
    // the helper is only the CLI relaunch it always is.
    should(actual.midTurn).be.true();
    should(actual.worstVerdict).equal('re_armable');
    should(describeInflight(actual).items.map(item => [item.kind, item.blocks])).deepEqual([['turn', false]]);
    should(describeInflight(actual).restartsWithCli).equal(1);
  });

  it('should list a busy session with nothing open as a re-armable turn that does not block', () => {
    // Arrange
    const actual = report({ status: 'thinking', processes: seen() });

    // Assert
    should(describeInflight(actual).items).deepEqual([
      {
        kind: 'turn',
        verdict: 're_armable',
        title: 'The agent is mid-turn, thinking — moving interrupts this turn; the new session is told to pick it up',
        blocks: false,
      },
    ]);
  });
});

describe('one command is one item', () => {
  const shell: ProcessInfo = {
    pid: 100,
    ppid: 1,
    argv: "/bin/zsh -c source /home/w/.claude/shell-snapshots/s.sh 2>/dev/null || true && eval 'git clone https://example.test/r.git' < /dev/null && pwd -P >| /tmp/claude-1a2b-cwd",
    startedSecondsAgo: 40,
    verdict: 'unknown',
    toolShell: 100,
    claudeTaskId: 't1',
    agentCommand: true,
  };
  const program: ProcessInfo = {
    pid: 101,
    ppid: 100,
    argv: 'git clone https://example.test/r.git',
    startedSecondsAgo: 39,
    verdict: 're_armable',
    toolShell: 100,
  };
  const helperOfProgram: ProcessInfo = {
    pid: 102,
    ppid: 101,
    argv: 'git remote-https origin https://example.test/r.git',
    startedSecondsAgo: 38,
    verdict: 'destructive_to_interrupt',
    toolShell: 100,
  };

  it('should give a tool shell, the program below it and that program’s child ONE item: the shell’s words, the oldest age, the worst verdict', () => {
    const actual = describeInflight(report({ status: 'running', processes: seen(shell, program, helperOfProgram) }));

    should(actual.items).have.length(1);
    should(actual.items[0]).containEql({
      kind: 'process',
      verdict: 'destructive_to_interrupt',
      title: 'git clone https://example.test/r.git — a command the agent is running; it stops when the ferret moves.',
      age: '40s',
      blocks: true,
      pid: 100,
    });
    // The report itself still holds every process.
    should(actual.restartsWithCli).equal(0);
  });

  it('should keep two tool shells as two items', () => {
    const other: ProcessInfo = { ...shell, pid: 200, claudeTaskId: 't2', verdict: 'unknown' };
    const below: ProcessInfo = { ...program, pid: 201, ppid: 200, toolShell: 200 };

    should(describeInflight(report({ processes: seen(shell, program, other, below) })).items).have.length(2);
  });

  it('should name a group by its topmost row when the tool shell itself is a known process', () => {
    const known: ProcessInfo = { ...shell, known: { kind: 'ferretry-tools', label: 'The Ferretry tools server' } };
    const items = describeInflight(report({ processes: seen(known, program, helperOfProgram) })).items;

    should(items).have.length(1);
    should(items[0]?.detail).startWith('git clone https://example.test/r.git');
    should(items[0]?.verdict).equal('destructive_to_interrupt');
  });

  it('should join a Codex command with what it started by the parent chain', () => {
    const top: ProcessInfo = {
      pid: 300,
      ppid: 1,
      argv: 'bun run dev',
      startedSecondsAgo: 70,
      verdict: 'unknown',
      unkeptJob: true,
    };
    const child: ProcessInfo = {
      pid: 301,
      ppid: 300,
      argv: 'node server.js',
      startedSecondsAgo: 69,
      verdict: 'unknown',
    };
    const items = describeInflight(report({ processes: seen(top, child) })).items;

    should(items).have.length(1);
    should(items[0]?.title).startWith('bun run dev — ');
  });
});
