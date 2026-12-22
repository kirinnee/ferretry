/**
 * `fy login budget` over the REAL plugin and its real route: "in effect" is what the kernel says is in effect (the file's
 * version), never the meter's last measurement. A budget just lowered must not go back up because the meter has not finished
 * a tick (rosemary's/chere's review B1, reproduced a to d).
 */
import { expect, test } from 'bun:test';
import { ownerStanding, StandInAdmission } from '@ferretry/core-gate/contract/testing';
import { FakeFerrets } from '@ferretry/core-ferrets/contract/testing';
import { FakeVault } from '@ferretry/core-vault/contract/testing';
import { testHost } from '@ferretry/kernel/testing';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import { fakeLogins, sampleLogin } from '@ferretry/plugin-logins/contract/testing';
import cli from '../../../cli/index.ts';
import usage from '../../../daemon/index.ts';
import manifest from '../../../manifest.ts';

async function world(readMs: number, over: { interfere?: number; judge?: 'apply' | 'hold' } = {}) {
  const ferrets = new FakeFerrets();
  ferrets.add({ id: 'fy-one' as never, login: 'work' as never });
  const real = ferrets.turnUsage.bind(ferrets);
  // One ferret on the login whose transcript takes `readMs` to read: the meter's tick is that slow.
  (ferrets as unknown as { turnUsage: unknown }).turnUsage = async (...args: unknown[]) => {
    await Bun.sleep(readMs);
    return await (real as (...a: unknown[]) => unknown)(...args);
  };
  const host = await testHost({
    plugins: [usage],
    gate: Object.assign(new StandInAdmission(() => ownerStanding()), {
      judgeConfigWrite: () => over.judge ?? ('apply' as const),
    }),
    fakes: {
      ferrets,
      conversation: fakeConversation(),
      logins: fakeLogins([sampleLogin('work')]),
      vault: new FakeVault(),
    },
    config: { 'usage.yaml': { budgets: { work: { daily: { hard: 20 }, weekly: { hard: 100 } } }, timeZone: 'UTC' } },
  });
  // The route REQUIRES the etag: a hand-made save of a test names none and gets the one the view carries now (fy always sends its own).
  const rawRequest = host.request.bind(host);
  (host as any).request = async (method: string, path: string, init?: any) => {
    if (method === 'PATCH' && path === '/v1/usage/budget' && init?.body !== undefined && !('etag' in init.body)) {
      const view = (await rawRequest('GET', '/v1/usage/budgets')).json() as { etag: string };
      return await rawRequest(method, path, { ...init, body: { ...init.body, etag: view.etag } });
    }
    return await rawRequest(method, path, init);
  };

  const sent: Record<string, unknown>[] = [];
  const answers: { budgets: Record<string, { daily?: { hard?: number }; weekly?: { hard?: number } }> }[] = [];
  const client = {
    call: async (route: string, init?: { body?: unknown }) => {
      if (route === 'GET /v1/logins') return { logins: [{ id: 'work' }] };
      if (route === 'GET /v1/config/status') return { pending: [] };
      const [method, path] = route.split(' ') as [string, string];
      if (method === 'PATCH') {
        // Somebody else saves the same login between this call's read and its save: the etag it carries is then stale.
        if ((over.interfere ?? 0) > 0) {
          over.interfere = (over.interfere ?? 0) - 1;
          const turn = 40 + (over.interfere ?? 0);
          await host.request('PATCH', '/v1/usage/budget', {
            body: { login: 'work', budget: { daily: { hard: 20 }, weekly: { hard: turn } } },
          });
        }
        sent.push(init?.body as Record<string, unknown>);
      }
      const response = await host.request(method, path, init?.body === undefined ? {} : { body: init.body });
      if (response.status !== 200) {
        const refusal = response.json() as { code?: string; error?: string };
        throw Object.assign(new Error(refusal.error ?? JSON.stringify(refusal)), {
          status: response.status,
          code: refusal.code,
        });
      }
      const json = response.json();
      if (method === 'PATCH') answers.push(json as never);
      return json;
    },
    subscribe: () => () => undefined,
  };
  const out: string[] = [];
  const half = (
    cli as unknown as { build: (input: unknown) => { verbs: Record<string, (i: unknown) => Promise<number>> } }
  ).build({ manifest, client, io: { out: (t: string) => out.push(t), err: (t: string) => out.push(t), isTty: false } });
  const fy = async (options: Record<string, unknown>) => await half.verbs['login budget']!({ args: ['work'], options });
  /** The login's limits IN EFFECT afterwards: what the last save's answer says (the version in effect, never the text or the meter). */
  const effective = async () => answers.at(-1)?.budgets['work'];
  return { host, fy, out, sent, effective, over };
}

for (const ms of [0, 300])
  test(`a) two fy calls one right after the other (transcript read ${ms} ms): the second keeps what the first lowered`, async () => {
    const w = await world(ms);
    await w.host.runJob('usage-budget');
    expect(await w.fy({ 'weekly-hard': '50' })).toBe(0);
    expect(await w.fy({ 'daily-hard': '10' })).toBe(0);
    const entry = await w.effective();
    expect(entry?.weekly?.hard, 'weekly stays lowered').toBe(50);
    expect(entry?.daily?.hard).toBe(10);
    // The second call sent the weekly limit IN EFFECT (50), and the etag it read.
    expect(w.sent.at(-1)).toMatchObject({ login: 'work', budget: { weekly: { hard: 50 }, daily: { hard: 10 } } });
    expect(typeof w.sent.at(-1)?.['etag']).toBe('string');
    await w.host.stop();
  });

test('b) right after a start, before the first measurement is done: the login’s other limits are kept, not removed', async () => {
  const w = await world(300);
  expect(await w.fy({ 'daily-hard': '10' })).toBe(0);
  const entry = await w.effective();
  expect(entry?.weekly?.hard, 'the weekly limit is still there').toBe(100);
  expect(entry?.daily?.hard).toBe(10);
  await w.host.stop();
});

test('a 409: fy reads again ONCE and applies only the fields the person named to the NEW values', async () => {
  const w = await world(0, { interfere: 1 });
  expect(await w.fy({ 'daily-hard': '10' })).toBe(0);
  // Somebody lowered weekly to 40 meanwhile: it stays 40 (not 100, not what fy first read), the daily limit is the person's 10.
  const entry = await w.effective();
  expect(entry?.daily?.hard).toBe(10);
  expect(entry?.weekly?.hard).toBe(40);
  expect(w.sent).toHaveLength(2);
  expect(w.sent[1]?.['etag']).not.toBe(w.sent[0]?.['etag']);
  await w.host.stop();
});

test('a second 409 is said, nothing is saved, and the exit code is 1', async () => {
  const w = await world(0, { interfere: 2 });
  expect(await w.fy({ 'daily-hard': '10' })).toBe(1);
  expect(w.out.join('')).toContain('changed twice while it was being saved; nothing was saved');
  expect(w.out.join('')).toContain("work's budget is STILL");
  await w.host.stop();
});

test('B3) --json ALWAYS has outcome, waiting, replaced and problem: for a saved call, a held one and a failed zone call', async () => {
  const saved = await world(0);
  await saved.fy({ 'daily-hard': '10', json: true });
  const done = JSON.parse(saved.out.at(-1) ?? '{}') as Record<string, unknown>;
  expect(done).toMatchObject({ outcome: 'applied', waiting: [], replaced: [], problem: false });
  await saved.host.stop();

  const held = await world(0, { judge: 'hold' });
  expect(await held.fy({ 'daily-hard': '40', 'time-zone': 'Asia/Tokyo', json: true })).toBe(1);
  const both = JSON.parse(held.out.at(-1) ?? '{}') as Record<string, unknown>;
  expect(both['outcome']).toBe('pending');
  expect(both['timeZoneOutcome']).toBe('pending');
  // The ZONE's answer is the last one: what waits afterwards is said, not an empty list.
  expect((both['waiting'] as string[]).length).toBeGreaterThan(0);
  expect(both).toHaveProperty('replaced');
  expect(both).toHaveProperty('problem');
  await held.host.stop();

  const failing = await world(0, { interfere: 5 });
  expect(await failing.fy({ 'time-zone': 'Asia/Tokyo', json: true })).toBe(1);
  const failed = JSON.parse(failing.out.at(-1) ?? '{}') as Record<string, unknown>;
  expect(failed).toMatchObject({
    outcome: 'failed',
    waiting: [],
    replaced: [],
    problem: false,
    timeZoneOutcome: 'failed',
  });
  await failing.host.stop();
});
