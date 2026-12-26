import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { rememberOwn } from '@ferretry/std/testing/own-property';
import { TalkWaveform } from '../../../app/components/talk-waveform.tsx';
import { displayLevel, unitRms } from '../../../app/lib/voice-mode/mic-level.ts';
import { createVoiceModeStore } from '../../../app/lib/voice-mode/voice-mode-store.ts';
import { interact, type Mounted, mount } from '../../support/app/dom.ts';
import { pageClock } from '../../support/app/page-clock.ts';

/**
 * The waveform in the composer: it moves with the level of the sound this device picks up (so the person SEES they are being
 * recorded), goes flat when the microphone is muted, and under reduced motion is one level bar instead of moving bars.
 */

let mounted: Mounted | null = null;
let putContextBack: () => void = () => {};
beforeEach(() => {
  putContextBack = rememberOwn(HTMLCanvasElement.prototype, 'getContext');
});
const realMatchMedia = globalThis.matchMedia;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
  putContextBack();
  globalThis.matchMedia = realMatchMedia;
});

/** A canvas whose every paint is remembered: the fills it was told to draw. */
const recordFills = () => {
  const fills: { readonly width: number; readonly height: number }[] = [];
  HTMLCanvasElement.prototype.getContext = (() => ({
    setTransform: () => undefined,
    clearRect: () => undefined,
    save: () => undefined,
    restore: () => undefined,
    fillRect: (_x: number, _y: number, width: number, height: number) => void fills.push({ width, height }),
    fillStyle: '',
    strokeStyle: '',
    globalAlpha: 1,
  })) as never;
  return fills;
};
const clockOf = pageClock();
const sleep = (ms: number): Promise<void> => clockOf.wait(ms);

describe('the level the waveform draws', () => {
  test('is measured from the samples that leave: silence is 0, speech is clearly above it, and a muted unit (zeros) is 0', () => {
    const quiet = new Int16Array(640);
    const speech = new Int16Array(640).fill(1_500);
    expect(displayLevel(unitRms(quiet))).toBe(0);
    expect(displayLevel(unitRms(speech))).toBeGreaterThan(0.3);
    expect(displayLevel(unitRms(new Int16Array(640).fill(4_000)))).toBeGreaterThan(displayLevel(unitRms(speech)));
    expect(unitRms(new Int16Array(0))).toBe(0);
  });
});

describe('TalkWaveform', () => {
  test('paints taller bars while the microphone hears speech than while it hears nothing', async () => {
    const fills = recordFills();
    globalThis.matchMedia = (() => ({ matches: false })) as never;
    const store = createVoiceModeStore();
    store.start('f1', 'desk');
    mounted = await mount(<TalkWaveform ferretId="f1" store={store} />);
    await interact(() => sleep(120));
    const quietest = Math.max(...fills.map(fill => fill.height));
    fills.length = 0;
    store.setLevel('f1', 0.9);
    await interact(() => sleep(120));
    const loudest = Math.max(...fills.map(fill => fill.height));
    expect(loudest).toBeGreaterThan(quietest);
  });

  test('a muted microphone draws flat whatever the last level was', async () => {
    const fills = recordFills();
    globalThis.matchMedia = (() => ({ matches: false })) as never;
    const store = createVoiceModeStore();
    store.start('f1', 'desk');
    store.setLevel('f1', 0.9);
    store.setMuted('f1', true);
    mounted = await mount(<TalkWaveform ferretId="f1" store={store} />);
    await interact(() => sleep(120));
    // Every bar is the shortest bar a silent frame draws (2 px).
    expect(Math.max(...fills.map(fill => fill.height))).toBe(2);
  });

  test('reduced motion: one level bar (its fill follows the level), not moving bars', async () => {
    const fills = recordFills();
    globalThis.matchMedia = (() => ({ matches: true })) as never;
    const store = createVoiceModeStore();
    store.start('f1', 'desk');
    store.setLevel('f1', 0.5);
    mounted = await mount(<TalkWaveform ferretId="f1" store={store} />);
    await interact(() => sleep(60));
    // The track and the level: two fills per frame, and the level one is half the track.
    const frame = fills.slice(-2);
    expect(frame).toHaveLength(2);
    expect((frame[1]?.width ?? 0) / (frame[0]?.width ?? 1)).toBeCloseTo(0.5, 1);
    store.setLevel('f1', 0);
    fills.length = 0;
    await interact(() => sleep(120));
    expect(fills.at(-1)?.width).toBe(0);
  });

  test('stops painting when voice mode goes away', async () => {
    const fills = recordFills();
    globalThis.matchMedia = (() => ({ matches: false })) as never;
    const store = createVoiceModeStore();
    store.start('f1', 'desk');
    mounted = await mount(<TalkWaveform ferretId="f1" store={store} />);
    await mounted.unmount();
    mounted = null;
    fills.length = 0;
    await sleep(150);
    expect(fills).toEqual([]);
  });
});
