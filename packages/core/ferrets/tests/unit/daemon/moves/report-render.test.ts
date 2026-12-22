import { describe, it } from 'bun:test';
import should from 'should';
import { assembleInflightReport, type InflightReport } from '../../../../daemon/lib/moves/inflight-report.ts';
import { renderInflightCli, renderInflightReport } from '../../../../daemon/lib/moves/report-render.ts';
import { age, truncate } from '../../../../daemon/lib/moves/render-text.ts';

const meta = {
  sessionId: 'session-1',
  targetAgent: 'claude-loge',
  forced: false,
  at: '2026-07-31T09:00:00.000Z',
};

const busy = (): InflightReport =>
  assembleInflightReport({
    status: 'tool_running',
    turn: 12,
    openTools: [
      {
        toolUseId: 'tool-1',
        name: 'Bash',
        summary: 'git push  origin\nmain',
        verdict: 'destructive_to_interrupt',
      },
    ],
    processes: {
      kind: 'observed',
      processes: [
        { pid: 900, argv: 'rg TODO | wc -l', startedSecondsAgo: 240, cwd: '/work/repo', verdict: 'safe_to_kill' },
        { pid: 901, argv: 'vitest run', verdict: 're_armable' },
      ],
    },
    codexBackgroundTerminals: 2,
  });

const idle = (): InflightReport =>
  assembleInflightReport({
    status: 'waiting',
    turn: 1,
    openTools: [],
    processes: { kind: 'observed', processes: [] },
    codexBackgroundTerminals: 0,
  });

const unreadable = (): InflightReport =>
  assembleInflightReport({
    status: 'waiting',
    turn: 2,
    openTools: [],
    processes: { kind: 'unobservable', reason: 'ps exited 1: cannot | allocate memory' },
    codexBackgroundTerminals: 0,
  });

describe('renderInflightCli', () => {
  it('should list every observed signal on its own line', () => {
    // Act
    const actual = renderInflightCli(busy());

    // Assert
    should(actual.split('\n')).deepEqual([
      'in-flight inventory — status tool_running, turn 12, worst: DESTRUCTIVE',
      '  tool  [DESTRUCTIVE] Bash: git push origin main',
      '  proc  [safe] pid 900 (4m): rg TODO | wc -l',
      '  proc  [re-armable] pid 901 (?): vitest run',
      '  codex 2 background terminals [UNKNOWN — no argv, unaccountable]',
    ]);
  });

  it('should say plainly when nothing was observed', () => {
    // Act
    const actual = renderInflightCli(idle());

    // Assert
    should(actual.split('\n')).deepEqual([
      'in-flight inventory — status waiting, turn 1, worst: safe',
      '  (no open tools or descendant processes observed)',
    ]);
  });

  it('should show a blind spot instead of claiming nothing was observed', () => {
    // Act
    const actual = renderInflightCli(unreadable());

    // Assert
    should(actual.split('\n')).deepEqual([
      'in-flight inventory — status waiting, turn 2, worst: UNKNOWN',
      '  blind [UNKNOWN] ps exited 1: cannot | allocate memory',
    ]);
  });
});

describe('renderInflightReport', () => {
  it('should record what was running without claiming the move happened', () => {
    // Act
    const actual = renderInflightReport(busy(), { ...meta, targetModel: 'opus' });

    // Assert
    should(actual).startWith('# Move in-flight report\n');
    should(actual).containEql('- Session: `session-1`');
    should(actual).containEql('onto: `claude-loge` (model `opus`) — **PENDING');
    should(actual).containEql('- Requested at: 2026-07-31T09:00:00.000Z');
    should(actual).containEql('- Status at move: tool_running (turn 12)');
    should(actual).containEql('- Worst verdict: **DESTRUCTIVE**');
    should(actual).not.containEql('FORCED past');
    should(actual).containEql('| DESTRUCTIVE | Bash | `git push origin main` |');
    should(actual).containEql('| safe | 900 | 4m | `/work/repo` | `rg TODO \\| wc -l` |');
    should(actual).containEql('| re-armable | 901 | ? | ? | `vitest run` |');
    should(actual).containEql('### Codex background terminals: 2');
    should(actual).endWith('before acting.\n\n');
  });

  it('should announce a forced move as the destruction it is', () => {
    // Act
    const actual = renderInflightReport(busy(), { ...meta, forced: true });

    // Assert
    should(actual).containEql('onto: `claude-loge` — **PENDING');
    should(actual).containEql('- **FORCED past a destructive/unknown refusal (`--force-inflight`).**');
  });

  it('should state that nothing was observed when nothing was', () => {
    // Act
    const actual = renderInflightReport(idle(), meta);

    // Assert
    should(actual).containEql('_No open tools or descendant processes were observed at move time._');
    should(actual).not.containEql('### Open harness tools');
    should(actual).not.containEql('### Descendant processes');
    should(actual).not.containEql('### Codex background terminals');
    should(actual).not.containEql('### Blind spots');
  });

  it('should name every blind spot so a refusal can be acted on', () => {
    // Act
    const actual = renderInflightReport(unreadable(), meta);

    // Assert
    should(actual).containEql('### Blind spots');
    should(actual).containEql('- ps exited 1: cannot \\| allocate memory');
    should(actual).not.containEql('_No open tools or descendant processes were observed at move time._');
  });

  it('should record a mid-turn session as re-armable, in the table and in the report', () => {
    // Arrange
    const thinking = assembleInflightReport({
      status: 'thinking',
      turnState: 'working',
      turn: 2,
      openTools: [],
      processes: { kind: 'observed', processes: [] },
      codexBackgroundTerminals: 0,
    });

    // Act
    const table = renderInflightCli(thinking);
    const report = renderInflightReport(thinking, meta);

    // Assert
    should(table).containEql('turn  [RE-ARMABLE] the agent is mid-turn');
    should(table).not.containEql('(no open tools or descendant processes observed)');
    should(report).containEql('### Mid-turn');
    should(report).not.containEql('_No open tools or descendant processes were observed at move time._');
  });

  it('should keep the call that asked for the move in the record, apart from what was running', () => {
    // Arrange
    const own = { pid: 321, argv: 'fy migrate wren --agent claude-llm3', verdict: 'unknown' } as const;
    const actual = { ...idle(), requesterCall: [own] };

    // Act
    const report = renderInflightReport(actual, meta);

    // Assert
    should(report).containEql('### The call that asked for this move (not counted)');
    should(report).containEql('- pid 321: `fy migrate wren --agent claude-llm3`');
    should(report).not.containEql('### Mid-turn');
  });

  it('should scale an age to the unit a reader can act on, and show an unmeasurable one as ? rather than 0', () => {
    should([0, 89, 90, 5399, 5400].map(age)).deepEqual(['0s', '89s', '2m', '90m', '2h']);
    should([undefined, Number.NaN, Number.POSITIVE_INFINITY].map(age)).deepEqual(['?', '?', '?']);
  });

  it('should collapse a long multi-line command onto one bounded line', () => {
    should(truncate('  git   commit\n  -m work  ', 90)).equal('git commit -m work');
    should(truncate('abcdefghij', 5)).equal('abcd…');
    should(truncate('abcde', 5)).equal('abcde');
  });
});
