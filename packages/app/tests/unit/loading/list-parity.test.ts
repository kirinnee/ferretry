import { describe, expect, test } from 'bun:test';
import {
  PluginListEntrySchema as DaemonEntrySchema,
  SignedPluginListDocumentSchema as DaemonDocumentSchema,
} from '../../../../plugins/plugin-host/contract/wire.ts';
import { PluginListEntrySchema as AppEntrySchema } from '../../../src/loading/plugin-list.ts';

/**
 * The app cannot import Plugin Host's contract (a shell reaches a plugin only through a generated registry), so it mirrors the
 * daemon's list entry. THIS test is what keeps the two one fact: the same keys, and the same verdict on the same documents.
 * A test may read the plugin; the shell's own code may not.
 */
const HASH = 'a'.repeat(64);
const entry = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: 'hello-panel',
  version: '0.1.0',
  origin: 'added',
  core: false,
  chatSet: false,
  state: 'running',
  client: { hash: HASH, url: `/v1/plugins/hello-panel/client/${HASH}.js` },
  ...over,
});

describe('the app reads a list entry as the daemon writes it', () => {
  test('both schemas name the same fields', () => {
    expect(Object.keys(AppEntrySchema.shape).sort()).toEqual(Object.keys(DaemonEntrySchema.shape).sort());
  });

  const samples: readonly [string, Record<string, unknown>][] = [
    ['a plain added entry', entry()],
    ['a built-in with no client half', entry({ id: 'kernel', origin: 'in-tree', core: true, client: undefined })],
    ['a reason', entry({ state: 'parked', reason: 'it crashed twice' })],
    ['an unknown field', entry({ extra: 1 })],
    ['an unknown state', entry({ state: 'asleep' })],
    ['an unknown origin', entry({ origin: 'remote' })],
    ['a bad id', entry({ id: 'Hello Panel' })],
    ['an over-long id', entry({ id: `a${'b'.repeat(40)}` })],
    ['an empty version', entry({ version: '' })],
    ['a short hash', entry({ client: { hash: 'abc', url: `/v1/plugins/hello-panel/client/${HASH}.js` } })],
    ['a url off the plugin route', entry({ client: { hash: HASH, url: `/v1/elsewhere/${HASH}.js` } })],
    ['an empty reason', entry({ reason: '' })],
    ['an extra client field', entry({ client: { hash: HASH, url: `/v1/plugins/x/client/${HASH}.js`, more: true } })],
  ];
  for (const [name, sample] of samples)
    test(`same verdict on ${name}`, () => {
      expect(AppEntrySchema.safeParse(sample).success).toBe(DaemonEntrySchema.safeParse(sample).success);
    });

  test('the daemon document wraps the same entries', () => {
    const document = { daemonId: 'fy_daemon_x', signedAt: '2026-12-17T00:00:00.000Z', entries: [entry()] };
    expect(DaemonDocumentSchema.safeParse(document).success).toBe(true);
  });
});
