import { describe, expect, test } from 'bun:test';
import { MAX_OPEN_PHONES, PHONE_REFUSALS, PhoneRefused } from '../../contract/index.ts';
import { actorOf, viewerOf } from '../../daemon/lib/routes.ts';
import { phone, phoneService as setup, recordingLog } from '../support/phone-fixture.ts';

describe('the phone service', () => {
  test('an agent may drive only while nobody has taken the phone over; a person always may', async () => {
    const { service, link, open } = setup();
    const w = link('w1', 1);
    await open(w, 'p0');
    service.input('w1', 'p0', 'agent', { t: 'key', key: 'home' });
    service.control('w1', 'p0', 'take-over');
    expect(() => service.input('w1', 'p0', 'agent', { t: 'key', key: 'back' })).toThrow(
      PHONE_REFUSALS.takenOver.sentence,
    );
    await expect(service.tree('w1', 'p0', 'agent')).rejects.toBeInstanceOf(PhoneRefused);
    service.input('w1', 'p0', 'person', { t: 'text', text: 'hi' });
    service.control('w1', 'p0', 'hand-back');
    service.input('w1', 'p0', 'agent', { t: 'key', key: 'back' });
    expect(w.heard.map(m => m.t)).toEqual(['key', 'text', 'key']);
  });

  test('only the screen that took a phone over holds it: another screen is told so, cannot drive, and input stops at hand-back', async () => {
    const { service, link, open } = setup();
    const w = link('w1', 1);
    await open(w, 'p0');
    expect(service.control('w1', 'p0', 'take-over', 'device:a')).toBe('person');
    expect(service.list('device:a')[0]).toMatchObject({ holder: 'person', heldByYou: true });
    expect(service.list('device:b')[0]).toMatchObject({ holder: 'person', heldByYou: false });
    // Taking over again as the holder changes nothing; nobody else may take it or hand it back.
    expect(service.control('w1', 'p0', 'take-over', 'device:a')).toBe('person');
    for (const act of ['take-over', 'hand-back'] as const)
      expect(() => service.control('w1', 'p0', act, 'device:b')).toThrow(PHONE_REFUSALS.heldByOther.sentence);
    service.input('w1', 'p0', 'person', { t: 'key', key: 'home' }, 'device:a');
    expect(() => service.input('w1', 'p0', 'person', { t: 'key', key: 'back' }, 'device:b')).toThrow(
      PHONE_REFUSALS.heldByOther.sentence,
    );
    expect(w.heard.map(m => m.t)).toEqual(['key']);
    service.control('w1', 'p0', 'hand-back', 'device:a');
    expect(service.list('device:a')[0]).toMatchObject({ holder: 'free', heldByYou: false });
    // Handed back, anyone may drive again or take it over.
    service.input('w1', 'p0', 'person', { t: 'key', key: 'back' }, 'device:b');
    expect(service.control('w1', 'p0', 'take-over', 'device:b')).toBe('person');
    expect(() => service.input('w1', 'p0', 'person', { t: 'key', key: 'home' }, 'device:a')).toThrow(
      PHONE_REFUSALS.heldByOther.sentence,
    );
  });

  test('no more than the cap of phones are open at once, and a closed one frees its place', async () => {
    const { service, link, open } = setup();
    const w = link('w1', MAX_OPEN_PHONES + 1);
    for (let i = 0; i < MAX_OPEN_PHONES; i += 1) await open(w, `p${i}`);
    await expect(service.open('w1', `p${MAX_OPEN_PHONES}`)).rejects.toThrow(PHONE_REFUSALS.full.sentence);
    const closing = service.close('w1', 'p0');
    w.autoYes()();
    await closing;
    await open(w, `p${MAX_OPEN_PHONES}`);
  });

  test('screens per phone are capped, and a phone that leaves its worker’s list ends its screens', async () => {
    const { service, link, open } = setup();
    const w = link('w1', 2);
    await open(w, 'p0');
    const ended: string[] = [];
    const ends = { sink: { send: () => 1, buffered: () => 0 }, ended: (s: string) => ended.push(s) };
    for (let i = 0; i < 4; i += 1) service.attach('w1', 'p0', ends);
    expect(() => service.attach('w1', 'p0', ends)).toThrow(PHONE_REFUSALS.watched.sentence);
    w.say({ t: 'phones', phones: [phone('p1')] });
    expect(ended).toHaveLength(4);
    expect(service.list().map(p => [p.id, p.open])).toEqual([['p1', false]]);
  });

  test('a worker’s answer nobody asked for is ignored, and an act waiting when the link ends is refused, not left hanging', async () => {
    const { service, link } = setup();
    const w = link('w1', 1);
    w.say({ t: 'result', req: 99, ok: true });
    w.say({ t: 'tree', req: 98, nodes: [] });
    const opening = service.open('w1', 'p0');
    w.drop();
    await expect(opening).rejects.toThrow(PHONE_REFUSALS.gone.sentence);
    expect(service.list()).toEqual([]);
  });

  test('input is refused, not queued, when the worker is not keeping up', async () => {
    const { service, link, open } = setup();
    const w = link('w1', 1);
    await open(w, 'p0');
    // A link that takes nothing: the outbox fills to its limit and the next input is refused with a sentence.
    w.worker.lane('phones').write = () => 0;
    let refused: unknown;
    for (let i = 0; i < 2000 && refused === undefined; i += 1)
      try {
        service.input('w1', 'p0', 'person', { t: 'text', text: 'x'.repeat(200) });
      } catch (error) {
        refused = error;
      }
    expect(refused).toBeInstanceOf(PhoneRefused);
    expect((refused as PhoneRefused).refusal).toBe(PHONE_REFUSALS.busy);
  });

  test('the audit actor comes from the admitted credential, never from the request', () => {
    expect(actorOf({ credential: { tokenClass: 'device', principal: { holder: 'fy_device_id_x' } } } as never)).toEqual(
      {
        kind: 'device',
        deviceId: 'fy_device_id_x',
      },
    );
    expect(actorOf({ credential: { tokenClass: 'admin' } } as never)).toEqual({ kind: 'host' });
    expect(actorOf({} as never)).toEqual({ kind: 'anonymous' });
    // The screen's identity is the same proof: a device is its own id, the host and a bare call are one each.
    expect(viewerOf({ credential: { tokenClass: 'device', principal: { holder: 'fy_device_id_x' } } } as never)).toBe(
      'device:fy_device_id_x',
    );
    expect(viewerOf({ credential: { tokenClass: 'admin' } } as never)).toBe('host');
    expect(viewerOf({} as never)).toBe('anonymous');
  });
});

/** A JPEG-looking picture the worker can send. */
const shot = (name: string, mark: number) => ({
  phone: name,
  serial: mark,
  width: 100,
  height: 200,
  jpeg: Uint8Array.from([0xff, 0xd8, 0xff, mark, ...new Array(200).fill(mark)]),
});
const recordingSink = () => {
  const chunks: Uint8Array[] = [];
  return {
    chunks,
    sink: {
      send: (chunk: string | Uint8Array) => {
        chunks.push(chunk as Uint8Array);
        return 1;
      },
      buffered: () => 0,
    },
  };
};

describe('the phone service: the life of a link', () => {
  test('stopping the service ends every worker channel, and a worker that links afterwards is not taken up', async () => {
    const { service, link, open, stop, listeners } = setup();
    const w = link('w1', 1);
    await open(w, 'p0');
    const ended: string[] = [];
    service.attach('w1', 'p0', { sink: recordingSink().sink, ended: s => ended.push(s) });
    stop();
    expect(ended).toEqual(['The worker disconnected.']);
    expect(service.list()).toEqual([]);
    expect(listeners.size).toBe(0);
  });

  test('a phone that left the list while the worker was answering "open" is refused as gone, and is not left open', async () => {
    const { service, link } = setup();
    const w = link('w1', 1);
    const opening = service.open('w1', 'p0');
    w.say({ t: 'phones', phones: [] });
    w.autoYes()();
    await expect(opening).rejects.toThrow(PHONE_REFUSALS.gone.sentence);
    expect(service.list()).toEqual([]);
  });

  test('the text tree is what the worker sent, and nothing when the worker answered with a plain result', async () => {
    const { service, link, open } = setup();
    const w = link('w1', 1);
    await open(w, 'p0');
    const node = {
      ref: 'n1',
      role: 'button',
      label: 'Send',
      bounds: [0, 0, 10, 10] as [number, number, number, number],
    };
    const first = service.tree('w1', 'p0', 'person');
    const asked = w.heard.splice(0).find(m => m.t === 'tree');
    w.say({ t: 'tree', req: asked && 'req' in asked ? asked.req : -1, nodes: [node] });
    expect(await first).toEqual([node]);
    const second = service.tree('w1', 'p0', 'person');
    const askedAgain = w.heard.splice(0).find(m => m.t === 'tree');
    w.say({ t: 'result', req: askedAgain && 'req' in askedAgain ? askedAgain.req : -1, ok: true });
    expect(await second).toEqual([]);
  });

  test('a phone of a kind the worker did not offer is left out of the list, and the operator is told', async () => {
    const log = recordingLog();
    const { service, link } = setup(log);
    const w = link('w1', 0);
    w.say({ t: 'phones', phones: [phone('p0'), phone('i0', 'ios')] });
    expect(service.list().map(p => p.id)).toEqual(['p0']);
    expect(log.warned).toEqual(['a worker listed phones it did not offer']);
  });
});

describe('the phone service: pictures', () => {
  test('a picture of an open phone reaches every attached screen, newest first, and a screen that attaches late is handed the newest at once', async () => {
    const { service, link, open, clock } = setup();
    const w = link('w1', 1);
    await open(w, 'p0');
    const early = recordingSink();
    service.attach('w1', 'p0', { sink: early.sink, ended: () => undefined });
    w.sayPicture(shot('p0', 1));
    await clock.advance(1_000);
    expect(early.chunks.length).toBeGreaterThan(0);
    const late = recordingSink();
    service.attach('w1', 'p0', { sink: late.sink, ended: () => undefined });
    await clock.advance(1_000);
    expect(late.chunks.length).toBeGreaterThan(0);
  });

  test('a worker cannot push a picture of a phone nobody opened: it reaches no screen and is not kept for one that opens it later', async () => {
    const { service, link, open, clock } = setup();
    const w = link('w1', 2);
    await open(w, 'p0');
    const watching = recordingSink();
    service.attach('w1', 'p0', { sink: watching.sink, ended: () => undefined });
    w.sayPicture(shot('p1', 7));
    await clock.advance(1_000);
    expect(watching.chunks).toEqual([]);
    await open(w, 'p1');
    const later = recordingSink();
    service.attach('w1', 'p1', { sink: later.sink, ended: () => undefined });
    await clock.advance(1_000);
    expect(later.chunks).toEqual([]);
    // A picture of the phone that IS open goes to its own screens only.
    w.sayPicture(shot('p1', 8));
    await clock.advance(1_000);
    expect(later.chunks.length).toBeGreaterThan(0);
    expect(watching.chunks).toEqual([]);
  });

  test('a detached screen is sent nothing more and gives its place back', async () => {
    const { service, link, open, clock } = setup();
    const w = link('w1', 1);
    await open(w, 'p0');
    const sink = recordingSink();
    const ends = { sink: sink.sink, ended: () => undefined };
    const handles = [1, 2, 3, 4].map(() => service.attach('w1', 'p0', ends));
    expect(() => service.attach('w1', 'p0', ends)).toThrow(PHONE_REFUSALS.watched.sentence);
    for (const handle of handles) handle.detach();
    service.attach('w1', 'p0', ends);
    w.sayPicture(shot('p0', 3));
    await clock.advance(1_000);
    // Only the one screen still attached was sent the picture (the four detached ones were not).
    expect(sink.chunks.length).toBe(1);
  });
});

test('says that the list changed for a phone that came, opened, changed hands, closed or went, and not for a picture', async () => {
  const { link, open, service, told } = setup();
  const toldBy = (act: () => unknown) => {
    const before = told();
    act();
    return told() - before;
  };
  expect(told()).toBe(0);
  const w = link('w1', 1);
  expect(told()).toBe(1);
  await open(w, 'p0');
  expect(told()).toBe(2);
  // Opening what is open changes nothing.
  await service.open('w1', 'p0');
  expect(told()).toBe(2);
  expect(toldBy(() => service.control('w1', 'p0', 'take-over'))).toBe(1);
  expect(toldBy(() => service.input('w1', 'p0', 'person', { t: 'key', key: 'home' }))).toBe(0);
  expect(toldBy(() => w.drop())).toBeGreaterThan(0);
  expect(service.list()).toEqual([]);
});
