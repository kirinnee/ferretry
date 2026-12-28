/**
 * REMOVING A LOGIN ASKS, end to end through the host's config port: a budget may count on the login, and its file cannot see one. A paired
 * device is asked for one passkey before anything is written, a ferret is refused, and somebody at the machine is let through. Only a
 * device that takes back its own fresh add is not asked. Every name is made up.
 */
import { FakeFerrets } from '@ferretry/core-ferrets/contract/testing';
import {
  FakeGate,
  ferretStanding,
  governedDeviceStanding,
  ownerStanding,
  StandInAdmission,
} from '@ferretry/core-gate/contract/testing';
import { afterEach, describe, expect, test } from 'bun:test';
import type { ConfigWriteJudgement } from '@ferretry/kernel/contract';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import { type TestHost, testHost } from '@ferretry/kernel/testing';
import { type LoginBudgets, LoginsBudget, LoginsUsedBy } from '../../../contract/index.ts';
import daemon from '../../../daemon/index.ts';
import { emptyVault } from '../../support/fake-vault.ts';

const base = { version: '5.0.0', api: 5, core: false } as const;
const runtimes = implementDaemon(
  definePlugin({
    ...base,
    id: 'runtimes',
    title: 'Runtimes',
    kinds: ['runtime'],
    hooks: { takes: [{ hook: LoginsUsedBy, key: 'runtimes' }] },
  }),
  { build: () => ({ hooks: { 'logins.used-by:runtimes': { of: () => [] } } }) as never },
);
/** A plugin standing where Usage stands. */
const usage = (names: LoginBudgets['names']) =>
  implementDaemon(
    definePlugin({
      ...base,
      id: 'usage',
      title: 'Usage',
      kinds: ['item'],
      hooks: { takes: [{ hook: LoginsBudget, key: 'usage' }] },
    }),
    {
      build: () =>
        ({
          hooks: { 'logins.budget:usage': { view: () => undefined, ...(names === undefined ? {} : { names }) } },
        }) as never,
    },
  );

const OWN = { harness: 'claude-code', store: 'host' };
const PHONE = governedDeviceStanding('phone');
const hosts: TestHost[] = [];
afterEach(async () => {
  for (const host of hosts.splice(0)) await host.stop();
});

/** A machine with the login `work`; `budgets` is what Usage answers (`null`: Usage is off), `on` the logins ferrets run on (`null`: nobody can list them). */
async function machine(
  options: { readonly budgets?: LoginBudgets['names'] | null; readonly on?: readonly string[] | null } = {},
) {
  const { budgets = () => false, on = [] } = options;
  const asked: ConfigWriteJudgement[] = [];
  const who = { now: PHONE };
  const gate = Object.assign(new StandInAdmission(() => who.now), {
    judgeConfigWrite: (input: ConfigWriteJudgement) => {
      asked.push(input);
      return who.now.governance?.governed === false ? ('apply' as const) : ('hold' as const);
    },
  });
  const ferrets = Object.assign(new FakeFerrets(), {
    list: async () => (on ?? []).map((login, n) => ({ id: `f${String(n)}`, login, state: 'idle' })),
  });
  let host = await testHost({
    plugins: [daemon, runtimes, ...(budgets === null ? [] : [usage(budgets)])],
    fakes: { gate: new FakeGate(), vault: emptyVault() },
    uses: on === null ? {} : { ferrets },
    gate,
    config: { logins: { work: OWN } },
  });
  hosts.push(host);
  const change = async (body: object) => {
    const staged = await host.request('POST', '/v1/logins/changes', { body });
    if (staged.status !== 200) return staged;
    return await host.request('POST', `/v1/logins/changes/${staged.json<{ id: string }>().id}/apply`, { body: {} });
  };
  return {
    get host() {
      return host;
    },
    /** The daemon starts again on the same files. */
    restart: async () => {
      const before = hosts.indexOf(host);
      host = await host.restart();
      hosts[before] = host;
    },
    asked,
    who,
    add: async (id = 'amber') => await change({ kind: 'login.add', id, harness: 'codex', store: 'host' }),
    label: async (id: string, label: string) => await change({ kind: 'login.label', id, label }),
    remove: async (id = 'amber') => await change({ kind: 'login.remove', id }),
    here: async (id = 'amber') => (await host.request('GET', '/v1/logins')).body.includes(`"${id}"`),
  };
}
const ASKS = { code: 'grant_step_up_required', demand: { act: 'loosen-config' } };

describe('removing a login that was here', () => {
  test('a paired device is asked for one passkey, for that change, before anything is written', async () => {
    const m = await machine();
    const answer = await m.remove('work');
    expect([answer.status, answer.json()]).toMatchObject([403, ASKS]);
    expect(answer.body).toContain('to remove this login from this device');
    expect([await m.here('work'), m.asked]).toEqual([true, []]);
  });

  test('a ferret is refused, nothing is held and the login stays', async () => {
    const m = await machine();
    m.who.now = ferretStanding('f1' as never) as typeof PHONE;
    expect((await m.remove('work')).status).toBeGreaterThanOrEqual(400);
    expect(await m.here('work')).toBe(true);
  });

  test('somebody at the machine removes it in one step', async () => {
    const m = await machine();
    m.who.now = ownerStanding() as typeof PHONE;
    expect((await m.remove('work')).json()).toMatchObject({ outcome: 'applied' });
    expect(await m.here('work')).toBe(false);
  });
});

describe('taking back one’s own fresh add', () => {
  test('asks nothing, a second time under the same name as well: a key typed wrong twice', async () => {
    const m = await machine();
    for (const _try of [1, 2]) {
      expect((await m.add()).json()).toMatchObject({ outcome: 'applied' });
      expect((await m.remove()).json()).toMatchObject({ outcome: 'applied' });
      expect(await m.here()).toBe(false);
    }
    expect(m.asked).toEqual([]);
    expect(m.host.logs.filter(line => line.message.includes('amber.yaml: taken back by phone'))).toHaveLength(2);
  });

  test.each([
    ['a budget names it', { budgets: () => true }],
    ['Usage cannot tell', { budgets: () => undefined }],
    ['Usage is off', { budgets: null }],
    ['a ferret runs on it', { on: ['amber'] }],
    ['the ferrets cannot be listed', { on: null }],
  ])('asks when %s', async (_why, options) => {
    const m = await machine(options);
    await m.add();
    const answer = await m.remove();
    expect([answer.status, answer.json()]).toMatchObject([403, ASKS]);
    expect(await m.here()).toBe(true);
  });

  test('asks when a budget is written between the page’s question and the press, and is refused when it comes later still', async () => {
    // Usage is asked at the press, and once more at the removal itself.
    for (const [named, expected] of [
      [[true], ASKS],
      [[false, true], { code: 'login_change_refused' }],
    ] as const) {
      const answers: boolean[] = [...named];
      const m = await machine({ budgets: () => answers.shift() ?? true });
      await m.add();
      expect((await m.remove()).json()).toMatchObject(expected);
      expect(answers).toEqual([]);
      expect(await m.here()).toBe(true);
      expect(m.host.logs.filter(line => line.message.includes('taken back by'))).toEqual([]);
    }
  });

  test('asks after a restart of the daemon: it remembers no add', async () => {
    const m = await machine();
    await m.add();
    await m.restart();
    expect(await m.here()).toBe(true);
    const answer = await m.remove();
    expect([answer.status, answer.json()]).toMatchObject([403, ASKS]);
    expect(await m.here()).toBe(true);
  });

  test('asks another device, and refuses a ferret', async () => {
    const m = await machine();
    await m.add();
    m.who.now = governedDeviceStanding('laptop');
    expect((await m.remove()).json()).toMatchObject(ASKS);
    m.who.now = ferretStanding('f1' as never) as typeof PHONE;
    expect((await m.remove()).status).toBeGreaterThanOrEqual(400);
    expect(await m.here()).toBe(true);
  });

  test('asks once an hour is over, and after any edit of the file', async () => {
    const late = await machine();
    await late.add();
    await late.host.clock.advance(61 * 60_000);
    expect((await late.remove()).json()).toMatchObject(ASKS);
    const edited = await machine();
    await edited.add();
    await edited.label('amber', 'Evening');
    expect((await edited.remove()).json()).toMatchObject(ASKS);
  });

  test('asks for an old login that was removed and added again: that is no new one', async () => {
    const m = await machine();
    m.who.now = ownerStanding() as typeof PHONE;
    await m.remove('work');
    m.who.now = PHONE;
    await m.add('work');
    expect((await m.remove('work')).json()).toMatchObject(ASKS);
    expect(await m.here('work')).toBe(true);
  });

  test('is never something the request can ask for', async () => {
    const m = await machine();
    const staged = await m.host.request('POST', '/v1/logins/changes', {
      body: { kind: 'login.remove', id: 'work', takesBack: true },
    });
    expect(staged.status).toBe(400);
    const honest = await m.host.request('POST', '/v1/logins/changes', { body: { kind: 'login.remove', id: 'work' } });
    const answer = await m.host.request('POST', `/v1/logins/changes/${honest.json<{ id: string }>().id}/apply`, {
      body: { takesBack: true },
      query: { takesBack: 'true' },
    });
    expect(answer.json()).toMatchObject(ASKS);
  });
});
