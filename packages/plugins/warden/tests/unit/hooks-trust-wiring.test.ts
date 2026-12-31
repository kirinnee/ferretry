import { expect, test } from 'bun:test';
import { FakeFerrets } from '@ferretry/core-ferrets/contract/testing';
import type { Cancel } from '@ferretry/kernel/contract';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import { createWardenSubsystem } from '../../daemon/subsystem.ts';
import { StateMachineMembers } from '../../daemon/adapters/index.ts';
import { wardenAsks } from '../support/asks.ts';
import { CODEX_DIALOG_RULES } from '../support/dialog-rules.ts';
import { fakeKernel, wardenConfig } from '../support/kernel.ts';

const row = (number: number, label: string, grantsTrust = false) => ({ number, label, grantsTrust });
const HOOKS = {
  id: 'aaaaaaaaaaaaaaaa',
  harness: 'codex',
  kind: 'hooks-review',
  title: 'Hooks need review',
  options: [
    row(1, 'Review hooks'),
    row(2, 'Trust all and continue', true),
    row(3, "Continue without trusting (hooks won't run)"),
  ],
  escape: 'skip',
};
const UPDATE = {
  id: 'bbbbbbbbbbbbbbbb',
  harness: 'codex',
  kind: 'update',
  title: 'Update available · 0.156.1 → 0.999.0',
  options: [
    row(1, 'Update now (runs `npm install -g @openai/codex`)'),
    row(2, 'Skip'),
    row(3, 'Skip until next version'),
  ],
  escape: 'skip',
};
const settle = async () => {
  for (let i = 0; i < 60; i++) await new Promise(r => setTimeout(r, 1));
};

function world(dialog: any, seed?: Record<string, readonly string[]>) {
  const fake = fakeKernel({ config: wardenConfig({ enabled: true }) });
  const state = { unreadable: false, pressed: [] as string[], cursor: 1 };
  const ferrets: any = new FakeFerrets();
  ferrets.add({
    id: 'f1' as never,
    name: 'ada',
    harness: 'codex',
    mode: 'auto',
    login: 'work',
    state: 'working',
  } as never);
  ferrets.prompt = async () => (state.unreadable ? { unreadable: true } : { dialog });
  ferrets.handle = async () => '%1';
  const visible = () =>
    [
      '',
      `  ${dialog.title}`,
      '',
      ...dialog.options.map(
        (o: any, i: number) => `${i + 1 === state.cursor ? '  › ' : '    '}${o.number}. ${o.label}`,
      ),
      '',
      '  enter confirm · esc skip',
    ].join('\n');
  const press = (key: string) => {
    state.pressed.push(key);
    if (key === 'Down') state.cursor++;
    // Stuck: Enter was sent but the pane (or the record) still shows the same screen.
    return { ok: true, value: undefined };
  };
  ferrets.harness = async () => ({
    observe: async () => ({ ok: true, value: { typing: false } }),
    form: {
      capture: async () => ({ ok: true, value: { visible: visible(), blocking: 'dialog' } }),
      key: async (k: string) => press(k),
      keyOnly: async (k: string, only: any) =>
        (await only.confirm()) && only.last?.() !== false ? press(k) : { ok: false },
    },
  });
  const ticks: (() => void)[] = [];
  const clock = {
    ...fake.kernel.clock,
    sleep: async () => undefined,
    now: fake.kernel.clock.now,
    every: (ms: number, tick: () => void): Cancel => {
      // The stop ladder and the words that wait for a lead look every 10 s too; theirs are no screen looks.
      if (ms === 10_000 && !['stopLadderTick', 'chatLeadsTick'].includes(tick.name)) ticks.push(tick);
      return () => {};
    },
  } as never;
  const kernel = { ...fake.kernel, clock } as never as typeof fake.kernel;
  const shared = new StateMachineMembers(kernel.state, 'warden:dialog-clear');
  const own = new StateMachineMembers(kernel.state, 'warden:hooks-trust-clear');
  createWardenSubsystem({
    kernel,
    ferrets,
    conversation: fakeConversation(),
    asks: wardenAsks().asks,
    usage: () => undefined,
    board: () => undefined,
    accounts: () => ({ ownerHold: () => false }),
    terminals: () => ({
      of: async () => [],
      holders: async () => ({ holders: [] }),
      paneWatchers: async () => ({ kind: 'read', watchers: 0 }),
    }),
    dialogRules: () => [{ harness: 'codex', provided: { rules: CODEX_DIALOG_RULES, nudges: {} } as never }],
  } as never).arm();
  return {
    state,
    ticks,
    shared,
    own,
    logged: fake.logged,
    seed: async () => {
      if (seed) await shared.write(seed);
    },
  };
}

test('control: the real subsystem presses the hooks screen once with no receipt', async () => {
  const w = world(HOOKS);
  expect(w.ticks.length).toBe(2);
  for (const t of w.ticks) t();
  await settle();
  expect(w.state.pressed).toEqual(['Down', 'Down', 'Enter']);
});

for (const order of ['both ticks together', '080 then 200', '200 only'])
  test(`B2: a screen 080 keyed before the upgrade is not keyed again (${order})`, async () => {
    const w = world(HOOKS, { f1: [HOOKS.id] });
    await w.seed();
    const [a, b] = w.ticks;
    if (order !== '200 only') a!();
    if (order === '080 then 200') await settle();
    b!();
    await settle();
    expect(w.state.pressed).toEqual([]);
  });

test('B3: an unreadable look keeps 080 receipt through the real feature wiring (codex-update)', async () => {
  const w = world(UPDATE);
  const look = async () => {
    w.ticks[0]!();
    await settle();
  };
  await look();
  const keys = w.state.pressed.length;
  expect(keys).toBeGreaterThan(0);
  w.state.cursor = 1;
  w.state.unreadable = true;
  await look();
  w.state.unreadable = false;
  await look();
  expect(w.state.pressed.length).toBe(keys);
});
