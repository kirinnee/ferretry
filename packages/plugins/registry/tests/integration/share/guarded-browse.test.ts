import { expect, test } from 'bun:test';
import { fixedClock } from '@ferretry/kernel/testing';
import type { PublicWebLimits } from '@ferretry/kernel/contract';
import { buildGitHubRoutes } from '../../../daemon/features/share/index.ts';

test('browse, resolve and folder reads all use the guarded port, with no plain fetch fallback', async () => {
  const commit = 'a'.repeat(40);
  const calls: { url: string; limits: PublicWebLimits }[] = [];
  let plain = 0;
  const root = 'https://api.github.com/repos/friend/skills';
  const documents = new Map<string, unknown>([
    [root, { default_branch: 'main' }],
    [root + '/git/ref/heads/main', { ref: 'refs/heads/main', object: { type: 'commit', sha: commit } }],
    [root + '/commits/' + commit, { sha: commit, commit: { committer: { date: '2026-12-01T00:00:00Z' } } }],
    [
      root + '/git/trees/' + commit + '?recursive=1',
      { truncated: false, tree: [{ path: 'helper/SKILL.md', type: 'blob', mode: '100644', size: 4 }] },
    ],
  ]);
  const kernel = {
    clock: fixedClock(),
    fetch: {
      request: async () => {
        plain++;
        throw new Error('plain transport must not be reached');
      },
    },
    publicWeb: {
      get: async (url: string, limits: PublicWebLimits) => {
        calls.push({ url, limits });
        const body = url.startsWith('https://raw.githubusercontent.com/') ? 'test' : JSON.stringify(documents.get(url));
        return { url, status: 200, headers: {}, body: new TextEncoder().encode(body) };
      },
    },
  };
  const routes = buildGitHubRoutes(kernel);
  for (const [path, body] of [
    ['resolve', { repository: 'friend/skills' }],
    ['list', { repository: 'friend/skills', commit, kind: 'skills' }],
    ['read', { repository: 'friend/skills', commit, kind: 'skill', path: 'helper' }],
  ] as const) {
    const route = routes.find(route => route.path.endsWith('/' + path));
    if (route === undefined) throw new Error('missing route');
    const response = await route.handle({ request: { text: async () => JSON.stringify(body) } } as never);
    expect(response.status).toBe(200);
  }
  expect(plain).toBe(0);
  expect(calls.every(call => call.limits.allowedHosts?.join(',') === 'api.github.com,raw.githubusercontent.com')).toBe(
    true,
  );
  expect(calls.some(call => call.url.startsWith('https://raw.githubusercontent.com/'))).toBe(true);
});
