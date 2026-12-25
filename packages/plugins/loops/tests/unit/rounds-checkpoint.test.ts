import { describe, expect, test } from 'bun:test';
import { err } from '@ferretry/std';
import { type Checkpoint, clipTail, fitCheckpoint, runCheckpoint } from '../../daemon/lib/rounds/checkpoint.ts';

const BUDGET = 128 * 1024;
const command = (at: number, tail: string, status: 'pass' | 'fail' = 'pass') => ({
  name: `local:check-${String(at)}`,
  sha: 'a'.repeat(40),
  exitCode: status === 'pass' ? 0 : 1,
  timedOut: false,
  status,
  tail,
});
const checkpoint = (commands: Checkpoint['commands'], openIssues: string[] = []): Checkpoint => ({
  head: 'a'.repeat(40),
  at: 1,
  visit: 1,
  commands,
  openIssues,
});
const size = (value: Checkpoint): number => Buffer.byteLength(JSON.stringify(value), 'utf8');

describe('clipping on code points', () => {
  test('a cut never lands inside a surrogate pair, and a short text is returned as it is', () => {
    const text = `${'\u{1F600}'}${'x'.repeat(2499)}`;
    const clipped = clipTail(text, 2500);
    expect(clipped).toBe(text);
    expect(clipTail(`a${'\u{1F600}'}b`, 2)).toBe(`${'\u{1F600}'}b`);
    expect(clipTail(`${'\u{1F600}'}${'\u{1F600}'}`, 1)).toBe('\u{1F600}');
    expect(clipTail(`${'\u{1F600}'}${'x'.repeat(2500)}`, 2500).isWellFormed()).toBe(true);
  });
});

describe('fitting the serialized checkpoint to the row', () => {
  test('a checkpoint that fits is left as it is', () => {
    const small = checkpoint([command(0, 'ok'), command(1, 'boom', 'fail')], ['iss-1']);
    expect(fitCheckpoint(small)).toEqual(small);
  });

  test('thirty results of 2,500 backslashes are trimmed evenly, and every result and its status stay', () => {
    const heavy = checkpoint(
      Array.from({ length: 30 }, (_, at) => command(at, '\\'.repeat(2500), at === 3 ? 'fail' : 'pass')),
    );
    expect(size(heavy)).toBeGreaterThan(BUDGET);
    const fitted = fitCheckpoint(heavy);
    expect(size(fitted)).toBeLessThanOrEqual(BUDGET);
    expect(fitted.commands.map(each => each.status)).toEqual(heavy.commands.map(each => each.status));
    expect(new Set(fitted.commands.map(each => each.tail.length)).size).toBe(1);
    expect(fitted.commands[0]?.tail.length).toBeGreaterThan(1000);
  });

  test('when even empty diagnostics do not fit, the oldest open issues are let go first', () => {
    const issues = Array.from({ length: 30_000 }, (_, at) => `iss-${String(at + 1)}`);
    const fitted = fitCheckpoint(checkpoint([command(0, 'x'.repeat(2500))], issues));
    expect(size(fitted)).toBeLessThanOrEqual(BUDGET);
    expect(fitted.openIssues.at(-1)).toBe('iss-30000');
    expect(fitted.openIssues.length).toBeLessThan(30_000);
    expect(fitted.commands).toHaveLength(1);
  });
});

describe('a commit that cannot be checked out', () => {
  test('fails each of its checks and says why, so a check that never ran is not taken for a green one', async () => {
    const made = await runCheckpoint({
      checks: [{ kind: 'run', command: 'bun test packages/x', proves: ['G1'] }],
      lead: 'fy-lead',
      folder: '/work/lead',
      head: 'a'.repeat(40),
      commands: { reaches: () => true, open: async () => err('the disk is full') },
      nowMs: () => 7,
      visit: 1,
      mayRun: async () => true,
      openIssues: [],
    });
    expect(made?.commands).toMatchObject([
      { status: 'fail', exitCode: null, tail: expect.stringContaining('the disk is full') },
    ]);
  });
});
