import { afterEach, expect, test } from 'bun:test';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { emptyChildEnvironment, fenced, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { TmuxRunner } from '../../../../daemon/adapters/tmux/tmux-runner.ts';
import { WorktreeGuard } from '../../../../daemon/lib/terminal/worktree-guard.ts';

const folders: string[] = [];
afterEach(async () => {
  for (const folder of folders.splice(0)) await rm(folder, { recursive: true, force: true });
});

/** A runner whose tmux and spawn record everything: a refused start must reach neither. */
function world(guard: WorktreeGuard) {
  const touched: string[] = [];
  const runner = new TmuxRunner({
    worktrees: guard,
    tmux: {
      execute: async args => {
        touched.push(`tmux ${args[0] ?? ''}`);
        return { code: 1, stdout: '', stderr: "can't find session" };
      },
    },
    spawn: {
      run: async program => {
        touched.push(`spawn ${program}`);
        return { exitCode: 1, signal: null, stdout: '', stderr: '' };
      },
      runBytes: () => Promise.reject(new Error('not used')),
      start: () => {
        throw new Error('not used');
      },
    },
    socketPath: '/fixture/tmux.sock',
    instantOf: () => 'then' as never,
    now: () => 'now' as never,
  });
  return { runner, touched };
}

test('a start in a checkout that is being removed is refused, and nothing is asked of tmux or spawned', async () => {
  const checkout = await realpath(await mkdtemp(join(tmpdir(), 'fy-start-removal-')));
  folders.push(checkout);
  const spec = {
    ferret: ferretId('f1'),
    command: ['harness'],
    cwd: fenced(checkout),
    env: emptyChildEnvironment(),
  };
  const guard = new WorktreeGuard(async path => await realpath(path));
  const { runner, touched } = world(guard);

  const refused = await guard.withRemoval(checkout, async () => await runner.start(spec));

  expect(refused).toEqual({ ok: false, error: 'failed' });
  expect(touched).toEqual([]);
});

test('a start in a checkout nobody is removing goes on to launch', async () => {
  const checkout = await realpath(await mkdtemp(join(tmpdir(), 'fy-start-open-')));
  folders.push(checkout);
  const { runner, touched } = world(new WorktreeGuard(async path => await realpath(path)));

  const started = await runner.start({
    ferret: ferretId('f1'),
    command: ['harness'],
    cwd: fenced(checkout),
    env: emptyChildEnvironment(),
  });

  // The fixture's tmux and spawn refuse everything, so the launch fails: what matters is that it was ATTEMPTED.
  expect(started.ok).toBe(false);
  expect(touched.length).toBeGreaterThan(0);
});
