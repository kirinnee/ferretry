import { describe, expect, test } from 'bun:test';
import type { ConfigWriteOutcome } from '@ferretry/kernel/contract';
import type { KiroSignInFlow } from '../../daemon/lib/sign-in-flow.ts';
import { kiroSignInRoutes } from '../../daemon/lib/sign-in-routes.ts';
import { KiroSignInSetting } from '../../daemon/lib/sign-in-setting.ts';

/** The settings file and the note of a press, in memory; a case says how a write of the file ends. */
function settingWorld(
  options: { readonly signIn?: 'host'; readonly ends?: object; readonly keepsMoving?: boolean } = {},
) {
  let signIn: 'host' | 'api-key' = options.signIn ?? 'api-key';
  let note: unknown;
  const calls: string[] = [];
  const kernel = {
    config: {
      writeAll: async () => {
        const outcome = options.ends ?? { kind: 'written' };
        if ((outcome as { kind: string }).kind === 'written') signIn = 'host';
        return outcome as ConfigWriteOutcome;
      },
      write: async () => {
        calls.push('write');
        if (options.keepsMoving !== true) signIn = 'api-key';
        return { kind: options.keepsMoving === true ? 'conflict' : 'written' };
      },
    },
    state: {
      read: async () => ({ ok: true, value: note }),
      write: async (_def: unknown, value: unknown) => {
        note = value;
      },
      remove: async () => {
        note = undefined;
      },
    },
  };
  const setting = new KiroSignInSetting(kernel as never, (() => ({ signIn })) as never);
  return { setting, calls, note: () => note };
}

describe('a press that cannot turn the setting on', () => {
  test('each reason in its own words, and no note is left of a press that wrote nothing', async () => {
    for (const [ends, words] of [
      [{ kind: 'held' }, 'This device may not turn on'],
      [{ kind: 'conflict' }, 'changed at the same moment'],
      [{ kind: 'refused', reason: 'already_held' }, 'waits for your OK'],
      [{ kind: 'refused', reason: 'invalid' }, 'changed at the same moment'],
    ] as const) {
      const w = settingWorld({ ends });
      expect(await w.setting.press()).toEqual({ ok: false, reason: expect.stringContaining(words) });
      expect(w.note()).toBeUndefined();
      expect(w.setting.spends).toBe('key');
    }
  });
  test('it was on before: nothing is written, so nothing of it is taken back later', async () => {
    const w = settingWorld({ signIn: 'host' });
    expect(await w.setting.press()).toEqual({ ok: true });
    expect(w.note()).toBeUndefined();
    expect(await w.setting.takeBack()).toBe(true);
    expect(w.setting.spends).toBe('this-computer');
  });
});

describe('a file that keeps moving', () => {
  test('is tried three times; then the note stays, so the next start of the daemon takes the press back', async () => {
    const w = settingWorld({ keepsMoving: true });
    await w.setting.press();
    expect(await w.setting.takeBack()).toBe(false);
    expect(w.calls).toHaveLength(3);
    expect(w.note()).toBeDefined();
  });
  test('"Use a key instead" is refused and never answered as if it were done', async () => {
    const w = settingWorld({ signIn: 'host', keepsMoving: true });
    const flow = {
      cancel: async () => undefined,
      view: () => ({ state: 'idle' }),
      accountFor: () => undefined,
    } as unknown as KiroSignInFlow;
    const routes = kiroSignInRoutes({
      flow,
      setting: w.setting,
      look: async () => ({ signedIn: 'yes' }),
      refusal: () => undefined,
    });
    const call = {
      credential: { kind: 'authenticated', tokenClass: 'admin' },
      actor: 'admin-ui',
      request: new Request('http://daemon.test/', { method: 'PUT', body: JSON.stringify({ use: 'key' }) }),
    };
    await expect(routes['PUT /v1/kiro/sign-in/use'](call as never)).rejects.toMatchObject({
      status: 409,
      code: 'conflict',
    });
  });
});
