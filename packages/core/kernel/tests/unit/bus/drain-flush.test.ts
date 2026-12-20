import { describe, expect, test } from 'bun:test';
import { loose, makeRig, ok, rid, settle } from './rig.ts';

describe('what the process does before it says it is drained', () => {
  test('it says drained only after its flush has ended, and only once however often the host asks', async () => {
    let release!: () => void;
    const gate = new Promise<void>(resolve => (release = resolve));
    let flushes = 0;
    const rig = await makeRig({
      beforeDrained: async () => {
        flushes += 1;
        await gate;
      },
    });
    const draining = rig.host.drain();
    await settle();
    expect(rig.procT.sent.some(frame => frame.t === 'drained')).toBe(false);
    release();
    expect(await draining).toBe('drained');
    expect(rig.procT.sent.filter(frame => frame.t === 'drained')).toHaveLength(1);
    expect(flushes).toBe(1);
  });

  test('a flush that fails still lets the drain end; a bus that ends first never sends drained', async () => {
    const failing = await makeRig({
      beforeDrained: () => Promise.reject(new Error('disk')),
    });
    expect(await failing.host.drain()).toBe('drained');
    const never = await makeRig({ beforeDrained: () => new Promise<void>(() => undefined) });
    const draining = never.host.drain();
    await settle();
    never.procT.close();
    await settle();
    expect(never.procT.sent.some(frame => frame.t === 'drained')).toBe(false);
    expect(await draining).toBe('timeout');
  });

  test('a method that opts out of replay runs again for the same id, while a repeat that arrives mid-run still waits for the one answer', async () => {
    const rig = await makeRig();
    const call = loose(rig.ask);
    expect(await call(rid('f'), 'fresh', 1)).toEqual(ok(1));
    expect(await call(rid('f'), 'fresh', 1)).toEqual(ok(1));
    expect(rig.ran.fresh).toBe(2);
    expect(rig.procT.sent.filter(frame => frame.t === 'res' && frame.replayed)).toHaveLength(0);
    const first = call(rid('g'), 'send', 1);
    const second = call(rid('g'), 'send', 1);
    await settle();
    rig.gate.resolve();
    expect(await first).toEqual(ok('sent'));
    expect(await second).toEqual(ok('sent'));
    expect(rig.ran.send).toBe(1);
  });
});
