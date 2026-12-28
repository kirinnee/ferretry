import { describe, expect, test } from 'bun:test';
import { StandInAdmission, ownerStanding } from '@ferretry/core-gate/contract/testing';
import { testHost } from '@ferretry/kernel/testing';
import type { ProjectInfo } from '@ferretry/plugin-projects/contract';
import {
  isMarkdownPath,
  isReadablePath,
  MAX_CONTENT_BYTES,
  type PullContentAnswer,
  PullContentAnswerSchema,
} from '../../contract/index.ts';
import { repoSegment } from '../../contract/repo-segment.ts';
import daemon from '../../daemon/index.ts';
import { FAKE_ACCOUNT, FakeGithub } from '../fixtures/fake-github/index.ts';

const P1 = '11111111-1111-4111-8111-111111111111';
const REPO = { owner: 'octo', name: 'widgets' } as const;
const ROOT = '/repos/octo/widgets';
const BASE = 'a'.repeat(40);
const HEAD = 'b'.repeat(40);

const project = (): ProjectInfo =>
  ({
    id: P1,
    name: 'Widgets',
    path: '/work/widgets',
    source: 'existing-folder',
    createdAt: '2026-01-01T00:00:00.000Z',
    accounts: [FAKE_ACCOUNT],
    repos: [{ path: '.', remote: 'https://github.com/octo/widgets', provider: 'github' }],
  }) as ProjectInfo;

async function boot(github: FakeGithub) {
  return await testHost({
    plugins: [daemon],
    gate: new StandInAdmission(() => ownerStanding()),
    fakes: {
      gitAccounts: {
        ...github.accounts,
        run: async () => ({ exitCode: 0, stdout: '', stderr: '' }),
        recordKeys: async () => undefined,
      },
      projects: { list: async () => [project()], find: async () => project() },
    },
  });
}

const blob = (text: string) => ({
  type: 'file',
  size: Buffer.byteLength(text),
  encoding: 'base64',
  content: Buffer.from(text).toString('base64'),
  sha: 'c'.repeat(40),
});

/** A PR whose head and base commits are known, listing `changed` as its files. */
function pullWith(changed: readonly { filename: string; previous_filename?: string; status?: string }[]) {
  const github = new FakeGithub();
  github.set(`${ROOT}/pulls/7`, { base: { sha: BASE }, head: { sha: HEAD } });
  github.setPaged(
    `${ROOT}/pulls/7/files`,
    changed.map(file => ({ status: 'modified', additions: 1, deletions: 1, ...file })),
    100,
  );
  return github;
}

type Host = Awaited<ReturnType<typeof boot>>;
const route = (repo: { owner: string; name: string } = REPO) =>
  `/v1/pulls/${P1}/${encodeURIComponent(repoSegment(repo))}/7/content`;
/** One GET of the route; `query` is sent as the query string, so the path stays the route's. */
const get = async (host: Host, query: Record<string, string>, repo?: { owner: string; name: string }) =>
  await host.request('GET', route(repo), { query });
const read = async (host: Host, side: string, path: string): Promise<PullContentAnswer> =>
  PullContentAnswerSchema.parse((await get(host, { side, path })).json());

describe('GET /v1/pulls/:project/:repo/:number/content', () => {
  test('reads the head text at the head commit and the old text at the base commit, with the one account', async () => {
    const github = pullWith([{ filename: 'docs/a.md' }]);
    github.set(`${ROOT}/contents/docs/a.md?ref=${HEAD}`, blob('# New\n'));
    github.set(`${ROOT}/contents/docs/a.md?ref=${BASE}`, blob('# Old\n'));
    const host = await boot(github);
    expect(await read(host, 'head', 'docs/a.md')).toMatchObject({ kind: 'text', text: '# New\n' });
    expect(await read(host, 'base', 'docs/a.md')).toMatchObject({ kind: 'text', text: '# Old\n' });
    const reads = github.seen.filter(s => s.path.includes('/contents/'));
    expect(reads.map(s => [s.path, s.account])).toEqual([
      [`${ROOT}/contents/docs/a.md?ref=${HEAD}`, FAKE_ACCOUNT],
      [`${ROOT}/contents/docs/a.md?ref=${BASE}`, FAKE_ACCOUNT],
    ]);
  });

  test('a renamed file’s old text is read under its old name; the new name is not one the base has', async () => {
    const github = pullWith([{ filename: 'docs/new.md', previous_filename: 'docs/old.md', status: 'renamed' }]);
    github.set(`${ROOT}/contents/docs/old.md?ref=${BASE}`, blob('old words'));
    const host = await boot(github);
    expect(await read(host, 'base', 'docs/old.md')).toMatchObject({ kind: 'text', text: 'old words' });
    expect(await read(host, 'base', 'docs/new.md')).toEqual({ kind: 'absent' });
  });

  test('a file the PR does not change is refused on the base side and never read; the head side reads it (opened from the tree)', async () => {
    const github = pullWith([{ filename: 'docs/a.md' }]);
    github.set(`${ROOT}/contents/README.md?ref=${HEAD}`, blob('# Readme'));
    const host = await boot(github);
    const refused = await get(host, { side: 'base', path: 'README.md' });
    expect(refused.status).toBe(404);
    expect(refused.json()).toMatchObject({ code: 'pulls_not_found' });
    expect(github.seen.some(s => s.path.includes('/contents/'))).toBe(false);
    expect(await read(host, 'head', 'README.md')).toMatchObject({ kind: 'text', text: '# Readme' });
  });

  test('a path with a space or a non-ASCII name is sent encoded, segment by segment', async () => {
    const github = pullWith([]);
    github.set(`${ROOT}/contents/my%20docs/caf%C3%A9.md?ref=${HEAD}`, blob('ok'));
    const host = await boot(github);
    expect(await read(host, 'head', 'my docs/café.md')).toMatchObject({ kind: 'text', text: 'ok' });
  });

  test('refuses a bad side, an unknown parameter, and any path that is not a plain relative Markdown path, before GitHub is asked', async () => {
    const github = pullWith([{ filename: 'a.md' }]);
    const host = await boot(github);
    expect((await get(host, { side: 'both', path: 'a.md' })).status).toBe(400);
    expect((await get(host, { side: 'head', path: 'a.md', ref: 'main' })).status).toBe(400);
    for (const bad of [
      '',
      '../a.md',
      'docs/../../a.md',
      '/etc/a.md',
      'docs//a.md',
      'a\\b.md',
      'a.txt',
      'docs/',
      'a\u0000.md',
    ])
      expect([bad, (await get(host, { side: 'head', path: bad })).status]).toEqual([bad, 400]);
    expect((await get(host, { side: 'head' })).status).toBe(400);
    expect(github.seen).toEqual([]);
  });

  test('only a repository the project holds can be read', async () => {
    const github = pullWith([{ filename: 'a.md' }]);
    const host = await boot(github);
    expect((await get(host, { side: 'head', path: 'a.md' }, { owner: 'octo', name: 'other' })).status).toBe(404);
    expect(github.seen).toEqual([]);
  });

  test('a file over 1 MiB says so and sends no text; one that is not there is absent; a directory, a link and bad bytes are unreadable', async () => {
    const github = pullWith([]);
    github.set(`${ROOT}/contents/big.md?ref=${HEAD}`, {
      type: 'file',
      size: MAX_CONTENT_BYTES + 1,
      encoding: 'none',
      content: '',
    });
    github.set(`${ROOT}/contents/exact.md?ref=${HEAD}`, blob('x'.repeat(MAX_CONTENT_BYTES)));
    github.set(`${ROOT}/contents/dir.md?ref=${HEAD}`, [{ type: 'file', name: 'x' }]);
    github.set(`${ROOT}/contents/link.md?ref=${HEAD}`, { type: 'symlink', size: 3, target: 'x' });
    github.set(`${ROOT}/contents/bytes.md?ref=${HEAD}`, {
      type: 'file',
      size: 2,
      encoding: 'base64',
      content: Buffer.from([0xff, 0xfe]).toString('base64'),
    });
    const host = await boot(github);
    expect(await read(host, 'head', 'big.md')).toEqual({ kind: 'too_large', size: MAX_CONTENT_BYTES + 1 });
    expect((await read(host, 'head', 'exact.md')).kind).toBe('text');
    expect(await read(host, 'head', 'missing.md')).toEqual({ kind: 'absent' });
    expect(await read(host, 'head', 'dir.md')).toEqual({ kind: 'unreadable' });
    expect(await read(host, 'head', 'link.md')).toEqual({ kind: 'unreadable' });
    expect(await read(host, 'head', 'bytes.md')).toEqual({ kind: 'unreadable' });
  });

  test('a picture comes as bytes through its own door, at the commit of each side, under the old name on the old side', async () => {
    const github = pullWith([{ filename: 'img/new.png', previous_filename: 'img/old.png' }]);
    const bytes = Uint8Array.from([1, 2, 3, 4]).subarray(1);
    github.pictures.set(`${HEAD}:img/new.png`, { kind: 'picture', type: 'image/webp', width: 1, height: 1, bytes });
    github.pictures.set(`${BASE}:img/old.png`, { kind: 'too_large_to_draw' });
    const host = await boot(github);
    // The kind its bytes say, never the one of its name.
    expect(await read(host, 'head', 'img/new.png')).toEqual({ kind: 'picture', type: 'image/webp', base64: 'AgME' });
    expect(await read(host, 'base', 'img/old.png')).toEqual({ kind: 'too_large_to_draw' });
    expect(github.picturesSeen).toEqual([
      { account: FAKE_ACCOUNT, owner: 'octo', repo: 'widgets', path: 'img/new.png', commit: HEAD },
      { account: FAKE_ACCOUNT, owner: 'octo', repo: 'widgets', path: 'img/old.png', commit: BASE },
    ]);
    expect(github.seen.some(each => each.path.includes('/contents/'))).toBe(false);
    // The same rules as a Markdown file's: a file the PR does not change is not read on the old side.
    expect((await get(host, { side: 'base', path: 'img/other.png' })).status).toBe(404);
    expect((await get(host, { side: 'head', path: '../x.png' })).status).toBe(400);
    expect((await get(host, { side: 'head', path: '.env' })).status).toBe(400);
    expect(github.picturesSeen).toHaveLength(2);
    github.pictures.set(`${HEAD}:a.gif`, { kind: 'unknown' });
    github.pictures.set(`${HEAD}:b.gif`, { kind: 'too_large' });
    expect(await read(host, 'head', 'a.gif')).toEqual({ kind: 'unreadable' });
    expect(await read(host, 'head', 'b.gif')).toEqual({ kind: 'too_large' });
    expect(await read(host, 'head', 'gone.gif')).toEqual({ kind: 'absent' });
  });

  test('a second read of the same file is a 304 from the cache', async () => {
    const github = pullWith([]);
    github.set(`${ROOT}/contents/a.md?ref=${HEAD}`, blob('same'));
    const host = await boot(github);
    await read(host, 'head', 'a.md');
    await read(host, 'head', 'a.md');
    const second = github.seen.filter(s => s.path.includes('/contents/'))[1];
    expect(second?.ifNoneMatch).toBeDefined();
  });

  test('GitHub’s trouble becomes ours: a pull GitHub cannot find is 404, an error is 502, and neither carries GitHub’s text', async () => {
    const github = new FakeGithub();
    const host = await boot(github);
    expect((await get(host, { side: 'head', path: 'a.md' })).status).toBe(404);
    github.set(`${ROOT}/pulls/7`, { base: { sha: 'nope' }, head: { sha: HEAD } });
    const odd = await get(host, { side: 'head', path: 'a.md' });
    expect(odd.status).toBe(502);
    expect(JSON.stringify(odd.json())).not.toContain('Not Found');
  });
});

describe('Markdown paths', () => {
  test('Markdown is .md, .markdown or .mdx in any case; a readable path is also plain and relative', () => {
    expect(['a.md', 'A.MD', 'x/y.markdown', 'z.mdx'].every(isMarkdownPath)).toBe(true);
    expect(['a.mdx.txt', 'md', 'a.md/', 'a.mdc'].some(isMarkdownPath)).toBe(false);
    expect(isReadablePath('docs/a.md')).toBe(true);
    expect(['.', './a.md', 'a/./b.md', 'a/../b.md', '/a.md', ''].some(isReadablePath)).toBe(false);
  });
});
