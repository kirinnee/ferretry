import { describe, expect, test } from 'bun:test';
import type { Result } from '../../agent/phones/backend.ts';
import { Flights, MAX_FLIGHTS_PER_PHONE } from '../../agent/phones/flights.ts';
import { type ByteLink, type DaemonMessage, encodeMessage } from '../../contract/index.ts';
import { type ServePhonesConfig, MAX_QUEUE, servePhones } from '../../agent/phones/serve.ts';
import type { Listed } from '../../agent/phones/backend.ts';
import { png } from '../support/png.ts';
import { clock, daemonEnd, slowDecodes } from '../support/phone-lane.ts';
import { PIXEL, SECOND, fakeBackend } from '../support/fake-backend.ts';

function machine(
  listed: Listed[] = [PIXEL],
  offers: ServePhonesConfig['offers'] = ['android'],
  flights: Flights = new Flights(),
  before?: (backend: ReturnType<typeof fakeBackend>) => void,
) {
  const time = clock();
  const backend = fakeBackend(listed);
  before?.(backend);
  const end = daemonEnd();
  const said: string[] = [];
  const stop = servePhones(
    {
      backends: [backend.backend],
      offers,
      flights,
      timer: time.timer,
      now: time.now,
      say: line => void said.push(line),
    },
    end.worker,
  );
  return { time, backend, end, said, stop };
}
const open = async (m: ReturnType<typeof machine>, id = PIXEL.id, req = 1) => {
  m.end.send({ t: 'open', req, phone: id });
  await m.time.advance(0);
};

describe('the fake clock waits for a picture decode, not for a number of turns', () => {
  test('a decode that outlasts 400 turns (the old fixed settle took 16 a time) is done when advance() returns: its picture is there', async () => {
    slowDecodes(400);
    try {
      const m = machine([PIXEL]);
      await m.time.advance(0);
      await open(m, PIXEL.id, 1);
      await m.time.advance(1_000);
      expect(m.end.pictures.length).toBeGreaterThan(0);
    } finally {
      slowDecodes(0);
    }
  });
});

describe('listing', () => {
  test('the list is sent at once, only for running phones of a kind the hello offered, and again only when it changes', async () => {
    const ipad: Listed = {
      id: 'AAAAAAAA-0000-0000-0000-000000000000',
      kind: 'ipados',
      name: 'iPad',
      width: 2048,
      height: 2732,
    };
    const m = machine([PIXEL, ipad], ['android']);
    await m.time.advance(0);
    expect(m.end.messages).toEqual([{ t: 'phones', phones: [PIXEL] }]);
    await m.time.advance(30_000);
    expect(m.end.messages.length).toBe(1);
    m.backend.state.listed = [PIXEL, SECOND];
    await m.time.advance(10_000);
    expect(m.end.last('phones')?.phones.map(phone => phone.id)).toEqual([PIXEL.id, SECOND.id]);
    expect(m.end.messages.length).toBe(2);
  });

  test('a stopped emulator leaves the list; its open screen is ended for that phone only', async () => {
    const m = machine([PIXEL, SECOND]);
    await m.time.advance(0);
    await open(m, PIXEL.id, 1);
    await open(m, SECOND.id, 2);
    m.backend.state.listed = [SECOND];
    await m.time.advance(10_000);
    expect(m.end.messages.filter(message => message.t === 'ended')).toEqual([{ t: 'ended', phone: PIXEL.id }]);
    expect(m.end.closed).toBe(false);
    m.end.send({ t: 'touch', phone: SECOND.id, action: 'down', pointer: 0, x: 5, y: 5 });
    m.end.send({ t: 'touch', phone: SECOND.id, action: 'up', pointer: 0, x: 5, y: 5 });
    await m.time.advance(0);
    expect(m.backend.calls).toContain(`tap ${SECOND.id} 5,5`);
  });

  test('a phone name made of hostile text is cleaned before it is listed; the link lives', async () => {
    const m = machine([{ ...PIXEL, name: `\u0000evil\u202e${'n'.repeat(500)}` }]);
    await m.time.advance(0);
    const listed = m.end.last('phones')?.phones[0];
    expect(listed?.name.length).toBeLessThanOrEqual(64);
    expect(listed?.name.startsWith('evil')).toBe(true);
    expect(m.end.failed).toBeUndefined();
  });
});

describe('open, and what only an opened phone may be asked', () => {
  test('open answers yes, and a picture arrives, newest first, unchanged screens not sent again', async () => {
    const m = machine();
    m.backend.state.screens = [
      png(8, 16, { color: [1, 2, 3] }),
      png(8, 16, { color: [1, 2, 3] }),
      png(8, 16, { color: [200, 0, 0] }),
    ];
    await m.time.advance(0);
    await open(m);
    expect(m.end.last('result')).toEqual({ t: 'result', req: 1, ok: true });
    await m.time.advance(2_000);
    // Three screenshots, the second the same as the first: two pictures.
    expect(m.end.pictures.length).toBe(2);
    expect(m.end.pictures[0]?.phone).toBe(PIXEL.id);
    expect(m.end.pictures[0]?.jpeg[0]).toBe(0xff);
    expect(m.end.pictures.map(picture => picture.serial)).toEqual([1, 2]);
    expect([m.end.pictures[0]?.width, m.end.pictures[0]?.height]).toEqual([8, 16]);
    expect(m.backend.state.maxCapturing).toBe(1);
  });

  test('a phone that was never opened cannot be touched, typed on, pressed or read', async () => {
    const m = machine([PIXEL, SECOND]);
    await m.time.advance(0);
    await open(m, PIXEL.id, 1);
    m.backend.calls.length = 0;
    for (const id of [SECOND.id, 'not-listed']) {
      m.end.send({ t: 'touch', phone: id, action: 'down', pointer: 0, x: 1, y: 1 });
      m.end.send({ t: 'touch', phone: id, action: 'up', pointer: 0, x: 1, y: 1 });
      m.end.send({ t: 'text', phone: id, text: 'secret' });
      m.end.send({ t: 'key', phone: id, key: 'home' });
      m.end.send({ t: 'tree', req: 9, phone: id });
    }
    await m.time.advance(1_000);
    expect(m.backend.calls.filter(call => !call.startsWith('screenshot'))).toEqual([]);
    expect(m.end.messages.filter(message => message.t === 'result' && !message.ok).length).toBe(2);
    expect(m.backend.calls.some(call => call.includes(SECOND.id))).toBe(false);
  });

  test('a phone not listed is refused with the driver’s kind of sentence, and a driver that refuses is the answer', async () => {
    const m = machine();
    await m.time.advance(0);
    await open(m, 'nope', 4);
    expect(m.end.last('result')).toMatchObject({ req: 4, ok: false });
    m.backend.state.openAnswer = { ok: false, sentence: 'The phone is locked.' };
    await open(m, PIXEL.id, 5);
    expect(m.end.last('result')).toEqual({ t: 'result', req: 5, ok: false, sentence: 'The phone is locked.' });
    m.backend.calls.length = 0;
    await m.time.advance(1_000);
    expect(m.backend.calls).toEqual([]);
  });

  test('an open that never answers is answered inside the daemon’s 10 seconds, and nothing is captured afterwards', async () => {
    const m = machine();
    m.backend.state.openAnswer = new Promise(() => undefined);
    await m.time.advance(0);
    await open(m);
    await m.time.advance(8_100);
    expect(m.end.last('result')).toMatchObject({ req: 1, ok: false });
    m.backend.calls.length = 0;
    await m.time.advance(2_000);
    expect(m.backend.calls).toEqual([]);
  });
});

describe('input', () => {
  test('a tap, a swipe, a long press, text, a key and the tree reach the driver in order', async () => {
    const m = machine();
    await m.time.advance(0);
    await open(m);
    m.backend.state.tree = {
      ok: true,
      value: [{ role: 'Button', label: 'OK', x: 1, y: 2, width: 3, height: 4, tappable: true }],
    };
    const touch = (action: 'down' | 'move' | 'up', x: number, y: number, pointer = 0) =>
      m.end.send({ t: 'touch', phone: PIXEL.id, action, pointer, x, y });
    touch('down', 540, 1200);
    touch('up', 540, 1200);
    touch('down', 540, 1800);
    await m.time.advance(200);
    touch('up', 540, 600);
    touch('down', 100, 100, 1); // a second finger is ignored
    touch('up', 100, 100, 1);
    m.end.send({ t: 'text', phone: PIXEL.id, text: 'hi' });
    m.end.send({ t: 'key', phone: PIXEL.id, key: 'back' });
    await m.time.advance(500);
    m.end.send({ t: 'tree', req: 7, phone: PIXEL.id });
    await m.time.advance(500);
    const acts = m.backend.calls.filter(
      call => !call.startsWith('screenshot') && !call.startsWith('open') && !call.startsWith('resized'),
    );
    expect(acts).toEqual([
      `tap ${PIXEL.id} 540,1200`,
      `swipe ${PIXEL.id} 540,1800>540,600 200`,
      `type ${PIXEL.id} hi`,
      `key ${PIXEL.id} back`,
      `tree ${PIXEL.id}`,
    ]);
    expect(m.end.last('tree')).toEqual({
      t: 'tree',
      req: 7,
      nodes: [{ ref: 'e1', role: 'Button', label: 'OK', bounds: [1, 2, 3, 4], actions: ['tap'] }],
    });
  });

  test('a key this kind of phone cannot press is not sent to the driver', async () => {
    const m = machine();
    await m.time.advance(0);
    await open(m);
    m.end.send({ t: 'key', phone: PIXEL.id, key: 'rotate' });
    m.end.send({ t: 'key', phone: PIXEL.id, key: 'shake' });
    await m.time.advance(500);
    expect(m.backend.calls.some(call => call.startsWith('key'))).toBe(false);
  });

  test('typed characters that queue up while the phone is busy are one act; a full queue drops the NEWEST act and says so once, without the text', async () => {
    const m = machine();
    await m.time.advance(0);
    await open(m);
    let release = (): void => undefined;
    m.backend.state.hold = new Promise<void>(done => {
      release = done;
    });
    m.end.send({ t: 'key', phone: PIXEL.id, key: 'home' }); // starts and waits
    await m.time.advance(0);
    for (const letter of 'abc') m.end.send({ t: 'text', phone: PIXEL.id, text: letter });
    for (let at = 0; at < MAX_QUEUE + 4; at += 1)
      m.end.send({ t: 'key', phone: PIXEL.id, key: at % 2 === 0 ? 'back' : 'home' });
    await m.time.advance(0);
    release();
    await m.time.advance(1_000);
    const typed = m.backend.calls.filter(call => call.startsWith('type'));
    expect(typed).toEqual([`type ${PIXEL.id} abc`]);
    const keys = m.backend.calls.filter(call => call.startsWith('key'));
    // One started + the text + at most MAX_QUEUE - 1 more keys: the rest were dropped.
    expect(keys.length).toBeLessThanOrEqual(1 + MAX_QUEUE);
    expect(m.said.filter(line => line.includes('busy')).length).toBe(1);
    expect(m.said.join('\n')).not.toContain('abc');
  });

  test('a failed act is one generic line: never the text, never a position', async () => {
    const m = machine();
    await m.time.advance(0);
    await open(m);
    m.backend.state.act = { ok: false, sentence: 'secret-typed-text 123,456' };
    m.end.send({ t: 'text', phone: PIXEL.id, text: 'hunter2' });
    m.end.send({ t: 'touch', phone: PIXEL.id, action: 'down', pointer: 0, x: 123, y: 456 });
    m.end.send({ t: 'touch', phone: PIXEL.id, action: 'up', pointer: 0, x: 123, y: 456 });
    await m.time.advance(500);
    const log = m.said.join('\n');
    expect(log).toContain('did not work');
    for (const secret of ['hunter2', '123', '456', 'secret-typed-text']) expect(log).not.toContain(secret);
  });
});

describe('screens that fail, and the end of everything', () => {
  test('a phone whose screenshots keep failing is ended for that phone only; the other one keeps going', async () => {
    const m = machine([PIXEL, SECOND]);
    await m.time.advance(0);
    await open(m, PIXEL.id, 1);
    m.backend.state.screens = [{ ok: false, sentence: 'The phone did not give a picture.' }];
    await m.time.advance(3_000);
    expect(m.end.messages.some(message => message.t === 'ended' && message.phone === PIXEL.id)).toBe(true);
    expect(m.end.closed).toBe(false);
    m.backend.state.screens = [png(8, 16)];
    await open(m, SECOND.id, 2);
    await m.time.advance(1_000);
    expect(m.end.pictures.some(picture => picture.phone === SECOND.id)).toBe(true);
  });

  test('close stops its capture and forgets it; the daemon is answered', async () => {
    const m = machine();
    await m.time.advance(0);
    await open(m);
    m.end.send({ t: 'close', req: 3, phone: PIXEL.id });
    await m.time.advance(0);
    expect(m.end.last('result')).toEqual({ t: 'result', req: 3, ok: true });
    m.backend.calls.length = 0;
    await m.time.advance(5_000);
    expect(m.backend.calls.filter(call => call.startsWith('screenshot'))).toEqual([]);
    m.end.send({ t: 'text', phone: PIXEL.id, text: 'late' });
    await m.time.advance(500);
    expect(m.backend.calls).toEqual([]);
  });

  test('when the link’s lane ends: every capture stops, every waiting act is dropped, every phone is forgotten, and nothing survives into the next link', async () => {
    const m = machine();
    await m.time.advance(0);
    await open(m);
    let release = (): void => undefined;
    m.backend.state.hold = new Promise<void>(done => {
      release = done;
    });
    m.end.send({ t: 'key', phone: PIXEL.id, key: 'home' });
    m.end.send({ t: 'key', phone: PIXEL.id, key: 'back' });
    m.end.send({ t: 'key', phone: PIXEL.id, key: 'recents' });
    await m.time.advance(0);
    m.end.close();
    await m.time.advance(0);
    release();
    m.backend.calls.length = 0;
    await m.time.advance(30_000);
    expect(m.backend.calls.some(call => call.startsWith('screenshot') || call.startsWith('key'))).toBe(false);
    // A second link gets a fresh worker part: nothing is open until its daemon opens it.
    const next = machine();
    await next.time.advance(0);
    next.end.send({ t: 'text', phone: PIXEL.id, text: 'x' });
    await next.time.advance(500);
    expect(next.backend.calls).toEqual([]);
  });

  test('a stopped serve ends the same way', async () => {
    const m = machine();
    await m.time.advance(0);
    await open(m);
    m.stop();
    m.backend.calls.length = 0;
    await m.time.advance(10_000);
    expect(m.backend.calls.some(call => call.startsWith('screenshot'))).toBe(false);
  });

  test('a frame the daemon could not have meant closes the lane, and a lane fault is what the link hears', async () => {
    const m = machine();
    await m.time.advance(0);
    await open(m);
    m.end.raw(new Uint8Array([0, 0, 0, 0]));
    await m.time.advance(0);
    expect(m.end.closed).toBe(true);
    m.backend.calls.length = 0;
    await m.time.advance(5_000);
    expect(m.backend.calls.some(call => call.startsWith('screenshot'))).toBe(false);
    expect(m.said.some(line => line.includes('did not read'))).toBe(true);
  });
});

describe('one hiccup of the tool is not the end of an open screen', () => {
  test('a look that fails keeps the last list: nothing is ended, nothing is re-sent, the capture goes on', async () => {
    const m = machine([PIXEL, SECOND]);
    await m.time.advance(0);
    await open(m, PIXEL.id, 1);
    await m.time.advance(1_000);
    const sent = m.end.messages.length;
    const lists = m.end.messages.filter(message => message.t === 'phones').length;
    m.backend.state.listAnswer = { ok: false, sentence: 'adb is busy.' };
    await m.time.advance(10_000);
    await m.time.advance(10_000);
    expect(m.end.messages.filter(message => message.t === 'ended')).toEqual([]);
    expect(m.end.messages.filter(message => message.t === 'phones').length).toBe(lists);
    expect(m.end.messages.length).toBeGreaterThanOrEqual(sent);
    m.backend.state.screens = [png(8, 16, { color: [9, 9, 9] })];
    await m.time.advance(2_000);
    expect(m.end.pictures.length).toBeGreaterThan(0);
    // The tool is back and names the phone: still open, still the same list.
    m.backend.state.listAnswer = undefined;
    await m.time.advance(10_000);
    expect(m.end.messages.filter(message => message.t === 'ended')).toEqual([]);
    // Only a list that WORKED and no longer names the phone ends it.
    m.backend.state.listed = [SECOND];
    await m.time.advance(10_000);
    expect(m.end.messages.filter(message => message.t === 'ended')).toEqual([{ t: 'ended', phone: PIXEL.id }]);
  });
});

describe('what the daemon can make the worker run is counted outside any open phone', () => {
  const round = async (m: ReturnType<typeof machine>, at: number) => {
    m.end.send({ t: 'open', req: 1000 + at, phone: PIXEL.id });
    await m.time.advance(0);
    m.end.send({ t: 'tree', req: 2000 + at, phone: PIXEL.id });
    m.end.send({ t: 'key', phone: PIXEL.id, key: 'home' });
    await m.time.advance(0);
    m.end.send({ t: 'close', req: 3000 + at, phone: PIXEL.id });
    await m.time.advance(0);
  };

  test('open, tree, key, close over and over on one phone: calls in flight stay under a fixed number, and are 0 once the link has ended', async () => {
    const flights = new Flights();
    const m = machine([PIXEL], ['android'], flights);
    m.backend.state.hold = new Promise(() => undefined); // every call hangs until its signal kills it
    await m.time.advance(0);
    for (let at = 0; at < 30; at += 1) await round(m, at);
    expect(m.backend.state.maxLive).toBeLessThanOrEqual(MAX_FLIGHTS_PER_PHONE + 1);
    expect(flights.total).toBeLessThanOrEqual(MAX_FLIGHTS_PER_PHONE);
    m.end.send({ t: 'open', req: 9, phone: PIXEL.id });
    await m.time.advance(0);
    m.end.close();
    await m.time.advance(0);
    expect(m.backend.state.live).toBe(0);
    expect(flights.total).toBe(0);
  });

  test('children that will not die: the loop cannot start more than the cap, and a new open is refused with a sentence while they run', async () => {
    const flights = new Flights();
    const m = machine([PIXEL], ['android'], flights);
    m.backend.state.hold = new Promise(() => undefined);
    m.backend.state.ignoreAbort = true;
    await m.time.advance(0);
    for (let at = 0; at < 30; at += 1) await round(m, at);
    expect(m.backend.state.maxLive).toBeLessThanOrEqual(MAX_FLIGHTS_PER_PHONE);
    expect(flights.total).toBeLessThanOrEqual(MAX_FLIGHTS_PER_PHONE);
    m.end.send({ t: 'open', req: 77, phone: PIXEL.id });
    await m.time.advance(0);
    expect(m.end.answerOf(77)).toMatchObject({ ok: false });
    expect(m.end.answerOf(77)?.sentence).toMatch(/still finishing/);
  });

  test('a look still running when the link ends is killed with it', async () => {
    const flights = new Flights();
    const m = machine([PIXEL], ['android'], flights, backend => {
      backend.state.listHold = new Promise(() => undefined);
    });
    await m.time.advance(0);
    expect(m.backend.state.live).toBe(1);
    m.end.close();
    await m.time.advance(0);
    expect(m.backend.state.live).toBe(0);
    expect(flights.total).toBe(0);
  });

  test('the count survives a redial: the next link does not start over the old children', async () => {
    const flights = new Flights();
    const first = machine([PIXEL], ['android'], flights);
    first.backend.state.hold = new Promise(() => undefined);
    first.backend.state.ignoreAbort = true;
    await first.time.advance(0);
    await open(first);
    first.end.send({ t: 'tree', req: 5, phone: PIXEL.id });
    await first.time.advance(0);
    first.end.close(); // the link ends; the children are still running
    await first.time.advance(0);
    expect(flights.total).toBeGreaterThan(0);
    const second = machine([PIXEL], ['android'], flights);
    await second.time.advance(0);
    second.end.send({ t: 'open', req: 1, phone: PIXEL.id });
    await second.time.advance(0);
    expect(second.end.answerOf(1)).toMatchObject({ ok: false });
  });

  test('a screen opened again after a close is not stopped by the first screen’s 8 second timer', async () => {
    const m = machine();
    m.backend.state.openAnswer = new Promise(() => undefined);
    await m.time.advance(0);
    await open(m, PIXEL.id, 1);
    m.end.send({ t: 'close', req: 2, phone: PIXEL.id });
    await m.time.advance(0);
    m.backend.state.openAnswer = { ok: true, value: undefined };
    m.backend.state.screens = [png(8, 16, { color: [5, 6, 7] }), png(8, 16, { color: [50, 60, 70] })];
    await open(m, PIXEL.id, 3);
    expect(m.end.answerOf(3)).toMatchObject({ ok: true });
    await m.time.advance(9_000);
    const before = m.end.pictures.length;
    m.backend.state.screens = [png(8, 16, { color: [90, 90, 90] })];
    await m.time.advance(2_000);
    expect(m.end.pictures.length).toBeGreaterThan(before);
    expect(m.end.messages.filter(message => message.t === 'ended')).toEqual([]);
  });
});

describe('what a phone says about itself can never end the link', () => {
  test('a phone whose size does not fit the channel is left out with one line; the others are listed and the lane lives', async () => {
    const big: Listed = { ...SECOND, width: 99_999 };
    const m = machine([PIXEL, big]);
    await m.time.advance(0);
    await m.time.advance(30_000);
    expect(m.end.last('phones')?.phones.map(phone => phone.id)).toEqual([PIXEL.id]);
    expect(m.said.filter(line => line.includes('left out')).length).toBe(1);
    expect(m.end.failed).toBeUndefined();
    expect(m.end.closed).toBe(false);
  });
});

describe('an id that now names another phone', () => {
  test('the open screen is ended when the same id comes back with another transport id, and not before', async () => {
    const m = machine([{ ...PIXEL, generation: '1' }]);
    await m.time.advance(0);
    await open(m);
    await m.time.advance(10_000);
    expect(m.end.messages.filter(message => message.t === 'ended')).toEqual([]);
    m.backend.state.listed = [{ ...PIXEL, generation: '2' }];
    await m.time.advance(10_000);
    expect(m.end.messages.filter(message => message.t === 'ended')).toEqual([{ t: 'ended', phone: PIXEL.id }]);
    m.backend.calls.length = 0;
    await m.time.advance(3_000);
    expect(m.backend.calls.some(call => call.startsWith('screenshot'))).toBe(false);
  });
});

describe('limits the worker keeps for itself', () => {
  test('one tree is read at a time per phone: a second request while the first runs is refused with a sentence', async () => {
    const m = machine();
    await m.time.advance(0);
    await open(m);
    m.backend.state.hold = new Promise(() => undefined);
    m.end.send({ t: 'tree', req: 5, phone: PIXEL.id });
    m.end.send({ t: 'tree', req: 6, phone: PIXEL.id });
    await m.time.advance(0);
    expect(m.end.answerOf(6)).toMatchObject({ ok: false });
    expect(m.end.answerOf(6)?.sentence).toMatch(/already being read/);
    expect(m.backend.calls.filter(call => call.startsWith('tree')).length).toBe(1);
  });

  test('at most 8 phones are open on a machine: the ninth is refused with a sentence', async () => {
    const many: Listed[] = Array.from({ length: 9 }, (_, at) => ({
      ...PIXEL,
      id: `emulator-${String(5554 + at * 2)}`,
      name: `P${String(at)}`,
    }));
    const m = machine(many);
    await m.time.advance(0);
    for (let at = 0; at < 9; at += 1) await open(m, many[at]?.id, 100 + at);
    expect(m.end.answerOf(107)).toMatchObject({ ok: true });
    expect(m.end.answerOf(108)).toMatchObject({ ok: false });
    expect(m.end.answerOf(108)?.sentence).toMatch(/as many phones as it may/);
  });

  test('a real phone (not an emulator) is said once in the log, without its serial', async () => {
    const real: Listed = { ...SECOND, real: true };
    const m = machine([PIXEL, real]);
    await m.time.advance(0);
    await m.time.advance(30_000);
    const lines = m.said.filter(line => line.includes('real phone'));
    expect(lines.length).toBe(1);
    expect(lines[0]).not.toContain(real.id);
  });
});

describe('the daemon is not reading: pictures wait for the lane, and a closed phone is still answered', () => {
  /** A worker-side lane that takes only what the test lets it, and hears what the test feeds it. */
  function slowLane() {
    let room = 0;
    let writable: (() => void) | undefined;
    const heard = new Set<(chunk: Uint8Array) => void>();
    const taken: Uint8Array[] = [];
    const lane: ByteLink = {
      write: bytes => {
        const n = Math.min(room, bytes.length);
        room -= n;
        if (n > 0) taken.push(bytes.slice(0, n));
        return n;
      },
      onData: listener => {
        heard.add(listener);
        return () => heard.delete(listener);
      },
      onWritable: listener => {
        writable = listener;
        return () => undefined;
      },
      onClose: () => () => undefined,
      close: () => undefined,
    };
    return {
      lane,
      feed(message: DaemonMessage) {
        const frame = encodeMessage(message);
        if (frame === undefined) throw new Error('too large');
        for (const listener of heard) listener(frame);
      },
      open(bytes: number) {
        room += bytes;
        writable?.();
      },
    };
  }

  test('while the last picture has not left the lane no new screenshot is taken; when it has, the next one is', async () => {
    const time = clock();
    const backend = fakeBackend([PIXEL]);
    backend.state.screens = [png(8, 16, { color: [1, 2, 3] }), png(8, 16, { color: [200, 100, 50] })];
    const slow = slowLane(); // no room at all: nothing the worker writes leaves it
    const stop = servePhones(
      {
        backends: [backend.backend],
        offers: ['android'],
        flights: new Flights(),
        timer: time.timer,
        now: time.now,
        say: () => undefined,
      },
      slow.lane,
    );
    await time.advance(0);
    slow.feed({ t: 'open', req: 1, phone: PIXEL.id });
    await time.advance(0);
    await time.advance(10_000);
    expect(backend.state.shots, 'one screenshot; its picture is waiting for the lane').toBe(1);
    slow.open(10_000_000);
    await time.advance(3_000);
    expect(backend.state.shots, 'the lane took the picture, so the next screenshot was taken').toBeGreaterThan(1);
    stop();
  });

  test('an open whose phone is closed while it answers gets its answer', async () => {
    const m = machine();
    await m.time.advance(0);
    let release: (value: Result<void>) => void = () => undefined;
    m.backend.state.openAnswer = new Promise<Result<void>>(done => {
      release = done;
    });
    m.end.send({ t: 'open', req: 41, phone: PIXEL.id });
    await m.time.advance(0);
    m.end.send({ t: 'close', req: 42, phone: PIXEL.id });
    await m.time.advance(0);
    release({ ok: true, value: undefined });
    await m.time.advance(0);
    expect(m.end.answerOf(41)).toMatchObject({ ok: false });
    expect(m.end.answerOf(42)).toMatchObject({ ok: true });
  });
});
