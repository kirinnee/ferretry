import { expect, test } from 'bun:test';
import { createWardenRemedies } from '../../daemon/remedies.ts';
import { WARDEN_SWEEP_ORIGIN } from '../../daemon/lib/remedy.ts';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import { wardenAsks } from '../support/asks.ts';
test.each(['relaunching', 'running', 'refused', 'throw', 'unconfirmed'] as const)(
  'ordinary restart resume %s never replaces a live pane or sends a second message',
  async kind => {
    const calls: unknown[] = [];
    const conversation = fakeConversation();
    const target = { id: 'f', state: 'stopped', mode: 'auto', folder: '/work' };
    const made = createWardenRemedies({
      launchKey: async () => undefined,
      ferrets: {
        get: async () => target,
        list: async () => [target],
        resume: async (id: string, message: string, options: { decided: (d: string) => void }) => {
          calls.push({ id, message, options });
          expect(options).toMatchObject({ origin: WARDEN_SWEEP_ORIGIN, automatic: true, actor: 'warden' });
          expect(options).not.toHaveProperty('replaceLiveTerminal');
          if (kind === 'throw') throw Error('start failed');
          if (kind === 'refused') return { ok: false, error: { code: 'refused', reason: 'login refused' } };
          if (kind !== 'unconfirmed') options.decided(kind);
          return { ok: true, value: id };
        },
      } as never,
      conversation,
      asks: wardenAsks().asks,
      nowMs: () => 0,
      acted: () => {},
    });
    const result = await made.startStopped('f', 'fixed recovery words', WARDEN_SWEEP_ORIGIN);
    expect(result.kind).toBe(
      kind === 'relaunching' ? 'started' : kind === 'running' ? 'running' : kind === 'refused' ? 'refused' : 'unknown',
    );
    expect(calls).toHaveLength(1);
    expect((await conversation.sends('f' as never)).sends).toEqual([]);
    if (kind === 'refused') expect(result.reason).toBe('login refused');
    if (kind === 'throw') expect(result.reason).toBe('start failed');
  },
);
test('an unauthorized ordinary restart resume makes no core call', async () => {
  let calls = 0;
  const made = createWardenRemedies({
    launchKey: async () => undefined,
    ferrets: {
      get: async () => undefined,
      resume: async () => {
        calls++;
      },
    } as never,
    conversation: fakeConversation(),
    asks: wardenAsks().asks,
    nowMs: () => 0,
    acted: () => {},
  });
  expect((await made.startStopped('f', 'continue', WARDEN_SWEEP_ORIGIN)).kind).toBe('refused');
  expect(calls).toBe(0);
});
