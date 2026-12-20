/**
 * A ferret's conversation over the kernel's REAL Device Sync socket (FT-14): the Conversation `tail` feature's source, behind
 * the kernel's own `/v1/sync` handler, over a window that follows the Tail mirror's rules. What the device reads is what a paired device
 * reads: a reset page, then rows in order, a resume by version with no row twice, one reset when it is too far behind or
 * the tail was rebuilt, and `sync-gone` when the object stops being its to see.
 */
import { describe, expect, test } from 'bun:test';
import type { TailRecord } from '@ferretry/core-ferrets/contract';
import type { ApiRequest, SessionPrincipal } from '@ferretry/kernel/contract';
import type { CallContext } from '../../../../../core/kernel/contract/route.ts';
import type { SocketDownstream } from '../../../../../core/kernel/contract/socket.ts';
import { syncAccept } from '../../../../../core/kernel/host/sync/lib/socket.ts';
import { contributions } from '../../support/tail-source.ts';
import { tailWindowDouble, type TailWindowDouble } from '../../support/tail-window.ts';

const LOCAL = { kind: 'local', privileged: false } as ApiRequest['arrival'];
const deviceRequest = (kind: SessionPrincipal['kind'] = 'device'): ApiRequest =>
  ({
    method: 'GET',
    path: '/v1/sync',
    arrival: { kind: 'carried' },
    principal: { kind },
  }) as unknown as ApiRequest;
const tokenRequest = { method: 'GET', path: '/v1/sync', arrival: LOCAL } as unknown as ApiRequest;

const OBJECT = 'conversation:f1';

const record = (seq: number, more: Partial<TailRecord> = {}): TailRecord => ({
  recordId: `r${seq}`,
  version: { epoch: 1, seq },
  kind: 'assistant-text',
  text: `words ${seq}`,
  ...more,
});

class Wire implements SocketDownstream {
  readonly frames: Record<string, unknown>[] = [];
  send(frame: string | Uint8Array, permit?: () => boolean, onDenied?: () => void): number | undefined {
    if (permit !== undefined && !permit()) {
      onDenied?.();
      return 0;
    }
    this.frames.push(JSON.parse(typeof frame === 'string' ? frame : new TextDecoder().decode(frame)));
    return 1;
  }
  close(): void {}
  bufferedBytes(): number {
    return 0;
  }
  of(t: string): Record<string, unknown>[] {
    return this.frames.filter(frame => frame.t === t);
  }
  /** The ids of the rows the device holds after reading every frame, the way a device applies them. */
  rows(): string[] {
    const held: string[] = [];
    for (const frame of this.frames) {
      if (frame.t === 'sync-reset')
        held.splice(0, held.length, ...(frame.snapshot as { id: string }[]).map(row => row.id));
      if (frame.t === 'sync-change') {
        const change = frame.change as { op: string; items: { id: string }[] };
        for (const item of change.items) held.push(item.id);
      }
    }
    return held;
  }
}

/** One ferret's tail as the mirror keeps it, the feature over it, and the kernel's socket on top. */
function rig(options: { window?: TailWindowDouble } = {}) {
  const window = options.window ?? tailWindowDouble();
  let view: TailWindowDouble | undefined = window;
  const items = contributions((ferret: string) => (ferret === 'f1' ? view : undefined));
  const rechecks = new Set<() => void>();
  const connect = async (request: ApiRequest = deviceRequest()) => {
    const wire = new Wire();
    const accept = syncAccept({
      sources: () => items.map(each => each.item),
      rechecks: listener => {
        rechecks.add(listener);
        return () => rechecks.delete(listener);
      },
    });
    const handler = await (await accept({ request } as unknown as CallContext))(wire);
    await handler.open();
    return {
      wire,
      subscribe: (from: unknown = 'none') =>
        handler.fromClient(JSON.stringify({ t: 'sync-subscribe', objects: [{ id: OBJECT, from }] })),
      close: () => handler.close(),
    };
  };
  return {
    window,
    connect,
    recheck: () => {
      for (const listener of rechecks) listener();
    },
    /** The ferret goes away: the mirror holds no tail for it any more. */
    dropTail: () => (view = undefined),
  };
}

describe('conversation:<ferretId> over /v1/sync', () => {
  test('a device gets a reset page of the rows held, then each new row once, in order', async () => {
    const r = rig();
    for (const seq of [1, 2, 3]) r.window.push(record(seq));
    const device = await r.connect();

    device.subscribe();
    r.window.push(record(4));
    r.window.push(record(5, { kind: 'tool-call', text: undefined, tool: { name: 'Bash', id: 't1' } }));

    expect(device.wire.of('sync-reset')).toHaveLength(1);
    expect(device.wire.rows()).toEqual(['r1', 'r2', 'r3', 'r4', 'r5']);
    expect(device.wire.of('sync-reset')[0]).toMatchObject({ version: { epoch: 1, seq: 3 }, more: false });
  });

  test('a device that resumes by version is sent only what it lacks, with no row twice', async () => {
    const r = rig();
    for (const seq of [1, 2, 3]) r.window.push(record(seq));
    const first = await r.connect();
    first.subscribe();
    first.close();
    r.window.push(record(4));
    r.window.push(record(5));

    const again = await r.connect();
    again.subscribe({ epoch: 1, seq: 3 });

    expect(again.wire.of('sync-reset')).toHaveLength(0);
    expect(again.wire.rows()).toEqual(['r4', 'r5']);
    expect(again.wire.of('sync-idle')).toHaveLength(1);

    const idle = await r.connect();
    idle.subscribe({ epoch: 1, seq: 5 });
    expect(idle.wire.rows()).toEqual([]);
    expect(idle.wire.of('sync-idle')).toHaveLength(1);
  });

  test('a record the tail shows twice is one row, live and after a reset page', async () => {
    const r = rig();
    r.window.push(record(1));
    const device = await r.connect();
    device.subscribe();

    r.window.push(record(2, { recordId: 'r1', text: 'seen again' }));
    r.window.push(record(3));
    const later = await r.connect();
    later.subscribe();

    expect(device.wire.rows()).toEqual(['r1', 'r3']);
    expect(later.wire.rows()).toEqual(['r1', 'r3']);
  });

  test('a device too far behind gets one reset, then follows from it', async () => {
    const r = rig({ window: tailWindowDouble(3) });
    for (const seq of [1, 2]) r.window.push(record(seq));
    for (const seq of [3, 4, 5, 6, 7, 8]) r.window.push(record(seq));

    const device = await r.connect();
    device.subscribe({ epoch: 1, seq: 2 });
    r.window.push(record(9));

    expect(device.wire.of('sync-reset')).toHaveLength(1);
    expect(device.wire.of('sync-reset')[0]).toMatchObject({ version: { epoch: 1, seq: 8 }, more: true });
    expect(device.wire.rows()).toEqual(['r6', 'r7', 'r8', 'r9']);
  });

  test('a rebuilt tail is one reset, with the new epoch’s rows and none of the old', async () => {
    const r = rig();
    for (const seq of [1, 2]) r.window.push(record(seq));
    const device = await r.connect();
    device.subscribe();

    r.window.reset([
      record(1, { version: { epoch: 2, seq: 1 }, recordId: 'n1' }),
      record(2, { version: { epoch: 2, seq: 2 }, recordId: 'n2' }),
    ]);
    r.window.push(record(3, { version: { epoch: 2, seq: 3 }, recordId: 'n3' }));

    expect(device.wire.of('sync-reset')).toHaveLength(2);
    expect(device.wire.rows()).toEqual(['n1', 'n2', 'n3']);
  });

  test('a gap is a row of its own, in its place', async () => {
    const r = rig();
    r.window.push(record(1));
    const device = await r.connect();
    device.subscribe();

    r.window.push(record(2, { recordId: 'gap:reconnect:ab', kind: 'turn', text: 'gap:reconnect:item-9' }));
    r.window.push(record(3));

    const change = device.wire.of('sync-change')[0] as { change: { items: unknown[] } };
    expect(change.change.items[0]).toEqual({
      id: 'gap:reconnect:ab',
      kind: 'gap',
      reason: 'reconnect',
      filledBy: 'item-9',
    });
    expect(device.wire.rows()).toEqual(['r1', 'gap:reconnect:ab', 'r3']);
  });

  test('a row far larger than a page is clipped and says so, and the stream carries on', async () => {
    const r = rig();
    r.window.push(record(1, { text: 'x'.repeat(300_000) }));
    const device = await r.connect();
    device.subscribe();
    r.window.push(record(2, { text: 'y'.repeat(300_000) }));
    r.window.push(record(3));

    const page = device.wire.of('sync-reset')[0] as { snapshot: { id: string; clipped?: boolean }[] };
    expect(page.snapshot[0]).toMatchObject({ id: 'r1', clipped: true });
    expect(device.wire.rows()).toEqual(['r1', 'r2', 'r3']);
    expect(device.wire.of('sync-gone')).toHaveLength(0);
  });

  test('a caller that is not a paired device is told the object is gone, as for a ferret that does not exist', async () => {
    const r = rig();
    r.window.push(record(1));

    for (const request of [tokenRequest, deviceRequest('member'), deviceRequest('link')]) {
      const caller = await r.connect(request);
      caller.subscribe();
      expect(caller.wire.frames).toEqual([{ t: 'sync-gone', object: OBJECT }]);
    }
    const stranger = await r.connect();
    stranger.subscribe();
    expect(stranger.wire.frames[0]?.t).toBe('sync-reset');
    const absent = await r.connect();
    absent.wire.frames.length = 0;
    r.dropTail();
    absent.subscribe();
    expect(absent.wire.frames).toEqual([{ t: 'sync-gone', object: OBJECT }]);
  });

  test('an object that stops being the caller’s to see ends with sync-gone and no further row', async () => {
    const r = rig();
    r.window.push(record(1));
    const device = await r.connect();
    device.subscribe();

    r.dropTail();
    r.recheck();
    r.window.push(record(2));

    expect(device.wire.of('sync-gone')).toEqual([{ t: 'sync-gone', object: OBJECT }]);
    expect(device.wire.rows()).toEqual(['r1']);
  });
});
