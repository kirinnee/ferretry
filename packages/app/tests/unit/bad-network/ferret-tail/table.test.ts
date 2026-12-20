/** THE FERRET-TAIL TABLE: every row, every profile, every cell is a number, a sentence or a reason, never blank. */
import { describe, expect, test } from 'bun:test';
import { emptyCell, type ProfileResults } from '../../../realworld/bad-network/results.ts';
import { ratioCell, rateCell, ROWS } from '../../../realworld/bad-network/ferret-tail/rows.ts';
import { renderReport } from '../../../realworld/bad-network/ferret-tail/table.ts';

const measured = (kind: 'ms' | 'bytes' | 'count' | 'text', values: (number | string)[], failures: string[] = []) => ({
  ...emptyCell(kind),
  values,
  failures,
});

describe('the rows', () => {
  test('are H1 to H20 once each, with a kind and a target', () => {
    expect(ROWS.map(row => row.id)).toEqual(Array.from({ length: 20 }, (_, index) => `H${index + 1}`));
    for (const row of ROWS) expect(row.target).not.toBe('');
  });

  test('every row reads a cell from an EMPTY profile without throwing, and says something', () => {
    for (const row of ROWS) expect(row.read({}).length).toBeGreaterThan(0);
  });

  test('a measured row reads its cells', () => {
    // Arrange
    const profile: ProfileResults = {
      sendShown: measured('ms', [60, 80]),
      resumeShown: measured('ms', [900]),
      resumeRatio: measured('text', ['1.9× the missed records']),
      ftStreamDown: measured('bytes', [20_000]),
      ftStreamText: measured('bytes', [9_600]),
      ftFreezeShown: measured('ms', [700]),
      ftFreezeDown: measured('bytes', [30_000]),
      ftFreezeMissed: measured('bytes', [20_000]),
      sessionsAtOpen: measured('count', [2]),
      ftReconnectSessions: measured('count', [3]),
      ftCpuMain: measured('count', [1.24, 2.1]),
      ftCpuPhone: measured('count', [], ['no run']),
      ftHeldIdle: measured('ms', [3]),
      ftHeldBusy: measured('ms', [2000]),
    };
    const read = (id: string): string => ROWS.find(row => row.id === id)?.read(profile) ?? '';
    // Act / Assert
    expect(read('H1')).toContain('70 ms median');
    expect(read('H6')).toBe('2.1× the text (median of 1 runs)');
    expect(read('H7')).toContain('resent ÷ missed: 1.9× the missed records');
    expect(read('H8')).toContain('1.5× the missed bytes');
    expect(read('H10')).toContain('per reconnect: 3 median');
    expect(read('H13')).toContain('main 1.7 ms/s median / 2.1 ms/s worst (2 runs)');
    expect(read('H13')).toContain('phone failed (no run)');
    expect(read('H19')).toContain('held 2,000 ms median');
  });
});

describe('ratioCell and rateCell', () => {
  test('a ratio needs both numbers and says why it cannot be made', () => {
    expect(ratioCell(undefined, undefined, 'x')).toBe('failed (no run produced both numbers)');
    expect(ratioCell(measured('bytes', [], ['link cut']), measured('bytes', [5]), 'x')).toBe('failed (link cut)');
    expect(ratioCell(measured('bytes', [10]), measured('bytes', [0]), 'x')).toBe('10.0× x (median of 1 runs)');
  });

  test('a rate is shown to one decimal, or the reason', () => {
    expect(rateCell(measured('count', [0.04]))).toBe('0.0 ms/s median / 0.0 ms/s worst (1 runs)');
    expect(rateCell(undefined)).toBe('failed (no run)');
  });
});

describe('renderReport', () => {
  test('writes every row for clean, A and B, marks a profile not run, and lists the fakes', () => {
    // Arrange
    const report = {
      baseSha: 'abc123',
      runs: 5,
      when: '12/17/2026, 3:45 AM PST',
      profiles: { clean: { sendShown: measured('ms', [60]) } as ProfileResults, A: 'not run (time)' },
      fakes: { 'Codex app-server (unix socket)': 'ok (M)' },
    };
    // Act
    const page = renderReport(report);
    // Assert
    expect(page).toContain('base `abc123`');
    expect(page.match(/^\| H\d+ /gm)).toHaveLength(20);
    expect(page).toContain(
      '| H1 | tap → bubble | < 50 ms everywhere | 60 ms median / 60 ms worst (1 runs) | not run (time) | not run (time) |',
    );
    expect(page).toContain('- **Codex app-server (unix socket):** ok (M)');
    expect(renderReport({ ...report, fakes: {} })).toContain('- not run');
  });

  test('escapes a pipe inside a cell so a row never grows a column', () => {
    // Arrange
    const profile: ProfileResults = { sendShown: measured('ms', [], ['a | b']) };
    // Act
    const page = renderReport({ baseSha: 's', runs: 1, when: 'now', profiles: { clean: profile }, fakes: {} });
    // Assert
    expect(page).toContain('failed (a \\| b)');
  });
});
