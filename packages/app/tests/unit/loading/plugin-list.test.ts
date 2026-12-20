import { describe, expect, test } from 'bun:test';
import { verifyPluginList } from '../../../src/loading/plugin-list.ts';
import { fromBase64UrlFixed, toBase64Url } from '../../../src/session/wire/binary.ts';
import { crypto, entry, HASH_A, makeDaemon, withClient } from './support.ts';

describe('verifyPluginList', () => {
  test('a list signed by the daemon this device paired with is believed', async () => {
    const daemon = await makeDaemon();
    const body = await daemon.list([entry('notes', withClient('notes', HASH_A))]);
    const verdict = await verifyPluginList(body, daemon.daemonId, crypto);
    expect(verdict.ok).toBe(true);
    if (verdict.ok) expect(verdict.list.entries.map(e => e.id)).toEqual(['notes']);
  });

  test('a built-in package’s declared bridges are read, and are covered by the signature', async () => {
    const daemon = await makeDaemon();
    const bridges = { consumes: ['kernel'], routes: ['GET /v1/notes'], sockets: [], events: ['notes.changed'] };
    const body = (await daemon.list([entry('notes', { ...withClient('notes', HASH_A), bridges })])) as {
      entries: { bridges: { routes: string[] } }[];
    };
    const verdict = await verifyPluginList(body, daemon.daemonId, crypto);
    expect(verdict.ok && verdict.list.entries[0]?.bridges).toEqual(bridges);
    (body.entries[0] as { bridges: { routes: string[] } }).bridges.routes.push('POST /v1/pair');
    expect(await verifyPluginList(body, daemon.daemonId, crypto)).toEqual({
      ok: false,
      why: 'the plugin list signature does not verify',
    });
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
    // The same daemon key and the same document, signed under the catalog manifest label: a real signature, never a list's.
    const daemon = await makeDaemon('manifest');
    expect((await verifyPluginList(await daemon.list([entry('notes')]), daemon.daemonId, crypto)).ok).toBe(false);
  });

  test('a signature with one byte flipped never verifies, wherever the byte is', async () => {
    // Flip a DECODED byte. Rewriting the last two base64url characters is not a flip: they come from byte 63 alone, the
    // top byte of S (< 2^253), which is zero about one time in 16, and then the text already ends in `AA` and verifies.
    for (let round = 0; round < 32; round += 1) {
      const daemon = await makeDaemon();
      const body = await daemon.list([entry('notes')]);
      const bytes = fromBase64UrlFixed(String(body.signature), 64);
      if (bytes === null) throw new Error('the test daemon signed something that is not a 64-byte signature');
      for (const at of [0, 31, 63]) {
        const flipped = bytes.slice();
        flipped[at] = (flipped[at] as number) ^ 0x01;
        const signature = toBase64Url(flipped);
        expect(signature).not.toBe(body.signature);
        expect((await verifyPluginList({ ...body, signature }, daemon.daemonId, crypto)).ok).toBe(false);
      }
    }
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
