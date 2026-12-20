import { describe, expect, test } from 'bun:test';
import { BUS_LIMITS, type BusFrame, HELLO_REFUSALS } from '../../../contract/bus/index.ts';
import { ADMIT_HELD_FRAMES, type Admission, BusEngine, type SizedTransport } from '../../../bus/index.ts';
import { fixedClock } from '../../../testing/clock.ts';
import { HELLO, MemoryTransport, settle, welcome } from './rig.ts';

function host(admit: () => Promise<Admission>) {
  const transport = new MemoryTransport<BusFrame>();
  const clock = fixedClock();
  const engine = new BusEngine({ side: 'host', transport: transport as SizedTransport<never>, clock, admit });
  engine.start();
  return { engine, transport, clock };
}

describe('a hello judged later (a host link asks who the host is)', () => {
  test('holds the frames that arrive meanwhile and reads them in order once it is welcomed', async () => {
    let answer!: (admission: Admission) => void;
    const { engine, transport } = host(() => new Promise(resolve => (answer = resolve)));
    transport.receive(HELLO);
    transport.receive({ t: 'beat', n: 1 });
    transport.receive({ t: 'beat', n: 2 });
    expect(transport.sent).toEqual([]);
    expect(engine.state).toBe('hello');
    answer({ ok: true, welcome: welcome() });
    await settle();
    expect(transport.sent[0]).toMatchObject({ t: 'welcome' });
    expect(engine.state).toBe('ready');
  });

  test('a refusal that comes later is sent and closes the bus; held frames are not read', async () => {
    const { transport } = host(async () => ({ ok: false, code: 'unknown-host' }));
    transport.receive(HELLO);
    transport.receive({ t: 'beat', n: 1 });
    await settle();
    expect(transport.sent[0]).toEqual({ t: 'refused', code: 'unknown-host', sentence: HELLO_REFUSALS['unknown-host'] });
    expect(transport.closedWith?.code).toBe('refused');
  });

  test('a judgment that fails is refused as an unknown process', async () => {
    const { transport } = host(() => Promise.reject(new Error('gate is down')));
    transport.receive(HELLO);
    await settle();
    expect(transport.sent[0]).toMatchObject({ t: 'refused', code: 'unknown-process' });
  });

  test('one that never answers ends at the hello deadline, and a late answer changes nothing', async () => {
    let answer!: (admission: Admission) => void;
    const { transport, clock, engine } = host(() => new Promise(resolve => (answer = resolve)));
    transport.receive(HELLO);
    await clock.advance(BUS_LIMITS.helloMs);
    expect(transport.closedWith?.code).toBe('missed-beats');
    answer({ ok: true, welcome: welcome() });
    await settle();
    expect(transport.sent).toEqual([]);
    expect(engine.state).toBe('closed');
  });

  test('a peer that sends more than the held bound while it waits is closed', async () => {
    const { transport } = host(() => new Promise<Admission>(() => undefined));
    transport.receive(HELLO);
    for (let n = 0; n <= ADMIT_HELD_FRAMES; n += 1) transport.receive({ t: 'beat', n });
    expect(transport.closedWith?.code).toBe('overflow');
  });
});
