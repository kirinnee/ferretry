import { expect, test } from 'bun:test';
import verbs from '../../../cli/verbs/worktree-trash.verb.ts';
import { verbContext } from '../../../cli/verbs/context.ts';
import manifest from '../../../manifest.ts';
function world(payload: unknown = []) {
  const out: string[] = [];
  const errors: string[] = [];
  const calls: unknown[] = [];
  const ctx = verbContext({
    manifest,
    env: { PWD: '/work' },
    client: {
      call: async (route, init) => {
        calls.push({ route, init });
        return payload as never;
      },
      subscribe: () => () => {},
    },
    io: { out: line => out.push(line), err: line => errors.push(line), isTty: false },
  });
  const handlers = verbs.build(ctx);
  return {
    out,
    errors,
    calls,
    run: (name: keyof typeof handlers, args: string[] = [], options: Record<string, string | boolean> = {}) =>
      handlers[name]({ args, options }),
  };
}
const entry = {
  path: "/work/two words/it's $work",
  branch: 'finished',
  phase: 'held',
  trashedAt: '2026-12-20T12:00:00.000Z',
  expiresAt: '2026-12-27T12:00:00.000Z',
};
test('lists retained folders and says when there are none', async () => {
  const w = world();
  expect(await w.run('worktree trash')).toBe(0);
  expect(w.out.join('')).toContain('No retained work folders.');
  expect(w.calls).toEqual([{ route: 'GET /v1/worktrees/trash', init: undefined }]);
});
test('the displayed restore command preserves spaces, quotes and literal dollar signs', async () => {
  const w = world([entry]);
  expect(await w.run('worktree trash')).toBe(0);
  expect(w.out.join('')).toContain("fy worktree restore '/work/two words/it'\\''s $work'");
});
test('JSON listing stays structured instead of a human command', async () => {
  const w = world([entry]);
  expect(await w.run('worktree trash', [], { json: true })).toBe(0);
  expect(JSON.parse(w.out.join(''))).toEqual([entry]);
});
test('one restore command sends the original absolute path and acknowledges only success', async () => {
  const w = world({ restored: true });
  expect(await w.run('worktree restore <path>', ['folder with space'])).toBe(0);
  expect(w.calls).toEqual([
    { route: 'POST /v1/worktrees/restore', init: { body: { path: '/work/folder with space' } } },
  ]);
  expect(w.out.join('')).toContain('Restored /work/folder with space.');
});
test('a malformed listing and an absent restore path never claim an act succeeded', async () => {
  const bad = world({ not: 'a list' });
  expect(await bad.run('worktree trash')).toBe(1);
  expect(bad.out).toEqual([]);
  expect(bad.errors.length).toBeGreaterThan(0);
  const missing = world();
  expect(await missing.run('worktree restore <path>')).toBe(2);
  expect(missing.calls).toEqual([]);
  expect(missing.out).toEqual([]);
});
