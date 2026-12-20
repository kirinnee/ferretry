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
  const late: { linkMarks?: { one: (summary: never) => Promise<{ link?: unknown }> } } = {};
  const context = {
    kernel: {
      clock,
      hosted: {
        peer: (kind: string) => peers.get(kind),
        onState: (kind: string, listener: (state: string) => void) => {
          heard.set(kind, listener);
          return () => heard.delete(kind);
        },
      },
      lifecycle: { onStop: (fn: () => Promise<void>) => void stops.push(() => void fn()) },
    },
    registry: new FerretRegistry([record]),
    service: { bindRemote: (remote: unknown) => void bound.push(remote) },
    log: { warn: (line: string) => void warned.push(line) },
    late,
  } as unknown as FerretsContext;
  const peer = (answer: unknown) => ({
    call: async (id: unknown, method: unknown, body: unknown) => {
      calls.push({ id, method, body });
      return answer;
    },
  });
  return { clock, peers, heard, calls, stops, warned, bound, late, context, peer };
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

  test('looks at the links on a timer, hears a host come up through its bus peer, and stops with the daemon', async () => {
    const r = rig();
    r.peers.set(
      'tails@h1',
      r.peer({ ok: true, value: { boot: 'b1', ferrets: [{ ferretId: mine, epoch: 1, seq: 2 }] } }),
    );
    feature?.register(r.context);
    await r.clock.advance(1_000);
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(r.calls.map(call => call.method)).toEqual(['tails.resume']);
    expect(String(r.calls[0]?.id)).toMatch(/^remote-\d+-1$/u);
    expect(r.heard.has('tails@h1')).toBe(true);
    for (const stop of r.stops) stop();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(r.heard.has('tails@h1')).toBe(false);
    expect(r.clock.pending()).toBe(0);
  });

  test('a host that is not linked has no peer to call', async () => {
    const r = rig();
    feature?.register(r.context);
    await r.clock.advance(1_000);
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(r.calls).toEqual([]);
  });
});
