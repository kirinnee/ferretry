import { describe, expect, test } from 'bun:test';
import { handsOver } from '../../contract/index.ts';
import { HAND_OVER_COMMANDS, PASSING_COMMANDS } from '../../contract/testing/index.ts';

describe('which commands hand work over (the daemon’s reader, over the table of the shell’s)', () => {
  test.each([...HAND_OVER_COMMANDS])('hands over: %s', command => {
    expect(handsOver(command)).not.toEqual([]);
  });
  test.each([...PASSING_COMMANDS])('passes: %s', command => {
    expect(handsOver(command)).toEqual([]);
  });

  test.each([
    ['git commit -m x', [{ act: 'commit' }]],
    ['git push; gh pr create', [{ act: 'push' }, { act: 'pull-request' }]],
    ['cd a && cd b && git -C c commit', [{ act: 'commit', folder: 'a/b/c' }]],
    ['cd a && git -C /b commit', [{ act: 'commit', folder: '/b' }]],
    ['cd "$HOME" && git commit', [{ act: 'commit', unsure: true }]],
    ['cd - && git push', [{ act: 'push', unsure: true }]],
    ['git -C "a b" commit', [{ act: 'commit', unsure: true }]],
    ['git --git-dir=x/.git commit', [{ act: 'commit', unsure: true }]],
    ['git --work-tree x commit', [{ act: 'commit', unsure: true }]],
    ['cat <<A <<-B\n1\nA\n\tgit push\n\tB\ngit commit', [{ act: 'commit' }]],
    ['git \\\n  commit', [{ act: 'commit' }]],
    ['command -p git commit', [{ act: 'commit' }]],
  ] as const)('reads where it goes: %s', (command, acts) => {
    expect(handsOver(command)).toEqual([...acts]);
  });

  test.each([
    'direnv allow',
    'nix build',
    'cd',
    'git',
    'env',
    'time',
    '',
    'gh pr view',
    'gh',
    'cat <<EOF\ngit commit',
    "echo 'git commit",
    'git -C',
  ])('says nothing of what is cut off or no command of its own: %j', command => {
    expect(handsOver(command)).toEqual([]);
  });

  test('takes the words of a program that no shell reads, and the text a shell is given', () => {
    expect(handsOver(['git', 'commit', '-m', 'a; git push'])).toEqual([{ act: 'commit' }]);
    expect(handsOver(['/bin/bash', '-lc', 'git push'])).toEqual([{ act: 'push' }]);
    expect(handsOver(['bash', 'git', 'push'])).toEqual([]);
    expect(handsOver([])).toEqual([]);
  });
});
