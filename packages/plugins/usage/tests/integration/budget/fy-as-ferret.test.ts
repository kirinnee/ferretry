/**
 * `fy login budget` run by a FERRET, over the REAL Usage route: a ferret's `GET /v1/usage/budgets` answers
 * `{budgets:[{login, paused}]}` (no limits, no etag), so the CLI reads the answer through the schemas (the owner's view, else the
 * ferret's) instead of casting it. A change is refused before anything is sent; a plain read says only what a ferret may know;
 * an answer of neither shape is a plain sentence, never a TypeError.
 */
import { expect, test } from 'bun:test';
import { FakeFerrets } from '@ferretry/core-ferrets/contract/testing';
import { ferretStanding, StandInAdmission } from '@ferretry/core-gate/contract/testing';
import { FakeVault } from '@ferretry/core-vault/contract/testing';
import { testHost } from '@ferretry/kernel/testing';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import { fakeLogins, sampleLogin } from '@ferretry/plugin-logins/contract/testing';
import cli from '../../../cli/index.ts';
import usage from '../../../daemon/index.ts';
import manifest from '../../../manifest.ts';

type Verb = (input: unknown) => Promise<number>;

/** The half over a fake client: `answer` is what `GET /v1/usage/budgets` says; every call is recorded. */
function half(
  answer: (turn: number) => unknown | Error,
  logins: readonly string[] = ['work', 'walk'],
  patch: (turn: number) => unknown = () =>
    Object.assign(new Error('conflict'), { status: 409, code: 'config_conflict' }),
) {
  const calls: string[] = [];
  const out: string[] = [];
  const err: string[] = [];
  let reads = 0;
  let patches = 0;
  const client = {
    call: async (route: string) => {
      calls.push(route);
      if (route === 'GET /v1/logins') return { logins: logins.map(id => ({ id })) };
      if (route === 'GET /v1/config/status') return { pending: [] };
      if (route === 'GET /v1/usage/budgets') {
        reads += 1;
        const said = answer(reads);
        if (said instanceof Error) throw said;
        return said;
      }
      if (route === 'PATCH /v1/usage/budget') {
        patches += 1;
        const said = patch(patches);
        if (said instanceof Error) throw said;
        return said;
      }
      throw new Error(`unexpected ${route}`);
    },
    subscribe: () => () => undefined,
  };
  const built = (cli as unknown as { build: (input: unknown) => { verbs: Record<string, Verb> } }).build({
    manifest,
    client,
    io: { out: (t: string) => out.push(t), err: (t: string) => err.push(t), isTty: false },
  });
  const verb = built.verbs['login budget'];
  if (verb === undefined) throw new Error('the usage cli half has no login budget verb');
  const fy = async (id: string, options: Record<string, unknown> = {}) => await verb({ args: [id], options });
  return { fy, calls, out, err };
}

const OWNER_VIEW = {
  budgets: [],
  limits: { work: { daily: { hard: 20 } } },
  timeZone: 'UTC',
  etag: 'e1',
};
const FERRET_VIEW = { budgets: [{ login: 'work', paused: false }] };

/** The REAL daemon half with a FERRET as the caller; the client sends every route to it and records what it was sent. */
async function ferretWorld() {
  const ferrets = new FakeFerrets();
  ferrets.add({ id: 'fy-one' as never, login: 'work' as never });
  const host = await testHost({
    plugins: [usage],
    gate: new StandInAdmission(() => ferretStanding('fy-one' as never)),
    fakes: {
      ferrets,
      conversation: fakeConversation(),
      logins: fakeLogins([sampleLogin('work'), sampleLogin('walk')]),
      vault: new FakeVault(),
    },
    config: {
      'usage.yaml': { budgets: { work: { daily: { hard: 20 } }, walk: { daily: { hard: 5 } } }, timeZone: 'UTC' },
    },
  });
  const sent: string[] = [];
  const out: string[] = [];
  const err: string[] = [];
  const client = {
    call: async (route: string, init?: { body?: unknown }) => {
      if (route === 'GET /v1/logins') return { logins: [{ id: 'work' }, { id: 'walk' }] };
      if (route === 'GET /v1/config/status') return { pending: [] };
      sent.push(route);
      const [method, path] = route.split(' ') as [string, string];
      const response = await host.request(method, path, init?.body === undefined ? {} : { body: init.body });
      if (response.status !== 200) {
        const refusal = response.json() as { code?: string; error?: string };
        throw Object.assign(new Error(refusal.error ?? JSON.stringify(refusal)), {
          status: response.status,
          code: refusal.code,
        });
      }
      return response.json();
    },
    subscribe: () => () => undefined,
  };
  const built = (cli as unknown as { build: (input: unknown) => { verbs: Record<string, Verb> } }).build({
    manifest,
    client,
    io: { out: (t: string) => out.push(t), err: (t: string) => err.push(t), isTty: false },
  });
  const verb = built.verbs['login budget'];
  if (verb === undefined) throw new Error('the usage cli half has no login budget verb');
  const fy = async (id: string, options: Record<string, unknown> = {}) => await verb({ args: [id], options });
  return { host, fy, sent, out, err };
}

const OWNER_ONLY = 'Only the owner can change a budget. Nothing was changed.';

for (const [name, options] of [
  ['--clear', { clear: true }],
  ['a level', { 'daily-hard': '10' }],
  ['--time-zone', { 'time-zone': 'Asia/Tokyo' }],
  ['--clear with --dry-run', { clear: true, 'dry-run': true }],
  ['a level with --dry-run', { 'weekly-hard': '50', 'dry-run': true }],
] as const)
  test(`a ferret running ${name} on the REAL route: nothing is sent, the owner-only sentence is said, exit 1`, async () => {
    const w = await ferretWorld();
    expect(await w.fy('work', options)).toBe(1);
    expect(w.err.join('')).toContain(OWNER_ONLY);
    expect(w.err.join('')).not.toMatch(/TypeError|undefined|hasOwn/u);
    expect(w.out.join('')).toBe('');
    expect(w.sent.filter(route => route.startsWith('PATCH'))).toEqual([]);
    await w.host.stop();
  });

test('a ferret reading its own login: paused or not, and never an amount or a limit', async () => {
  const w = await ferretWorld();
  expect(await w.fy('work')).toBe(0);
  const said = w.out.join('');
  expect(said).toContain('work: not paused');
  expect(said).not.toMatch(/\$|20|hard|daily|no budget|What it spent/u);
  expect(w.err.join('')).toBe('');
  await w.host.stop();
});

test('a ferret reading a login its ferrets do not run on: says what a ferret can see, never "no budget"', async () => {
  const w = await ferretWorld();
  expect(await w.fy('walk')).toBe(0);
  const said = w.out.join('');
  expect(said).toContain('can see only the budgeted logins its own ferrets run on');
  expect(said).not.toMatch(/no budget|\$|hard/u);
  await w.host.stop();
});

test('--json as a ferret: the same facts as valid JSON, and no invented null for the budget', async () => {
  const w = await ferretWorld();
  expect(await w.fy('work', { json: true })).toBe(0);
  expect(JSON.parse(w.out.join(''))).toEqual({ login: 'work', seen: true, paused: false });
  const other = await ferretWorld();
  expect(await other.fy('walk', { json: true })).toBe(0);
  expect(JSON.parse(other.out.join(''))).toEqual({ login: 'walk', seen: false });
  await w.host.stop();
  await other.host.stop();
});

test('a paused login is said paused (the ferret view carries only that)', async () => {
  const w = half(() => ({ budgets: [{ login: 'work', paused: true }] }));
  expect(await w.fy('work')).toBe(0);
  expect(w.out.join('')).toContain('work: paused');
});

test('an answer that fits neither view: a plain sentence and exit 1, for a read and for a change, never a TypeError', async () => {
  for (const answer of [{ nothing: 1 }, null, 'text', { budgets: 'x' }, { budgets: [{ login: 'work' }] }]) {
    for (const options of [{}, { clear: true }, { json: true }]) {
      const w = half(() => answer);
      expect(await w.fy('work', options)).toBe(1);
      expect(w.err.join('')).toContain('not one this fy understands');
      expect(w.err.join('')).toContain('longer than 64 characters');
      expect(w.err.join('')).not.toMatch(/TypeError|hasOwn/u);
      expect(w.calls.filter(route => route.startsWith('PATCH'))).toEqual([]);
    }
  }
});

test('the read after a 409 goes through the same reader: an answer of another shape is said, not thrown', async () => {
  for (const second of [FERRET_VIEW, { nothing: 1 }, null]) {
    const w = half(turn => (turn === 1 ? OWNER_VIEW : second));
    expect(await w.fy('work', { 'daily-hard': '10' })).toBe(1);
    const said = w.out.join('');
    expect(said).toContain("work's budget was NOT saved");
    expect(said).toContain('Could not read what is in effect now.');
    expect(w.calls.filter(route => route === 'GET /v1/usage/budgets')).toHaveLength(2);
  }
});

test('a budget that SAVED, then a zone call whose 409 re-read is of another shape: the saved budget is named and "Nothing was changed" is never said', async () => {
  const conflict = Object.assign(new Error('conflict'), { status: 409, code: 'config_conflict' });
  const saved = {
    outcome: 'applied',
    etag: 'e2',
    budgets: { work: { daily: { hard: 10 } } },
    timeZone: 'UTC',
    waiting: [],
    replaced: [],
    problem: false,
  };
  const w = half(
    turn => (turn === 1 ? OWNER_VIEW : { nothing: 1 }),
    ['work', 'walk'],
    turn => (turn === 1 ? saved : conflict),
  );
  expect(await w.fy('work', { 'daily-hard': '10', 'time-zone': 'Asia/Tokyo' })).toBe(1);
  const said = w.out.join('');
  expect(said).toContain("work's budget is now");
  expect(said).toContain('The time zone was NOT saved');
  expect(said).toContain('Could not read what is in effect now.');
  expect(said).not.toContain('Nothing was changed');
  expect(w.err.join('')).toBe('');
});

test('--json of the owner for a login whose spend is partial keeps the key order of the daemon answer (the answer itself, not the parsed copy)', async () => {
  // Keys written in the REVERSE of the schema's order: a parsed copy would put them back in the schema's order.
  const standing = {
    login: 'work',
    budget: { partial: true, measured: true, unpriced: 0, level: 'ok', timeZoneSet: true, timeZone: 'UTC' },
  };
  const w = half(() => ({ ...OWNER_VIEW, budgets: [standing] }));
  expect(await w.fy('work', { json: true })).toBe(0);
  const said = JSON.parse(w.out.join('')) as { standing: typeof standing };
  expect(Object.keys(said.standing.budget)).toEqual(Object.keys(standing.budget));
});

test('the owner reads through the same reader: the budget in effect, what it spent, exit 0', async () => {
  const w = half(() => OWNER_VIEW);
  expect(await w.fy('work')).toBe(0);
  expect(w.out.join('')).toContain('work: ');
  expect(w.out.join('')).toContain('What it spent');
  expect(w.err.join('')).toBe('');
});

test('the real route answers a ferret the ferret view (no limits, no etag): the fact the CLI now reads through its schema', async () => {
  const w = await ferretWorld();
  const answer = (await w.host.request('GET', '/v1/usage/budgets')).json() as Record<string, unknown>;
  expect(Object.keys(answer)).toEqual(['budgets']);
  await w.host.stop();
});
