import { describe, expect, test } from 'bun:test';
import {
  BUS_ERROR_SENTENCES,
  BUS_LIMITS,
  type BusFrame,
  type BusPayload,
  type BusResult,
  type HostPrincipal,
} from '../../../contract/bus/index.ts';
import { errorCode, fence, loose, makeRig, ok, OTHER, OWNER, PRINCIPAL, rid, settle } from './rig.ts';

describe('exactly once', () => {
  test('the same id and body again gets the FIRST answer and the handler ran once', async () => {
    const rig = await makeRig();
    const call = loose(rig.ask);
    expect(await call(rid('a'), 'read', { n: 1 })).toEqual(ok({ n: 1 }));
    expect(await call(rid('a'), 'read', { n: 1 })).toEqual(ok({ n: 1 }));
    expect(rig.ran.read).toBe(1);
    const replies = rig.procT.sent.filter(frame => frame.t === 'res');
    expect(replies.map(frame => frame.t === 'res' && frame.replayed)).toEqual([false, true]);
  });

  test('a ledgered answer is repeated too, and sends the value not the receipt', async () => {
    const rig = await makeRig();
    const call = loose(rig.ask);
    expect(await call(rid('w'), 'write', 7)).toEqual(ok(7));
    expect(await call(rid('w'), 'write', 7)).toEqual(ok(7));
    expect(rig.ran.write).toBe(1);
  });

  test('the same id with another body answers `conflict` and the first request stands', async () => {
    const rig = await makeRig();
    const call = loose(rig.ask);
    await call(rid('a'), 'read', 1);
    const second = await call(rid('a'), 'read', 2);
    expect(second).toEqual({ ok: false, error: { code: 'conflict', sentence: BUS_ERROR_SENTENCES.conflict } });
    expect(rig.ran.read).toBe(1);
    expect(await call(rid('a'), 'read', 1)).toEqual(ok(1));
  });

  test('ids are per caller: another caller can use the same id for another request', async () => {
    const rig = await makeRig();
    const asOther = rig.host.peer({ caller: OTHER, principal: PRINCIPAL });
    // the process only answers for its own caller names on the host side; here the host asks for two plugins
    expect(await loose(rig.ask)(rid('a'), 'read', 1)).toEqual(ok(1));
    expect(await loose(asOther)(rid('a'), 'read', 2)).toEqual(ok(2));
    expect(rig.ran.read).toBe(2);
  });

  test('two principals of one plugin never share an id space: each gets its own answer, no conflict, no replay', async () => {
    const rig = await makeRig();
    const deviceA: HostPrincipal = { kind: 'device', deviceId: 'A' };
    const deviceB: HostPrincipal = { kind: 'device', deviceId: 'B' };
    const asA = loose(rig.host.peer({ caller: OWNER, principal: deviceA }));
    const asB = loose(rig.host.peer({ caller: OWNER, principal: deviceB }));
    const principalOf = (result: BusResult<BusPayload>): unknown =>
      result.ok ? (result.value as { p: unknown }).p : undefined;
    const first = await asA(rid('1'), 'odd', null);
    expect(principalOf(first)).toEqual(deviceA);
    // the same body with the same id from B is B's own request, not A's answer replayed
    expect(principalOf(await asB(rid('1'), 'odd', null))).toEqual(deviceB);
    // B reusing its OWN id for another body conflicts, and that never touches A's id
    expect(errorCode(await asB(rid('1'), 'read', 'other'))).toBe('conflict');
    expect(principalOf(await asA(rid('1'), 'odd', null))).toEqual(deviceA);
    expect(rig.procT.sent.filter(sent => sent.t === 'res' && sent.replayed).length).toBe(1);
    // the answer names the principal it was computed for
    const answers = rig.procT.sent.flatMap(sent => (sent.t === 'res' ? [sent.principal] : []));
    expect(answers.slice(0, 2)).toEqual([deviceA, deviceB]);
  });

  test('a linked host, an agent and the owner each have an id space of their own, and two hosts never share one', async () => {
    // Arrange
    const rig = await makeRig();
    const principals: HostPrincipal[] = [
      { kind: 'owner' },
      { kind: 'agent', ferretId: 'F1' },
      { kind: 'host', hostId: 'host-a' },
      { kind: 'host', hostId: 'host-b' },
    ];
    const principalOf = (result: BusResult<BusPayload>): unknown =>
      result.ok ? (result.value as { p: unknown }).p : undefined;

    // Act
    const answers: BusResult<BusPayload>[] = [];
    for (const principal of principals)
      answers.push(await loose(rig.host.peer({ caller: OWNER, principal }))(rid('same'), 'odd', null));

    // Assert
    expect(answers.map(principalOf)).toEqual(principals);
    expect(rig.procT.sent.filter(sent => sent.t === 'res' && sent.replayed).length).toBe(0);
  });

  test('two principals calling one id in flight each keep their own pending call, and cancel is theirs alone', async () => {
    const rig = await makeRig();
    const asA = rig.host.peer({ caller: OWNER, principal: { kind: 'device', deviceId: 'A' } });
    const asB = rig.host.peer({ caller: OWNER, principal: { kind: 'device', deviceId: 'B' } });
    const a = loose(asA)(rid('1'), 'hang', 1);
    const b = loose(asB)(rid('1'), 'hang', 1);
    await settle();
    expect(rig.hostT.sent.filter(sent => sent.t === 'req').length).toBe(2);
    asA.cancel(rid('1'));
    expect(errorCode(await a)).toBe('cancelled');
    await settle();
    asB.cancel(rid('1'));
    expect(errorCode(await b)).toBe('cancelled');
  });

  test('a process cannot answer or cancel as a principal: its own request has none', async () => {
    const rig = await makeRig({ hostSources: {} });
    rig.hostT.receive({ t: 'cancel', id: 'x', caller: OWNER, principal: { kind: 'owner' } });
    await settle();
    expect(rig.host.state).toBe('closed');
  });

  test('an answer older than the memory runs again, and a `timeout` is never kept', async () => {
    const rig = await makeRig();
    const call = loose(rig.ask);
    await call(rid('a'), 'read', 1);
    await rig.clock.advance(BUS_LIMITS.answerMemoryMs + 1);
    await call(rid('a'), 'read', 1);
    expect(rig.ran.read).toBe(2);
    const slow = call(rid('h'), 'hang', 1, { deadlineMs: 100 });
    await rig.clock.advance(100);
    expect(errorCode(await slow)).toBe('timeout');
    const again = call(rid('h'), 'hang', 1, { deadlineMs: 100 });
    await settle();
    await rig.clock.advance(100);
    expect(errorCode(await again)).toBe('timeout');
    expect(rig.procT.sent.filter(frame => frame.t === 'res' && frame.replayed).length).toBe(0);
  });

  test('the memory keeps at most `answerMemory` answers, and not a big one', async () => {
    const rig = await makeRig({ welcome: { answerMemory: 2 } });
    const call = loose(rig.ask);
    for (const id of ['1', '2', '3']) await call(rid(id), 'read', id);
    await call(rid('1'), 'read', '1');
    expect(rig.ran.read).toBe(4);
    await call(rid('3'), 'read', '3');
    expect(rig.ran.read).toBe(4);
    const big = await makeRig();
    const body = 'y'.repeat(70 * 1024);
    await loose(big.ask)(rid('b'), 'read', body);
    await loose(big.ask)(rid('b'), 'read', body);
    expect(big.ran.read).toBe(2);
  });

  test('the byte budget evicts the oldest answers', async () => {
    const rig = await makeRig();
    const call = loose(rig.ask);
    const body = 'z'.repeat(60 * 1024);
    for (let n = 0; n < 20; n += 1) await call(rid(`k${n}`), 'read', body);
    await call(rid('k0'), 'read', body);
    expect(rig.ran.read).toBe(21);
    await call(rid('k19'), 'read', body);
    expect(rig.ran.read).toBe(21);
  });

  test('a repeat of a running request adds nothing and the one answer still arrives', async () => {
    const rig = await makeRig();
    const call = loose(rig.ask);
    const first = call(rid('s'), 'send', 1);
    await settle();
    // a hostile or buggy peer repeating the frame while it runs: no second run, no second answer
    const frame = rig.hostT.sent.find(sent => sent.t === 'req') as BusFrame;
    rig.procT.receive(structuredClone(frame));
    rig.procT.receive({ ...structuredClone(frame), body: 2 });
    await settle();
    rig.gate.resolve();
    await first;
    await settle();
    expect(rig.ran.send).toBe(1);
    // the same body added nothing; the other body got its `conflict` while the first ran to its one answer
    expect(
      rig.procT.sent.filter(sent => sent.t === 'res').map(sent => sent.t === 'res' && errorCode(sent.result)),
    ).toEqual(['conflict', 'ok']);
  });

  test('a second call with the same id while the first waits shares its answer, another body conflicts', async () => {
    const rig = await makeRig();
    const call = loose(rig.ask);
    const first = call(rid('s'), 'send', 1);
    const same = call(rid('s'), 'send', 1);
    expect(errorCode(await call(rid('s'), 'send', 2))).toBe('conflict');
    await settle();
    rig.gate.resolve();
    expect(await first).toEqual(await same);
    expect(rig.hostT.sent.filter(sent => sent.t === 'req').length).toBe(1);
  });
});

describe('caps', () => {
  test('the 17th request of a caller answers `busy` and only that caller', async () => {
    const rig = await makeRig();
    const call = loose(rig.ask);
    const other = loose(rig.host.peer({ caller: OTHER, principal: PRINCIPAL }));
    const held = Array.from({ length: BUS_LIMITS.maxInFlightPerCaller }, (_, n) => call(rid(`h${n}`), 'send', n));
    await settle();
    expect(errorCode(await call(rid('over'), 'send', 0))).toBe('busy');
    const free = other(rid('x'), 'read', 1);
    await settle();
    expect(await free).toEqual(ok(1));
    rig.gate.resolve();
    expect((await Promise.all(held)).every(result => result.ok)).toBe(true);
    expect(await call(rid('over'), 'read', 0)).toEqual(ok(0));
  });

  test('the process side refuses the 17th too, even from a peer that does not count', async () => {
    const rig = await makeRig();
    for (let n = 0; n < 17; n += 1) {
      rig.procT.receive({
        t: 'req',
        id: `r${n}`,
        caller: OWNER,
        method: 'send',
        body: n,
        deadlineMs: 5_000,
        principal: PRINCIPAL,
      });
    }
    await settle();
    const busy = rig.procT.sent.filter(sent => sent.t === 'res' && errorCode(sent.result) === 'busy');
    expect(busy.length).toBe(1);
    expect(busy[0]).toMatchObject({ id: 'r16', caller: OWNER });
    rig.gate.resolve();
    await settle();
  });

  test('a caller that does not fit under the bus total gets `busy`; a repeat of its id runs once room returns', async () => {
    const rig = await makeRig({ welcome: { maxInFlight: 2, maxInFlightPerCaller: 2 } });
    const a = loose(rig.ask);
    const b = loose(rig.host.peer({ caller: OTHER, principal: PRINCIPAL }));
    const held = [a(rid('1'), 'send', 1), a(rid('2'), 'send', 2)];
    expect(errorCode(await b(rid('3'), 'send', 3))).toBe('busy');
    rig.gate.resolve();
    await Promise.all(held);
    expect(await b(rid('3'), 'read', 3)).toEqual(ok(3));
  });
});

describe('lanes', () => {
  test('a full `send` lane answers `busy` and never delays `stop`', async () => {
    const rig = await makeRig({ lanes: { send: 2 } });
    const call = loose(rig.ask);
    const sends = [call(rid('1'), 'send', 1), call(rid('2'), 'send', 2)];
    await settle();
    expect(errorCode(await call(rid('3'), 'send', 3))).toBe('busy');
    expect(await call(rid('s'), 'stop', 0, { fence: fence('f1', 4) })).toEqual(ok(4));
    rig.gate.resolve();
    await Promise.all(sends);
    expect(await call(rid('3'), 'send', 3)).toEqual(ok('sent'));
  });
});

describe('fences', () => {
  const fences = { current: (target: string): number | undefined => (target === 'f1' ? 4 : undefined) };

  test('a fenced method without its fence answers `unfenced`', async () => {
    const rig = await makeRig({ fences });
    expect(errorCode(await loose(rig.ask)(rid('1'), 'stop', 0))).toBe('unfenced');
  });

  test('a stale or unknown fence is refused BEFORE the request crosses', async () => {
    const rig = await makeRig({ fences });
    const call = loose(rig.ask);
    expect(errorCode(await call(rid('1'), 'stop', 0, { fence: fence('f1', 3) }))).toBe('stale-fence');
    expect(errorCode(await call(rid('2'), 'stop', 0, { fence: fence('gone', 1) }))).toBe('stale-fence');
    expect(rig.hostT.sent.filter(sent => sent.t === 'req').length).toBe(0);
    expect(await call(rid('3'), 'stop', 0, { fence: fence('f1', 4) })).toEqual(ok(4));
  });

  test('a stale fence on the wire is refused by the receiver too, but a repeat gets the first answer', async () => {
    const live = { gen: 4 };
    const rig = await makeRig({ fences: { current: () => live.gen } });
    const request = {
      t: 'req',
      id: 'w1',
      caller: OWNER,
      method: 'stop',
      body: 0,
      deadlineMs: 1_000,
      fence: fence('f1', 4),
      principal: PRINCIPAL,
    };
    rig.procT.receive(request);
    await settle();
    live.gen = 5;
    rig.procT.receive(request);
    rig.procT.receive({ ...request, id: 'w2' });
    await settle();
    const replies = rig.procT.sent
      .filter(sent => sent.t === 'res')
      .map(sent => (sent.t === 'res' ? [sent.id, errorCode(sent.result), sent.replayed] : []));
    expect(replies).toEqual([
      ['w1', 'ok', false],
      ['w1', 'ok', true],
      ['w2', 'stale-fence', false],
    ]);
  });

  test('the fence reader is optional: a bus without one only checks that the fence is present', async () => {
    const rig = await makeRig();
    expect(await loose(rig.ask)(rid('1'), 'stop', 0, { fence: fence('x', 9) })).toEqual(ok(9));
  });
});

describe('deadlines, cancel and failure', () => {
  test('a handler that never answers is ended at its deadline with `timeout` and its signal aborts', async () => {
    const rig = await makeRig();
    const result = loose(rig.ask)(rid('h'), 'hang', 0, { deadlineMs: 50 });
    await settle();
    await rig.clock.advance(50);
    expect(errorCode(await result)).toBe('timeout');
  });

  test('a deadline over the maximum is cut to it, and one under 1 ms is 1', async () => {
    const rig = await makeRig();
    const call = loose(rig.ask);
    await call(rid('a'), 'read', 0, { deadlineMs: 10 * BUS_LIMITS.maxDeadlineMs });
    await call(rid('b'), 'read', 0, { deadlineMs: 0 });
    const wire = rig.hostT.sent.filter(sent => sent.t === 'req').map(sent => (sent.t === 'req' ? sent.deadlineMs : 0));
    expect(wire).toEqual([BUS_LIMITS.maxDeadlineMs, 1]);
  });

  test('cancel stops the handler, answers `cancelled`, and a repeat gets that', async () => {
    const rig = await makeRig();
    const call = loose(rig.ask);
    const result = call(rid('h'), 'hang', 0);
    await settle();
    rig.ask.cancel(rid('h'));
    rig.ask.cancel(rid('unknown'));
    expect(errorCode(await result)).toBe('cancelled');
    expect(errorCode(await call(rid('h'), 'hang', 0))).toBe('cancelled');
    rig.procT.receive({ t: 'cancel', id: 'never-ran', caller: OWNER });
    await settle();
    expect(rig.ran.hang).toBeUndefined();
  });

  test('a handler that throws answers `failed` with the fixed sentence, never the thrown text', async () => {
    const rig = await makeRig();
    const result = await loose(rig.ask)(rid('b'), 'boom', 0);
    expect(result).toEqual({ ok: false, error: { code: 'failed', sentence: BUS_ERROR_SENTENCES.failed } });
  });

  test('a ledgered handler that answers without the store receipt answers `failed`', async () => {
    const rig = await makeRig();
    expect(errorCode(await loose(rig.ask)(rid('n'), 'noreceipt', 0))).toBe('failed');
  });

  test('an unknown method, and a caller the process did not get, are answers not throws', async () => {
    const rig = await makeRig();
    expect(errorCode(await loose(rig.ask)(rid('u'), 'nope', 0))).toBe('unknown-method');
    rig.hostT.receive({ t: 'req', id: 'x', caller: OTHER, method: 'ping', body: 0, deadlineMs: 100 });
    await settle();
    const last = rig.hostT.sent.at(-1);
    expect(last).toMatchObject({ t: 'res', id: 'x', caller: OTHER });
    expect(last?.t === 'res' && errorCode(last.result)).toBe('not-granted');
  });

  test('a body or an answer over the frame limit never crosses: `too-large`, locally', async () => {
    const rig = await makeRig({ welcome: { maxFrameBytes: 1_000 } });
    const call = loose(rig.ask);
    expect(errorCode(await call(rid('1'), 'read', 'x'.repeat(2_000)))).toBe('too-large');
    expect(rig.hostT.sent.filter(sent => sent.t === 'req').length).toBe(0);
    expect(errorCode(await call(rid('2'), 'big', 0))).toBe('too-large');
  });

  test('a frame the transport cannot encode answers `failed`, a reply too: no throw, no hang', async () => {
    const rig = await makeRig();
    rig.hostT.unencodable = frame => frame.t === 'req' && frame.method === 'read';
    expect(errorCode(await loose(rig.ask)(rid('1'), 'read', 0))).toBe('failed');
    rig.procT.unencodable = frame => frame.t === 'res';
    expect(errorCode(await loose(rig.ask)(rid('2'), 'odd', 0))).toBe('failed');
  });

  test('every waiting call answers `closed` when the bus ends, and later calls too', async () => {
    const rig = await makeRig();
    const waiting = loose(rig.ask)(rid('s'), 'send', 0);
    await settle();
    rig.hostT.close();
    expect(errorCode(await waiting)).toBe('closed');
    expect(errorCode(await loose(rig.ask)(rid('t'), 'read', 0))).toBe('closed');
    expect(rig.host.state).toBe('closed');
  });

  test('the handler sees who asked: the principal on the host side, the process identity on the other', async () => {
    const rig = await makeRig();
    expect(await loose(rig.ask)(rid('o'), 'odd', 0)).toEqual(ok({ from: 'host', p: PRINCIPAL }));
    const viaProcess = await loose(rig.proc.peer({ caller: OWNER }))(rid('p'), 'ping', 0);
    expect(viaProcess).toEqual(ok('pong'));
  });

  test('a host peer must name the principal it acts for', async () => {
    const rig = await makeRig();
    expect(() => rig.host.peer({ caller: OWNER })).toThrow('principal');
  });
});
