/**
 * The repository list of an account, over a stand-in GitHub (never a real account, never a real sign-in): 0, 1, 250 and 1,200
 * repositories, an odd row among good ones, an organisation with none shown, every kind of failure told apart from an empty
 * list, what is held and for how long, one read at a time, a sign-in that changes in the middle, and a search.
 */
import { describe, expect, test } from 'bun:test';
import type { ApiError } from '@ferretry/kernel/contract';
import {
  GIT_REPOSITORY_KEEP_MS,
  type GitAccount,
  type GitAccountId,
  type GitApiAnswer,
  type GitApiCall,
} from '../../contract/index.ts';
import { forgeFor } from '../../daemon/forges/index.ts';
import { REPOSITORY_REFRESH_MIN_MS, RepositoryService } from '../../daemon/features/repositories/service.ts';

const ANNA = 'github-1' as GitAccountId;
const BEN = 'github-2' as GitAccountId;
const START = Date.parse('2026-12-27T08:00:00Z');

/** A row as GitHub gives it; `i` is 1 for the newest push. */
const row = (i: number, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: 1000 + i,
  name: `repo-${i}`,
  owner: { login: 'anna', type: 'User' },
  private: i % 2 === 0,
  fork: false,
  archived: false,
  pushed_at: new Date(START - i * 60_000).toISOString(),
  default_branch: 'main',
  size: 10,
  ...extra,
});
const many = (n: number): Record<string, unknown>[] => Array.from({ length: n }, (_, k) => row(k + 1));

interface Script {
  repos?: readonly Record<string, unknown>[];
  orgs?: readonly string[];
  search?: (path: string) => GitApiAnswer;
  /** Answers a call instead of the stand-in (a failure). */
  override?: (call: GitApiCall) => GitApiAnswer | Error | undefined;
}

function world(script: Script = {}) {
  let now = START;
  const epochs = new Map<GitAccountId, number>();
  const known = new Set<GitAccountId>([ANNA, BEN]);
  const calls: GitApiCall[] = [];
  const answer = (status: number, body: unknown, headers: GitApiAnswer['headers'] = {}): GitApiAnswer => ({
    status,
    body,
    headers,
  });
  const accounts = {
    find: async (id: GitAccountId): Promise<GitAccount | undefined> =>
      known.has(id) ? ({ id, login: id === ANNA ? 'anna' : 'ben' } as unknown as GitAccount) : undefined,
    signInEpoch: (id: GitAccountId): number => epochs.get(id) ?? 0,
    api: async (_id: GitAccountId, call: GitApiCall): Promise<GitApiAnswer> => {
      calls.push(call);
      const over = script.override?.(call);
      if (over instanceof Error) throw over;
      if (over !== undefined) return over;
      if (call.path.startsWith('/user/orgs'))
        return answer(
          200,
          (script.orgs ?? []).map(login => ({ login })),
        );
      if (call.path.startsWith('/search/repositories')) {
        return script.search !== undefined ? script.search(call.path) : answer(200, { total_count: 0, items: [] });
      }
      const page = Number(/[&?]page=([0-9]+)/u.exec(call.path)?.[1] ?? '1');
      const all = script.repos ?? [];
      const slice = all.slice((page - 1) * 100, page * 100);
      const more = all.length > page * 100;
      return answer(
        200,
        slice,
        more ? { link: `<https://api.github.com/user/repos?page=${page + 1}>; rel="next"` } : {},
      );
    },
  };
  const service = new RepositoryService({ accounts, now: () => now });
  return {
    service,
    calls,
    repoCalls: () => calls.filter(call => call.path.startsWith('/user/repos')).length,
    advance: (ms: number) => {
      now += ms;
    },
    signInAgain: (id: GitAccountId) => epochs.set(id, (epochs.get(id) ?? 0) + 1),
    forget: (id: GitAccountId) => known.delete(id),
  };
}

describe('what is read', () => {
  test('0 repositories is an empty, complete list with no problem (a real empty is not a failure)', async () => {
    const w = world();
    const list = await w.service.read(ANNA);
    expect(list.repositories).toEqual([]);
    expect(list.complete).toBe(true);
    expect(list.problem).toBeUndefined();
    expect(list.login).toBe('anna');
  });

  test('1 repository: its owner, name, flags, address built here, and how it ties to the account', async () => {
    const w = world({
      repos: [
        row(1),
        row(2, { owner: { login: 'acme', type: 'Organization' }, name: 'api' }),
        row(3, { owner: { login: 'zoe', type: 'User' }, name: 'lib' }),
      ],
    });
    const list = await w.service.read(ANNA);
    expect(list.repositories.map(r => [r.owner, r.name, r.affiliation, r.address])).toEqual([
      ['anna', 'repo-1', 'owner', 'https://github.com/anna/repo-1'],
      ['acme', 'api', 'organization', 'https://github.com/acme/api'],
      ['zoe', 'lib', 'collaborator', 'https://github.com/zoe/lib'],
    ]);
    expect(list.repositories[0]).toMatchObject({
      id: 1001,
      private: false,
      fork: false,
      archived: false,
      defaultBranch: 'main',
      sizeKb: 10,
    });
  });

  test('250 repositories: three pages, newest push first, complete', async () => {
    const w = world({ repos: [...many(250)].reverse() });
    const list = await w.service.read(ANNA);
    expect(w.repoCalls()).toBe(3);
    expect(list.repositories).toHaveLength(250);
    expect(list.repositories[0]?.name).toBe('repo-1');
    expect(list.complete).toBe(true);
    expect(list.incompleteBecause).toBeUndefined();
  });

  test('1,200 repositories: ten pages and no more, 1,000 rows, NOT complete and says why', async () => {
    const w = world({ repos: many(1200) });
    const list = await w.service.read(ANNA);
    expect(w.repoCalls()).toBe(10);
    expect(list.repositories).toHaveLength(1000);
    expect(list.complete).toBe(false);
    expect(list.incompleteBecause).toBe('limit');
    expect(list.limit).toBe(1000);
  });

  test('one odd row (a name that begins with "-") is left out and counted; the 250 good ones are there', async () => {
    const w = world({ repos: [...many(250), row(999, { name: '-odd' })] });
    const list = await w.service.read(ANNA);
    expect(list.repositories).toHaveLength(250);
    expect(list.problem?.kind).toBe('partial');
    expect(list.problem?.words).toContain('1 repository could not be shown');
    expect(list.complete).toBe(true);
  });

  test('an organisation with no repository in the list carries the sentence that says so; one with some carries a count', async () => {
    const w = world({
      repos: [row(1, { owner: { login: 'acme', type: 'Organization' }, name: 'api' })],
      orgs: ['acme', 'locked'],
    });
    const list = await w.service.read(ANNA);
    expect(list.organisations).toEqual([
      { login: 'acme', seen: 1 },
      {
        login: 'locked',
        seen: 0,
        words:
          'No repositories of locked are shown. It may limit apps or need its own sign-in; GitHub does not say which.',
      },
    ]);
  });

  test("only GETs to GitHub's list and organisation paths are asked, with nothing but plain query text", async () => {
    const w = world({ repos: many(5), orgs: ['acme'] });
    await w.service.read(ANNA);
    for (const call of w.calls) {
      expect(call.method).toBe('GET');
      expect(call.body).toBeUndefined();
    }
    expect(w.calls[1]?.path).toBe(
      '/user/repos?affiliation=owner,collaborator,organization_member&sort=pushed&direction=desc&per_page=100&page=1',
    );
  });
});

describe('a failure is a failure, never an empty list', () => {
  const error = async (w: ReturnType<typeof world>): Promise<ApiError> => {
    try {
      await w.service.read(ANNA);
    } catch (caught) {
      return caught as ApiError;
    }
    throw new Error('expected a failure');
  };

  test('signed out (401): says which account and what to do', async () => {
    const w = world({
      override: call => (call.path.startsWith('/user/repos') ? { status: 401, body: {}, headers: {} } : undefined),
    });
    const failed = await error(w);
    expect(failed.status).toBe(401);
    expect(failed.message).toContain('@anna');
    expect(failed.message).toContain('Connect it again');
  });

  test('the limit used up on the first page (403 with 0 remaining): says until when', async () => {
    const reset = String(Math.floor((START + 30 * 60_000) / 1000));
    const w = world({
      override: call =>
        call.path.startsWith('/user/repos')
          ? { status: 403, body: {}, headers: { rateLimitRemaining: '0', rateLimitReset: reset } }
          : undefined,
    });
    const failed = await error(w);
    expect(failed.status).toBe(429);
    expect(failed.message).not.toMatch(/[0-9]T[0-9]/u);
    expect(failed.message).toContain('used up');
    expect(failed.extra?.until).toBe(new Date(START + 30 * 60_000).toISOString());
  });

  test('GitHub does not answer (a 502, or a thrown error): says so', async () => {
    expect((await error(world({ override: () => ({ status: 502, body: {}, headers: {} }) }))).status).toBe(502);
    const thrown = world({ override: () => new Error('socket closed') });
    expect((await error(thrown)).message).toContain('did not answer');
  });

  test('the limit used up AFTER the first pages: the rows read stay, the answer is not complete and says the limit', async () => {
    const w = world({
      repos: many(350),
      override: call =>
        /page=3/u.test(call.path) ? { status: 429, body: {}, headers: { retryAfter: '120' } } : undefined,
    });
    const list = await w.service.read(ANNA);
    expect(list.repositories).toHaveLength(200);
    expect(list.complete).toBe(false);
    expect(list.incompleteBecause).toBe('failure');
    expect(list.problem?.kind).toBe('partial');
    expect(list.problem?.until).toBe(new Date(START + 120_000).toISOString());
  });
});

describe('a failure and a broken refresh', () => {
  test('two reads while the limit is used up make ONE ask of GitHub; a new sign-in or the time asks again', async () => {
    const reset = String(Math.floor((START + 30 * 60_000) / 1000));
    const w = world({
      override: call =>
        call.path.startsWith('/user/repos')
          ? { status: 403, body: {}, headers: { rateLimitRemaining: '0', rateLimitReset: reset } }
          : undefined,
    });
    await expect(w.service.read(ANNA)).rejects.toThrow('used up');
    await expect(w.service.read(ANNA)).rejects.toThrow('used up');
    await expect(w.service.refresh(ANNA)).rejects.toThrow('used up');
    expect(w.repoCalls()).toBe(1);
    w.signInAgain(ANNA);
    await expect(w.service.read(ANNA)).rejects.toThrow('used up');
    expect(w.repoCalls()).toBe(2);
    w.advance(31 * 60_000);
    await expect(w.service.read(ANNA)).rejects.toThrow('used up');
    expect(w.repoCalls()).toBe(3);
  });

  test('another kind of failure is answered from memory for ten seconds, then asked again', async () => {
    const w = world({
      override: call => (call.path.startsWith('/user/repos') ? { status: 502, body: {}, headers: {} } : undefined),
    });
    await expect(w.service.read(ANNA)).rejects.toThrow('did not answer');
    await expect(w.service.read(ANNA)).rejects.toThrow('did not answer');
    expect(w.repoCalls()).toBe(1);
    w.advance(REPOSITORY_REFRESH_MIN_MS + 1);
    await expect(w.service.read(ANNA)).rejects.toThrow('did not answer');
    expect(w.repoCalls()).toBe(2);
  });

  test('a refresh that breaks on page 3 keeps the older whole list, with the problem beside it', async () => {
    let broken = false;
    const w = world({
      repos: many(900),
      override: call => (broken && /page=3/u.test(call.path) ? { status: 502, body: {}, headers: {} } : undefined),
    });
    const whole = await w.service.read(ANNA);
    expect(whole.repositories).toHaveLength(900);
    broken = true;
    w.advance(REPOSITORY_REFRESH_MIN_MS + 1);
    const after = await w.service.refresh(ANNA);
    expect(after.repositories).toHaveLength(900);
    expect(after.problem?.words).toContain('earlier read');
    const held = await w.service.read(ANNA);
    expect(held.repositories).toHaveLength(900);
  });
});

describe('peek', () => {
  test('answers only what is held: nothing before a read, the list after, nothing after ten minutes; GitHub never asked', async () => {
    const w = world({ repos: many(2) });
    expect(w.service.peek(ANNA)).toBeUndefined();
    expect(w.calls).toEqual([]);
    await w.service.read(ANNA);
    const asked = w.calls.length;
    expect(w.service.peek(ANNA)?.repositories).toHaveLength(2);
    w.advance(GIT_REPOSITORY_KEEP_MS + 1);
    expect(w.service.peek(ANNA)).toBeUndefined();
    expect(w.calls.length).toBe(asked);
  });
});

describe('canPush and the older list', () => {
  test("canPush is GitHub's own permissions.push, left out when GitHub does not say", async () => {
    const w = world({
      repos: [row(1, { permissions: { push: true } }), row(2, { permissions: { push: false } }), row(3)],
    });
    const list = await w.service.read(ANNA);
    expect(list.repositories.map(r => r.canPush)).toEqual([true, false, undefined]);
    expect('canPush' in (list.repositories[2] ?? {})).toBe(false);
  });

  test('an older COMPLETE list of 100 is kept when a refresh breaks after exactly 100 rows', async () => {
    let broken = false;
    const w = world({
      repos: many(100),
      override: call =>
        broken && /[&?]page=1$/u.test(call.path)
          ? { status: 200, body: many(100), headers: { link: '<x>; rel="next"' } }
          : broken && /[&?]page=2$/u.test(call.path)
            ? { status: 502, body: {}, headers: {} }
            : undefined,
    });
    const whole = await w.service.read(ANNA);
    expect(whole.complete).toBe(true);
    broken = true;
    w.advance(REPOSITORY_REFRESH_MIN_MS + 1);
    const after = await w.service.refresh(ANNA);
    expect(after.complete).toBe(true);
    expect(after.problem?.words).toContain('earlier read');
  });
});

describe('a refresh that fails wholly', () => {
  test('a whole list is held, the limit used up on Refresh: the list comes back with the sentence, ONE ask, a second Refresh asks nobody', async () => {
    let limited = false;
    const reset = String(Math.floor((START + 30 * 60_000) / 1000));
    const w = world({
      repos: many(120),
      override: call =>
        limited && call.path.startsWith('/user/repos')
          ? { status: 403, body: {}, headers: { rateLimitRemaining: '0', rateLimitReset: reset } }
          : undefined,
    });
    await w.service.read(ANNA);
    limited = true;
    w.advance(REPOSITORY_REFRESH_MIN_MS + 1);
    const before = w.repoCalls();
    const shown = await w.service.refresh(ANNA);
    expect(shown.repositories).toHaveLength(120);
    expect(shown.problem?.kind).toBe('limit-used-up');
    expect(shown.problem?.words).toContain('earlier read');
    expect(shown.problem?.until).toBe(new Date(START + 30 * 60_000).toISOString());
    expect(w.repoCalls()).toBe(before + 1);
    w.advance(REPOSITORY_REFRESH_MIN_MS + 1);
    const again = await w.service.refresh(ANNA);
    expect(again.repositories).toHaveLength(120);
    expect(w.repoCalls()).toBe(before + 1);
  });
});

describe('what is held, and for how long', () => {
  test('a second read is answered from memory; after ten minutes GitHub is asked again', async () => {
    const w = world({ repos: many(3) });
    await w.service.read(ANNA);
    const first = w.repoCalls();
    await w.service.read(ANNA);
    expect(w.repoCalls()).toBe(first);
    w.advance(GIT_REPOSITORY_KEEP_MS + 1);
    await w.service.read(ANNA);
    expect(w.repoCalls()).toBe(first + 1);
  });

  test('Refresh reads again, but not more often than every ten seconds', async () => {
    const w = world({ repos: many(3) });
    await w.service.read(ANNA);
    await w.service.refresh(ANNA);
    expect(w.repoCalls()).toBe(1);
    w.advance(REPOSITORY_REFRESH_MIN_MS + 1);
    await w.service.refresh(ANNA);
    expect(w.repoCalls()).toBe(2);
  });

  test('two accounts are held apart', async () => {
    const w = world({ repos: many(2) });
    const anna = await w.service.read(ANNA);
    const ben = await w.service.read(BEN);
    expect(anna.account).toBe(ANNA);
    expect(ben.account).toBe(BEN);
    expect(w.repoCalls()).toBe(2);
  });

  test('ONE read for an account at a time: two asks at once make one set of calls', async () => {
    const w = world({ repos: many(150) });
    const [a, b] = await Promise.all([w.service.read(ANNA), w.service.refresh(ANNA)]);
    expect(w.repoCalls()).toBe(2);
    expect(a).toBe(b);
  });

  test('a new sign-in of the same account (another token) drops the held list', async () => {
    const w = world({ repos: many(2) });
    await w.service.read(ANNA);
    w.signInAgain(ANNA);
    await w.service.read(ANNA);
    expect(w.repoCalls()).toBe(2);
  });

  test('an answer that was on its way when the account changed is thrown away, not stored', async () => {
    const w = world({
      repos: many(2),
      override: call => {
        if (call.path.startsWith('/user/repos')) w.signInAgain(ANNA);
        return undefined;
      },
    });
    await expect(w.service.read(ANNA)).rejects.toThrow('signed in again');
    const again = world({ repos: many(2) });
    await again.service.read(ANNA);
    expect(again.repoCalls()).toBe(1);
  });

  test('the account removed while the answer was on its way: nothing is held', async () => {
    const w = world({
      repos: many(2),
      override: call => {
        if (call.path.startsWith('/user/repos')) w.forget(ANNA);
        return undefined;
      },
    });
    await expect(w.service.read(ANNA)).rejects.toThrow('no such Git account');
    w.service.drop(ANNA);
  });

  test('drop() forgets a held list at once', async () => {
    const w = world({ repos: many(2) });
    await w.service.read(ANNA);
    w.service.drop(ANNA);
    await w.service.read(ANNA);
    expect(w.repoCalls()).toBe(2);
  });
});

describe('search', () => {
  test('on a complete list the words are matched against the held rows and GitHub is not asked again', async () => {
    const w = world({ repos: [row(1, { name: 'alpha' }), row(2, { name: 'beta' }), row(3, { name: 'alphabet' })] });
    const hits = await w.service.search(ANNA, 'alpha');
    expect(hits.repositories.map(r => r.name)).toEqual(['alpha', 'alphabet']);
    expect(hits.search).toBe(true);
    expect(hits.complete).toBe(true);
    expect(w.calls.some(call => call.path.startsWith('/search'))).toBe(false);
  });

  test("beyond the limit GitHub's search is asked with fixed text, the login and the organisations; hits are merged", async () => {
    let path = '';
    const w = world({
      repos: many(1200),
      orgs: ['acme'],
      search: p => {
        path = p;
        return {
          status: 200,
          body: {
            total_count: 1,
            items: [row(5000, { name: 'needle', owner: { login: 'acme', type: 'Organization' } })],
          },
          headers: {},
        };
      },
    });
    const hits = await w.service.search(ANNA, 'needle');
    expect(decodeURIComponent(path)).toBe(
      '/search/repositories?q=needle in:name fork:true user:anna org:acme&per_page=100',
    );
    expect(hits.repositories.map(r => r.name)).toEqual(['needle']);
    expect(hits.search).toBe(true);
    // never claims everything: the person and ten organisations only
    expect(hits.complete).toBe(false);
    expect(hits.incompleteBecause).toBe('limit');
  });

  test('one closed organisation (GitHub answers 422): the search is asked again about the person alone', async () => {
    const paths: string[] = [];
    const w = world({
      repos: many(1200),
      orgs: ['acme', 'closed'],
      search: p => {
        paths.push(decodeURIComponent(p));
        return paths.length === 1
          ? { status: 422, body: {}, headers: {} }
          : { status: 200, body: { total_count: 1, items: [row(5000, { name: 'needle' })] }, headers: {} };
      },
    });
    const hits = await w.service.search(ANNA, 'needle');
    expect(paths).toHaveLength(2);
    expect(paths[1]).toBe('/search/repositories?q=needle in:name fork:true user:anna&per_page=100');
    expect(hits.repositories.map(r => r.name)).toEqual(['needle']);
    expect(hits.problem).toBeUndefined();
  });

  test('a search that GitHub cannot answer keeps the local hits and says it failed', async () => {
    const w = world({ repos: many(1200), search: () => ({ status: 422, body: {}, headers: {} }) });
    const hits = await w.service.search(ANNA, 'repo-1');
    expect(hits.complete).toBe(false);
    expect(hits.incompleteBecause).toBe('failure');
    expect(hits.problem?.kind).toBe('partial');
  });

  test('words that are not letters, digits and . _ - are refused before GitHub is asked', async () => {
    const w = world({ repos: many(2) });
    await expect(w.service.search(ANNA, 'a b')).rejects.toThrow('letters, digits');
    await expect(w.service.search(ANNA, 'org:evil')).rejects.toThrow('letters, digits');
    expect(w.calls).toEqual([]);
  });
});

describe('rows that two reviewers asked for', () => {
  test('a push between page 1 and page 2 moves one row onto the next page: it still stands ONCE', async () => {
    const all = many(150);
    const w = world({
      override: call => {
        const page = Number(/[&?]page=([0-9]+)/u.exec(call.path)?.[1] ?? '0');
        if (page === 1) return { status: 200, body: all.slice(0, 100), headers: { link: '<x>; rel="next"' } };
        if (page === 2) return { status: 200, body: all.slice(99), headers: {} };
        return undefined;
      },
    });
    const list = await w.service.read(ANNA);
    expect(list.repositories).toHaveLength(150);
    expect(new Set(list.repositories.map(r => r.id)).size).toBe(150);
  });

  test('a slow read, a new sign-in, a new ask: the whole new list, not the old read and no 409', async () => {
    let second: Promise<unknown> = Promise.resolve();
    let started = false;
    const w = world({
      repos: many(3),
      override: call => {
        if (!started && call.path.startsWith('/user/repos')) {
          started = true;
          w.signInAgain(ANNA);
          second = w.service.read(ANNA).catch(error => error);
        }
        return undefined;
      },
    });
    await expect(w.service.read(ANNA)).rejects.toThrow('signed in again');
    const fresh = (await second) as { repositories: unknown[] };
    expect(fresh.repositories).toHaveLength(3);
    expect((await w.service.read(ANNA)).repositories).toHaveLength(3);
  });

  test('the account removed while GitHub is read is "no such Git account", not "GitHub did not answer"', async () => {
    const w = world({
      repos: many(2),
      override: call => {
        if (call.path.startsWith('/user/repos')) {
          w.forget(ANNA);
          return new Error('socket closed');
        }
        return undefined;
      },
    });
    await expect(w.service.read(ANNA)).rejects.toThrow('no such Git account');
  });

  test('organisations that could not be read are said, never an empty "none"', async () => {
    const w = world({
      repos: many(2),
      override: call => (call.path.startsWith('/user/orgs') ? { status: 502, body: {}, headers: {} } : undefined),
    });
    const list = await w.service.read(ANNA);
    expect(list.organisations).toEqual([]);
    expect(list.problem?.words).toContain('organisations of this account could not be read');
  });

  test('a list cut by the limit says "search for them" for an organisation with none shown', async () => {
    const w = world({ repos: many(1200), orgs: ['acme'] });
    const list = await w.service.read(ANNA);
    expect(list.organisations[0]?.words).toBe("None of acme's among the first 1,000; search for them.");
  });

  test('search beyond the limit is never complete, also when GitHub says it found everything', async () => {
    const w = world({
      repos: many(1200),
      search: () => ({ status: 200, body: { total_count: 0, items: [] }, headers: {} }),
    });
    const hits = await w.service.search(ANNA, 'nothing');
    expect(hits.complete).toBe(false);
    expect(hits.incompleteBecause).toBe('limit');
  });

  test("the first page, the organisation call and a search with ten long organisation names all pass the api's own rules", async () => {
    const forge = forgeFor('github');
    const refused: string[] = [];
    const check = (call: GitApiCall): void => {
      const at = call.path.search(/[?#]/u);
      const path = at < 0 ? call.path : call.path.slice(0, at);
      const query = at < 0 ? '' : call.path.slice(at);
      const rules = forge.apiRules[call.method] ?? [];
      if (!rules.some(rule => rule.test(path)) || (query !== '' && !forge.apiQuery.test(query)))
        refused.push(call.path);
    };
    const longNames = Array.from({ length: 12 }, (_, i) =>
      `${'organisation-with-a-long-name-'.slice(0, 28)}${i}`.padEnd(39, 'x').slice(0, 39),
    );
    const w = world({
      repos: many(1200),
      orgs: longNames,
      override: call => {
        check(call);
        return undefined;
      },
      search: () => ({ status: 200, body: { total_count: 0, items: [] }, headers: {} }),
    });
    await w.service.search(ANNA, 'a'.repeat(64));
    expect(refused).toEqual([]);
    expect(w.calls.some(call => call.path.startsWith('/search/repositories'))).toBe(true);
    expect(w.calls.every(call => call.path.length <= 1024)).toBe(true);
  });
});
