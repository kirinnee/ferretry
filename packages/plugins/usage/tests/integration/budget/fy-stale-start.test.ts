/**
 * The edit says what it STARTED FROM, and the view pairs limits with the etag of the same text (budget round 4, N1): a limit someone
 * lowered meanwhile never goes back up, whatever the moment: a hand edit before the watcher, a parallel save at every moment, a
 * text that is no YAML (whose etag does not move when a lowering is made). Real config service, real plugin route, real fy verb.
 */
import { expect, test } from 'bun:test';
import { ownerStanding, StandInAdmission } from '@ferretry/core-gate/contract/testing';
import { FakeFerrets } from '@ferretry/core-ferrets/contract/testing';
import { FakeVault } from '@ferretry/core-vault/contract/testing';
import { config, scopedLog, state } from '@ferretry/kernel/host';
import { fixedClock, testHost } from '@ferretry/kernel/testing';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import { fakeLogins, sampleLogin } from '@ferretry/plugin-logins/contract/testing';
import cli from '../../../cli/index.ts';
import usage from '../../../daemon/index.ts';
import manifest from '../../../manifest.ts';
import { USAGE_CONFIG } from '../../../contract/index.ts';

const PATH = '/home/fy/config/usage.yaml';
const SEED = 'budgets:\n  work:\n    daily: { hard: 20 }\n    weekly: { hard: 100 }\n';
async function world(seed = SEED) {
  const fs = state.createMemoryHostFs();
  let judge = true;
  // The REAL config service (writer, reload, etag), a caller that may loosen (the host admin).
  const files = config.createConfigFiles({
    home: '/home/fy',
    defs: (manifest as any).data.config.map((def: any) => ({ plugin: 'usage', def })),
    fs,
    clock: fixedClock('2026-12-22T12:00:00Z'),
    log: scopedLog(() => {}, 't'),
    binary: 'fy',
    judge: () => judge,
  } as any);
  await fs.writeAtomic(PATH, seed, 0o600);
  await files.reload();
  const host = await testHost({
    plugins: [usage],
    configPorts: () => files.port('usage'),
    gate: Object.assign(new StandInAdmission(() => ownerStanding()), { judgeConfigWrite: () => 'apply' as const }),
    fakes: {
      ferrets: new FakeFerrets(),
      conversation: fakeConversation(),
      logins: fakeLogins([sampleLogin('work')]),
      vault: new FakeVault(),
    },
  } as any);
  // The route REQUIRES the etag: a hand-made save of a test names none and gets the one the view carries now (fy always sends its own).
  const rawRequest = host.request.bind(host);
  (host as any).request = async (method: string, path: string, init?: any) => {
    if (method === 'PATCH' && path === '/v1/usage/budget' && init?.body !== undefined && !('etag' in init.body)) {
      const view = (await rawRequest('GET', '/v1/usage/budgets')).json() as { etag: string };
      return await rawRequest(method, path, { ...init, body: { ...init.body, etag: view.etag } });
    }
    return await rawRequest(method, path, init);
  };

  const sent: any[] = [];
  const log: string[] = [];
  let hook: ((route: string) => Promise<void>) | undefined;
  const client = {
    call: async (route: string, init: any) => {
      if (route === 'GET /v1/logins') return { logins: [{ id: 'work' }] };
      if (route === 'GET /v1/config/status') return { pending: [] };
      await hook?.(route);
      const [m, p] = route.split(' ') as [string, string];
      const r = await host.request(m, p, init?.body === undefined ? {} : { body: init.body });
      log.push(`${m} ${r.status}`);
      if (m === 'PATCH') sent.push(init.body);
      if (r.status !== 200) {
        const j: any = r.json();
        throw Object.assign(new Error(j.error), { status: r.status, code: j.code });
      }
      return r.json();
    },
    subscribe: () => () => undefined,
  };
  const out: string[] = [];
  const half = (cli as any).build({
    manifest,
    client,
    io: { out: (t: string) => out.push(t), err: (t: string) => out.push(t), isTty: false },
  });
  const fy = async (options: any) => await half.verbs['login budget']({ args: ['work'], options });
  const eff = () => JSON.stringify((files.port('usage').file(USAGE_CONFIG) as any)?.budgets?.work);
  return {
    fs,
    files,
    host,
    fy,
    out,
    sent,
    log,
    eff,
    setHook: (h: any) => (hook = h),
    setJudge: (j: boolean) => (judge = j),
  };
}

const WEEKLY_50 = '{"daily":{"hard":10},"weekly":{"hard":50}}';

test('N1a a hand edit lowers weekly to 50, then fy at once (before the watcher loads it): weekly stays 50', async () => {
  const w = await world();
  await w.fs.writeAtomic(PATH, SEED.replace('100', '50'), 0o600);
  expect(await w.fy({ 'daily-hard': '10' })).toBe(0);
  expect(w.eff()).toBe(WEEKLY_50);
  await w.host.stop();
});

test('N1b another save lowers weekly to 50 at ANY moment of fy’s read and save: weekly is never 100 afterwards', async () => {
  const bad: string[] = [];
  for (let turns = 0; turns < 40; turns += 1) {
    const w = await world();
    const other = w.host.request('PATCH', '/v1/usage/budget', {
      body: { login: 'work', budget: { daily: { hard: 20 }, weekly: { hard: 50 } } },
    });
    for (let i = 0; i < turns; i += 1) await Promise.resolve();
    await w.fy({ 'daily-hard': '10' });
    const answered = await other;
    if (answered.status === 200 && w.eff() !== WEEKLY_50) bad.push(`${turns}:${w.eff()}`);
    await w.host.stop();
  }
  expect(bad).toEqual([]);
}, 120000);

test('N1c a text that is no YAML keeps its etag while a lowering is in effect: the save that started from the old entry is a 409, retried once on the new one', async () => {
  const w = await world();
  await w.fs.writeAtomic(PATH, 'budgets: [oops\n', 0o600);
  await w.files.reload();
  let done = false;
  w.setHook(async (route: string) => {
    if (route.startsWith('PATCH') && !done) {
      done = true;
      await w.host.request('PATCH', '/v1/usage/budget', {
        body: { login: 'work', budget: { daily: { hard: 20 }, weekly: { hard: 50 } } },
      });
    }
  });
  await w.fy({ 'daily-hard': '10' });
  expect(w.log.filter(line => line.startsWith('PATCH'))).toEqual(['PATCH 409', 'PATCH 200']);
  expect(w.eff()).toBe(WEEKLY_50);
  await w.host.stop();
});

test('the route answers 409 for an edit that started from something else, for a login and for the zone, and writes nothing', async () => {
  const w = await world();
  const stale = await w.host.request('PATCH', '/v1/usage/budget', {
    body: { login: 'work', budget: { daily: { hard: 10 } }, from: { daily: { hard: 20 }, weekly: { hard: 500 } } },
  });
  expect([stale.status, (stale.json() as { code?: string }).code]).toEqual([409, 'config_conflict']);
  expect(w.eff()).toBe('{"daily":{"hard":20},"weekly":{"hard":100}}');
  const staleZone = await w.host.request('PATCH', '/v1/usage/budget', {
    body: { timeZone: 'Asia/Tokyo', from: 'UTC' },
  });
  expect(staleZone.status).toBe(409);
  // The same entry spelled in another key order IS the one in effect.
  const same = await w.host.request('PATCH', '/v1/usage/budget', {
    body: {
      login: 'work',
      budget: { daily: { hard: 10 }, weekly: { hard: 100 } },
      from: { weekly: { hard: 100 }, daily: { hard: 20 } },
    },
  });
  expect(same.status).toBe(200);
  await w.host.stop();
});

test('R3a the budget is saved, the zone gets a 409 and the read again fails: the budget WAS saved is said, in text and in JSON', async () => {
  const w = await world();
  let patches = 0;
  w.setHook(async (route: string) => {
    if (route.startsWith('PATCH')) {
      patches += 1;
      if (patches === 2)
        await w.host.request('PATCH', '/v1/usage/budget', { body: { login: 'other', budget: { daily: { hard: 7 } } } });
    } else if (patches >= 2) throw new Error('the daemon went away');
  });
  const code = await w.fy({ 'daily-hard': '15', 'time-zone': 'Asia/Tokyo' });
  expect(code).toBe(1);
  expect(w.out.join('')).toContain("work's budget is now");
  expect(w.out.join('')).toContain('The time zone was NOT saved');
  await w.host.stop();
});

test('R3b the zone gets a 409 twice after a saved budget: "the zone was not saved", never "nothing was saved"', async () => {
  const w = await world();
  let patches = 0;
  w.setHook(async (route: string) => {
    if (route.startsWith('PATCH')) {
      patches += 1;
      if (patches >= 2)
        await w.host.request('PATCH', '/v1/usage/budget', {
          body: { login: 'other', budget: { daily: { hard: 5 + patches } } },
        });
    }
  });
  expect(await w.fy({ 'daily-hard': '15', 'time-zone': 'Asia/Tokyo' })).toBe(1);
  const said = w.out.join('');
  expect(said).toContain("work's budget is now");
  expect(said).toContain('the zone was not saved');
  expect(said).not.toContain('nothing was saved');
  await w.host.stop();
});

test('R3c --json after a saved budget and a failed zone read: outcome failed, the budget kept, timeZoneOutcome failed', async () => {
  const w = await world();
  let patches = 0;
  w.setHook(async (route: string) => {
    if (route.startsWith('PATCH')) {
      patches += 1;
      if (patches === 2)
        await w.host.request('PATCH', '/v1/usage/budget', { body: { login: 'other', budget: { daily: { hard: 7 } } } });
    } else if (patches >= 2) throw new Error('the daemon went away');
  });
  await w.fy({ 'daily-hard': '15', 'time-zone': 'Asia/Tokyo', json: true });
  const out = JSON.parse(w.out.at(-1) ?? '{}') as Record<string, unknown>;
  expect(out).toMatchObject({ outcome: 'failed', budgetOutcome: 'applied', timeZoneOutcome: 'failed' });
  await w.host.stop();
});

test('N1e --json after a 409 whose read again fails: no budget is named (null), never the old one', async () => {
  const w = await world();
  let patched = false;
  w.setHook(async (route: string) => {
    if (route.startsWith('PATCH') && !patched) {
      patched = true;
      await w.host.request('PATCH', '/v1/usage/budget', {
        body: { login: 'work', budget: { daily: { hard: 20 }, weekly: { hard: 60 } } },
      });
    } else if (patched && route.startsWith('GET /v1/usage/budgets')) throw new Error('the daemon went away');
  });
  await w.fy({ 'daily-hard': '10', json: true });
  const out = JSON.parse(w.out.at(-1) ?? '{}') as Record<string, unknown>;
  expect(out).toMatchObject({ outcome: 'failed', budget: null });
  await w.host.stop();
});

const lowerWeekly = (w: Awaited<ReturnType<typeof world>>, hard: number) =>
  w.host.request('PATCH', '/v1/usage/budget', {
    body: { login: 'work', budget: { daily: { hard: 20 }, weekly: { hard } } },
  });
const lastJson = (w: Awaited<ReturnType<typeof world>>) => JSON.parse(w.out.at(-1) ?? '{}') as Record<string, any>;

test('F1d --json after a plain successful budget save names the budget the ANSWER says is in effect (daily 10), not the one read first', async () => {
  const w = await world();
  expect(await w.fy({ 'daily-hard': '10', json: true })).toBe(0);
  const out = lastJson(w);
  expect(out).toMatchObject({ outcome: 'applied', budgetOutcome: 'applied' });
  expect(out.budget?.daily?.hard).toBe(10);
  await w.host.stop();
});

test('F1a --json, the zone only: a 409, read again, saved: the budget named is what is in effect now (weekly 60), never the one read first (100)', async () => {
  const w = await world();
  let patched = false;
  w.setHook(async (route: string) => {
    if (route.startsWith('PATCH') && !patched) {
      patched = true;
      await lowerWeekly(w, 60);
    }
  });
  expect(await w.fy({ 'time-zone': 'Asia/Tokyo', json: true })).toBe(0);
  const out = lastJson(w);
  expect(out).toMatchObject({ outcome: 'applied', timeZoneOutcome: 'applied' });
  expect(out.budget?.weekly?.hard).toBe(60);
  await w.host.stop();
});

test('F1b --json, the budget 409 twice (another login moves the file each time; 50 is in effect): the old 100 is never named', async () => {
  const w = await world();
  let patches = 0;
  w.setHook(async (route: string) => {
    if (!route.startsWith('PATCH')) return;
    patches += 1;
    if (patches === 1) await lowerWeekly(w, 50);
    else
      await w.host.request('PATCH', '/v1/usage/budget', {
        body: { login: 'other', budget: { daily: { hard: 5 + patches } } },
      });
  });
  expect(await w.fy({ 'daily-hard': '10', json: true })).toBe(1);
  const out = lastJson(w);
  expect(out).toMatchObject({ outcome: 'failed' });
  expect(out.budget?.weekly?.hard).toBe(50);
  await w.host.stop();
});

test('F1c --json, the budget 409 and the read again fails, then the zone call reads fine (60 in effect): the budget is that one, never the old 100', async () => {
  const w = await world();
  let patched = false;
  let failedRead = false;
  w.setHook(async (route: string) => {
    if (route.startsWith('PATCH') && !patched) {
      patched = true;
      await lowerWeekly(w, 60);
    } else if (patched && !failedRead && route.startsWith('GET /v1/usage/budgets')) {
      failedRead = true;
      throw new Error('the daemon went away');
    }
  });
  await w.fy({ 'daily-hard': '10', 'time-zone': 'Asia/Tokyo', json: true });
  const out = lastJson(w);
  expect(out.budget?.weekly?.hard, JSON.stringify(out)).toBe(60);
  expect(out.budget?.weekly?.hard).not.toBe(100);
  await w.host.stop();
});

test('N1a the VIEW alone pairs limits and etag of the SAME text: after a hand edit, before the watcher, it gives the new limits', async () => {
  const w = await world();
  await w.fs.writeAtomic(PATH, SEED.replace('100', '50'), 0o600);
  const view = (await w.host.request('GET', '/v1/usage/budgets')).json() as {
    limits: Record<string, any>;
    etag: string;
  };
  expect(view.limits['work']?.weekly?.hard).toBe(50);
  await w.host.stop();
});

// Round 5: two budget saves OVERLAP over a text that is no YAML (its etag never moves): `from` is compared in the same turn as the
// write, so weekly stays 50 at every moment, whichever save starts first.
for (const otherFirst of [false, true])
  test(`N1d overlapping saves over a text that is no YAML, ${otherFirst ? 'the other' : 'fy'} first: weekly is never 100 afterwards`, async () => {
    const bad: number[] = [];
    for (let turns = 0; turns < 60; turns += 1) {
      const w = await world();
      await w.fs.writeAtomic(PATH, 'budgets: [oops\n', 0o600);
      await w.files.reload();
      const lower = () =>
        w.host.request('PATCH', '/v1/usage/budget', {
          body: { login: 'work', budget: { daily: { hard: 20 }, weekly: { hard: 50 } } },
        });
      const first: Promise<unknown> = otherFirst ? lower() : w.fy({ 'daily-hard': '10' });
      for (let i = 0; i < turns; i += 1) await Promise.resolve();
      await (otherFirst ? w.fy({ 'daily-hard': '10' }) : lower());
      await first;
      if (!w.eff()?.includes('"weekly":{"hard":50}')) bad.push(turns);
      await w.host.stop();
    }
    expect(bad).toEqual([]);
  }, 120000);

test('a login called "constructor" with no budget is not refused for ever: the prototype is not its entry', async () => {
  const w = await world();
  const saved = await w.host.request('PATCH', '/v1/usage/budget', {
    body: { login: 'constructor', budget: { daily: { hard: 5 } }, from: null },
  });
  expect(saved.status).toBe(200);
  await w.host.stop();
});

test('a 409 whose read again FAILS: fy never calls the old values what is in effect, it says it could not read them', async () => {
  const w = await world();
  let patches = 0;
  w.setHook(async (route: string) => {
    if (route.startsWith('PATCH')) {
      patches += 1;
      await w.host.request('PATCH', '/v1/usage/budget', {
        body: { login: 'work', budget: { daily: { hard: 20 }, weekly: { hard: 50 } } },
      });
    } else if (patches >= 1) throw new Error('the daemon went away');
  });
  expect(await w.fy({ 'daily-hard': '10' })).toBe(1);
  const said = w.out.join('');
  expect(said).toContain('Could not read what is in effect now.');
  expect(said).not.toContain('STILL');
  await w.host.stop();
});
