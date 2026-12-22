/**
 * THE LINK SHAPER's TCP adapter, through a real echo upstream on loopback (the bad-network rig,
 * `tests/realworld/bad-network/`). Real sockets, a real node peer and real waits are what these cases prove, so they are the
 * integration tier's; the pure link model they run on is `tests/unit/bad-network/shaper.test.ts`.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { fakeClock, shaperHarness, total, waitUntil } from '../support/shaper-echo.ts';
import { CLEAN } from '../../../../scripts/test/shaper/index.ts';

describe('the TCP shaper through a real echo upstream', () => {
  const harness = shaperHarness();
  afterEach(() => harness.stopAll());

  test('clean: bytes round trip and the counters count each direction', async () => {
    const shaper = harness.shaped(harness.echo().port, CLEAN);
    const client = await harness.dial(shaper.port);
    client.socket.write(new Uint8Array(5000).fill(7));
    await waitUntil(() => total(client.received) === 5000, 3000);
    expect(shaper.counters()).toEqual({ up: 5000, down: 5000, upWritten: 5000, downWritten: 5000, connections: 1 });
    shaper.resetCounters();
    expect(shaper.counters()).toEqual({ up: 0, down: 0, upWritten: 0, downWritten: 0, connections: 0 });
  });

  test('the counters tell bytes OFFERED from bytes WRITTEN: an answer lost in a blackout was offered, never delivered', async () => {
    const seen: number[] = [];
    const shaper = harness.shaped(harness.echo(seen).port, CLEAN);
    const client = await harness.dial(shaper.port);
    shaper.blackout('down');
    client.socket.write(new Uint8Array(10));
    await waitUntil(() => seen.length === 1, 2000);
    await Bun.sleep(100);
    // The upstream's answer reached the shaper (offered 10 down) and was dropped there: 0 written to the phone.
    expect(shaper.counters()).toEqual({ up: 10, down: 10, upWritten: 10, downWritten: 0, connections: 1 });
  });

  test('the counters count what a queued segment was written, not the moment it was offered', async () => {
    const shaper = harness.shaped(harness.echo().port, { ...CLEAN, kbps: 64 });
    const client = await harness.dial(shaper.port);
    client.socket.write(new Uint8Array(2920));
    await Bun.sleep(100);
    // Offered at once, but the 64 kbps link has not let one 1,460 B segment through yet (182 ms each).
    expect(shaper.counters().up).toBe(2920);
    expect(shaper.counters().upWritten).toBe(0);
    await waitUntil(() => shaper.counters().upWritten === 2920, 3000);
  });

  test('a profile switch never reorders a stream: bytes queued under latency leave before bytes sent after the switch', async () => {
    // An upstream that keeps the bytes in arrival order (two writes may reach it as one chunk, so compare content).
    const got: number[] = [];
    const sink = Bun.listen({
      hostname: '127.0.0.1',
      port: 0,
      socket: { open: () => undefined, data: (_socket, data) => void got.push(...data) },
    });
    try {
      // A clock the test drives: no native timer's jitter decides which segment is due first.
      const time = fakeClock();
      const shaper = harness.shaped(sink.port, { ...CLEAN, rttMs: 600 }, time.clock);
      const client = await harness.dial(shaper.port);
      client.socket.write(new Uint8Array(10).fill(1));
      // The first bytes must be IN the shaper's queue (scheduled under latency) before the profile changes.
      await waitUntil(() => shaper.counters().up === 10, 2000);
      shaper.setProfile(CLEAN);
      client.socket.write(new Uint8Array(20).fill(2));
      await waitUntil(() => shaper.counters().up === 30, 2000);
      // Both are held: the second was offered on a clean link but waits behind the first.
      time.setTime(850);
      time.fireNext();
      expect(shaper.counters().upWritten).toBe(0);
      time.advanceTo(1000);
      await waitUntil(() => got.length === 30, 3000);
      expect(got).toEqual([...new Array<number>(10).fill(1), ...new Array<number>(20).fill(2)]);
    } finally {
      sink.stop(true);
    }
  });

  test('a timer that wakes EARLY does not strand the queue head: it is still released by its due time, with no further write', async () => {
    const seen: number[] = [];
    const time = fakeClock();
    const shaper = harness.shaped(harness.echo(seen).port, { ...CLEAN, rttMs: 600 }, time.clock);
    const client = await harness.dial(shaper.port);
    client.socket.write(new Uint8Array(10));
    await waitUntil(() => shaper.counters().up === 10, 2000);
    // Offered at 0 under 600 ms of RTT: the handshake holds it to 600, half the RTT more puts it on the wire at 900.
    expect(time.nextDue()).toBe(900);
    // The runtime wakes the timer 50 ms before the head is due (well past the 1 ms the release tolerates): nothing leaves.
    time.setTime(850);
    time.fireNext();
    await Bun.sleep(50);
    expect(shaper.counters().upWritten).toBe(0);
    // No other write ever comes: whatever waits on the head must release it by its due time.
    time.advanceTo(900);
    await waitUntil(() => seen.length === 1, 2000);
    expect(shaper.counters().upWritten).toBe(10);
  });

  test('one timer per direction waits on the queue head, however many segments queue behind it', async () => {
    const time = fakeClock();
    const shaper = harness.shaped(harness.echo().port, { ...CLEAN, kbps: 64 }, time.clock);
    const client = await harness.dial(shaper.port);
    client.socket.write(new Uint8Array(2920));
    await waitUntil(() => shaper.counters().up === 2920, 2000);
    // Two 1,460 B segments, 182.5 ms and 365 ms: one timer, on the first.
    expect(time.pending()).toBe(1);
    expect(time.nextDue()).toBe(182.5);
    time.advanceTo(182.5);
    await waitUntil(() => shaper.counters().upWritten === 1460, 2000);
    // The second segment is the head now, and it has a timer of its own.
    expect(time.pending()).toBe(1);
    expect(time.nextDue()).toBe(365);
    time.advanceTo(365);
    await waitUntil(() => shaper.counters().upWritten === 2920, 2000);
  });

  test('a down-only blackout still carries the request and loses the answer', async () => {
    const seen: number[] = [];
    const shaper = harness.shaped(harness.echo(seen).port, CLEAN);
    const client = await harness.dial(shaper.port);
    shaper.blackout('down');
    client.socket.write(new Uint8Array(10));
    await waitUntil(() => seen.length === 1, 2000);
    await Bun.sleep(200);
    expect(total(client.received)).toBe(0);
    shaper.endBlackout();
    await waitUntil(() => client.closed(), 2000);
  });

  test('blackout restore: an IDLE connection observes a RESET (ECONNRESET), not a graceful close', async () => {
    const shaper = harness.shaped(harness.echo().port, CLEAN);
    // The peer is a separate REAL Node process. A node socket tells a reset (`error ECONNRESET`) from a FIN (`end`); Bun's own
    // client reports both as `close`, and Bun's in-process node:net peer reports `end` for an idle clean socket even when the
    // wire carried a RST. One event per line on stdout.
    const peerScript = [
      "const s = require('node:net').connect(Number(process.argv[1]), '127.0.0.1');",
      "s.on('connect', () => console.log('connect'));",
      "s.on('error', error => console.log('error ' + error.code));",
      "s.on('end', () => console.log('end'));",
      "s.on('close', () => console.log('close'));",
      's.resume();',
    ].join('\n');
    const peer = Bun.spawn(['node', '-e', peerScript, String(shaper.port)], {
      stdout: 'pipe',
      stderr: 'ignore',
      stdin: 'ignore',
    });
    try {
      let output = '';
      const reading = (async () => {
        const decoder = new TextDecoder();
        for await (const chunk of peer.stdout) output += decoder.decode(chunk, { stream: true });
      })();
      await waitUntil(() => output.includes('connect\n'), 5000);
      await Bun.sleep(100);
      shaper.blackout();
      await Bun.sleep(100);
      shaper.endBlackout();
      await peer.exited;
      await reading;
      expect(output.trim().split('\n')).toEqual(['connect', 'error ECONNRESET', 'close']);
    } finally {
      peer.kill();
    }
  });

  test('blackout: nothing is delivered, then every open connection is reset and a new one works', async () => {
    const shaper = harness.shaped(harness.echo().port, CLEAN);
    const client = await harness.dial(shaper.port);
    client.socket.write(new Uint8Array(10));
    await waitUntil(() => total(client.received) === 10, 2000);
    shaper.blackout();
    client.socket.write(new Uint8Array(10));
    await Bun.sleep(300);
    expect(total(client.received)).toBe(10);
    expect(client.closed()).toBe(false);
    shaper.endBlackout();
    await waitUntil(() => client.closed(), 2000);
    expect(shaper.openConnections()).toBe(0);
    const again = await harness.dial(shaper.port);
    again.socket.write(new Uint8Array(4));
    await waitUntil(() => total(again.received) === 4, 2000);
  });
});
