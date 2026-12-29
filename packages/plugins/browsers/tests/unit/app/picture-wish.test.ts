/** What a device asks of its picture: the message for a choice on a way, the way from the carrier, and when the message is said again. */
import { describe, expect, it } from 'bun:test';
import { publishLinkMode } from '@ferretry/plugin-connections/contract';
import { pictureWishSourceFor } from '../../../app/lib/picture-wish-live.ts';
import {
  BrowserStreamPictureWishKnownSchema,
  PICTURE_WISH_KNOWN_FRAME,
  pictureWayOf,
  picturesAtSecond,
  pictureWishMessage,
} from '../../../contract/wire/picture-wish.ts';
import { pictureWishOfMessage } from '../../../daemon/stream/picture-pace.ts';
import { PICTURE_CHOICES, pictureChoice } from '../../../app/lib/picture-choice.ts';
import { type Carrier, WAY_LOOK_MS, pictureWishSource } from '../../../app/lib/picture-wish-source.ts';

describe('the way', () => {
  it('is fast on a direct or WebRTC way, and slow on a tunnel, a relay or a way not known yet', () => {
    expect(pictureWayOf('direct')).toBe('fast');
    expect(pictureWayOf('webrtc')).toBe('fast');
    expect(pictureWayOf('tunnel')).toBe('slow');
    expect(pictureWayOf('relay')).toBe('slow');
    expect(pictureWayOf(undefined)).toBe('slow');
  });
});

describe('the pictures a second of a choice', () => {
  it('Smooth alone goes to 30, and only on a fast way; Automatic and Sharp are 15; Save data is 5', () => {
    expect([picturesAtSecond('automatic', 'fast'), picturesAtSecond('automatic', 'slow')]).toEqual([15, 15]);
    expect([picturesAtSecond('smooth', 'fast'), picturesAtSecond('smooth', 'slow')]).toEqual([30, 15]);
    expect([picturesAtSecond('sharp', 'fast'), picturesAtSecond('sharp', 'slow')]).toEqual([15, 15]);
    expect([picturesAtSecond('save', 'fast'), picturesAtSecond('save', 'slow')]).toEqual([5, 5]);
  });
  it('is the message the daemon reads, for every choice a person is offered', () => {
    for (const choice of PICTURE_CHOICES)
      for (const way of ['fast', 'slow'] as const) {
        const wish = pictureWishOfMessage(new TextEncoder().encode(pictureWishMessage(choice, way)));
        expect(wish).toEqual({
          mode: choice,
          fps: picturesAtSecond(choice, way),
          ...(choice === 'sharp' && way === 'fast' ? { crisp: true } : {}),
        });
      }
  });
  it('asks for crisp pictures in motion with Sharp alone, and only on a fast way', () => {
    expect(pictureWishMessage('sharp', 'fast')).toBe('{"picture":"sharp","fps":15,"crisp":true}');
    expect(pictureWishMessage('sharp', 'slow')).toBe('{"picture":"sharp","fps":15}');
    expect(pictureWishMessage('automatic', 'fast')).toBe('{"picture":"automatic","fps":15}');
  });
  it('offers four choices, each of them a mode the daemon reads', () => {
    expect([...PICTURE_CHOICES]).toEqual(['automatic', 'sharp', 'smooth', 'save']);
  });
});

describe('the frame that says the daemon understands it', () => {
  it('reads as the one frame, and nothing else does', () => {
    expect(BrowserStreamPictureWishKnownSchema.safeParse(JSON.parse(PICTURE_WISH_KNOWN_FRAME)).success).toBe(true);
    expect(BrowserStreamPictureWishKnownSchema.safeParse({ pictureWish: 2 }).success).toBe(false);
    expect(BrowserStreamPictureWishKnownSchema.safeParse({ pictureWish: 1, extra: true }).success).toBe(false);
  });
});

describe('the source', () => {
  const setup = (start: 'automatic' | 'sharp' | 'smooth' | 'save', carrier: Carrier | undefined) => {
    const state = { choice: start, carrier };
    const choiceListeners = new Set<() => void>();
    let tick: (() => void) | undefined;
    let looked = 0;
    const source = pictureWishSource({
      choice: () => state.choice,
      onChoice: listener => {
        choiceListeners.add(listener);
        return () => choiceListeners.delete(listener);
      },
      carrier: () => state.carrier,
      every: (work, milliseconds) => {
        looked = milliseconds;
        tick = work;
        return () => {
          tick = undefined;
        };
      },
    });
    return {
      source,
      state,
      change: () => {
        for (const listener of [...choiceListeners]) listener();
      },
      look: () => tick?.(),
      get looked() {
        return looked;
      },
      get listening() {
        return choiceListeners.size;
      },
      get ticking() {
        return tick !== undefined;
      },
    };
  };

  it('says the message of the choice on the way now', () => {
    expect(setup('automatic', 'direct').source.message()).toBe(pictureWishMessage('automatic', 'fast'));
    expect(setup('automatic', 'relay').source.message()).toBe(pictureWishMessage('automatic', 'slow'));
    expect(pictureWishMessage('smooth', 'fast')).not.toBe(pictureWishMessage('smooth', 'slow'));
  });
  it('says it again when the choice changes, and when the way changes at a look, and only then', () => {
    const rig = setup('smooth', 'direct');
    let said = 0;
    const stop = rig.source.subscribe(() => {
      said += 1;
    });
    expect(rig.looked).toBe(WAY_LOOK_MS);
    rig.look();
    rig.change();
    expect(said).toBe(0);
    rig.state.choice = 'save';
    rig.change();
    expect(said).toBe(1);
    rig.state.carrier = 'relay';
    rig.state.choice = 'smooth';
    rig.look();
    expect(said).toBe(2);
    rig.look();
    expect(said).toBe(2);
    stop();
    expect(rig.listening).toBe(0);
    expect(rig.ticking).toBe(false);
  });
  it('does not say it again when the way changes but the message does not (Save data is 5 on every way)', () => {
    const rig = setup('save', 'direct');
    let said = 0;
    rig.source.subscribe(() => {
      said += 1;
    });
    rig.state.carrier = 'relay';
    rig.look();
    expect(said).toBe(0);
  });
});

describe('the default source (the real stored choice, the live way and a real timer)', () => {
  it('looks at the way on a timer, tells a listener when the carrier changed, and leaves no timer when the listener goes', () => {
    // Arrange — a way that can change, and a timer the test drives
    pictureChoice.write('smooth');
    let carrier: 'direct' | 'relay' | undefined = 'direct';
    const withdraw = publishLinkMode({
      linkMode: () => 'normal',
      subscribe: () => () => undefined,
      carrierKind: daemonId => (daemonId === 'machine-a' ? carrier : 'relay'),
    });
    const timers = new Map<number, { work: () => void; milliseconds: number }>();
    let next = 1;
    const realSet = globalThis.setInterval;
    const realClear = globalThis.clearInterval;
    globalThis.setInterval = ((work: () => void, milliseconds: number) => {
      const id = next++;
      timers.set(id, { work, milliseconds });
      return id;
    }) as unknown as typeof setInterval;
    globalThis.clearInterval = ((id: number) => {
      timers.delete(id);
    }) as unknown as typeof clearInterval;
    try {
      const source = pictureWishSourceFor('machine-a');
      let told = 0;

      // Act / Assert — on: one timer at the look interval; a changed carrier is told once
      const off = source.subscribe(() => {
        told += 1;
      });
      expect([...timers.values()].map(timer => timer.milliseconds)).toEqual([WAY_LOOK_MS]);
      expect(source.message()).toBe(pictureWishMessage('smooth', 'fast'));
      carrier = 'relay';
      for (const timer of timers.values()) timer.work();
      expect(told).toBe(1);
      expect(source.message()).toBe(pictureWishMessage('smooth', 'slow'));

      // off: nothing more is told and no timer stays
      off();
      expect(timers.size).toBe(0);
      carrier = 'direct';
      expect(told).toBe(1);
      expect(pictureWishSourceFor('machine-a')).toBe(source);
      // another machine has its own source, and its own way: here a relay, whatever the first one's way is
      expect(pictureWishSourceFor('machine-b')).not.toBe(source);
      expect(pictureWishSourceFor('machine-b').message()).toBe(pictureWishMessage('smooth', 'slow'));
    } finally {
      globalThis.setInterval = realSet;
      globalThis.clearInterval = realClear;
      pictureChoice.write('automatic');
      withdraw();
    }
  });
});
