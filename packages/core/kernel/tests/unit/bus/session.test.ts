import { describe, expect, test } from 'bun:test';
import {
  BUS_CLOSE_SENTENCES,
  BUS_ERROR_SENTENCES,
  BUS_LIMITS,
  HELLO_REFUSALS,
  type BusFrame,
} from '../../../contract/bus/index.ts';
import { BusEngine, type SizedTransport } from '../../../bus/index.ts';
import { fixedClock } from '../../../testing/clock.ts';
import {
  errorCode,
  HELLO,
  MemoryTransport,
  plugin,
  IDENTITY,
  loose,
  makeRig,
  ok,
  OWNER,
  PRINCIPAL,
  rid,
  settle,
  welcome,
} from './rig.ts';

describe('the handshake', () => {
  test('a numeric protocol mismatch reaches admission and returns its specific refusal', () => {
    // Arrange
    const transport = new MemoryTransport<BusFrame>();
    let judged = 0;
    new BusEngine({
      side: 'host',
      transport: transport as SizedTransport<never>,
      clock: fixedClock(),
      admit: () => {
        judged += 1;
        return { ok: false, code: 'protocol-mismatch' };
      },
    });

    // Act
    transport.receive({ ...HELLO, protocol: 2 });

    // Assert
    expect(judged).toBe(1);
    expect(transport.sent[0]).toEqual({
      t: 'refused',
      code: 'protocol-mismatch',
      sentence: HELLO_REFUSALS['protocol-mismatch'],
    });
    expect(transport.closedWith?.code).toBe('refused');
  });

  test('a nonnumeric, negative, fractional or unsafe protocol remains malformed before admission', () => {
    for (const protocol of ['2', -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
      // Arrange
      const transport = new MemoryTransport<BusFrame>();
      let judged = 0;
      new BusEngine({
        side: 'host',
        transport: transport as SizedTransport<never>,
        clock: fixedClock(),
        admit: () => {
          judged += 1;
          return { ok: false, code: 'protocol-mismatch' };
        },
      });

      // Act
      transport.receive({ ...HELLO, protocol });

      // Assert
      expect(judged).toBe(0);
      expect(transport.closedWith?.code).toBe('malformed');
    }
  });

  test('hello then welcome: both ends are ready, the host knows who the process is and the limits are adopted', async () => {
    const rig = await makeRig({ welcome: { maxFrameBytes: 4_096 } });
    expect(rig.host.state).toBe('ready');
    expect(rig.proc.state).toBe('ready');
    expect(rig.host.identity).toEqual(IDENTITY);
    expect((await rig.proc.ready)?.limits.maxFrameBytes).toBe(4_096);
    expect(rig.hostT.sent[0]).toMatchObject({ t: 'welcome' });
  });

  test('a refused hello gets its sentence, the process hears `refused`, and the bus closes', async () => {
    const rig = await makeRig({ admit: () => ({ ok: false, code: 'build-mismatch' }) });
    expect(rig.hostT.sent[0]).toEqual({
      t: 'refused',
      code: 'build-mismatch',
      sentence: HELLO_REFUSALS['build-mismatch'],
    });
    expect(await rig.proc.ready).toBeUndefined();
    expect(rig.hostT.closedWith?.code).toBe('refused');
    expect(rig.procT.closedWith?.code).toBe('refused');
  });

  test('a host with no way to judge a hello refuses it as unknown', async () => {
    const transport = new MemoryTransport<BusFrame>();
    new BusEngine({ side: 'host', transport: transport as SizedTransport<never>, clock: fixedClock() });
    transport.receive(HELLO);
    expect(transport.sent[0]).toMatchObject({ t: 'refused', code: 'unknown-process' });
  });

  test('a process that refuses a refusal frame mid-handshake closes `refused`', async () => {
    const rig = await makeRig({ manual: true });
    rig.proc.start();
    rig.procT.receive({ t: 'refused', code: 'parked', sentence: BUS_ERROR_SENTENCES.parked });
    expect(rig.procT.closedWith?.code).toBe('refused');
  });

  test('anything but a hello first closes the host `malformed`; so does a welcome that asks for too much', async () => {
    const first = await makeRig({ manual: true });
    first.host.start();
    first.hostT.receive({ t: 'beat', n: 1 });
    expect(first.hostT.closedWith?.code).toBe('malformed');
    const second = await makeRig({ manual: true });
    second.proc.start();
    second.procT.receive({ ...welcome(), limits: { ...BUS_LIMITS, maxFrameBytes: BUS_LIMITS.maxFrameBytes * 2 } });
    expect(second.procT.closedWith?.code).toBe('malformed');
    const third = await makeRig({ manual: true });
    third.proc.start();
    third.procT.receive({ t: 'drain', deadlineMs: 100 });
    expect(third.procT.closedWith?.code).toBe('malformed');
  });

  test('a hello that never comes ends the process after `helloMs`', async () => {
    const rig = await makeRig({ manual: true });
    rig.host.start();
    await rig.clock.advance(BUS_LIMITS.helloMs);
    expect(rig.hostT.closedWith?.code).toBe('missed-beats');
  });

  test('a frame that does not parse closes the bus `malformed`, whoever sent it', async () => {
    const bad: unknown[] = [
      'text',
      null,
      { t: 'nope' },
      { t: 'req', id: 'a', caller: OWNER, method: 'read', body: 1, deadlineMs: 0 },
      { t: 'req', id: 'a', caller: OWNER, method: 'read', body: 1, deadlineMs: 100, extra: true },
      { t: 'req', id: 'x'.repeat(200), caller: OWNER, method: 'read', body: 1, deadlineMs: 100 },
      { t: 'res', id: 'a', caller: OWNER, result: { ok: true }, replayed: false },
    ];
    for (const frame of bad) {
      const rig = await makeRig();
      rig.hostT.receive(frame);
      expect(rig.hostT.closedWith?.code).toBe('malformed');
    }
  });

  test('a process cannot forge a principal, and the host never accepts a hello twice', async () => {
    const forged = await makeRig();
    forged.hostT.receive({
      t: 'req',
      id: 'a',
      caller: OWNER,
      method: 'ping',
      body: 1,
      deadlineMs: 100,
      principal: PRINCIPAL,
    });
    expect(forged.hostT.closedWith?.code).toBe('malformed');
    const twice = await makeRig();
    twice.hostT.receive(HELLO);
    expect(twice.hostT.closedWith?.code).toBe('malformed');
    const missing = await makeRig();
    missing.procT.receive({ t: 'req', id: 'a', caller: OWNER, method: 'read', body: 1, deadlineMs: 100 });
    expect(missing.procT.closedWith?.code).toBe('malformed');
  });

  test('a peer cannot put its own words in an error: a coded error gets the fixed sentence back', async () => {
    const rig = await makeRig();
    const waiting = loose(rig.ask)(rid('s'), 'send', 0);
    await settle();
    rig.hostT.receive({
      t: 'res',
      id: 's',
      caller: OWNER,
      result: { ok: false, error: { code: 'busy', sentence: '/home/someone/secret leaked' } },
      replayed: false,
      principal: PRINCIPAL,
    });
    expect(await waiting).toEqual({ ok: false, error: { code: 'busy', sentence: BUS_ERROR_SENTENCES.busy } });
    const refused = loose(rig.ask)(rid('t'), 'send', 0);
    await settle();
    rig.hostT.receive({
      t: 'res',
      id: 't',
      caller: OWNER,
      result: { ok: false, error: { code: 'refused', sentence: 'no' } },
      replayed: false,
      principal: PRINCIPAL,
    });
    expect(await refused).toEqual({ ok: false, error: { code: 'refused', reason: 'refused', sentence: 'no' } });
    // an answer nobody waits for is ignored
    rig.hostT.receive({ t: 'res', id: 'late', caller: OWNER, result: { ok: true, value: 1 }, replayed: false });
    expect(rig.host.state).toBe('ready');
  });
});

describe('beats', () => {
  test('a process that keeps beating lives; five missed beats end it and close the bus `missed-beats`', async () => {
    const rig = await makeRig();
    await rig.clock.advance(30_000);
    expect(rig.host.state).toBe('ready');
    rig.procT.setFull(true);
    await rig.clock.advance(BUS_LIMITS.heartbeatMs * (BUS_LIMITS.missedBeats + 2));
    expect(rig.hostT.closedWith?.code).toBe('missed-beats');
  });

  test('a busy process whose beats are dropped behind its other frames lives as long as those arrive', async () => {
    const rig = await makeRig();
    const beats = (): number => rig.procT.sent.filter(sent => sent.t === 'beat').length;
    const before = beats();
    for (let tick = 0; tick < 4 * BUS_LIMITS.missedBeats; tick += 1) {
      // An answer waits for the pipe at the moment of the beat, and gets out right after it.
      rig.procT.setFull(true);
      const answer = loose(rig.ask)(rid(`busy-${tick}`), 'read', tick);
      await settle();
      await rig.clock.advance(BUS_LIMITS.heartbeatMs);
      rig.procT.setFull(false);
      await answer;
    }
    expect(beats()).toBe(before);
    expect(rig.host.state).toBe('ready');
    // And silent from here on, it is ended like any other.
    rig.procT.setFull(true);
    await rig.clock.advance(BUS_LIMITS.heartbeatMs * (BUS_LIMITS.missedBeats + 2));
    expect(rig.hostT.closedWith?.code).toBe('missed-beats');
  });

  test('a beat that does not rise does not count', async () => {
    const rig = await makeRig();
    rig.procT.setFull(true);
    rig.hostT.receive({ t: 'beat', n: 1 });
    for (let tick = 0; tick < 9; tick += 1) {
      rig.hostT.receive({ t: 'beat', n: 1 });
      await rig.clock.advance(BUS_LIMITS.heartbeatMs);
    }
    expect(rig.hostT.closedWith?.code).toBe('missed-beats');
  });

  test('a looser beat for a kind is used on both ends', async () => {
    const rig = await makeRig({ welcome: { heartbeatMs: 5_000, missedBeats: 2 } });
    await rig.clock.advance(20_000);
    expect(rig.host.state).toBe('ready');
    expect(rig.procT.sent.filter(sent => sent.t === 'beat').length).toBe(4);
  });
});

describe('drain, unwell and close', () => {
  test('a drain lets in-flight work finish, takes nothing new, then the process says `drained`', async () => {
    const drained: string[] = [];
    const rig = await makeRig({ onDrain: () => drained.push('hook') });
    const running = loose(rig.ask)(rid('s'), 'send', 0);
    await settle();
    const outcome = rig.host.drain();
    await settle();
    expect(drained).toEqual(['hook']);
    expect(errorCode(await loose(rig.ask)(rid('n'), 'read', 0))).toBe('closed');
    rig.procT.receive({
      t: 'req',
      id: 'new',
      caller: OWNER,
      method: 'read',
      body: 1,
      deadlineMs: 100,
      principal: PRINCIPAL,
    });
    await settle();
    expect(rig.procT.sent.some(sent => sent.t === 'drained')).toBe(false);
    rig.gate.resolve();
    expect(await running).toEqual(ok('sent'));
    expect(await outcome).toBe('drained');
    expect(rig.hostT.closedWith?.code).toBe('drained');
  });

  test('an idle process drains at once, and a process that will not stop is ended at `drainMs`', async () => {
    const idle = await makeRig();
    expect(await idle.host.drain()).toBe('drained');
    const stuck = await makeRig();
    const hanging = loose(stuck.ask)(rid('h'), 'hang', 0, { deadlineMs: BUS_LIMITS.maxDeadlineMs });
    await settle();
    const outcome = stuck.host.drain();
    await stuck.clock.advance(BUS_LIMITS.drainMs);
    expect(await outcome).toBe('timeout');
    expect(errorCode(await hanging)).toBe('closed');
    expect(await stuck.host.drain()).toBe('timeout');
  });

  test('a repeated drain frame is one drain, and `drained` out of nowhere is ignored', async () => {
    const calls: string[] = [];
    const rig = await makeRig({ onDrain: () => calls.push('d') });
    rig.procT.receive({ t: 'drain', deadlineMs: 100 });
    rig.procT.receive({ t: 'drain', deadlineMs: 100 });
    rig.hostT.receive({ t: 'drained' });
    await settle();
    expect(calls).toEqual(['d']);
    expect(rig.procT.sent.filter(sent => sent.t === 'drained').length).toBe(1); // the first one says it; a repeated ask is not answered twice
  });

  test('`unwell` reaches the host with its sentence and the bus closes', async () => {
    const heard: string[] = [];
    const rig = await makeRig({ onUnwell: sentence => heard.push(sentence) });
    rig.proc.unwell('restart me');
    await settle();
    expect(heard).toEqual(['restart me']);
    expect(rig.hostT.closedWith?.code).toBe('ended');
  });

  test('closing is heard once by every listener, and a listener can leave', async () => {
    const rig = await makeRig();
    const heard: string[] = [];
    rig.host.onClosed(closed => heard.push(closed.code));
    const leave = rig.host.onClosed(() => heard.push('left'));
    leave();
    rig.host.close();
    rig.host.close('malformed');
    expect(heard).toEqual(['ended']);
  });
});

describe('events and a transport that is full', () => {
  test('events reach the other side, and a listener can leave', async () => {
    const rig = await makeRig();
    const got: unknown[] = [];
    const leave = rig.ask.onEvent('changed', body => got.push(body));
    rig.ask.onEvent('changed', body => got.push(['second', body]));
    const emitter = rig.proc.emitter();
    emitter.emit('changed', { n: 1 });
    await settle();
    leave();
    emitter.emit('changed', { n: 2 });
    await settle();
    expect(got).toEqual([{ n: 1 }, ['second', { n: 1 }], ['second', { n: 2 }]]);
  });

  test('an event too large or unencodable is dropped, and so is one while the transport is full', async () => {
    const rig = await makeRig({ welcome: { maxFrameBytes: 1_000 } });
    const emitter = rig.proc.emitter();
    emitter.emit('changed', 'x'.repeat(2_000));
    rig.procT.unencodable = frame => frame.t === 'evt';
    emitter.emit('changed', 1);
    rig.procT.unencodable = () => false;
    rig.procT.setFull(true);
    emitter.emit('changed', 2);
    rig.procT.setFull(false);
    await settle();
    expect(rig.procT.sent.some(sent => sent.t === 'evt')).toBe(false);
  });

  test('requests wait in order while the transport is full and go out on drain; answers too', async () => {
    const rig = await makeRig();
    rig.hostT.setFull(true);
    const call = loose(rig.ask);
    const first = call(rid('1'), 'read', 1);
    const second = call(rid('2'), 'read', 2);
    await settle();
    expect(rig.hostT.sent.filter((sent: BusFrame) => sent.t === 'req').length).toBe(0);
    rig.hostT.setFull(false);
    expect([await first, await second]).toEqual([ok(1), ok(2)]);
    const order = rig.hostT.sent.flatMap((sent): string[] => (sent.t === 'req' ? [sent.id] : []));
    expect(order).toEqual(['1', '2']);
  });

  test('a flush that meets a full transport again keeps the rest for the next drain', async () => {
    const rig = await makeRig();
    rig.hostT.setFull(true);
    const call = loose(rig.ask);
    const results = [call(rid('1'), 'read', 1), call(rid('2'), 'read', 2)];
    const real = rig.hostT.send.bind(rig.hostT);
    let taken = 0;
    rig.hostT.send = frame => (taken++ < 1 ? real(frame) : 'full');
    rig.hostT.full = false;
    rig.hostT.setFull(false);
    await settle();
    expect(rig.hostT.sent.filter(sent => sent.t === 'req').length).toBe(1);
    rig.hostT.send = real;
    rig.hostT.setFull(false);
    expect((await Promise.all(results)).every(result => result.ok)).toBe(true);
  });

  test('a peer that reads nothing while 256 frames are held is closed, not queued for ever', async () => {
    const rig = await makeRig({ procSources: {} });
    rig.hostT.setFull(true);
    const callers = ['a', 'b', 'c'].map(name => rig.host.peer({ caller: plugin(name), principal: PRINCIPAL }));
    const waiting = loose(callers[0] as never)(rid('q'), 'read', 0);
    for (const peer of callers) for (let n = 0; n < 100; n += 1) peer.open('tail' as never, 'none', () => undefined);
    expect(rig.hostT.closedWith?.code).toBe('overflow');
    expect(errorCode(await waiting)).toBe('closed');
  });

  test('a peer that reads nothing while 8 MiB are held is closed too, locally, not as the other side ending it', async () => {
    const rig = await makeRig();
    rig.hostT.setFull(true);
    const peer = loose(rig.ask);
    const body = 'x'.repeat(900 * 1024);
    const waiting = Array.from({ length: 10 }, (_, n) => peer(rid(`big${n}`), 'read', body));
    expect(rig.hostT.closedWith?.code).toBe('overflow');
    expect(rig.hostT.closedWith?.sentence).toBe(BUS_CLOSE_SENTENCES.overflow);
    expect((await Promise.all(waiting)).every(result => errorCode(result) === 'closed')).toBe(true);
  });

  test('held frames are released in order when the transport drains, and the byte count follows them', async () => {
    const rig = await makeRig();
    rig.hostT.setFull(true);
    const peer = loose(rig.ask);
    const body = 'x'.repeat(900 * 1024);
    const first = Array.from({ length: 5 }, (_, n) => peer(rid(`a${n}`), 'read', body));
    rig.hostT.setFull(false);
    await settle();
    expect((await Promise.all(first)).every(result => result.ok)).toBe(true);
    // the count went back to zero: another 5 are held without overflowing
    rig.hostT.setFull(true);
    const second = Array.from({ length: 5 }, (_, n) => peer(rid(`b${n}`), 'read', body));
    expect(rig.hostT.closedWith).toBeUndefined();
    rig.hostT.setFull(false);
    await settle();
    expect((await Promise.all(second)).every(result => result.ok)).toBe(true);
  });

  test('a transport that is closed under a send leaves the call to its deadline, never a throw', async () => {
    const rig = await makeRig();
    rig.hostT.closedWith = { code: 'ended', sentence: 'x' };
    const waiting = loose(rig.ask)(rid('c'), 'read', 0, { deadlineMs: 10 });
    await rig.clock.advance(10);
    expect(errorCode(await waiting)).toBe('timeout');
  });
});
