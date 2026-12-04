/**
 * THE LINK SHAPER'S TIMING, in the perf tier because its claims are wall-clock ones (the rig's latency and bandwidth are what
 * it measures with). The rules themselves, and everything that does not read a clock, are in `tests/unit/bad-network/`.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { CLEAN } from '../../../../../scripts/test/shaper/index.ts';
import { shaperHarness, total, waitUntil } from '../../support/shaper-echo.ts';

describe('the TCP shaper keeps time', () => {
  const harness = shaperHarness();
  afterEach(() => harness.stopAll());

  test('latency: a round trip costs the handshake RTT plus one RTT for the echo', async () => {
    const shaper = harness.shaped(harness.echo().port, { ...CLEAN, rttMs: 200 });
    const client = await harness.dial(shaper.port);
    const sent = performance.now();
    client.socket.write(new Uint8Array(10));
    await waitUntil(() => total(client.received) === 10, 3000);
    const took = (client.received[0]?.at ?? 0) - sent;
    // handshake 200 + up 100 + down 100 = 400 ms
    expect(took).toBeGreaterThan(360);
    expect(took).toBeLessThan(900);
  });

  test('bandwidth: 20 KB at 256 kbps takes about 0.65 s (the echo is pipelined behind it)', async () => {
    const shaper = harness.shaped(harness.echo().port, { ...CLEAN, kbps: 256 });
    const client = await harness.dial(shaper.port);
    const sent = performance.now();
    client.socket.write(new Uint8Array(20_000));
    await waitUntil(() => total(client.received) === 20_000, 8000);
    const took = performance.now() - sent;
    // 20,000 B × 8 / 256 = 625 ms to cross; the echo follows each segment, so the last one lands ~45 ms later.
    expect(took).toBeGreaterThan(600);
    expect(took).toBeLessThan(2000);
  });
});
