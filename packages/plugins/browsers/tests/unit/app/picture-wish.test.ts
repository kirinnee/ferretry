/** What a device asks of its picture: the message for a choice on a way, the way from the carrier, and when the message is said again. */
import { describe, expect, it } from 'bun:test';
import {
  BrowserStreamPictureWishKnownSchema,
  PICTURE_WISH_KNOWN_FRAME,
  pictureWayOf,
  picturesAtSecond,
  pictureWishMessage,
} from '../../../contract/wire/picture-wish.ts';
import { pictureWishOfMessage } from '../../../daemon/stream/picture-pace.ts';
import { PICTURE_CHOICES } from '../../../app/lib/picture-choice.ts';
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
  it('Automatic goes to 30 on a fast way and stays at 15 on a slow one; Sharp is 15; Save data is 5; Smooth follows Automatic', () => {
    expect([picturesAtSecond('automatic', 'fast'), picturesAtSecond('automatic', 'slow')]).toEqual([30, 15]);
    expect([picturesAtSecond('smooth', 'fast'), picturesAtSecond('smooth', 'slow')]).toEqual([30, 15]);
    expect([picturesAtSecond('sharp', 'fast'), picturesAtSecond('sharp', 'slow')]).toEqual([15, 15]);
    expect([picturesAtSecond('save', 'fast'), picturesAtSecond('save', 'slow')]).toEqual([5, 5]);
  });
  it('is the message the daemon reads, for every choice a person is offered', () => {
    for (const choice of PICTURE_CHOICES)
      for (const way of ['fast', 'slow'] as const) {
        const wish = pictureWishOfMessage(new TextEncoder().encode(pictureWishMessage(choice, way)));
        expect(wish).toEqual({ mode: choice, fps: picturesAtSecond(choice, way) });
      }
  });
  it('offers three choices, and not Smooth yet', () => {
    expect([...PICTURE_CHOICES]).toEqual(['automatic', 'sharp', 'save']);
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
  const setup = (start: 'automatic' | 'sharp' | 'save', carrier: Carrier | undefined) => {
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
  });
  it('says it again when the choice changes, and when the way changes at a look, and only then', () => {
    const rig = setup('automatic', 'direct');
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
    rig.state.choice = 'automatic';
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
