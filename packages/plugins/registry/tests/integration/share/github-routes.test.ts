import type { PublicWebPort } from '@ferretry/kernel/contract';
import { describe, expect, test } from 'bun:test';
import { registriesFixture } from '../../support/daemon-host.ts';
const guarded = (respond: (url: URL) => Response): PublicWebPort => ({
  get: async url => {
    const response = respond(new URL(url));
    return {
      url,
      status: response.status,
      headers: Object.fromEntries(response.headers),
      body: new Uint8Array(await response.arrayBuffer()),
    };
  },
});
const COMMIT = 'a'.repeat(40);
const input = { repository: 'friend/skills', commit: COMMIT, kind: 'skills' };

describe('GitHub intake through the declared daemon routes', () => {
  test('resolve, list, read return the pinned public bytes and leave install state alone', async () => {
    const seen: string[] = [];
    const fx = await registriesFixture({
      publicWeb: guarded(url => {
        seen.push(url.href);
        if (url.pathname === '/repos/friend/skills') return Response.json({ default_branch: 'main' });
        if (url.pathname.includes('/git/ref/heads/'))
          return Response.json({ ref: 'refs/heads/main', object: { type: 'commit', sha: COMMIT } });
        if (url.pathname.endsWith(`/commits/${COMMIT}`))
          return Response.json({ sha: COMMIT, commit: { committer: { date: '2026-12-19T20:00:00Z' } } });
        if (url.hostname === 'api.github.com')
          return Response.json({
            truncated: false,
            tree: [{ path: 'helper/SKILL.md', type: 'blob', mode: '100644', size: 4 }],
          });
        return new Response('test');
      }),
    });
    const before = await fx.host.request('GET', '/v1/registry-installs');
    const resolved = await fx.host.request('POST', '/v1/registry/github/resolve', {
      body: { repository: input.repository },
    });
    expect(resolved.status).toBe(200);
    expect(resolved.json()).toMatchObject({ commit: COMMIT, signedByPerson: false });
    const list = await fx.host.request('POST', '/v1/registry/github/list', { body: input });
    expect(list.status).toBe(200);
    expect(list.json()).toMatchObject({ entries: [{ commit: COMMIT, path: 'helper' }], signedByPerson: false });
    const read = await fx.host.request('POST', '/v1/registry/github/read', {
      body: { ...input, kind: 'skill', path: 'helper' },
    });
    expect(read.status).toBe(200);
    expect(read.json()).toMatchObject({
      files: [{ path: 'SKILL.md', content: 'test' }],
      source: { signedByPerson: false, revision: COMMIT },
    });
    expect(seen).toHaveLength(5); // repository, named ref, commit date, cached tree, raw file
    const after = await fx.host.request('GET', '/v1/registry-installs');
    expect(after.body).toBe(before.body);
  });
  test('mutable refs and path escapes are refused at the route before any network request', async () => {
    let calls = 0;
    const fx = await registriesFixture({
      publicWeb: guarded(() => {
        calls += 1;
        return new Response('unexpected');
      }),
    });
    for (const body of [
      { ...input, commit: 'main' },
      { ...input, commit: 'v1' },
    ])
      expect((await fx.host.request('POST', '/v1/registry/github/list', { body })).status).toBe(400);
    expect(
      (
        await fx.host.request('POST', '/v1/registry/github/read', {
          body: { ...input, kind: 'skill', path: '../escape' },
        })
      ).status,
    ).toBe(400);
    expect(calls).toBe(0);
    expect(
      (
        await fx.host.request('POST', '/v1/registry/github/resolve', {
          body: { repository: input.repository, ref: 'refs/pull/123/head' },
        })
      ).status,
    ).toBe(400);
    expect(calls).toBe(0);
  });
  test('upstream failures retain actionable error codes', async () => {
    const fx = await registriesFixture({ publicWeb: guarded(() => new Response(null, { status: 429 })) });
    const response = await fx.host.request('POST', '/v1/registry/github/resolve', {
      body: { repository: input.repository },
    });
    expect(response.status).toBe(429);
    expect(response.json()).toMatchObject({ code: 'github_rate_limited' });
  });
  test('invalid skill content becomes a safe item refusal', async () => {
    const fx = await registriesFixture({
      publicWeb: guarded(url => {
        if (url.pathname === '/repos/friend/skills') return Response.json({ default_branch: 'main' });
        if (url.pathname.includes('/compare/')) return Response.json({ status: 'behind' });
        return url.hostname === 'api.github.com'
          ? Response.json({
              truncated: false,
              tree: [{ path: 'helper/readme.txt', type: 'blob', mode: '100644', size: 4 }],
            })
          : new Response('test');
      }),
    });
    const response = await fx.host.request('POST', '/v1/registry/github/read', {
      body: { ...input, kind: 'skill', path: 'helper' },
    });
    expect(response.status).toBe(422);
    expect(response.json()).toMatchObject({ code: 'github_item_invalid' });
  });
});

test('the daemon refuses an unconfirmed fork object before returning bytes under the parent name', async () => {
  const seen: string[] = [];
  const fx = await registriesFixture({
    publicWeb: guarded(url => {
      seen.push(url.href);
      if (url.pathname === '/repos/friend/skills') return Response.json({ default_branch: 'main' });
      if (url.pathname.includes('/compare/')) return Response.json({ status: 'ahead' });
      if (url.pathname.endsWith('/tags')) return Response.json([]);
      return new Response('must not reach a file');
    }),
  });
  const response = await fx.host.request('POST', '/v1/registry/github/read', {
    body: { ...input, kind: 'skill', path: 'helper' },
  });
  expect(response.status).toBe(422);
  expect(response.json()).toMatchObject({ code: 'github_commit_unconfirmed' });
  expect(seen.every(url => !url.includes('/git/trees/') && !url.includes('raw.githubusercontent.com'))).toBe(true);
  const forged = await fx.host.request('POST', '/v1/registry/github/read', {
    body: { ...input, kind: 'skill', path: 'helper', repositoryHistory: 'confirmed' },
  });
  expect(forged.status).toBe(400);
});
