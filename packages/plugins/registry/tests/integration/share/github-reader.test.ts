import { describe, expect, test } from 'bun:test';
import { fixedClock } from '@ferretry/kernel/testing';
import type { FetchPort } from '@ferretry/kernel/contract';
import { HttpGitHubReader } from '../../../daemon/adapters/github-reader.ts';
const COMMIT = 'a'.repeat(40);
const RAW = `https://raw.githubusercontent.com/friend/skills/${COMMIT}/SKILL.md`;
const TREE = `https://api.github.com/repos/friend/skills/git/trees/${COMMIT}?recursive=1`;
function fixture(respond: (url: string, init?: RequestInit) => Response | Promise<Response>, cacheBytes?: number) {
  const clock = fixedClock();
  const seen: { url: string; init?: RequestInit }[] = [];
  const fetcher: FetchPort = {
    request: async (url, init) => {
      seen.push({ url: String(url), init });
      return await respond(String(url), init);
    },
  };
  return {
    subject: new HttpGitHubReader(fetcher, clock, cacheBytes),
    clock,
    seen,
    deadline: () => clock.nowMs() + 60_000,
  };
}

describe('anonymous bounded GitHub transport', () => {
  test('never sends an authorization header, cookie, body, or automatic redirect', async () => {
    const { subject, deadline, seen, clock } = fixture(() => new Response('hello'));
    expect(await subject.text(RAW, 10, deadline())).toBe('hello');
    expect(seen[0]?.init).toMatchObject({
      method: 'GET',
      redirect: 'manual',
      credentials: 'omit',
      headers: { Accept: 'text/plain' },
    });
    expect(Object.keys(seen[0]?.init?.headers ?? {})).toEqual(['Accept']);
    expect(seen[0]?.init?.body).toBeUndefined();
    expect(clock.pending()).toBe(0);
  });
  test('immutable tree and raw reads are cached; mutable resolution and updates always reach GitHub', async () => {
    const { subject, deadline, seen } = fixture(() => new Response('data'));
    for (const url of [RAW, TREE, 'https://api.github.com/repos/friend/skills/commits/HEAD']) {
      await subject.text(url, 10, deadline());
      await subject.text(url, 10, deadline());
    }
    expect(seen).toHaveLength(4);
    expect(seen.find(call => call.url === TREE)?.init?.headers).toEqual({ Accept: 'application/vnd.github+json' });
    await expect(subject.text(RAW, 1, deadline())).rejects.toThrow('size limit');
  });
  test('cache is bounded and evicts older commits; an oversize entry is not cached', async () => {
    const { subject, deadline, seen } = fixture(() => new Response('abc'), 4);
    const next = RAW.replace(COMMIT, 'b'.repeat(40));
    await subject.text(RAW, 10, deadline());
    await subject.text(next, 10, deadline());
    await subject.text(RAW, 10, deadline());
    expect(seen).toHaveLength(3);
    const small = fixture(() => new Response('abc'), 1);
    await small.subject.text(RAW, 10, small.deadline());
    await small.subject.text(RAW, 10, small.deadline());
    expect(small.seen).toHaveLength(2);
  });
  test('rejects private addresses, arbitrary hosts, credentials, fragments, http and nonstandard ports before fetch', async () => {
    const { subject, deadline, seen } = fixture(() => new Response('should not be reached'));
    for (const url of [
      'https://127.0.0.1/x',
      'https://10.0.0.1/x',
      'https://169.254.169.254/x',
      'https://[::1]/x',
      'https://api.github.com.evil.invalid/x',
      'http://api.github.com/x',
      'https://api.github.com:444/x',
      'https://user:password@example.invalid/x',
      'https://api.github.com/x#hidden',
    ])
      await expect(subject.text(url, 100, deadline())).rejects.toThrow('Only public GitHub');
    expect(seen).toHaveLength(0);
  });
  test('checks each redirect before fetching and refuses a mutable or changed file destination', async () => {
    for (const location of [
      'https://127.0.0.1/private',
      `https://raw.githubusercontent.com/friend/skills/main/SKILL.md`,
      RAW.replace('SKILL.md', 'other.md'),
      TREE,
      'http://api.github.com/',
    ]) {
      const { subject, deadline, seen } = fixture(() => new Response(null, { status: 302, headers: { location } }));
      await expect(subject.text(RAW, 100, deadline())).rejects.toThrow();
      expect(seen).toHaveLength(1);
    }
  });
  test('allows a repository rename only with the same immutable commit and path', async () => {
    let calls = 0;
    const { subject, deadline, seen } = fixture(() =>
      ++calls === 1
        ? new Response(null, { status: 307, headers: { location: RAW.replace('/friend/', '/renamed/') } })
        : new Response('safe'),
    );
    expect(await subject.text(RAW, 10, deadline())).toBe('safe');
    expect(seen).toHaveLength(2);
  });
  test('bounds redirect count and refuses an absent destination', async () => {
    for (const headers of [{ location: RAW }, {}]) {
      const { subject, deadline, seen } = fixture(() => new Response(null, { status: 302, headers }));
      await expect(subject.text(RAW, 100, deadline())).rejects.toThrow('redirected too many');
      expect(seen.length).toBeLessThanOrEqual(4);
    }
  });
  test('rate limits carry an ISO instant for the reader to display in their own time zone', async () => {
    const { subject, deadline } = fixture(
      () =>
        new Response('limit', {
          status: 403,
          headers: {
            'x-ratelimit-remaining': '0',
            'x-ratelimit-reset': String(Date.parse('2026-12-20T12:00:00Z') / 1000),
          },
        }),
    );
    await expect(subject.text(TREE, 100, deadline())).rejects.toMatchObject({
      code: 'github_rate_limited',
      status: 429,
      retryAt: '2026-12-20T12:00:00.000Z',
    });
    const fallback = fixture(() => new Response(null, { status: 429 }));
    await expect(fallback.subject.text(TREE, 100, fallback.deadline())).rejects.toThrow('next hourly reset');
    const denied = fixture(() => new Response(null, { status: 404 }));
    await expect(denied.subject.text(TREE, 100, denied.deadline())).rejects.toMatchObject({
      code: 'github_unavailable',
      status: 502,
    });
  });
  test('counts streamed decoded bytes, ignoring a missing or false length, and closes the stream', async () => {
    let cancelled = false;
    const { subject, deadline } = fixture(
      () =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode('12345'));
            },
            cancel() {
              cancelled = true;
            },
          }),
          { headers: { 'content-length': '1' } },
        ),
    );
    await expect(subject.text(RAW, 3, deadline())).rejects.toThrow('size limit');
    expect(cancelled).toBe(true);
    for (const length of ['100', 'nonsense']) {
      const f = fixture(() => new Response('abc', { headers: { 'content-length': length } }));
      await expect(f.subject.text(RAW, 3, f.deadline())).rejects.toThrow('size limit');
    }
  });
  test('rejects binary files and permits an empty text file', async () => {
    const binary = fixture(() => new Response(new Uint8Array([255])));
    await expect(binary.subject.text(RAW, 10, binary.deadline())).rejects.toThrow('UTF-8');
    const empty = fixture(() => new Response(null, { status: 204 }));
    expect(await empty.subject.text(RAW, 10, empty.deadline())).toBe('');
    const chunked = fixture(
      () =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new Uint8Array([0x68]));
              controller.enqueue(new Uint8Array([0x69]));
              controller.close();
            },
          }),
        ),
    );
    expect(await chunked.subject.text(RAW, 10, chunked.deadline())).toBe('hi');
  });
  test('the deadline aborts a stalled request and cancels its timer', async () => {
    let signal: AbortSignal | undefined;
    const { subject, deadline, clock } = fixture((_url, init) => {
      signal = init?.signal ?? undefined;
      return new Promise<Response>(() => undefined);
    });
    const result = subject.text(RAW, 10, deadline());
    const assertion = expect(result).rejects.toMatchObject({ code: 'github_timeout', status: 504 });
    await clock.advance(60_000);
    await assertion;
    expect(signal?.aborted).toBe(true);
    expect(clock.pending()).toBe(0);
    await expect(subject.text(RAW, 10, clock.nowMs())).rejects.toThrow('Stopped after 60 s');
  });
});

test('empty files cannot grow the cache without an entry bound', async () => {
  const f = fixture(() => new Response(''), 10);
  for (let index = 0; index < 257; index += 1)
    await f.subject.text(RAW.replace('SKILL.md', `file-${index}.txt`), 10, f.deadline());
  await f.subject.text(RAW.replace('SKILL.md', 'file-0.txt'), 10, f.deadline());
  expect(f.seen).toHaveLength(258);
});

test('network errors become an actionable GitHub failure', async () => {
  const f = fixture(() => {
    throw new Error('network unavailable');
  });
  await expect(f.subject.text(RAW, 10, f.deadline())).rejects.toMatchObject({
    code: 'github_unavailable',
    status: 502,
  });
});

test('a stalled body is cancelled when its operation expires', async () => {
  let cancelled = false;
  let started: () => void = () => undefined;
  const ready = new Promise<void>(resolve => {
    started = resolve;
  });
  const f = fixture(
    () =>
      new Response(
        new ReadableStream({
          start() {
            started();
          },
          cancel() {
            cancelled = true;
          },
        }),
      ),
  );
  const result = f.subject.text(RAW, 10, f.deadline());
  const assertion = expect(result).rejects.toMatchObject({ code: 'github_timeout' });
  await ready;
  await f.clock.advance(60_000);
  await assertion;
  expect(cancelled).toBe(true);
  expect(f.clock.pending()).toBe(0);
});
