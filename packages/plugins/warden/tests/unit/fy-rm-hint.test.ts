import { expect, test } from 'bun:test';
import { fyRmPaths, deletionPaths } from '../../daemon/lib/fy-rm-command.ts';
import { FyRmHints, FY_RM_HINT_KEEP, FY_RM_NUDGE, type FyRmHintPorts } from '../../daemon/lib/fy-rm-hint.ts';
import { isAllowedRun } from '../../daemon/lib/run-allowlist.ts';
import { judgeCommand, refusalNudge } from '../../daemon/lib/command-judge.ts';

for (const command of [
  'fy rm build',
  'fy rm ./build/a /work/temp .cache',
  'fy rm a+b',
  'fy rm -rf a',
  'fy rm -r -f a b',
  'fy rm -f a',
])
  test(`exact self-checking command is allowed: ${command}`, () => {
    expect(fyRmPaths(command)).toBeDefined();
    expect(isAllowedRun(command)).toBe(true);
    expect(judgeCommand(command, undefined, 'transcript').safe).toBe(true);
    expect(judgeCommand(command, undefined, 'pane').safe).toBe(false);
    expect(judgeCommand(command, 'description', 'transcript').safe).toBe(false);
  });
for (const command of [
  'fy rm',
  'fy rm ',
  'fy  rm a',
  'fy rm -rf',
  'fy rm -rf -x a',
  'fy rm a -rf',
  'fy rm -- a',
  'fy rm a;pwd',
  'fy rm a && pwd',
  'fy rm $(pwd)',
  'fy rm a*',
  'fy rm "a"',
  'fy rm a\nb',
  'fy rm ../a',
  'fy rm a/../b',
  'fy rm .git',
  'fy rm a/.GIT/x',
  'fy rm .fy-trash/b',
  'fy rm .',
  'fy rm a//b',
  'fy rm /',
  'fy rm naïve',
  '/tmp/fy rm a',
  'FY rm a',
])
  test(`ambiguous or protected command refuses: ${JSON.stringify(command)}`, () => {
    expect(fyRmPaths(command)).toBeUndefined();
    expect(isAllowedRun(command)).toBe(false);
  });
test('plain deletion syntax accepts only known flags and literal paths', () => {
  expect(deletionPaths('rm -rf -- build/a /work/b')).toEqual(['build/a', '/work/b']);
  expect(deletionPaths('rm --recursive --force build')).toEqual(['build']);
  expect(deletionPaths('rmdir build')).toEqual(['build']);
  expect(deletionPaths('unlink a')).toEqual(['a']);
  for (const command of [
    'git clean -fd',
    'find . -delete',
    'rm --no-preserve-root /',
    'rmdir -p a',
    'rm',
    'rm a | cat',
    'rm "a b"',
  ])
    expect(deletionPaths(command)).toBeUndefined();
  expect(fyRmPaths(`fy rm ${Array.from({ length: 101 }, () => 'a').join(' ')}`)).toBeUndefined();
});
function fixture() {
  const digest = new Map<string, string>();
  const ports: FyRmHintPorts = {
    folder: async () => '/work',
    live: async () => ['s1', 's2'],
    fingerprint: async command => {
      if (!digest.has(command)) digest.set(command, `opaque-${digest.size}`);
      return digest.get(command)!;
    },
  };
  return { ports };
}
test('a named hint is given once per exact command and ferret, also for concurrent looks; a restart may name it again', async () => {
  const f = fixture();
  const hints = new FyRmHints(f.ports);
  expect(await Promise.all([hints.hint('s1', 'rm -rf build'), hints.hint('s1', 'rm -rf build')])).toEqual([
    FY_RM_NUDGE,
    refusalNudge('delete'),
  ]);
  expect(await new FyRmHints(f.ports).hint('s1', 'rm -rf build')).toBe(FY_RM_NUDGE);
  expect(await hints.hint('s1', 'rm -fr build')).toBe(FY_RM_NUDGE);
  expect(await hints.hint('s2', 'rm -rf build')).toBe(FY_RM_NUDGE);
});
test('only the last 500 hints are remembered: the oldest is dropped and may be named once more', async () => {
  const f = fixture();
  const hints = new FyRmHints(f.ports);
  for (let n = 0; n < FY_RM_HINT_KEEP; n++) expect(await hints.hint('s1', `rm a${n}`)).toBe(FY_RM_NUDGE);
  expect(await hints.hint('s1', 'rm a0')).toBe(refusalNudge('delete'));
  expect(await hints.hint('s1', 'rm extra')).toBe(FY_RM_NUDGE);
  expect(await hints.hint('s1', 'rm a0')).toBe(FY_RM_NUDGE);
  expect(await hints.hint('s1', 'rm a499')).toBe(refusalNudge('delete'));
});
test('outside, unknown or protected paths keep the existing generic hint', async () => {
  const f = fixture();
  const hints = new FyRmHints(f.ports);
  for (const command of [undefined, 'rm /other/a', 'rm /work-other/a', 'rm .git/config', 'rm ../a', 'rm "a"'])
    expect(await hints.hint('s1', command)).toBe(refusalNudge('delete'));
  expect(await new FyRmHints({ ...f.ports, folder: async () => undefined }).hint('s1', 'rm a')).toBe(
    refusalNudge('delete'),
  );
  // A ferret this machine does not hold live (another machine's, or ended) gets the generic words.
  expect(await hints.hint('ended', 'rm a')).toBe(refusalNudge('delete'));
  expect(await hints.hint('s1', 'rm a')).toBe(FY_RM_NUDGE);
});
test('failed folder, fleet or digest reads fail closed', async () => {
  const f = fixture();
  const failed = async (): Promise<never> => {
    throw new Error('unknown');
  };
  for (const patch of [{ folder: failed }, { live: failed }, { fingerprint: failed }])
    expect(await new FyRmHints({ ...f.ports, ...patch }).hint('s1', 'rm a')).toBe(refusalNudge('delete'));
});
