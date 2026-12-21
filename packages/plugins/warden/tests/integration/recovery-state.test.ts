import { expect, test } from 'bun:test';
import { WARDEN_STATE } from '../../contract/index.ts';
import { StateWardenStateStore } from '../../daemon/adapters/state-store.ts';
import { ConfigWardenConfigStore } from '../../daemon/adapters/config-store.ts';
import { parseWardenRuntimeState } from '../../daemon/lib/state.ts';
import { fakeKernel, wardenConfig } from '../support/kernel.ts';

test('today’s 5.0 state ignores broken unknown old ladder fields while preserving settings, remembered rules and current episodes', async () => {
  const at = '2026-12-20T01:00:00.000Z';
  const fake = fakeKernel({ config: wardenConfig({ enabled: true, mayActAlone: { restart: true, kill: false } }) });
  const settings = new ConfigWardenConfigStore(fake.kernel.config);
  const before = await settings.read();
  const store = new StateWardenStateStore(fake.kernel.state);
  const episodes = {
    f: { at, episode: at, phase: 'intended' as const, launch: '%1' },
    g: { at, episode: at, phase: 'pressed' as const, launch: '%2', pressedAt: at, messaged: 'delivered' as const },
  };
  const blessings = {
    kept: {
      sessionId: 'other',
      kinds: [],
      status: 'running' as const,
      blessedAt: at,
      expiresAt: '2026-12-21T01:00:00.000Z',
    },
  };
  const document = {
    format: 1 as const,
    interrupted: { old: { at: 'not an instant' }, unused: { at, phase: 'pressed', launch: 'old' } },
    ladderNudges: 17,
    ladderRetries: { broken: null },
    ladderRestarts: ['unreadable'],
    unknownPreviewField: { value: false },
    recoveryEpisodes: episodes,
    recoveryNotes: {
      g: {
        at,
        lastAt: at,
        launch: '%2',
        phase: 'sent' as const,
        tries: 1,
        sendId: 'own-note',
        delivery: 'delivered' as const,
      },
    },
    recoveryRestarts: { g: [at] },
    recoveryDelays: { g: { count: 2, lastAtMs: Date.parse(at) } },
    blessings,
    machineNotices: { sample: { other: ['node'] } },
    lastFingerprint: 'remembered',
  };
  await fake.kernel.state.write(WARDEN_STATE, document);
  const current = parseWardenRuntimeState(await store.read());
  expect(current.recoveryEpisodes).toEqual(episodes);
  expect(current.recoveryNotes?.g?.sendId).toBe('own-note');
  expect(current.recoveryRestarts?.g).toEqual([at]);
  expect(current.blessings).toEqual(blessings);
  expect(current.lastFingerprint).toBe('remembered');
  for (const key of ['interrupted', 'ladderNudges', 'ladderRetries', 'ladderRestarts', 'unknownPreviewField'])
    expect(current).not.toHaveProperty(key);
  await store.write(current);
  const saved = await fake.kernel.state.read(WARDEN_STATE);
  expect(saved.ok).toBe(true);
  if (!saved.ok) throw Error('current state became unreadable');
  expect(saved.value).toMatchObject({
    format: 1,
    recoveryEpisodes: episodes,
    blessings,
    machineNotices: document.machineNotices,
  });
  expect(await settings.read()).toEqual(before);
});
