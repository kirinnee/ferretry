import { describe, expect, test } from 'bun:test';
import { SESSION_PROTOCOL_ID } from '../../../host/session/index.ts';
import { fixture, TestClient } from './harness.ts';
import { relayCrypto, stubbedCrypto } from './identities.ts';

// R675 failed ONCE in a loaded preflight and passed 6 of 6 after: the test read the daemon's answer after `pump()`, and `pump()` ends after a short
// quiet spell (8 empty rounds, about 30 ms). The daemon seals its refusal on a worker thread, which on a loaded box takes longer than that spell,
// so `pair-refused` and the session end were simply not there YET. Nothing is wrong with the daemon; the test waited on a count of quiet rounds
// instead of on the result. Here the daemon's seal is made slow on purpose (timing, not luck), so the wait has to be on the result.
// "Slow" is a seal that is HELD until the test lets it go (after a quiet-spell pump has already ended), never a real wait.
const slowDaemon = () => {
  let held: Promise<void> | undefined;
  let release: () => void = () => undefined;
  const crypto = stubbedCrypto({
    seal: async (key, nonce, associated, plaintext) => {
      await held;
      return await relayCrypto.seal(key, nonce, associated, plaintext);
    },
  });
  // Holds every seal from now on (the handshake is already done): the daemon's answer is slow until `release`.
  const hold = () => {
    held = new Promise<void>(resolve => {
      release = resolve;
    });
  };
  return { crypto, hold, release: () => release() };
};

describe("R675 pairing never crosses WebRTC, whatever the daemon's speed", () => {
  for (const carrier of ['webrtc', 'tunnel'] as const)
    test(`${carrier}: a pair record is refused uniformly even when the daemon seals its answer slowly`, async () => {
      const slow = slowDaemon();
      const fx = await fixture({ crypto: slow.crypto });
      const client = TestClient.open(fx, carrier);
      await client.handshake(fx.daemonId);
      slow.hold();
      await client.send({
        t: 'pair',
        protocol: SESSION_PROTOCOL_ID,
        code: 'ABCD-1234',
        deviceName: 'phone',
        deviceKey: 'k',
        proof: 'p',
      });
      await client.pump();
      slow.release();
      // Wait on the RESULT: the daemon's refusal and the end of the session, not on a count of quiet rounds.
      await client.pumpUntil(() => client.end !== undefined);
      expect(client.last('pair-refused')).toMatchObject({ reason: 'pairing_refused' });
      expect(client.end?.code).toBe(4440);
      expect(fx.pair.attempts).toHaveLength(0);
    });

  test('the quiet-spell pump alone misses a slow daemon: this is the race (a pump that returns before the answer proves nothing)', async () => {
    const slow = slowDaemon();
    const fx = await fixture({ crypto: slow.crypto });
    const client = TestClient.open(fx, 'webrtc');
    await client.handshake(fx.daemonId);
    slow.hold();
    await client.send({
      t: 'pair',
      protocol: SESSION_PROTOCOL_ID,
      code: 'ABCD-1234',
      deviceName: 'phone',
      deviceKey: 'k',
      proof: 'p',
    });
    await client.pump();
    // After one plain pump the answer has not arrived yet: reading it here is what failed once in a loaded run.
    expect(client.last('pair-refused')).toBeUndefined();
    slow.release();
    await client.pumpUntil(() => client.end !== undefined);
    expect(client.last('pair-refused')).toMatchObject({ reason: 'pairing_refused' });
  });
});
