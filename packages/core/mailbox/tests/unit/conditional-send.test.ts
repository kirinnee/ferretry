import { expect, it } from 'bun:test';
import { defaultSendTrackerSettings, type LedgerRecord } from '../../contract/index.ts';
import { fixedClock } from '@ferretry/kernel/testing';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { confirmSendOnly } from '../../daemon/lib/conditional-send.ts';
import { terminalSeam } from '../../contract/lib/send/harness-seam.ts';
import type { FerretHarness } from '@ferretry/core-ferrets/contract';
import { attemptsAllowed } from '../../contract/lib/send/tracking.ts';

const AT = '2026-12-20T18:00:00.000Z';
function world() {
  const clock = fixedClock(AT);
  const ferrets = new FakeFerrets();
  const id = ferretId('cut');
  ferrets.add({ id, state: 'idle', mode: 'auto' });
  ferrets.handle = async () => 'launch' as never;
  ferrets.setPrompt(id, { turnState: 'your-turn', turnStateAt: AT });
  const only = {
    launch: 'launch',
    endedAt: Date.parse(AT),
    expiresAt: clock.nowMs() + 10_000,
    confirm: async () => true,
  };
  return { clock, ferrets, id, only, check: async () => await confirmSendOnly(ferrets, clock, id, only) };
}

it('admits a matching idle launch/turn and limits its durable record to one attempt', async () => {
  const w = world();
  await w.check();
  expect(attemptsAllowed({ oneShot: true } as LedgerRecord, defaultSendTrackerSettings)).toBe(1);
});

for (const why of [
  'expiry',
  'refused',
  'throws',
  'launch',
  'turn',
  'busy',
  'unknown',
  'final-expiry',
  'long-work-ended',
] as const) {
  it(`judges ${why} on the delivery-time reading`, async () => {
    const w = world();
    if (why === 'expiry') w.only.expiresAt = w.clock.nowMs();
    if (why === 'refused') w.only.confirm = async () => false;
    if (why === 'throws')
      w.only.confirm = async () => {
        throw new Error('unreadable');
      };
    if (why === 'launch') w.only.launch = 'old';
    if (why === 'turn') w.only.endedAt -= 1;
    if (why === 'busy') w.ferrets.setState(w.id, 'working');
    if (why === 'unknown') w.ferrets.get = async () => undefined;
    if (why === 'final-expiry') {
      let reads = 0;
      w.only.confirm = async () => {
        if (++reads === 2) w.only.expiresAt = w.clock.nowMs();
        return true;
      };
    }
    if (why === 'long-work-ended') {
      const found = await w.ferrets.get(w.id);
      w.ferrets.add({ ...found!, working: { until: AT } } as never);
      await w.check();
      return;
    }
    await expect(w.check()).rejects.toThrow('stale');
  });
}

it('times out an unanswering read and discards its later success', async () => {
  const w = world();
  let release!: (value: boolean) => void;
  w.only.confirm = async () =>
    await new Promise<boolean>(resolve => {
      release = resolve;
    });
  const check = w.check();
  while (release === undefined) await Promise.resolve();
  await w.clock.advance(2_000);
  await expect(check).rejects.toThrow('stale');
  release(true);
  await Promise.resolve();
});

it('runs the conditional proof at the harness write and preserves a refusal as nothing typed', async () => {
  const typed: string[] = [];
  const terminal = terminalSeam({
    harness: async () =>
      ({
        observe: async () => ({ ok: true, value: { alive: true, dead: false, promptReady: true, activeWork: false } }),
        deliver: async delivery => {
          await delivery.beforeWrite?.();
          typed.push(delivery.text);
          return { ok: true, value: 'turn-started' };
        },
      }) as FerretHarness,
  });
  const bound = await terminal.bind('cut', 'daemon');
  await expect(
    bound.deliver('continue', async () => {
      throw new Error('held at write');
    }),
  ).rejects.toThrow('held at write');
  expect(typed).toEqual([]);
  await bound.deliver('continue', async () => {});
  expect(typed).toEqual(['continue']);
});
