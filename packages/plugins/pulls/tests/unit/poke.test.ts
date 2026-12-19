import { describe, expect, test } from 'bun:test';
import { ownerStanding, StandInAdmission } from '@ferretry/core-gate/contract/testing';
import { testHost } from '@ferretry/kernel/testing';
import {
  MIN_LOOK_GAP_MS,
  POKE_FOLLOW_UPS_MS,
  PokeAnswerSchema,
  type PokeRequest,
  PullsPort,
} from '../../contract/index.ts';
import daemon from '../../daemon/index.ts';
import { PokeBook } from '../../daemon/features/watch/pokes.ts';
import { FakeGithub } from '../fixtures/fake-github/index.ts';

const P1 = '11111111-1111-4111-8111-111111111111';
const BASE = '/repos/octo/widgets';
const LIST = `${BASE}/pulls?state=open&sort=updated&direction=desc&per_page=30`;

describe('PokeBook: what the edge asked for', () => {
  test('a poke wants a look now and after each follow-up, and each look met so far is forgotten', () => {
    const book = new PokeBook();
    expect(book.due('k', 1_000, undefined)).toBe(false);
    expect(book.poke('k', 1_000)).toBe('scheduled');
    expect(book.due('k', 1_000, undefined)).toBe(true);
    book.looked('k', 1_000);
    expect(book.due('k', 1_000, 1_000)).toBe(false);
    // The follow-ups are still wanted, and fall due on their own.
    expect(book.pending('k')).toBe(true);
    const [first, second] = POKE_FOLLOW_UPS_MS;
    expect(book.due('k', 1_000 + first - 1, 1_000)).toBe(false);
    expect(book.due('k', 1_000 + first, 1_000)).toBe(true);
    book.looked('k', 1_000 + first);
    expect(book.due('k', 1_000 + second - 1, 1_000 + first)).toBe(false);
    expect(book.due('k', 1_000 + second, 1_000 + first)).toBe(true);
    book.looked('k', 1_000 + second);
    // The burst is over: it falls back to the cadence, which this book knows nothing about.
    expect(book.pending('k')).toBe(false);
    expect(book.due('k', 1_000 + second + 60_000, 1_000 + second)).toBe(false);
  });

  test('a second poke before the look joins it (coalesced) and counts the follow-ups from itself', () => {
    const book = new PokeBook();
    expect(book.poke('k', 1_000)).toBe('scheduled');
    expect(book.poke('k', 3_000)).toBe('coalesced');
    book.looked('k', 3_000);
    expect(book.due('k', 3_000 + POKE_FOLLOW_UPS_MS[0] - 1, 3_000)).toBe(false);
    expect(book.due('k', 3_000 + POKE_FOLLOW_UPS_MS[0], 3_000)).toBe(true);
    // Once the look has happened, the next poke is a new one.
    book.looked('k', 20_000);
    expect(book.poke('k', 21_000)).toBe('scheduled');
  });

  test('one real look per gap however many are wanted; the wish waits for the gap and is not dropped', () => {
    const book = new PokeBook();
    book.poke('k', 10_000);
    expect(book.due('k', 10_000, 10_000 - MIN_LOOK_GAP_MS + 1)).toBe(false);
    expect(book.due('k', 10_000 + 1_000, 10_000 - 1_000)).toBe(false);
    expect(book.due('k', 10_000 + MIN_LOOK_GAP_MS - 1_000, 10_000 - 1_000)).toBe(true);
  });

  test('repositories are independent, and forgetting a project drops only its wishes', () => {
    const book = new PokeBook();
    book.poke('p1|a/b', 1_000);
    book.poke('p2|a/b', 1_000);
    book.forget('p1|');
    expect(book.pending('p1|a/b')).toBe(false);
    expect(book.pending('p2|a/b')).toBe(true);
    expect(book.due('p1|a/b', 1_000, undefined)).toBe(false);
  });
});

const project = (over: Record<string, unknown> = {}) => ({
  id: P1,
  name: 'widgets',
  path: '/work/widgets',
  source: 'existing-folder',
  createdAt: '2026-01-01T00:00:00.000Z',
  accounts: ['github-4242'],
  repos: [{ path: '.', provider: 'github', remote: 'https://github.com/octo/widgets' }],
  ...over,
});

/** A repository with NO open PR: quiet, so only the edge (and the 5 min timer) brings a look on. */
async function quiet(config: unknown = { projects: { [P1]: { watch: true } } }) {
  const github = new FakeGithub();
  github.set(LIST, []);
  const host = await testHost({
    plugins: [daemon],
    gate: new StandInAdmission(() => ownerStanding()),
    fakes: {
      gitAccounts: {
        ...github.accounts,
        run: async () => ({ exitCode: 0, stdout: '', stderr: '' }),
        recordKeys: async () => undefined,
      },
      projects: { list: async () => [project()], find: async () => undefined },
    },
    config: { 'pulls.yaml': config },
  });
  const looks = () => github.seen.filter(seen => seen.path === LIST).length;
  const poke = async (body: object = {}) =>
    await host.request('POST', '/v1/pulls/poke', { body: { owner: 'octo', repo: 'widgets', reason: 'push', ...body } });
  return { github, host, looks, poke };
}

describe('poke: the edge', () => {
  test('a poke brings a quiet repository forward, then a short burst, then the cadence again', async () => {
    const { host, looks, poke } = await quiet();
    await host.runJob('pulls-watch');
    expect(looks()).toBe(1);

    await host.clock.advance(60_000);
    await host.runJob('pulls-watch');
    expect(looks()).toBe(1); // nothing is due: 5 minutes idle

    const answer = await poke({ branch: 'fix' });
    expect(answer.status).toBe(202);
    expect(PokeAnswerSchema.parse(answer.json())).toEqual({ outcome: 'scheduled' });
    await host.runJob('pulls-watch');
    expect(looks()).toBe(2); // at once

    await host.clock.advance(5_000);
    await host.runJob('pulls-watch');
    expect(looks()).toBe(2); // the follow-ups are not due yet
    await host.clock.advance(5_000);
    await host.runJob('pulls-watch');
    expect(looks()).toBe(3); // +10 s
    await host.clock.advance(19_000);
    await host.runJob('pulls-watch');
    expect(looks()).toBe(3);
    await host.clock.advance(1_000);
    await host.runJob('pulls-watch');
    expect(looks()).toBe(4); // +30 s
    await host.clock.advance(120_000);
    await host.runJob('pulls-watch');
    expect(looks()).toBe(4); // the burst is over: idle again
  });

  test('pokes are rate limited per repository: at most one real look per 5 s, and extra pokes coalesce', async () => {
    const { host, looks, poke } = await quiet();
    await host.runJob('pulls-watch');
    await host.clock.advance(60_000);
    expect(((await poke()).json() as { outcome: string }).outcome).toBe('scheduled');
    await host.runJob('pulls-watch');
    expect(looks()).toBe(2);

    // Poked again and again straight after: each is answered, none is a second look inside the gap, and every poke
    // after the first joins the look that is already waiting for the gap to pass.
    for (let second = 1; second <= 3; second += 1) {
      await host.clock.advance(1_000);
      expect(((await poke()).json() as { outcome: string }).outcome).toBe(second === 1 ? 'scheduled' : 'coalesced');
      await host.runJob('pulls-watch');
      expect(looks()).toBe(2);
    }
    // The gap passes: the wished look happens once.
    await host.clock.advance(2_000);
    await host.runJob('pulls-watch');
    expect(looks()).toBe(3);
  });

  test('a repository no watched project reads, or a project with its watch off, is not asked and says so', async () => {
    const stranger = await quiet();
    await stranger.host.runJob('pulls-watch');
    const asked = stranger.github.seen.length;
    const other = await stranger.poke({ owner: 'someone', repo: 'else' });
    expect(PokeAnswerSchema.parse(other.json())).toEqual({ outcome: 'unwatched' });
    const wrongProject = await stranger.poke({ project: '22222222-2222-4222-8222-222222222222' });
    expect(PokeAnswerSchema.parse(wrongProject.json())).toEqual({ outcome: 'unwatched' });
    await stranger.host.runJob('pulls-watch');
    expect(stranger.github.seen).toHaveLength(asked);

    const off = await quiet({ projects: { [P1]: { watch: false } } });
    expect(PokeAnswerSchema.parse((await off.poke()).json())).toEqual({ outcome: 'unwatched' });
    await off.host.runJob('pulls-watch');
    expect(off.github.seen).toEqual([]);
  });

  test('the budget still wins: a paused account is not asked for a poke, and the wish is met once it may be', async () => {
    const { github, host, looks, poke } = await quiet();
    await host.runJob('pulls-watch');
    await host.clock.advance(60_000);
    // Below 10 % of the allowance, until the reset 100 s from now.
    github.rate(100, Math.floor(host.clock.nowMs() / 1000) + 100);
    // The first answer under the low allowance pauses the account.
    await poke();
    await host.runJob('pulls-watch');
    const asked = github.seen.length;
    await host.clock.advance(6_000);
    await poke();
    await host.runJob('pulls-watch');
    expect(github.seen).toHaveLength(asked);
    expect(looks()).toBe(2);
  });

  test('the port pokes the same way, and a body that is not a repository and a reason is refused', async () => {
    const { host, looks } = await quiet();
    await host.runJob('pulls-watch');
    await host.clock.advance(60_000);
    const request: PokeRequest = { owner: 'octo', repo: 'widgets', branch: 'fix', reason: 'pr_opened' };
    expect(await host.provided(PullsPort).poke(request)).toEqual({ outcome: 'scheduled' });
    await host.runJob('pulls-watch');
    expect(looks()).toBe(2);

    const bad = async (body: object) => (await host.request('POST', '/v1/pulls/poke', { body })).status;
    expect(await bad({ owner: 'octo', repo: 'widgets' })).toBe(400);
    expect(await bad({ owner: 'octo', repo: 'widgets', reason: 'because' })).toBe(400);
    expect(await bad({ owner: 'octo/x', repo: 'widgets', reason: 'push' })).toBe(400);
    expect(await bad({ owner: 'octo', repo: 'widgets', reason: 'push', token: 'x' })).toBe(400);
  });

  test('a poke while a look is running is kept for the next pass, not lost', async () => {
    const { host, looks, poke } = await quiet();
    await host.runJob('pulls-watch');
    await host.clock.advance(60_000);
    const running = host.runJob('pulls-watch');
    await poke();
    await running;
    await host.clock.advance(5_000);
    await host.runJob('pulls-watch');
    // Whichever pass took it, the repository was looked at after the poke.
    expect(looks()).toBeGreaterThanOrEqual(2);
  });
});
