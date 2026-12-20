import { describe, expect, test } from 'bun:test';
import { BUS_ERROR_SENTENCES, CRASH_BUDGET } from '../../../contract/bus/index.ts';
import {
  Caps,
  CrashBudget,
  fingerprint,
  Lanes,
  parkedPeer,
  parseHostFrame,
  parseProcessFrame,
} from '../../../bus/index.ts';
import { fixedClock } from '../../../testing/clock.ts';
import { fence, OWNER, rid } from './rig.ts';

describe('the crash budget', () => {
  test('3 crashes in 10 minutes park the process; an older crash no longer counts', async () => {
    const clock = fixedClock();
    const budget = new CrashBudget(() => clock.nowMs());
    expect(budget.record()).toEqual({ crashes: 1, of: 3, windowMs: CRASH_BUDGET.windowMs });
    await clock.advance(5 * 60_000);
    budget.record();
    expect(budget.parked).toBe(false);
    await clock.advance(4 * 60_000);
    expect(budget.record().crashes).toBe(3);
    expect(budget.parked).toBe(true);
    await clock.advance(2 * 60_000);
    expect(budget.state().crashes).toBe(2);
    expect(budget.parked).toBe(false);
  });

  test('an owner start clears the slate', () => {
    const budget = new CrashBudget(() => 1_000);
    for (let n = 0; n < 3; n += 1) budget.record();
    expect(budget.parked).toBe(true);
    budget.reset();
    expect(budget.parked).toBe(false);
  });

  test('every call to a parked process answers `parked` at once; its streams end the same way', async () => {
    const peer = parkedPeer();
    const parked = { ok: false, error: { code: 'parked', sentence: BUS_ERROR_SENTENCES.parked } };
    expect(await peer.call(rid('1') as never, 'anything' as never, 0 as never)).toEqual(parked as never);
    peer.cancel(rid('1'));
    peer.onEvent('x' as never, () => undefined)();
    const events: unknown[] = [];
    peer.open('t' as never, 'none', event => events.push(event))();
    expect(events).toEqual([{ kind: 'end', error: parked.error }]);
  });
});

describe('caps and lanes', () => {
  test('a slot is taken once and freed once; a double release frees nothing twice', () => {
    const caps = new Caps(3, 2);
    expect([caps.take('a'), caps.take('a'), caps.take('a'), caps.take('b'), caps.take('c')]).toEqual([
      true,
      true,
      false,
      true,
      false,
    ]);
    caps.release('a');
    caps.release('a');
    caps.release('a');
    caps.release('nobody');
    expect(caps.held).toBe(1);
    expect(caps.take('a')).toBe(true);
  });

  test('a lane nobody sized gets the fallback, and lanes do not share', () => {
    const lanes = new Lanes({ send: 1 }, 2);
    expect([
      lanes.take('send'),
      lanes.take('send'),
      lanes.take('stop'),
      lanes.take('stop'),
      lanes.take('stop'),
    ]).toEqual([true, false, true, true, false]);
    lanes.release('send');
    lanes.release('send');
    lanes.release('never');
    expect(lanes.take('send')).toBe(true);
  });
});

describe('what identifies a request', () => {
  test('method, body and fence matter; bytes count by content', () => {
    const base = fingerprint('m', { a: 1 }, undefined);
    expect(fingerprint('m', { a: 1 }, undefined)).toBe(base);
    expect(fingerprint('n', { a: 1 }, undefined)).not.toBe(base);
    expect(fingerprint('m', { a: 2 }, undefined)).not.toBe(base);
    expect(fingerprint('m', { a: 1 }, fence('f', 1))).not.toBe(base);
    expect(fingerprint('m', { a: 1 }, fence('f', 2))).not.toBe(fingerprint('m', { a: 1 }, fence('f', 1)));
    expect(fingerprint('m', new Uint8Array([1, 2]), undefined)).toBe(
      fingerprint('m', new Uint8Array([1, 2]), undefined),
    );
    expect(fingerprint('m', new Uint8Array([1, 2]), undefined)).not.toBe(
      fingerprint('m', new Uint8Array([1, 3]), undefined),
    );
  });
});

describe('the parse boundary', () => {
  const request = { t: 'req', id: 'a', caller: OWNER, method: 'm', body: null, deadlineMs: 5 };
  test('a process request has no principal; a host request must have one', () => {
    expect(parseProcessFrame(request)).toMatchObject({ t: 'req' });
    expect(parseProcessFrame({ ...request, principal: { kind: 'owner' } })).toBeUndefined();
    expect(parseHostFrame(request)).toBeUndefined();
    expect(parseHostFrame({ ...request, principal: { kind: 'agent', ferretId: 'f1' } })).toMatchObject({ t: 'req' });
  });

  test('a body may be null but not missing, and each direction has its own frames', () => {
    expect(parseProcessFrame({ t: 'evt', topic: 't', body: null })).toBeDefined();
    expect(parseProcessFrame({ t: 'evt', topic: 't' })).toBeUndefined();
    expect(parseProcessFrame({ t: 'drain', deadlineMs: 100 })).toBeUndefined();
    expect(parseHostFrame({ t: 'drain', deadlineMs: 100 })).toBeDefined();
    expect(parseHostFrame({ t: 'drain', deadlineMs: 60_000 })).toBeUndefined();
    expect(parseHostFrame({ t: 'beat', n: 1 })).toBeUndefined();
  });
});
