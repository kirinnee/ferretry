import { describe, expect, test } from 'bun:test';
import { installManualClock } from '@ferretry/app/testing';
import { advanceBy } from '../../support/app/clock-until.ts';
import { loopbackRig } from '../../support/app/loopback-env.ts';
import { NOMINAL_DELAY_S, browserPeerFactory, openLoopback } from '../../../app/lib/stream/reply-loopback.ts';

/** The reply's local loopback: A -> B in the same page, no ICE servers, nothing sent anywhere. */

describe('openLoopback', () => {
  test('connects the pair in memory, hands back the remote stream and the nominal delay; the sender carries the stream’s track', async () => {
    const r = loopbackRig();
    const loop = await openLoopback(r.stream, r.factory, 1000);
    expect(loop.remote).toBe(r.remote);
    expect(loop.delayS()).toBe(NOMINAL_DELAY_S);
    expect(r.log).toMatchObject({ created: 2, tracks: [{ id: 'track' }], closed: 0 });
    loop.close();
    expect(r.log.closed).toBe(2);
    // Closing twice is not news.
    loop.close();
    expect(r.log.closed).toBe(2);
  });

  test('a connection that never comes up is closed and refused with a code at the deadline', async () => {
    const r = loopbackRig({ autoConnect: false });
    await expect(openLoopback(r.stream, r.factory, 20)).rejects.toBe('loopback-timeout');
    expect(r.log.closed).toBe(2);
  });

  test('a stream with no track, a refusing browser and a failed state each reject with their own code and close what they made', async () => {
    const none = loopbackRig();
    await expect(openLoopback(none.silent, none.factory, 1000)).rejects.toBe('loopback-no-track');
    expect(none.log.closed).toBe(2);
    const refused = loopbackRig({ refuse: true });
    await expect(openLoopback(refused.stream, refused.factory, 1000)).rejects.toBe('loopback-refused');
    const failed = loopbackRig({ autoConnect: false });
    const pending = openLoopback(failed.stream, failed.factory, 1000);
    await Promise.resolve();
    failed.peers[0]?.state('failed');
    await expect(pending).rejects.toBe('loopback-refused');
    const thrown = await openLoopback(none.stream, () => {
      throw new Error('no RTCPeerConnection');
    }).catch((code: unknown) => code);
    expect(thrown).toBe('loopback-refused');
  });

  test('a pair lost after it was up tells its listener once', async () => {
    const r = loopbackRig();
    const loop = await openLoopback(r.stream, r.factory, 1000);
    let lost = 0;
    loop.onLost(() => {
      lost += 1;
    });
    r.peers[0]?.state('disconnected');
    r.peers[0]?.state('failed');
    expect(lost).toBe(1);
  });

  test('the delay follows what the receiver reports: mean jitter-buffer time plus the fixed 40 ms the stats leave out', async () => {
    const clock = installManualClock();
    const r = loopbackRig({
      stats: [
        { type: 'candidate-pair' },
        { type: 'inbound-rtp', kind: 'audio', jitterBufferDelay: 2, jitterBufferEmittedCount: 100 },
      ],
    });
    const loop = await openLoopback(r.stream, r.factory, 1000);
    await advanceBy(clock, 1100);
    clock.restore();
    expect(loop.delayS()).toBeCloseTo(0.06, 5);
    loop.close();
  });
});

describe('openLoopback: cancel and loss (fix round 1)', () => {
  test('cancel closes a pair that is still negotiating at once and rejects with loopback-cancelled', async () => {
    const r = loopbackRig({ autoConnect: false });
    const attempt = openLoopback(r.stream, r.factory, 1000);
    attempt.cancel();
    await expect(attempt).rejects.toBe('loopback-cancelled');
    expect(r.log.closed).toBe(2);
  });

  test('cancel after the pair is up changes nothing; the connection closes itself', async () => {
    const r = loopbackRig();
    const attempt = openLoopback(r.stream, r.factory, 1000);
    const loop = await attempt;
    attempt.cancel();
    expect(r.log.closed).toBe(0);
    loop.close();
    expect(r.log.closed).toBe(2);
  });

  test('the receiving end alone failing, disconnecting or closing tells the listener', async () => {
    for (const state of ['failed', 'disconnected', 'closed']) {
      const r = loopbackRig();
      const loop = await openLoopback(r.stream, r.factory, 1000);
      let lost = 0;
      loop.onLost(() => {
        lost += 1;
      });
      r.peers[1]?.state(state);
      expect(lost).toBe(1);
      loop.close();
    }
  });
});

describe('openLoopback: candidates, closing and the browser pair', () => {
  test('a candidate from either end is handed to the other end; a missing candidate is not', async () => {
    const r = loopbackRig({ autoConnect: false });
    const attempt = openLoopback(r.stream, r.factory, 1000);
    r.peers[0]?.onicecandidate?.({ candidate: { c: 1 } });
    r.peers[1]?.onicecandidate?.({ candidate: { c: 2 } });
    r.peers[0]?.onicecandidate?.({ candidate: null });
    r.peers[1]?.onicecandidate?.({ candidate: null });
    expect(r.log.candidates).toBe(2);
    attempt.cancel();
    await expect(attempt).rejects.toBe('loopback-cancelled');
  });

  test('an end that refuses a candidate refuses the whole pair, whichever end handed it over', async () => {
    for (const from of [0, 1]) {
      const r = loopbackRig({ autoConnect: false });
      const attempt = openLoopback(r.stream, r.factory, 1000);
      const to = r.peers[1 - from];
      if (to === undefined) throw new Error('no peer');
      to.addIceCandidate = async () => {
        throw new Error('bad candidate');
      };
      r.peers[from]?.onicecandidate?.({ candidate: { c: 1 } });
      await expect(attempt).rejects.toBe('loopback-refused');
    }
  });

  test('an end that throws on close does not keep the other end open', async () => {
    const r = loopbackRig();
    const loop = await openLoopback(r.stream, r.factory, 1000);
    const [first] = r.peers;
    if (first === undefined) throw new Error('no peer');
    first.close = () => {
      throw new Error('already closed');
    };
    loop.close();
    expect(r.log.closed).toBe(1);
  });

  test('the browser pair is made with no ICE servers', () => {
    const seen: unknown[] = [];
    const real = (globalThis as { RTCPeerConnection?: unknown }).RTCPeerConnection;
    (globalThis as { RTCPeerConnection?: unknown }).RTCPeerConnection = class {
      constructor(config: unknown) {
        seen.push(config);
      }
    };
    try {
      browserPeerFactory();
    } finally {
      (globalThis as { RTCPeerConnection?: unknown }).RTCPeerConnection = real;
    }
    expect(seen).toEqual([{ iceServers: [] }]);
  });
});
