import { describe, expect, test } from 'bun:test';
import type { SocketDownstream } from '@ferretry/kernel/contract';
import { PHONE_REFUSALS, PhoneRefused } from '../../contract/index.ts';
import type { PhoneService, ViewerEnds } from '../../daemon/lib/phones.ts';
import { PhoneViewer } from '../../daemon/lib/viewer.ts';
import { phoneService } from '../support/phone-fixture.ts';

function downstream() {
  const sent: (string | Uint8Array)[] = [];
  const closes: { code: number; reason: string }[] = [];
  const stream: SocketDownstream = {
    send: frame => (sent.push(frame), 1),
    close: (code, reason) => {
      closes.push({ code, reason });
    },
    bufferedBytes: () => 0,
  };
  return { stream, sent, closes };
}

/** A viewer on an opened phone of a real service. */
async function watching() {
  const fixture = phoneService();
  const w = fixture.link('w1', 1);
  await fixture.open(w, 'p0');
  const down = downstream();
  const viewer = new PhoneViewer(fixture.service, 'w1', 'p0', down.stream);
  await viewer.open();
  w.heard.splice(0);
  return { ...fixture, w, viewer, ...down };
}

/** A service that fails the way a test says, for the paths a real one cannot be made to take. */
function brokenService(attach: () => never, input: () => never = attach): PhoneService {
  return { attach, input } as unknown as PhoneService;
}

describe('the phone viewer', () => {
  test('pictures flow down to the screen, and a person’s touch, keys and text flow up to the phone', async () => {
    const { w, viewer, sent, clock } = await watching();
    w.sayPicture({ phone: 'p0', serial: 1, width: 10, height: 20, jpeg: Uint8Array.from([0xff, 0xd8, 0xff, 1, 2]) });
    await clock.advance(1_000);
    expect(sent.length).toBe(1);
    viewer.fromClient(JSON.stringify({ t: 'touch', action: 'down', pointer: 0, x: 5, y: 6 }));
    viewer.fromClient(JSON.stringify({ t: 'key', key: 'home' }));
    viewer.fromClient(JSON.stringify({ t: 'text', text: 'hi' }));
    expect(w.heard.map(m => m.t)).toEqual(['touch', 'key', 'text']);
  });

  test('a phone that ends ends the stream with its sentence, and the stream then hears nothing more', async () => {
    const { w, viewer, closes } = await watching();
    w.say({ t: 'ended', phone: 'p0' });
    expect(closes).toEqual([{ code: 1000, reason: 'The phone stopped.' }]);
    viewer.fromClient(JSON.stringify({ t: 'key', key: 'home' }));
    expect(w.heard).toEqual([]);
    expect(closes).toHaveLength(1);
  });

  test('a screen on a phone nobody opened is closed with the service’s own sentence, not left hanging', async () => {
    const fixture = phoneService();
    fixture.link('w1', 1);
    const down = downstream();
    await new PhoneViewer(fixture.service, 'w1', 'p0', down.stream).open();
    expect(down.closes).toEqual([{ code: 1008, reason: PHONE_REFUSALS.notOpen.sentence }]);
  });

  test('a service that fails some other way closes the screen with one fixed sentence, never the failure’s own text', async () => {
    const down = downstream();
    const service = brokenService(() => {
      throw new Error('secret path /etc/shadow');
    });
    await new PhoneViewer(service, 'w1', 'p0', down.stream).open();
    expect(down.closes).toEqual([{ code: 1008, reason: 'This phone cannot be watched right now.' }]);
  });

  test('FAIL CLOSED: a binary frame, an oversized one, text that is not JSON, and JSON that is not an input each end the stream', async () => {
    const cases: (string | Uint8Array)[] = [
      new Uint8Array([1, 2, 3]),
      `{"t":"text","text":"${'x'.repeat(1_100)}"}`,
      'not json',
      JSON.stringify({ t: 'launch-missiles' }),
      JSON.stringify({ t: 'key', key: 'home', extra: true }),
    ];
    for (const frame of cases) {
      const { w, viewer, closes } = await watching();
      viewer.fromClient(frame);
      expect(closes).toHaveLength(1);
      expect(closes[0]?.code).toBe(4400);
      expect(w.heard).toEqual([]);
    }
  });

  test('a viewer that is not the holder has its input refused with the sentence and the stream ended; the holder’s goes through', async () => {
    const { service, w, closes } = await watching();
    service.control('w1', 'p0', 'take-over', 'device:holder');
    const other = downstream();
    const intruder = new PhoneViewer(service, 'w1', 'p0', other.stream, 'device:other');
    intruder.fromClient(JSON.stringify({ t: 'key', key: 'home' }));
    expect(other.closes).toEqual([{ code: 1008, reason: PHONE_REFUSALS.heldByOther.sentence }]);
    const holder = new PhoneViewer(service, 'w1', 'p0', downstream().stream, 'device:holder');
    holder.fromClient(JSON.stringify({ t: 'key', key: 'home' }));
    expect(w.heard.map(m => m.t)).toEqual(['key']);
    expect(closes).toEqual([]);
  });

  test('a worker that is behind drops that one input and the stream carries on', async () => {
    const down = downstream();
    const viewer = new PhoneViewer(
      brokenService(
        () => {
          throw new PhoneRefused(PHONE_REFUSALS.busy);
        },
        () => {
          throw new PhoneRefused(PHONE_REFUSALS.busy);
        },
      ),
      'w1',
      'p0',
      down.stream,
    );
    viewer.fromClient(JSON.stringify({ t: 'key', key: 'home' }));
    expect(down.closes).toEqual([]);
  });

  test('an input refused for any other reason ends the stream: the service’s sentence, or a fixed one for a failure that is not a refusal', async () => {
    const refusing = downstream();
    new PhoneViewer(
      brokenService(() => {
        throw new PhoneRefused(PHONE_REFUSALS.gone);
      }),
      'w1',
      'p0',
      refusing.stream,
    ).fromClient(JSON.stringify({ t: 'key', key: 'home' }));
    expect(refusing.closes).toEqual([{ code: 1008, reason: PHONE_REFUSALS.gone.sentence }]);

    const failing = downstream();
    new PhoneViewer(
      brokenService(() => {
        throw new Error('boom');
      }),
      'w1',
      'p0',
      failing.stream,
    ).fromClient(JSON.stringify({ t: 'key', key: 'home' }));
    expect(failing.closes).toEqual([{ code: 1008, reason: 'The phone cannot take input right now.' }]);
  });

  test('closing detaches the screen and ignores anything after; the sentence a close carries is cut to 120 characters', async () => {
    const { w, viewer, service, clock, closes } = await watching();
    viewer.close();
    viewer.fromClient(JSON.stringify({ t: 'key', key: 'home' }));
    expect(w.heard).toEqual([]);
    expect(closes).toEqual([]);
    // Its place is given back: four more screens fit again.
    const ends: ViewerEnds = { sink: { send: () => 1, buffered: () => 0 }, ended: () => undefined };
    for (let i = 0; i < 4; i += 1) service.attach('w1', 'p0', ends);
    await clock.advance(0);

    const long = downstream();
    const wide = new PhoneViewer(
      brokenService(() => {
        throw new PhoneRefused(PHONE_REFUSALS.gone, 'y'.repeat(300));
      }),
      'w1',
      'p0',
      long.stream,
    );
    await wide.open();
    expect(long.closes[0]?.reason).toHaveLength(120);
  });
});
