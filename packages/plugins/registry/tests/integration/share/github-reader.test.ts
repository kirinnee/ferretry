import { describe, expect, test } from 'bun:test';
import { fixedClock } from '@ferretry/kernel/testing';
import type { PublicWebLimits, PublicWebPort, PublicWebResponse } from '@ferretry/kernel/contract';
import { PublicGitHubReader } from '../../../daemon/adapters/public-github-reader.ts';
const COMMIT = 'a'.repeat(40);
const RAW = `https://raw.githubusercontent.com/friend/skills/${COMMIT}/SKILL.md`;
const TREE = `https://api.github.com/repos/friend/skills/git/trees/${COMMIT}?recursive=1`;
const answer = (url: string, text = 'hello', extra: Partial<PublicWebResponse> = {}): PublicWebResponse => ({
  url,
  status: 200,
  headers: {},
  body: new TextEncoder().encode(text),
  ...extra,
});
function fixture(
  respond: (url: string, limits: PublicWebLimits) => PublicWebResponse | Promise<PublicWebResponse>,
  cacheBytes?: number,
) {
  const clock = fixedClock();
  const seen: { url: string; limits: PublicWebLimits }[] = [];
  const web: PublicWebPort = {
    get: async (url, limits) => {
      seen.push({ url, limits });
      return await respond(url, limits);
    },
  };
  return {
    subject: new PublicGitHubReader(web, () => clock.nowMs(), cacheBytes),
    clock,
    seen,
    deadline: () => clock.nowMs() + 60_000,
  };
}

describe('anonymous bounded GitHub transport through the checked port', () => {
  test('passes only the fixed host authority, payload/header/deadline limits and Accept; no raw fetch options', async () => {
    const f = fixture(url => answer(url));
    expect(await f.subject.text(RAW, 10, f.deadline())).toBe('hello');
    expect(f.seen[0]?.limits).toEqual({
      maxBytes: 10,
      maxHeaderBytes: 16_384,
      timeoutMs: 30_000,
      allowedHosts: ['api.github.com', 'raw.githubusercontent.com'],
      accept: 'text/plain',
    });
    expect(f.clock.pending()).toBe(0);
  });
  test('immutable tree and raw reads are cached; mutable resolution and updates always reach the port', async () => {
    const f = fixture(url => answer(url, 'data'));
    for (const url of [RAW, TREE, 'https://api.github.com/repos/friend/skills/commits/HEAD']) {
      await f.subject.text(url, 10, f.deadline());
      await f.subject.text(url, 10, f.deadline());
    }
    expect(f.seen).toHaveLength(4);
    expect(f.seen.find(call => call.url === TREE)?.limits.accept).toBe('application/vnd.github+json');
    await expect(f.subject.text(RAW, 1, f.deadline())).rejects.toThrow('size limit');
  });
  test('cache is bounded and evicts older commits; an oversize entry is not cached', async () => {
    const f = fixture(url => answer(url, 'abc'), 4);
    await f.subject.text(RAW, 10, f.deadline());
    await f.subject.text(RAW.replace(COMMIT, 'b'.repeat(40)), 10, f.deadline());
    await f.subject.text(RAW, 10, f.deadline());
    expect(f.seen).toHaveLength(3);
    const small = fixture(url => answer(url, 'abc'), 1);
    await small.subject.text(RAW, 10, small.deadline());
    await small.subject.text(RAW, 10, small.deadline());
    expect(small.seen).toHaveLength(2);
  });
  test('refuses arbitrary/private hosts, credentials, fragments, http and nonstandard ports before the port', async () => {
    const f = fixture(url => answer(url));
    for (const url of [
      'https://127.0.0.1/x',
      'https://10.0.0.1/x',
      'https://169.254.169.254/x',
      'https://[::1]/x',
      'https://api.github.com.evil.invalid/x',
      'http://api.github.com/x',
      'https://api.github.com:444/x',
      'https://person@example.invalid/x',
      'https://api.github.com/x#hidden',
      'not an address',
    ])
      await expect(f.subject.text(url, 100, f.deadline())).rejects.toThrow('Only public GitHub');
    expect(f.seen).toEqual([]);
  });
  test('refuses a final address outside the exact commit/file and keeps every redirect host under the kernel limit', async () => {
    for (const url of [
      'https://127.0.0.1/private',
      RAW.replace(COMMIT, 'main'),
      RAW.replace('SKILL.md', 'other.md'),
      TREE,
      'http://api.github.com/',
    ]) {
      const f = fixture(() => answer(url));
      await expect(f.subject.text(RAW, 100, f.deadline())).rejects.toThrow();
      expect(f.seen).toHaveLength(1);
      expect(f.seen[0]?.limits.allowedHosts).toEqual(['api.github.com', 'raw.githubusercontent.com']);
    }
  });
  test('allows a repository rename only with the same immutable commit, file and query', async () => {
    const f = fixture(() => answer(RAW.replace('/friend/', '/renamed/'), 'safe'));
    expect(await f.subject.text(RAW, 10, f.deadline())).toBe('safe');
    const changed = fixture(() => answer(TREE.replace('recursive=1', 'recursive=0')));
    await expect(changed.subject.text(TREE, 100, changed.deadline())).rejects.toThrow('pinned');
  });
  test('mutable resolution cannot silently switch to another repository', async () => {
    const f = fixture(() => answer('https://api.github.com/repos/another/skills/commits/HEAD'));
    await expect(
      f.subject.text('https://api.github.com/repos/friend/skills/commits/HEAD', 100, f.deadline()),
    ).rejects.toThrow('pinned');
  });
  test('the kernel owns redirect count and framing; a refused port read never falls back', async () => {
    const f = fixture(() => {
      throw new Error('redirect limit');
    });
    await expect(f.subject.text(RAW, 100, f.deadline())).rejects.toMatchObject({
      code: 'github_unavailable',
      status: 502,
    });
    expect(f.seen).toHaveLength(1);
  });
  test('rate limits retain a safe ISO retry instant and 404 remains typed', async () => {
    const f = fixture(url =>
      answer(url, '', {
        status: 403,
        headers: {
          'x-ratelimit-remaining': '0',
          'x-ratelimit-reset': String(Date.parse('2026-12-20T12:00:00Z') / 1000),
        },
      }),
    );
    await expect(f.subject.text(TREE, 100, f.deadline())).rejects.toMatchObject({
      code: 'github_rate_limited',
      status: 429,
      retryAt: '2026-12-20T12:00:00.000Z',
    });
    for (const reset of [undefined, '-1', 'not a number', '999999999999999999999']) {
      const limited = fixture(url =>
        answer(url, '', { status: 429, headers: reset === undefined ? {} : { 'x-ratelimit-reset': reset } }),
      );
      await expect(limited.subject.text(TREE, 100, limited.deadline())).rejects.toMatchObject({
        code: 'github_rate_limited',
        retryAt: undefined,
      });
    }
    const gone = fixture(url => answer(url, '', { status: 404 }));
    await expect(gone.subject.text(TREE, 100, gone.deadline())).rejects.toMatchObject({
      code: 'github_not_found',
      status: 404,
    });
  });
  test('checks completed decoded payloads too, even if a port double lies about their size', async () => {
    const replies: readonly Readonly<Record<string, string>>[] = [
      {},
      { 'content-length': '1' },
      { 'content-length': '100' },
      { 'content-length': 'nonsense' },
    ];
    for (const headers of replies) {
      const f = fixture(url => answer(url, '12345', { headers }));
      await expect(f.subject.text(RAW, 3, f.deadline())).rejects.toThrow('size limit');
    }
  });
  test('rejects binary files and keeps empty and already-decoded text whole', async () => {
    const binary = fixture(url => answer(url, '', { body: new Uint8Array([255]) }));
    await expect(binary.subject.text(RAW, 10, binary.deadline())).rejects.toThrow('UTF-8');
    const empty = fixture(url => answer(url, '', { status: 204 }));
    expect(await empty.subject.text(RAW, 10, empty.deadline())).toBe('');
    const decoded = fixture(url => answer(url, '', { body: new Uint8Array([104, 105]) }));
    expect(await decoded.subject.text(RAW, 10, decoded.deadline())).toBe('hi');
  });
  test('expired calls never reach the port; each physical read gets only the remaining deadline', async () => {
    const f = fixture(url => answer(url));
    await expect(f.subject.text(RAW, 10, f.clock.nowMs())).rejects.toMatchObject({
      code: 'github_timeout',
      status: 504,
    });
    expect(f.seen).toEqual([]);
    expect(await f.subject.text(RAW, 10, f.clock.nowMs() + 123)).toBe('hello');
    expect(f.seen[0]?.limits.timeoutMs).toBe(123);
  });
  test('a response arriving after the overall deadline is not returned or cached', async () => {
    const f = fixture(async url => {
      await f.clock.advance(60_000);
      return answer(url);
    });
    await expect(f.subject.text(RAW, 10, f.deadline())).rejects.toMatchObject({ code: 'github_timeout' });
  });
  test('a port failure after the overall deadline reports the exact timeout without an address', async () => {
    const f = fixture(async () => {
      await f.clock.advance(60_000);
      throw new Error('opaque network refusal');
    });
    await expect(f.subject.text(RAW, 10, f.deadline())).rejects.toMatchObject({
      code: 'github_timeout',
      status: 504,
      message: 'Stopped after 60 s; nothing was written. Try again.',
    });
    expect(f.seen).toHaveLength(1);
  });
});

test('empty files still have a 256-entry cache bound', async () => {
  const f = fixture(url => answer(url, ''), 10);
  for (let index = 0; index < 257; index++)
    await f.subject.text(RAW.replace('SKILL.md', `file-${index}.txt`), 10, f.deadline());
  await f.subject.text(RAW.replace('SKILL.md', 'file-0.txt'), 10, f.deadline());
  expect(f.seen).toHaveLength(258);
});
test('transport failures are one typed GitHub refusal without an address', async () => {
  const f = fixture(() => {
    throw new Error('opaque network refusal');
  });
  await expect(f.subject.text(RAW, 10, f.deadline())).rejects.toMatchObject({
    code: 'github_unavailable',
    status: 502,
  });
});
