import { describe, expect, test } from 'bun:test';
import type { GitApiAnswer, GitApiCall } from '../../contract/index.ts';
import {
  DEFAULT_BRANCH_TIMEOUT_MS,
  DEFAULT_BRANCH_TTL_MS,
  DefaultBranchReader,
  UNREAD_NOT_SHOWN,
  UNREAD_SIGNED_OUT,
  defaultBranchReader,
  defaultBranchRefs,
} from '../../daemon/features/push-check/default-branch.ts';

const answered = (status: number, body: unknown): GitApiAnswer => ({ status, body, headers: {} });
const ACCOUNT = 'github-1' as never;
const OTHER = 'github-2' as never;

/** A clock that only moves when told, and timers that fire only when `tick` passes their time. */
function world(over: { reply?: (call: GitApiCall, n: number) => Promise<GitApiAnswer> } = {}) {
  let now = 1_000;
  const calls: { account: string; call: GitApiCall }[] = [];
  const sleepers: { at: number; done: () => void }[] = [];
  const reader = new DefaultBranchReader({
    api: async (account, call) => {
      calls.push({ account, call });
      return await (over.reply?.(call, calls.length) ?? Promise.resolve(answered(200, { default_branch: 'trunk-2' })));
    },
    nowMs: () => now,
    sleep: ms =>
      new Promise<void>(done => {
        sleepers.push({ at: now + ms, done });
      }),
  });
  return {
    reader,
    calls,
    advance: (ms: number) => {
      now += ms;
      for (const sleeper of sleepers.splice(0)) {
        if (sleeper.at <= now) sleeper.done();
        else sleepers.push(sleeper);
      }
    },
  };
}

describe('the default-branch read is fast, cached and shared', () => {
  test('reads GitHub once and keeps the answer for the whole TTL, per account and repository', async () => {
    const w = world();
    expect(await w.reader.read(ACCOUNT, 'acme/app')).toBe('trunk-2');
    expect(await w.reader.read(ACCOUNT, 'ACME/App')).toBe('trunk-2');
    w.advance(DEFAULT_BRANCH_TTL_MS - 1);
    expect(await w.reader.read(ACCOUNT, 'acme/app')).toBe('trunk-2');
    expect(w.calls).toEqual([{ account: ACCOUNT, call: { method: 'GET', path: '/repos/acme/app' } }]);
    await w.reader.read(OTHER, 'acme/app');
    await w.reader.read(ACCOUNT, 'acme/other');
    expect(w.calls).toHaveLength(3);
  });

  test('after the TTL it asks again, so a renamed default is protected from then on', async () => {
    let branch = 'main';
    const w = world({ reply: async () => answered(200, { default_branch: branch }) });
    expect(await w.reader.read(ACCOUNT, 'acme/app')).toBe('main');
    branch = 'next';
    expect(await w.reader.read(ACCOUNT, 'acme/app')).toBe('main');
    w.advance(DEFAULT_BRANCH_TTL_MS);
    expect(await w.reader.read(ACCOUNT, 'acme/app')).toBe('next');
    expect(w.calls).toHaveLength(2);
  });

  test('a fresh read ignores the kept answer, so a default that moved inside the TTL is the one protected', async () => {
    let branch = 'main';
    const w = world({ reply: async () => answered(200, { default_branch: branch }) });
    expect(await w.reader.read(ACCOUNT, 'acme/app')).toBe('main');
    branch = 'trunk';
    w.advance(DEFAULT_BRANCH_TTL_MS - 1);
    expect(await w.reader.read(ACCOUNT, 'acme/app')).toBe('main');
    expect(await w.reader.read(ACCOUNT, 'acme/app', { fresh: true })).toBe('trunk');
    // The fresh answer replaces the kept one for every read after it.
    expect(await w.reader.read(ACCOUNT, 'acme/app')).toBe('trunk');
    expect(w.calls).toHaveLength(2);
  });

  test('a fresh read that fails says nothing even while an older answer is still kept', async () => {
    let down = false;
    const w = world({
      reply: async () => {
        if (down) throw new Error('GitHub down');
        return answered(200, { default_branch: 'main' });
      },
    });
    expect(await w.reader.read(ACCOUNT, 'acme/app')).toBe('main');
    down = true;
    expect(await w.reader.read(ACCOUNT, 'acme/app', { fresh: true })).toBeUndefined();
    expect(await w.reader.read(ACCOUNT, 'acme/app')).toBe('main');
  });

  test('a read slower than the timeout is "cannot say", is not kept, and the next push asks again', async () => {
    let release: (answer: GitApiAnswer) => void = () => undefined;
    let first = true;
    const w = world({
      reply: () => {
        if (!first) return Promise.resolve(answered(200, { default_branch: 'main' }));
        first = false;
        return new Promise<GitApiAnswer>(done => {
          release = done;
        });
      },
    });
    const slow = w.reader.read(ACCOUNT, 'acme/app');
    w.advance(DEFAULT_BRANCH_TIMEOUT_MS - 1);
    w.advance(1);
    expect(await slow).toBeUndefined();
    release(answered(200, { default_branch: 'late' }));
    expect(await w.reader.read(ACCOUNT, 'acme/app')).toBe('main');
    expect(w.calls).toHaveLength(2);
  });

  test('a failed read, a non-200, a missing or unusable name say nothing and keep nothing', async () => {
    const replies: (() => Promise<GitApiAnswer>)[] = [
      async () => {
        throw new Error('GitHub down');
      },
      async () => answered(500, { message: 'Server Error' }),
      async () => answered(200, null),
      async () => answered(200, { default_branch: 42 }),
      async () => answered(200, { default_branch: 'has space' }),
      async () => answered(200, { default_branch: 'x'.repeat(300) }),
    ];
    const w = world({ reply: async () => await (replies.shift() as () => Promise<GitApiAnswer>)() });
    for (let i = 0; i < 6; i += 1) expect(await w.reader.read(ACCOUNT, 'acme/app')).toBeUndefined();
    expect(w.calls).toHaveLength(6);
  });

  test('a 401 is unread as signed out, a 403 or 404 as not shown: said apart, never kept, and the next push asks again', async () => {
    const statuses = [401, 403, 404];
    const w = world({
      reply: async () => {
        const status = statuses.shift();
        return status === undefined
          ? answered(200, { default_branch: 'trunk-2' })
          : answered(status, { message: 'no' });
      },
    });
    expect(await w.reader.read(ACCOUNT, 'acme/app')).toBe(UNREAD_SIGNED_OUT);
    expect(await w.reader.read(ACCOUNT, 'acme/app')).toBe(UNREAD_NOT_SHOWN);
    expect(await w.reader.read(ACCOUNT, 'acme/app')).toBe(UNREAD_NOT_SHOWN);
    expect(w.calls).toHaveLength(3);
    expect(await w.reader.read(ACCOUNT, 'acme/app')).toBe('trunk-2');
  });

  test('a 403 that GitHub says is its rate limit is a "later" (nothing said of the repository), not "not shown"', async () => {
    const limited: GitApiAnswer[] = [
      { status: 403, body: { message: 'rate limit' }, headers: { rateLimitRemaining: '0' } },
      { status: 403, body: { message: 'secondary rate limit' }, headers: { retryAfter: '60' } },
    ];
    const w = world({ reply: async () => limited.shift() as GitApiAnswer });
    expect(await w.reader.read(ACCOUNT, 'acme/app')).toBeUndefined();
    expect(await w.reader.read(ACCOUNT, 'acme/app')).toBeUndefined();
  });

  test('pushes made at the same time share one read', async () => {
    let release: (answer: GitApiAnswer) => void = () => undefined;
    const w = world({
      reply: () =>
        new Promise<GitApiAnswer>(done => {
          release = done;
        }),
    });
    const both = Promise.all([w.reader.read(ACCOUNT, 'acme/app'), w.reader.read(ACCOUNT, 'acme/app')]);
    await Promise.resolve();
    release(answered(200, { default_branch: 'main' }));
    expect(await both).toEqual(['main', 'main']);
    expect(w.calls).toHaveLength(1);
  });

  test('the memory is bounded: the oldest answer goes first, and expired ones are dropped', async () => {
    const w = world();
    for (let i = 0; i < 300; i += 1) await w.reader.read(ACCOUNT, `acme/repo-${String(i)}`);
    expect(w.calls).toHaveLength(300);
    await w.reader.read(ACCOUNT, 'acme/repo-299');
    expect(w.calls).toHaveLength(300);
    await w.reader.read(ACCOUNT, 'acme/repo-0');
    expect(w.calls).toHaveLength(301);
    w.advance(DEFAULT_BRANCH_TTL_MS + 1);
    await w.reader.read(ACCOUNT, 'acme/fresh');
    await w.reader.read(ACCOUNT, 'acme/repo-299');
    expect(w.calls).toHaveLength(303);
  });

  test('the daemon wiring reads through the account seam and the kernel clock', async () => {
    const seen: GitApiCall[] = [];
    const timers: { ms: number; run: () => void }[] = [];
    const read = defaultBranchReader(
      {
        api: async (_account, call) => {
          seen.push(call);
          return answered(200, { default_branch: 'main' });
        },
      },
      {
        nowMs: () => 5,
        after: (ms, run) => {
          timers.push({ ms: Number(ms), run });
        },
      },
    );
    expect(await read(ACCOUNT, 'acme/app')).toBe('main');
    expect(seen).toEqual([{ method: 'GET', path: '/repos/acme/app' }]);
    expect(timers[0]?.ms).toBe(DEFAULT_BRANCH_TIMEOUT_MS);
    timers[0]?.run();
  });
});

describe('a push reads the default branch fresh', () => {
  test('the default moves from main to trunk inside the cache window: the push guard protects trunk, not main', async () => {
    let branch = 'main';
    const w = world({ reply: async () => answered(200, { default_branch: branch }) });
    const refs = () => defaultBranchRefs({ defaultBranch: w.reader.read }, ACCOUNT, 'acme/app');
    expect(await refs()).toEqual({ kind: 'protect', refs: ['refs/heads/main'] });
    branch = 'trunk';
    w.advance(DEFAULT_BRANCH_TTL_MS - 1);
    expect(await refs()).toEqual({ kind: 'protect', refs: ['refs/heads/trunk'] });
  });

  test('when the fresh read fails inside the cache window the push is create-only, not guarded by the old name', async () => {
    let down = false;
    const w = world({
      reply: async () => {
        if (down) throw new Error('GitHub down');
        return answered(200, { default_branch: 'main' });
      },
    });
    const refs = () => defaultBranchRefs({ defaultBranch: w.reader.read }, ACCOUNT, 'acme/app');
    expect(await refs()).toEqual({ kind: 'protect', refs: ['refs/heads/main'] });
    down = true;
    expect(await refs()).toEqual({ kind: 'unknown', why: 'later' });
  });
});

describe('defaultBranchRefs', () => {
  const ask = (named: string | undefined | typeof UNREAD_SIGNED_OUT | typeof UNREAD_NOT_SHOWN | Error) =>
    defaultBranchRefs(
      {
        defaultBranch: async () => {
          if (named instanceof Error) throw named;
          return named;
        },
      },
      ACCOUNT,
      'acme/app',
    );

  test('the named default is protected, and anything else is unknown', async () => {
    expect(await ask('release')).toEqual({ kind: 'protect', refs: ['refs/heads/release'] });
    for (const named of [undefined, new Error('down'), 'a b', ''])
      expect(await ask(named)).toEqual({ kind: 'unknown', why: 'later' });
    expect(await ask(UNREAD_SIGNED_OUT)).toEqual({ kind: 'unknown', why: 'signed-out' });
    expect(await ask(UNREAD_NOT_SHOWN)).toEqual({ kind: 'unknown', why: 'not-shown' });
  });
});
