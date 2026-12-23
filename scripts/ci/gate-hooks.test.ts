import { expect, test } from 'bun:test';
import { LEFT_OUT, scriptOf, sortHooks } from './gate-hooks.ts';

// Every hook the real config has today, as the config spells it (stages only where a hook is not a pre-commit one).
const configured = [
  { id: 'a-one' },
  { id: 'a-two' },
  { id: 'a-deadcode' },
  { id: 'a-deadcode-production' },
  { id: 'typecheck' },
  { id: 'treefmt' },
  { id: 'a-commit-msg', stages: ['commit-msg'] },
  { id: 'a-pre-push-fresh', stages: ['pre-push'] },
  { id: 'a-no-home-content-msg', stages: ['commit-msg'] },
  { id: 'a-no-home-content-push', stages: ['pre-push'] },
];

test('sortHooks: quick, full and alone keep their meaning; everything else is left out with its reason', () => {
  const lists = sortHooks(configured);
  expect(lists.errors).toEqual([]);
  expect(lists.quick).toEqual(['a-one', 'a-two']);
  expect(lists.full).toEqual(['a-deadcode', 'a-deadcode-production']);
  expect(lists.alone).toEqual(['typecheck']);
  expect(lists.leftOut.map(entry => entry.id).sort()).toEqual(
    [
      'a-commit-msg',
      'a-deadcode',
      'a-deadcode-production',
      'a-no-home-content-msg',
      'a-no-home-content-push',
      'a-pre-push-fresh',
      'treefmt',
      'typecheck',
    ].sort(),
  );
  for (const entry of lists.leftOut) expect(entry.reason).toBe(LEFT_OUT[entry.id] as string);
});

test('sortHooks: a hook in the config that is neither run nor left out with a reason is an error that names it', () => {
  const lists = sortHooks([...configured, { id: 'a-new', stages: ['manual'] }]);
  expect(lists.errors).toHaveLength(1);
  expect(lists.errors[0]).toContain('hook a-new is neither run by the gates nor in LEFT_OUT with a reason');
});

test('sortHooks: a new pre-commit hook is simply run (it is in quick), so no line is needed for it', () => {
  const lists = sortHooks([...configured, { id: 'a-new' }]);
  expect(lists.errors).toEqual([]);
  expect(lists.quick).toContain('a-new');
});

test('sortHooks: a LEFT_OUT line for a hook the config no longer has is an error', () => {
  const lists = sortHooks(configured.filter(hook => hook.id !== 'treefmt'));
  expect(lists.errors.join('\n')).toContain('LEFT_OUT names treefmt, which no hook in .pre-commit-config.yaml has');
});

test('sortHooks: a hook that is run AND listed as left out is an error (a stale reason)', () => {
  const lists = sortHooks([...configured.filter(hook => hook.id !== 'a-commit-msg'), { id: 'a-commit-msg' }]);
  expect(lists.errors.join('\n')).toContain('hook a-commit-msg is run by the gates but also listed as left out');
});

test('sortHooks: an empty configuration, or a hook configured twice, is an error', () => {
  expect(sortHooks([]).errors.join('\n')).toContain('lists no gate to run');
  expect(sortHooks([...configured, { id: 'a-one' }]).errors.join('\n')).toContain('hook a-one is configured twice');
});

test('LEFT_OUT: every reason says something', () => {
  for (const [id, reason] of Object.entries(LEFT_OUT)) expect(reason.trim().length, id).toBeGreaterThan(10);
});

test('scriptOf: the script a hook runs, not the shell around it', () => {
  expect(
    scriptOf(
      `/nix/store/x-bash/bin/bash -c 'export PATH=/nix/store/y/bin; exec /nix/store/x-bash/bin/bash scripts/validate/no-sync-io.sh "$@"' --`,
    ),
  ).toBe('scripts/validate/no-sync-io.sh');
  expect(scriptOf(`bash -c 'exec ./node_modules/.bin/biome lint "$@"' --`)).toBe('node_modules/.bin/biome');
  expect(scriptOf(`bash -c 'exec nix/git-hooks/worktree-proof.sh x' --`)).toBe('nix/git-hooks/worktree-proof.sh');
  expect(scriptOf('/nix/store/z-shellcheck-0.11.0-bin/bin/shellcheck -x -P .')).toBe('shellcheck');
  expect(scriptOf(undefined)).toBe('');
});
