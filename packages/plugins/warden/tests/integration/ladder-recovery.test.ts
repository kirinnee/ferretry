import { expect, test } from 'bun:test';
import type { WardenRestartResult } from '../../daemon/lib/remedy.ts';
import { ladderRecovery } from '../../daemon/adapters/ladder-recovery.ts';
import { WARDEN_SWEEP_ORIGIN } from '../../daemon/lib/remedy.ts';
const NOW = Date.parse('2026-12-20T01:00:00Z');
const at = new Date(NOW).toISOString();
test('a host without the conditional door exposes no restart rung and reads only its own send record', async () => {
  const calls: string[] = [];
  const api = ladderRecovery(
    {
      handle: async (id: string) => {
        calls.push(id);
        return '%old';
      },
    } as never,
    {
      sendRecord: async (id: string, key: string) => {
        calls.push(id, key);
        return { fate: 'delivered', acceptedAt: at, evidence: { observedAt: at } };
      },
    } as never,
    async () => {},
    () => NOW,
  );
  expect(api.restartIf).toBeUndefined();
  expect(await api.handle!('f')).toBe('%old');
  expect(await api.nudgeStatus!('f', 'own-send')).toEqual({ state: 'delivered', provenAt: at });
  expect(calls).toEqual(['f', 'f', 'own-send']);
});
test('an unreadable mailbox record is unknown and never claims non-delivery', async () => {
  const api = ladderRecovery(
    {} as never,
    {
      sendRecord: async () => {
        throw Error('read');
      },
    } as never,
    async () => {},
    () => NOW,
  );
  expect(await api.nudgeStatus!('f', 'send')).toEqual({ state: 'unknown' });
});
test.each([
  'restart_launch_moved',
  'restart_declined',
  'stopped_not_restarted',
  'restart_uncertain',
  'failed',
] as const)('core result %s is preserved without a bare restart fallback', async code => {
  let called = 0;
  const api = ladderRecovery(
    {
      restartOnly: async (
        _id: string,
        _message: unknown,
        options: { launch: string; confirm: () => Promise<boolean> },
      ) => {
        called++;
        expect(options.launch).toBe('%old');
        expect(await options.confirm()).toBe(true);
        return { ok: false, error: { code, reason: 'core result' } };
      },
      resume: async () => {
        throw Error('bare resume');
      },
    } as never,
    {} as never,
    async () => {},
    () => NOW,
  );
  const result = await api.restartIf!('f', 'continue', WARDEN_SWEEP_ORIGIN, '%old', async () => true);
  expect(result).toEqual({
    kind: code === 'restart_uncertain' ? 'unknown' : code === 'stopped_not_restarted' ? 'stopped' : 'refused',
    reason: 'core result',
  });
  expect(called).toBe(1);
});
test.each([true, false])(
  'only this core result supplies a new launch, with carried=%s proved by onCarried',
  async carried => {
    let calls = 0;
    const api = ladderRecovery(
      {
        restartOnly: async (
          id: string,
          message: string,
          options: { automatic: boolean; actor: string; onCarried: () => void; confirm: () => Promise<boolean> },
        ) => {
          calls++;
          expect(id).toBe('f');
          expect(message).toBe('continue');
          expect(options.automatic).toBe(true);
          expect(options.actor).toBe('warden');
          expect(await options.confirm()).toBe(true);
          if (carried) options.onCarried();
          return { ok: true, value: { ferret: id, launch: '%own-new' } };
        },
        handle: async () => '%unrelated-new',
      } as never,
      {} as never,
      async () => {},
      () => NOW,
    );
    expect(await api.restartIf!('f', 'continue', WARDEN_SWEEP_ORIGIN, '%old', async () => true)).toEqual({
      kind: 'restarted',
      launch: '%own-new',
      carried,
    });
    expect(calls).toBe(1);
  },
);
test('policy refusal happens before core, while a core throw remains unknown', async () => {
  let calls = 0;
  const host = {
    restartOnly: async () => {
      calls++;
      throw Error('after stop');
    },
  };
  const denied = ladderRecovery(
    host as never,
    {} as never,
    async () => {
      throw Error('held');
    },
    () => NOW,
  );
  expect((await denied.restartIf!('f', undefined, WARDEN_SWEEP_ORIGIN, '%old', async () => true)).kind).toBe('refused');
  expect(calls).toBe(0);
  const allowed = ladderRecovery(
    host as never,
    {} as never,
    async () => {},
    () => NOW,
  );
  const result: WardenRestartResult = await allowed.restartIf!(
    'f',
    undefined,
    WARDEN_SWEEP_ORIGIN,
    '%old',
    async () => true,
  );
  expect(result.kind).toBe('unknown');
  expect(calls).toBe(1);
});
