import { describe, expect, test } from 'bun:test';
import { HELD_SENDS_MAX, WANTED_RETRY_MS } from '../../../../daemon/lib/link-state/index.ts';
import { back, ferret, request, rig } from './support.ts';

describe('a full hold', () => {
  test('refuses the next send with its reason and keeps the ones it has', async () => {
    const { service, calls } = rig();
    for (let n = 0; n < HELD_SENDS_MAX; n += 1) await service.deliver('h1', ferret, request(`s${n}`));
    const outcome = await service.deliver('h1', ferret, request('one-too-many'));
    expect(outcome).toEqual({
      outcome: 'refused',
      reason: `the ${HELD_SENDS_MAX} sends held for this machine are the most it keeps`,
    });
    expect(service.held('h1')).toHaveLength(HELD_SENDS_MAX);
    expect(calls).toEqual([]);
  });

  test('the same attempt offered again is still the held one, not a refusal', async () => {
    const { service } = rig();
    for (let n = 0; n < HELD_SENDS_MAX; n += 1) await service.deliver('h1', ferret, request(`s${n}`));
    expect((await service.deliver('h1', ferret, request('s0'))).outcome).toBe('held');
  });

  test('another host has its own hold', async () => {
    const { service } = rig();
    for (let n = 0; n < HELD_SENDS_MAX; n += 1) await service.deliver('h1', ferret, request(`s${n}`));
    expect((await service.deliver('h2', ferret, request('x'))).outcome).toBe('held');
  });
});

describe('one bounded retry of a failed "still wanted?" lookup', () => {
  test('a lookup that fails once is looked at again after the pause, and then the send goes', async () => {
    const { service, calls, behaviour, clock, said } = rig();
    let failures = 1;
    behaviour.wanted = async () => {
      if (failures-- > 0) throw new Error('ledger busy');
      return true;
    };
    await service.deliver('h1', ferret, request('s1'));
    await service.linkUp('h1', back('b1'));
    expect(calls.filter(call => call.startsWith('hand'))).toEqual([]);
    expect(said.some(line => line.includes('ledger busy'))).toBe(true);
    expect(service.held('h1')).toHaveLength(1);
    await clock.advance(WANTED_RETRY_MS);
    await Promise.resolve();
    await Bun.sleep(0);
    expect(calls.filter(call => call.startsWith('hand'))).toEqual(['hand h1 s1#1']);
    expect(service.held('h1')).toEqual([]);
  });

  test('a second failure leaves it held with no timer running', async () => {
    const { service, behaviour, clock } = rig();
    behaviour.wanted = async () => {
      throw new Error('ledger busy');
    };
    await service.deliver('h1', ferret, request('s1'));
    await service.linkUp('h1', back('b1'));
    await clock.advance(WANTED_RETRY_MS);
    await Bun.sleep(0);
    expect(clock.pending()).toBe(0);
    expect(service.held('h1')).toHaveLength(1);
  });

  test('a lookup that works again resets the retry for the next failure', async () => {
    const { service, behaviour, clock } = rig();
    let mode: 'fail' | 'ok' = 'fail';
    behaviour.wanted = async () => {
      if (mode === 'fail') throw new Error('ledger busy');
      return true;
    };
    await service.deliver('h1', ferret, request('s1'));
    await service.linkUp('h1', back('b1'));
    mode = 'ok';
    await clock.advance(WANTED_RETRY_MS);
    await Bun.sleep(0);
    expect(service.held('h1')).toEqual([]);
    mode = 'fail';
    await service.linkDown('h1');
    await service.deliver('h1', ferret, request('s2'));
    await service.linkUp('h1', back('b1'));
    expect(clock.pending()).toBe(1);
  });
});

describe('a revoked host is forgotten', () => {
  test('its held sends are settled refused and dropped, and its chip goes', async () => {
    const { service, calls } = rig();
    await service.deliver('h1', ferret, request('a'));
    await service.deliver('h1', ferret, request('b'));
    await service.deliver('h2', ferret, request('c'));
    await service.forget('h1');
    expect(calls).toEqual(['refused a#1 that machine was removed', 'refused b#1 that machine was removed']);
    expect(service.held('h1')).toEqual([]);
    expect(service.held('h2')).toHaveLength(1);
    expect(service.chip('h1')).toEqual({ show: 'none' });
  });

  test('a send for it is refused, not held, and nothing is handed', async () => {
    const { service, calls } = rig();
    await service.forget('h1');
    expect(await service.deliver('h1', ferret, request('a'))).toEqual({
      outcome: 'refused',
      reason: 'that machine was removed',
    });
    expect(calls).toEqual([]);
  });

  test('forgetting a host nobody heard of is harmless', async () => {
    const { service, calls } = rig();
    await service.forget('never');
    expect(calls).toEqual([]);
  });

  test('a ledger that fails to settle one does not stop the others, and a pending retry is cancelled', async () => {
    const { service, behaviour, clock, calls, said } = rig();
    behaviour.wanted = async () => {
      throw new Error('ledger busy');
    };
    await service.deliver('h1', ferret, request('a'));
    await service.linkUp('h1', back('b1'));
    expect(clock.pending()).toBe(1);
    behaviour.refused = async () => {
      throw new Error('no ledger');
    };
    await service.deliver('h1', ferret, request('b'));
    await service.forget('h1');
    expect(clock.pending()).toBe(0);
    expect(calls.filter(call => call.startsWith('refused'))).toHaveLength(2);
    expect(said.some(line => line.includes('no ledger'))).toBe(true);
  });

  test('a host that links again is no longer forgotten', async () => {
    const { service } = rig();
    await service.forget('h1');
    await service.linkUp('h1', back('b1'));
    expect(await service.deliver('h1', ferret, request('a'))).toEqual({ outcome: 'handed' });
    expect(service.chip('h1')).toEqual({ show: 'none' });
  });
});
