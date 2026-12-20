import { describe, expect, test } from 'bun:test';
import { fixedClock } from '@ferretry/kernel/testing';
import { FerretRegistry } from '../../../../daemon/lib/registry/registry.ts';
import type { FerretRecord } from '../../../../contract/index.ts';
import { T0, ferretId } from '../../../../contract/testing/index.ts';
import features from '../../../../daemon/generated/features.ts';
import type { FerretsContext } from '../../../../daemon/features/types.ts';

const feature = features.find(entry => entry.id === 'remote-machines');
const mine = ferretId('mw7bp88g-50e00159');
const record: FerretRecord = {
  format: 1,
  id: mine,
  name: 'fern',
  role: 'lead',
  harness: 'claude-code',
  runner: 'tmux',
  machine: 'h1',
  folder: '/work',
  state: 'idle',
  createdAt: T0,
  stateAt: T0,
};

/** The pieces of the context this feature reads, with a hosted port whose `tails@h1` peer answers as the test says. */
function rig() {
  const clock = fixedClock();
  const peers = new Map<string, { call: (...args: unknown[]) => Promise<unknown> }>();
  const heard = new Map<string, (state: string) => void>();
  const calls: { id: unknown; method: unknown; body: unknown }[] = [];
  const stops: (() => void)[] = [];
  const warned: string[] = [];
  const bound: unknown[] = [];
  const told: string[] = [];
  const known: { value: readonly string[] | undefined } = { value: ['h1'] };
  const late: {
    hostRevoked?: (host: string) => Promise<void>;
    linkMarks?: { one: (summary: never) => Promise<{ link?: unknown }> };
  } = {};
  const context = {
    kernel: {
      clock,
      hosted: {
        peer: (kind: string) => peers.get(kind),
        onState: (kind: string, listener: (state: string) => void) => {
          heard.set(kind, listener);
          // The kernel tells a new listener the state now.
          listener('up');
          return () => heard.delete(kind);
        },
      },
      lifecycle: { onStop: (fn: () => Promise<void>) => void stops.push(() => void fn()) },
    },
    registry: new FerretRegistry([record]),
    ready: async () => undefined,
    needs: { gate: { knownHosts: async () => known.value } },
    service: { bindRemote: (remote: unknown) => void bound.push(remote) },
    log: { warn: (line: string) => void warned.push(line) },
    late,
    linkChanged: (ferret: unknown) => void told.push(String(ferret)),
  } as unknown as FerretsContext;
  const peer = (answer: unknown) => ({
    call: async (id: unknown, method: unknown, body: unknown) => {
      calls.push({ id, method, body });
      return answer;
    },
  });
  return { known, clock, peers, heard, calls, stops, warned, bound, told, late, context, peer };
}

describe('the remote-machines feature', () => {
  test('is in the generated list and contributes no route', () => {
    expect(feature).toBeDefined();
    expect(feature?.register(rig().context)).toBeUndefined();
  });

  test('binds the remote into the service and the chip into the list reads', async () => {
    const r = rig();
    feature?.register(r.context);
    expect(r.bound).toHaveLength(1);
    const marked = await r.late.linkMarks?.one({ ...record, machine: 'h1' } as never);
    expect(marked?.link).toMatchObject({ show: 'unreachable', held: 0 });
  });

  test('subscribes to a host that is already registered once the records are loaded, and stops with the daemon', async () => {
    const r = rig();
    r.peers.set(
      'tails@h1',
      r.peer({ ok: true, value: { boot: 'b1', ferrets: [{ ferretId: mine, epoch: 1, seq: 2 }] } }),
    );
    feature?.register(r.context);
    await new Promise(resolve => setTimeout(resolve, 0));
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(r.calls.map(call => call.method)).toEqual(['tails.resume']);
    expect(String(r.calls[0]?.id)).toMatch(/^remote-\d+-1$/u);
    expect(r.heard.has('tails@h1')).toBe(true);
    expect(r.clock.pending()).toBe(0);
    for (const stop of r.stops) stop();
    expect(r.heard.has('tails@h1')).toBe(false);
  });

  test('a link that goes down and comes back tells Device Sync of each ferret on that machine, with no registry change; a stopped daemon tells nothing more', async () => {
    const r = rig();
    r.peers.set('tails@h1', r.peer({ ok: true, value: { boot: 'b1', ferrets: [] } }));
    feature?.register(r.context);
    await new Promise(resolve => setTimeout(resolve, 0));
    await new Promise(resolve => setTimeout(resolve, 0));
    // Whatever the first hearing told, from here each move is told once: down (the chip appears), then up (it goes).
    for (let at = 0; at < 4; at += 1) await new Promise(resolve => setTimeout(resolve, 0));
    r.heard.get('tails@h1')?.('up');
    for (let at = 0; at < 4; at += 1) await new Promise(resolve => setTimeout(resolve, 0));
    r.told.length = 0;
    r.heard.get('tails@h1')?.('down');
    for (let at = 0; at < 4; at += 1) await new Promise(resolve => setTimeout(resolve, 0));
    expect(r.told).toEqual([String(mine)]);
    expect((await r.late.linkMarks?.one({ ...record, machine: 'h1' } as never))?.link).toMatchObject({
      show: 'unreachable',
    });
    r.heard.get('tails@h1')?.('down');
    for (let at = 0; at < 4; at += 1) await new Promise(resolve => setTimeout(resolve, 0));
    expect(r.told).toHaveLength(1);
    r.heard.get('tails@h1')?.('up');
    for (let at = 0; at < 4; at += 1) await new Promise(resolve => setTimeout(resolve, 0));
    expect(r.told).toEqual([String(mine), String(mine)]);
    expect((await r.late.linkMarks?.one({ ...record, machine: 'h1' } as never))?.link).toBeUndefined();
    for (const stop of r.stops) stop();
    r.heard.get('tails@h1')?.('down');
    for (let at = 0; at < 4; at += 1) await new Promise(resolve => setTimeout(resolve, 0));
    expect(r.told).toHaveLength(2);
  });

  test('a host Gate announces as revoked is forgotten: its chip goes', async () => {
    const r = rig();
    feature?.register(r.context);
    const before = await r.late.linkMarks?.one({ ...record, machine: 'h1' } as never);
    expect(before?.link).toBeDefined();
    await r.late.hostRevoked?.('h1');
    const after = await r.late.linkMarks?.one({ ...record, machine: 'h1' } as never);
    expect(after?.link).toBeUndefined();
  });

  test('a host Gate no longer knows at boot is settled as revoked; one it knows is not', async () => {
    const gone = rig();
    gone.known.value = [];
    feature?.register(gone.context);
    await new Promise(resolve => setTimeout(resolve, 0));
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(await gone.late.linkMarks?.one({ ...record, machine: 'h1' } as never)).toEqual({
      ...record,
      machine: 'h1',
    } as never);
    const kept = rig();
    feature?.register(kept.context);
    await new Promise(resolve => setTimeout(resolve, 0));
    await new Promise(resolve => setTimeout(resolve, 0));
    expect((await kept.late.linkMarks?.one({ ...record, machine: 'h1' } as never))?.link).toBeDefined();
  });

  test('records that cannot be loaded are said once and reject nothing: no host is looked for or settled', async () => {
    const r = rig();
    const unhandled: unknown[] = [];
    const note = (reason: unknown): void => void unhandled.push(reason);
    process.on('unhandledRejection', note);
    try {
      feature?.register({
        ...r.context,
        ready: async () => Promise.reject(new Error('the records could not be listed')),
      });
      await new Promise(resolve => setTimeout(resolve, 0));
      await new Promise(resolve => setTimeout(resolve, 0));
    } finally {
      process.off('unhandledRejection', note);
    }
    expect(unhandled).toEqual([]);
    expect(r.calls).toEqual([]);
    expect(r.clock.pending()).toBe(0);
    expect(r.warned).toEqual(['the ferrets on other machines were not looked for: the ferret records did not load']);
  });

  test('a host that never linked is looked for every second, and has no peer to call meanwhile', async () => {
    const r = rig();
    feature?.register(r.context);
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(r.clock.pending()).toBe(1);
    await r.clock.advance(3_000);
    expect(r.calls).toEqual([]);
    for (const stop of r.stops) stop();
    expect(r.clock.pending()).toBe(0);
  });
});
