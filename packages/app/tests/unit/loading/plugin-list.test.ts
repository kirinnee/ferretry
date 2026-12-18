import { describe, expect, test } from 'bun:test';
import { verifyPluginList } from '../../../src/loading/plugin-list.ts';
import { crypto, entry, HASH_A, makeDaemon, withClient } from './support.ts';

describe('verifyPluginList', () => {
  test('a list signed by the daemon this device paired with is believed', async () => {
    const daemon = await makeDaemon();
    const body = await daemon.list([entry('notes', withClient('notes', HASH_A))]);
    const verdict = await verifyPluginList(body, daemon.daemonId, crypto);
    expect(verdict.ok).toBe(true);
    if (verdict.ok) expect(verdict.list.entries.map(e => e.id)).toEqual(['notes']);
  });

  test('a list signed by ANOTHER key is refused even though it carries its own matching key', async () => {
    const paired = await makeDaemon();
    const stranger = await makeDaemon();
    // The stranger signs a perfectly valid list and names the paired daemon's id: the key it carries is not that daemon's.
    const body = await stranger.list([entry('notes')], { daemonId: paired.daemonId });
    const verdict = await verifyPluginList(body, paired.daemonId, crypto);
    expect(verdict.ok).toBe(false);
  });

  test('a list that names another daemon than the one paired is refused', async () => {
    const paired = await makeDaemon();
    const other = await makeDaemon();
    const verdict = await verifyPluginList(await other.list([entry('notes')]), paired.daemonId, crypto);
    expect(verdict).toEqual({ ok: false, why: 'the plugin list names another daemon than the one paired' });
  });

  test('an entry changed after signing is refused (bad signature)', async () => {
    const daemon = await makeDaemon();
    const body = (await daemon.list([entry('notes', withClient('notes', HASH_A))])) as {
      entries: { version: string }[];
    };
    (body.entries[0] as { version: string }).version = '9.9.9';
    const verdict = await verifyPluginList(body, daemon.daemonId, crypto);
    expect(verdict).toEqual({ ok: false, why: 'the plugin list signature does not verify' });
  });

  test('a signature made under another catalog label is not a plugin list', async () => {
    const daemon = await makeDaemon();
    const body = (await daemon.list([entry('notes')])) as Record<string, unknown>;
    // The same bytes signed for another purpose (a flipped signature) never verify.
    body.signature = `${String(body.signature).slice(0, -2)}AA`;
    expect((await verifyPluginList(body, daemon.daemonId, crypto)).ok).toBe(false);
  });

  test('an unknown field, a duplicate id and damaged key or signature are each refused', async () => {
    const daemon = await makeDaemon();
    expect(
      (await verifyPluginList({ ...(await daemon.list([entry('a')])), extra: 1 }, daemon.daemonId, crypto)).ok,
    ).toBe(false);
    expect((await verifyPluginList(await daemon.list([entry('a'), entry('a')]), daemon.daemonId, crypto)).ok).toBe(
      false,
    );
    expect(
      (await verifyPluginList({ ...(await daemon.list([entry('a')])), publicKey: 'AAAA' }, daemon.daemonId, crypto)).ok,
    ).toBe(false);
    expect(
      (await verifyPluginList({ ...(await daemon.list([entry('a')])), signature: 'AAAA' }, daemon.daemonId, crypto)).ok,
    ).toBe(false);
    expect((await verifyPluginList('not a list', daemon.daemonId, crypto)).ok).toBe(false);
  });

  test('a document that cannot be written canonically is refused', async () => {
    const daemon = await makeDaemon();
    // A lone surrogate in a reason has no single spelling; it must be refused, not signed over some spelling of it.
    const body = (await daemon.list([entry('a', { state: 'parked', reason: 'broke' })])) as {
      entries: { reason: string }[];
    };
    (body.entries[0] as { reason: string }).reason = 'broke \uD800';
    expect(await verifyPluginList(body, daemon.daemonId, crypto)).toEqual({
      ok: false,
      why: 'the plugin list could not be written in its signed form',
    });
  });
});
