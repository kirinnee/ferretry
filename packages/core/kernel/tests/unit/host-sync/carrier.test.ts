/**
 * Device Sync through the PRODUCTION carrier: the real session layer seals each frame, bounds it, paces it against the
 * peer's credit and asks the per-frame permit just before it leaves. A fake downstream cannot show any of that, so the
 * bounds the reviewer measured (a frame's carried size, an object-scoped denial, the catch-up's pacing) are proved here.
 */
import { expect, test } from 'bun:test';
import type { CallContext } from '../../../contract/route.ts';
import type { SocketDownstream } from '../../../contract/socket.ts';
import type { SyncSnapshot, SyncVersion } from '../../../contract/sync.ts';
import { MAX_PLAINTEXT_BYTES } from '../../../host/session/index.ts';
import { SYNC_MAX_BUFFER_BYTES, SYNC_MAX_OBJECTS } from '../../../host/sync/lib/limits.ts';
import { syncAccept } from '../../../host/sync/lib/socket.ts';
import { fixture, pairedDevice, settle, TestClient } from '../host-session/harness.ts';
import { request } from '../host/fixtures.ts';
import { append, FakeSource } from './support.ts';

/** The worst-case characters of a JSON string: every one is escaped (or multi-byte) once in the page and again when carried. */
const FILLS = ['"', '\\', '\u0001', '日', '😀', 'x'] as const;
const WORST_ID = `thing:${'"'.repeat(122)}`;

/** A source whose snapshot honours `maxBytes` the way a conforming one does: the biggest page whose JSON fits. */
class PagedSource extends FakeSource {
  fill: string = 'x';
  snapshots = 0;

  override snapshot(_id?: string, maxBytes = 0): SyncSnapshot | undefined {
    this.snapshots += 1;
    const version = this.head() as SyncVersion;
    const unit = new TextEncoder().encode(JSON.stringify(this.fill).slice(1, -1)).length;
    const page = this.fill.repeat(Math.floor((maxBytes - 2) / unit));
    return { version, page, more: true };
  }
}

interface Rig {
  readonly fx: Awaited<ReturnType<typeof fixture>>;
  readonly client: TestClient;
  readonly downstream: () => SocketDownstream;
  /** Say a grant changed: every open socket asks its guard again. */
  recheck(): void;
  /** Everything the daemon has said on the stream so far, as the device reads it. */
  frames(t?: string): Record<string, unknown>[];
  say(frame: unknown): Promise<void>;
}

async function connect(sources: () => readonly FakeSource[], options: { credit?: boolean } = {}): Promise<Rig> {
  const fx = await fixture();
  let downstream: SocketDownstream | undefined;
  const rechecks = new Set<() => void>();
  const attachment = await syncAccept({
    sources,
    rechecks: listener => {
      rechecks.add(listener);
      return () => rechecks.delete(listener);
    },
  })({ request: request('GET', '/v1/sync') } as unknown as CallContext);
  fx.sockets = {
    upgrade: async () => ({
      outcome: 'accepted',
      attach: async down => {
        downstream = down;
        return attachment(down);
      },
    }),
    reauthorize: () => true,
  };
  const device = await pairedDevice(fx.device);
  const client = TestClient.open(fx);
  client.returnsCredit = options.credit ?? true;
  await client.handshake(fx.daemonId);
  await client.auth(device, { path: '/v1/sync' }, 'stream');
  return {
    fx,
    client,
    downstream: () => downstream as SocketDownstream,
    recheck: () => {
      for (const listener of rechecks) listener();
    },
    frames: t =>
      client.records
        .filter(record => record.t === 'data')
        .map(record => JSON.parse(record.text as string) as Record<string, unknown>)
        .filter(frame => t === undefined || frame.t === t),
    say: async frame => {
      await client.send({ t: 'data', text: JSON.stringify(frame) });
      await client.pump();
    },
  };
}

const subscribe = (...ids: string[]) => ({
  t: 'sync-subscribe',
  objects: ids.map(id => ({ id, from: 'none' as const })),
});

test('a legal reset page is delivered whole, whatever its characters cost once carried', async () => {
  for (const fill of FILLS) {
    const source = new PagedSource();
    source.fill = fill;
    const rig = await connect(() => [source]);
    await rig.say(subscribe(WORST_ID));
    const resets = rig.frames('sync-reset');
    expect(resets).toHaveLength(1);
    expect(resets[0]).toMatchObject({ object: WORST_ID, more: true });
    expect(rig.client.last('stream-close')).toBeUndefined();
    expect(rig.client.end).toBeUndefined();
  }
});

test('a live change that fits the inner frame but not the carried record becomes a reset, never a 1009', async () => {
  const source = new PagedSource();
  const rig = await connect(() => [source]);
  await rig.say(subscribe('thing:1'));
  // Quote-heavy: 2 bytes each in the frame's JSON, 4 once the data record escapes it again.
  source.push(append('"'.repeat(20_000)));
  await rig.client.pump();
  expect(rig.client.last('stream-close')).toBeUndefined();
  expect(rig.frames().map(frame => frame.t)).toEqual(['sync-reset', 'sync-reset']);
});

test('a catch-up whose frames fit but whose carried records would pass the budget is one reset, never a close', async () => {
  const source = new PagedSource();
  // ~1,000 KiB of inner JSON (under 1 MiB) that is ~1.9 MiB once carried.
  for (let n = 0; n < 31; n += 1) source.push(append('"'.repeat(16_000)));
  const rig = await connect(() => [source]);
  await rig.say({ t: 'sync-subscribe', objects: [{ id: 'thing:1', from: { epoch: 1, seq: 0 } }] });
  expect(rig.client.last('stream-close')).toBeUndefined();
  expect(rig.frames().map(frame => frame.t)).toEqual(['sync-reset']);
});

test('a replay just under the budget is delivered whole on a fast link', async () => {
  const source = new PagedSource();
  for (let n = 0; n < 100; n += 1) source.push(append(`${n}:${'x'.repeat(10_000)}`));
  const rig = await connect(() => [source]);
  await rig.say({ t: 'sync-subscribe', objects: [{ id: 'thing:1', from: { epoch: 1, seq: 0 } }] });
  expect(rig.client.last('stream-close')).toBeUndefined();
  // Six rows of this size fill one message, and none of the hundred is missing or out of line.
  expect(rig.frames().map(frame => frame.t)).toEqual([...Array(17).fill('sync-change'), 'sync-idle']);
  const items = rig.frames('sync-change').flatMap(frame => (frame.change as { items: string[] }).items);
  expect(items.map(item => Number(item.split(':')[0]))).toEqual(Array.from({ length: 100 }, (_, n) => n));
});

test('the most objects a socket may follow all get their reset page on a fast link', async () => {
  const source = new PagedSource();
  const rig = await connect(() => [source]);
  const ids = Array.from({ length: SYNC_MAX_OBJECTS }, (_, n) => `thing:${n}`);
  await rig.say(subscribe(...ids));
  await rig.client.pumpUntil(() => rig.frames('sync-reset').length >= ids.length);
  expect(rig.client.last('stream-close')).toBeUndefined();
  expect(rig.client.end).toBeUndefined();
  expect(rig.frames('sync-reset').map(frame => frame.object)).toEqual(ids);
});

test('a slow reader keeps the host memory-bounded and still gets everything once it reads', async () => {
  const source = new PagedSource();
  const rig = await connect(() => [source], { credit: false });
  const ids = Array.from({ length: SYNC_MAX_OBJECTS }, (_, n) => `thing:${n}`);
  await rig.say(subscribe(...ids));
  expect(rig.client.last('stream-close')).toBeUndefined();
  expect(rig.downstream().bufferedBytes()).toBeLessThanOrEqual(SYNC_MAX_BUFFER_BYTES);
  // It has not started the rest of the catch-up: only what the window can take was asked of the source.
  expect(source.snapshots).toBeLessThan(ids.length);
  rig.client.returnsCredit = true;
  rig.client.credit(32);
  await rig.client.pumpUntil(() => rig.frames('sync-reset').length >= ids.length);
  expect(rig.frames('sync-reset')).toHaveLength(ids.length);
  expect(rig.client.last('stream-close')).toBeUndefined();
});

test('a slow reader that is also flooded with live changes is closed 1013, with the host side still bounded', async () => {
  const source = new PagedSource();
  const rig = await connect(() => [source], { credit: false });
  await rig.say(subscribe('thing:1'));
  let peak = 0;
  for (let n = 0; n < 400 && rig.client.last('stream-close') === undefined; n += 1) {
    source.push(append('y'.repeat(30_000)));
    peak = Math.max(peak, rig.downstream().bufferedBytes());
    await settle(1);
    if (n % 20 === 19) rig.client.credit(1);
    if (n % 20 === 19) await rig.client.pump();
  }
  rig.client.returnsCredit = true;
  rig.client.credit(32);
  await rig.client.pumpUntil(() => rig.client.last('stream-close') !== undefined);
  expect(peak).toBeLessThanOrEqual(SYNC_MAX_BUFFER_BYTES + MAX_PLAINTEXT_BYTES);
  expect(rig.client.last('stream-close')?.code).toBe(1013);
});

test('a frame denied after a grant change drops only its object: its gone is sent and the others keep flowing', async () => {
  const kept = Object.assign(new PagedSource(), { kind: 'kept' });
  const lost = Object.assign(new PagedSource(), { kind: 'lost' });
  const rig = await connect(() => [kept, lost]);
  await rig.say(subscribe('kept:1', 'lost:1'));
  expect(rig.frames('sync-reset')).toHaveLength(2);
  // Both objects have a change queued behind the carrier's pull, then one grant is lost before the bytes leave.
  kept.push(append('before'));
  lost.push(append('secret'));
  lost.allowed = false;
  await rig.client.pumpUntil(() => rig.frames().some(frame => frame.t === 'sync-gone'));
  expect(rig.client.end).toBeUndefined();
  expect(rig.client.last('stream-close')).toBeUndefined();
  const after = rig.frames().slice(2);
  expect(after).toContainEqual({ t: 'sync-gone', object: 'lost:1' });
  expect(JSON.stringify(after)).not.toContain('secret');
  expect(after.filter(frame => frame.object === 'lost:1')).toEqual([{ t: 'sync-gone', object: 'lost:1' }]);
  expect(after).toContainEqual(expect.objectContaining({ t: 'sync-change', object: 'kept:1' }));
  kept.push(append('later'));
  await rig.client.pump();
  expect(rig.frames('sync-change').filter(frame => frame.object === 'kept:1')).toHaveLength(2);
  expect(rig.client.end).toBeUndefined();
});

test('a frame queued for an object that was then denied is never sent, even if the grant comes back', async () => {
  const lost = Object.assign(new PagedSource(), { kind: 'lost' });
  const rig = await connect(() => [lost]);
  await rig.say(subscribe('lost:1'));
  lost.push(append('one'));
  lost.allowed = false;
  rig.recheck();
  lost.allowed = true;
  await rig.client.pump();
  expect(rig.frames().slice(1)).toEqual([{ t: 'sync-gone', object: 'lost:1' }]);
  expect(rig.client.end).toBeUndefined();
});

test('a revoked device still ends the whole stream', async () => {
  const source = new PagedSource();
  const rig = await connect(() => [source]);
  await rig.say(subscribe('thing:1'));
  source.push(append('queued'));
  rig.fx.sockets.reauthorize = () => false;
  for (const watch of rig.fx.device.watches.values()) for (const item of watch) item.regranted();
  await rig.client.pump();
  expect(rig.client.last('stream-close')?.code).toBe(1008);
  expect(rig.client.end?.code).toBe(4440);
});
