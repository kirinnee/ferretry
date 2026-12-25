import { expect, test } from 'bun:test';
import type { StatePort } from '@ferretry/kernel/contract';
import { fixedClock } from '@ferretry/kernel/testing';
import { StateBootRecovery } from '../../daemon/adapters/boot-recovery.ts';
import { WARDEN_BOOT_RECOVERY } from '../../contract/boot-recovery.ts';
import { wardenState } from '../support/kernel.ts';
import { ferretId } from '@ferretry/core-ferrets/contract/testing';

const at = '2026-12-20T01:00:00.000Z';
const input = { ask: 'runtime' as const, ferret: ferretId('lost'), harness: 'claude-code' as const, runtime: 'work' };

const tick = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

test('only a durable runtime handoff refuses core; tokens survive mount and all mutations match them', async () => {
  const state = wardenState();
  const clock = fixedClock(at);
  const ledger = new StateBootRecovery(state, clock);
  expect(await ledger.owed()).toEqual([]);
  expect(await ledger.take({ ask: 'switch' }, true, at, 'boot')).toEqual({ allow: true });
  expect((await ledger.take(input, true, at, 'boot')).allow).toBe(false);
  const old = (await ledger.owed())[0]!;
  expect((await ledger.take(input, true, at, 'boot')).allow).toBe(false);
  expect((await ledger.owed())[0]).toEqual(old);
  const restarted = new StateBootRecovery(state, clock);
  expect((await restarted.take(input, true, at, 'next-boot')).allow).toBe(false);
  const row = (await restarted.owed())[0]!;
  expect(row).toMatchObject({ ferret: 'lost', askedAt: at, bootId: 'next-boot', phase: 'owed' });
  expect(row.token).not.toBe(old.token);
  expect(await restarted.change(old, 'starting')).toBe(false);
  await restarted.close(old);
  expect(await restarted.owed()).toHaveLength(1);
  expect(await restarted.change(row, 'starting')).toBe(true);
  expect(await restarted.change(row, 'telling', { key: 'refused', reason: 'no login' })).toBe(true);
  expect((await restarted.owed())[0]?.word?.reason).toBe('no login');
  await restarted.close(row);
  expect(await ledger.owed()).toEqual([]);
  await restarted.close(old);
  const empty = new StateBootRecovery(wardenState(), clock);
  await empty.close(row);
});

test('failed, damaged and thrown writes leave ownership with core; read/change/close fail closed', async () => {
  const state = wardenState();
  const clock = fixedClock(at);
  state.folder.plant(WARDEN_BOOT_RECOVERY, '{broken');
  const damaged = new StateBootRecovery(state, clock);
  expect((await damaged.take(input, true, at, 'boot')).allow).toBe(true);
  await expect(damaged.owed()).rejects.toThrow('could not be read');
  const row = { ferret: 'lost', askedAt: at, bootId: 'boot', token: 'token', phase: 'owed' as const };
  await expect(damaged.close(row)).rejects.toThrow('could not be closed');
  await expect(damaged.change(row, 'starting')).rejects.toThrow('could not be changed');
  const throws = new StateBootRecovery(
    {
      ...state,
      update: async () => {
        throw new Error('disk unavailable');
      },
    } as StatePort,
    clock,
  );
  expect((await throws.take(input, true, at, 'boot')).allow).toBe(true);
});

test('a write that landed but failed afterwards stays with core: its own process never acts on the row', async () => {
  const state = wardenState();
  let writes = 0;
  const clock = fixedClock(at);
  const ledger = new StateBootRecovery(
    {
      ...state,
      update: async (...args: Parameters<StatePort['update']>) => {
        const saved = await state.update(...args);
        if (writes++ === 0) throw new Error('directory sync failed');
        return saved;
      },
    } as StatePort,
    clock,
  );
  expect((await ledger.take(input, true, at, 'boot')).allow).toBe(true);
  expect(await ledger.owed()).toEqual([]);
  // Asked again, the answer stands: a no-op on the row already there must not turn it into Warden's.
  expect((await ledger.take(input, true, at, 'boot')).allow).toBe(true);
  expect(await ledger.owed()).toEqual([]);
  // After a restart the row is judged on a fresh read of its ferret, as any other.
  expect(await new StateBootRecovery(state, clock).owed()).toHaveLength(1);
});

test('two-second deadline allows core, excludes voided rows, and erases a write that completes late by its token', async () => {
  const state = wardenState();
  const clock = fixedClock(at);
  let release!: () => void;
  let wrote!: () => void;
  const written = new Promise<void>(resolve => {
    wrote = resolve;
  });
  const slow = {
    ...state,
    update: async (...args: Parameters<StatePort['update']>) => {
      const saved = await state.update(...args);
      wrote();
      await new Promise<void>(resolve => {
        release = resolve;
      });
      return saved;
    },
  } as StatePort;
  const ledger = new StateBootRecovery(slow, clock);
  const taking = ledger.take(input, true, at, 'boot');
  await written;
  // On disk already, but its write has not answered: core may still get this ferret.
  expect(await ledger.owed()).toEqual([]);
  await clock.advance(2000);
  expect(await ledger.owed()).toEqual([]);
  expect(await taking).toEqual({ allow: true });
  // A newer handoff must survive the late cleanup of the void token.
  const newer = new StateBootRecovery(state, clock);
  expect((await newer.take(input, true, at, 'next-boot')).allow).toBe(false);
  release();
  await tick();
  // Cleanup itself uses the slow port; release that completion too.
  release();
  await tick();
  expect((await newer.owed())[0]?.token).not.toBeUndefined();
});

test('a never-settling update is bounded and a completed handoff cancels its deadline', async () => {
  const state = wardenState();
  const clock = fixedClock(at);
  const ledger = new StateBootRecovery(
    { ...state, update: async () => await new Promise<never>(() => {}) } as StatePort,
    clock,
  );
  const taking = ledger.take(input, true, at, 'boot');
  await clock.advance(2000);
  expect(await taking).toEqual({ allow: true });
  const normal = new StateBootRecovery(state, clock);
  expect((await normal.take(input, true, at, 'boot')).allow).toBe(false);
  await clock.advance(2000);
  expect(await normal.owed()).toHaveLength(1);
});

test('a void handoff whose transform runs late cannot replace a newer token', async () => {
  const state = wardenState();
  const clock = fixedClock(at);
  let release!: () => void;
  const delayed = {
    ...state,
    update: async (...args: Parameters<StatePort['update']>) => {
      await new Promise<void>(resolve => {
        release = resolve;
      });
      return await state.update(...args);
    },
  } as StatePort;
  const old = new StateBootRecovery(delayed, clock);
  const take = old.take(input, true, at, 'boot');
  await tick();
  await clock.advance(2000);
  expect(await take).toEqual({ allow: true });
  const newer = new StateBootRecovery(state, clock);
  expect((await newer.take(input, true, at, 'boot')).allow).toBe(false);
  const token = (await newer.owed())[0]?.token;
  release();
  await tick();
  release();
  await tick();
  expect((await newer.owed())[0]?.token).toBe(token);
});

test('a token cannot be started twice or rewrite a fixed telling outcome', async () => {
  const state = wardenState();
  const ledger = new StateBootRecovery(state, fixedClock(at));
  await ledger.take(input, true, at, 'boot');
  const row = (await ledger.owed())[0]!;
  expect(await ledger.change(row, 'starting')).toBe(true);
  expect(await ledger.change(row, 'starting')).toBe(false);
  expect(await ledger.change(row, 'owed')).toBe(false);
  expect(await ledger.change(row, 'telling', { key: 'first', reason: 'fixed word' })).toBe(true);
  expect(await ledger.change(row, 'telling', { key: 'second', reason: 'stale decision' })).toBe(false);
  expect(await ledger.change(row, 'starting')).toBe(false);
  expect((await ledger.owed())[0]?.word).toEqual({ key: 'first', reason: 'fixed word' });
});

test('a telling row without a fixed word is damaged state and cannot transfer boot ownership', async () => {
  const state = wardenState();
  state.folder.plant(
    WARDEN_BOOT_RECOVERY,
    JSON.stringify({
      format: 1,
      owed: [{ ferret: 'lost', askedAt: at, bootId: 'boot', token: 'bad', phase: 'telling' }],
    }),
  );
  const ledger = new StateBootRecovery(state, fixedClock(at));
  await expect(ledger.owed()).rejects.toThrow('could not be read');
  expect((await ledger.take(input, true, at, 'boot')).allow).toBe(true);
});

test('a failed first read is retried without freezing the rows on disk', async () => {
  const state = wardenState();
  const clock = fixedClock(at);
  const row = { ferret: 'lost', askedAt: at, bootId: 'boot', token: 'prior', phase: 'owed' as const };
  await state.write(WARDEN_BOOT_RECOVERY, { format: 1, owed: [row] });
  let fail = true;
  const ledger = new StateBootRecovery(
    {
      ...state,
      read: async (...args: Parameters<StatePort['read']>) => {
        if (fail) {
          fail = false;
          throw new Error('temporarily unreadable');
        }
        return await state.read(...args);
      },
    } as StatePort,
    clock,
  );
  await expect(ledger.owed()).rejects.toThrow('temporarily unreadable');
  expect(await ledger.owed()).toEqual([row]);
});

for (const phase of ['starting', 'telling'] as const)
  test(`a repeated core ask preserves the same boot's ${phase} row exactly`, async () => {
    const state = wardenState();
    const ledger = new StateBootRecovery(state, fixedClock(at));
    await ledger.take(input, true, at, 'boot');
    const owed = (await ledger.owed())[0]!;
    await ledger.change(owed, phase, { key: 'refused', reason: 'fixed word' });
    const before = state.folder.raw(WARDEN_BOOT_RECOVERY);
    expect(await ledger.take(input, true, '2026-12-20T02:00:00.000Z', 'boot')).toMatchObject({ allow: false });
    expect(state.folder.raw(WARDEN_BOOT_RECOVERY)).toBe(before);
    expect((await ledger.owed())[0]?.token).toBe(owed.token);
  });

import { state as hostState } from '@ferretry/kernel/host';
test('the real state port reports narrower damage once, refuses overwrite and returns repaired obligations', async () => {
  const clock = fixedClock(at);
  const fs = hostState.createMemoryHostFs();
  const path = '/home/fy/state/warden/boot-recovery.json';
  const reports: unknown[] = [];
  const state = hostState.createStatePort({
    home: '/home/fy',
    pluginId: 'warden',
    files: [WARDEN_BOOT_RECOVERY],
    fs,
    report: e => reports.push(e),
  });
  const row = { ferret: 'lost', askedAt: at, bootId: 'boot', token: 'prior', phase: 'owed' as const };
  const other = { ...row, ferret: 'other', token: 'prior-other' };
  fs.seed(path, '{broken');
  const ledger = new StateBootRecovery(state, clock);
  expect(await ledger.owed()).toEqual([]);
  expect(await ledger.owed()).toEqual([]);
  expect((await ledger.take(input, true, at, 'boot')).allow).toBe(true);
  expect(await fs.readText(path)).toBe('{broken');
  expect(reports).toHaveLength(1);
  fs.seed(path, JSON.stringify({ format: 1, owed: [row, other] }));
  // Core took this ferret while the file was damaged, so only the other's row is Warden's again in this process.
  expect(await ledger.owed()).toEqual([other]);
  const next = new StateBootRecovery(state, clock);
  expect(await next.owed()).toEqual([row, other]);
  expect((await next.take(input, true, at, 'next-boot')).allow).toBe(false);
  expect((await next.owed()).map(item => item.bootId)).toEqual(['boot', 'next-boot']);
});

test('asked again behind a hanging write, a confirmed handoff stays Warden’s; once closed it is asked afresh', async () => {
  const state = wardenState();
  const clock = fixedClock(at);
  let hang = false;
  const port = {
    ...state,
    update: async (...args: Parameters<StatePort['update']>) =>
      hang ? await new Promise<never>(() => {}) : await state.update(...args),
  } as StatePort;
  const ledger = new StateBootRecovery(port, clock);
  expect((await ledger.take(input, true, at, 'boot')).allow).toBe(false);
  hang = true;
  expect((await ledger.take(input, true, at, 'boot')).allow).toBe(false);
  const [row] = await ledger.owed();
  expect(row?.ferret).toBe('lost');
  hang = false;
  await ledger.close(row!);
  expect((await ledger.take(input, true, at, 'boot')).allow).toBe(false);
  expect((await ledger.owed())[0]?.token).not.toBe(row!.token);
});

test('a row of an earlier process is left alone once the new ask for it went to core', async () => {
  const state = wardenState();
  const clock = fixedClock(at);
  expect((await new StateBootRecovery(state, clock).take(input, true, at, 'boot')).allow).toBe(false);
  const ledger = new StateBootRecovery(
    { ...state, update: async () => await new Promise<never>(() => {}) } as StatePort,
    clock,
  );
  expect(await ledger.owed()).toHaveLength(1);
  const both = [ledger.take(input, true, at, 'boot'), ledger.take(input, true, at, 'boot')];
  expect(await ledger.owed()).toEqual([]);
  await clock.advance(2000);
  expect(await Promise.all(both)).toEqual([{ allow: true }, { allow: true }]);
  expect(await ledger.owed()).toEqual([]);
});

for (const [why, allowed, boot] of [
  ['an unknown boot', () => true, undefined],
  ['a boot id that says unknown', () => true, 'unknown'],
  ['no permission', () => false, 'boot'],
  ['unreadable settings', () => Promise.reject(new Error('settings')), 'boot'],
] as const)
  test(`a runtime ask that went to core for ${why} hides the rows other boots and processes left, and stands`, async () => {
    for (const left of ['boot', 'earlier-boot']) {
      const state = wardenState();
      const clock = fixedClock(at);
      expect((await new StateBootRecovery(state, clock).take(input, true, at, left)).allow).toBe(false);
      const ledger = new StateBootRecovery(state, clock);
      expect(await ledger.owed()).toHaveLength(1);
      expect(await ledger.take(input, allowed(), at, boot)).toEqual({ allow: true });
      expect(await ledger.owed()).toEqual([]);
      expect(await ledger.take(input, true, at, 'boot')).toEqual({ allow: true });
      expect(await ledger.owed()).toEqual([]);
    }
  });

test('settings that never answer count towards the two seconds, and grant nothing when they answer late', async () => {
  const state = wardenState();
  const clock = fixedClock(at);
  const ledger = new StateBootRecovery(state, clock);
  let answer!: (allowed: boolean) => void;
  const taking = ledger.take(input, new Promise<boolean>(resolve => (answer = resolve)), at, 'boot');
  await tick();
  expect(await new StateBootRecovery(state, clock).owed()).toEqual([]);
  await clock.advance(2000);
  expect(await taking).toEqual({ allow: true });
  answer(true);
  await tick();
  expect(await new StateBootRecovery(state, clock).owed()).toEqual([]);
});

test('a removal that landed and then failed leaves no answer behind: asked again, a new row is written', async () => {
  const state = wardenState();
  const clock = fixedClock(at);
  let fail = false;
  const ledger = new StateBootRecovery(
    {
      ...state,
      update: async (...args: Parameters<StatePort['update']>) => {
        const saved = await state.update(...args);
        if (fail) throw new Error('directory sync failed');
        return saved;
      },
    } as StatePort,
    clock,
  );
  expect((await ledger.take(input, true, at, 'boot')).allow).toBe(false);
  const [row] = await ledger.owed();
  fail = true;
  await expect(ledger.close(row!)).rejects.toThrow('directory sync failed');
  fail = false;
  expect(await ledger.owed()).toEqual([]);
  expect((await ledger.take(input, true, at, 'boot')).allow).toBe(false);
  expect(await ledger.owed()).toHaveLength(1);
});

test('every ferret asked about at this daemon start counts as brought back (the core, or the Warden in its own time)', async () => {
  const ledger = new StateBootRecovery(wardenState(), fixedClock(at));
  expect([...ledger.broughtBack()]).toEqual([]);
  await ledger.take(input, true, at, 'boot');
  await ledger.take({ ...input, ferret: ferretId('other') }, true, at, 'unknown');
  expect([...ledger.broughtBack()].sort()).toEqual(['lost', 'other']);
});
