import { describe, expect, it } from 'bun:test';
import {
  ASK_SETTLE_MS,
  CLAIM_WINDOW_MS,
  decideSize,
  observeFit,
  MAX_ATTEMPTS,
  MAX_TAKE_BACKS,
  observeReport,
  type PageSizing,
  recordAsk,
  viewportKey,
  wantedViewport,
  withTakeBack,
} from '../../../app/lib/remote-viewport-sync.ts';

const wanted = wantedViewport(628, 826, 2);
const facts = (over: Partial<Parameters<typeof decideSize>[0]> = {}): Parameters<typeof decideSize>[0] => ({
  wanted,
  reported: { width: 1280, height: 800 },
  sizing: undefined,
  now: 100_000,
  claimedAt: null,
  changedAt: 0,
  takeBacks: [],
  ...over,
});
const asked = (over: Partial<PageSizing> = {}): PageSizing => ({
  asked: viewportKey(wanted),
  askedAt: 100_000 - ASK_SETTLE_MS - 1,
  attempts: 1,
  held: false,
  ...over,
});

describe('which size this screen asks for', () => {
  it('is content when the daemon reports what this screen wants, sharpness included', () => {
    expect(decideSize(facts({ reported: { width: 628, height: 826, scale: 2 } }))).toBe('none');
    // Same box, a blurrier picture than this screen's ratio asks for: it is not the size it wants.
    expect(decideSize(facts({ reported: { width: 628, height: 826 } }))).toBe('ask');
  });

  it('compares with the scale the daemon will really draw, which it lowers to its pixel cap', () => {
    const big = wantedViewport(1920, 1200, 2);
    expect(big.scale).toBeLessThan(2);
    expect(decideSize(facts({ wanted: big, reported: { width: 1920, height: 1200, scale: big.scale } }))).toBe('none');
  });

  it('asks for a page it never sized, and for a size other than the one it asked for', () => {
    expect(decideSize(facts())).toBe('ask');
    expect(decideSize(facts({ sizing: asked({ asked: '1x1@1', askedAt: 99_999 }) }))).toBe('ask');
  });

  it('waits for an ask on its way, then repeats one that never took hold, three times at most', () => {
    expect(decideSize(facts({ sizing: asked({ askedAt: 99_000 }) }))).toBe('none');
    expect(decideSize(facts({ sizing: asked() }))).toBe('ask');
    expect(decideSize(facts({ sizing: asked({ attempts: MAX_ATTEMPTS }) }))).toBe('none');
  });

  it('takes a page back from another size only while the person is using this screen, and never in a loop', () => {
    const held = asked({ held: true });
    expect(decideSize(facts({ sizing: held, claimedAt: null }))).toBe('none');
    expect(decideSize(facts({ sizing: held, claimedAt: 100_000 - CLAIM_WINDOW_MS - 1 }))).toBe('none');
    expect(decideSize(facts({ sizing: held, claimedAt: 99_000 }))).toBe('ask');
    const recent = Array.from({ length: MAX_TAKE_BACKS }, (_, i) => 99_000 - i * 1_000);
    expect(decideSize(facts({ sizing: held, claimedAt: 99_000, takeBacks: recent }))).toBe('none');
    // Older ones no longer count.
    expect(decideSize(facts({ sizing: held, claimedAt: 99_000, takeBacks: recent.map(at => at - 60_000) }))).toBe(
      'ask',
    );
  });

  it('takes a page back only for an act that comes after the size changed', () => {
    const held = asked({ held: true });
    expect(decideSize(facts({ sizing: held, claimedAt: 99_000, changedAt: 99_500 }))).toBe('none');
    expect(decideSize(facts({ sizing: held, claimedAt: 99_500, changedAt: 99_500 }))).toBe('ask');
    expect(decideSize(facts({ sizing: held, claimedAt: 99_800, changedAt: 99_500 }))).toBe('ask');
  });

  it('counts a page found at the wanted size as held, whatever it remembered', () => {
    const found = { width: 628, height: 826, scale: 2 };
    expect(observeFit(undefined, found, wanted)).toEqual({
      asked: viewportKey(wanted),
      askedAt: 0,
      attempts: 0,
      held: true,
    });
    expect(observeFit(asked(), found, wanted)?.held).toBe(true);
    const kept = asked({ held: true });
    expect(observeFit(kept, found, wanted)).toBe(kept);
    // Another size is not a fit: what was remembered stays.
    expect(observeFit(undefined, { width: 1280, height: 800 }, wanted)).toBeUndefined();
  });

  it('counts only the take-backs of the last minute', () => {
    expect(withTakeBack([1_000, 50_000, 119_000], 120_000)).toEqual([119_000, 120_000]);
  });

  it('remembers an ask took hold only when the report shows it, and counts a repeat', () => {
    const first = recordAsk(undefined, wanted, 5);
    expect(first).toEqual({ asked: viewportKey(wanted), askedAt: 5, attempts: 1, held: false });
    expect(observeReport(first, { width: 1280, height: 800 })).toBe(first);
    expect(observeReport(first, { width: 628, height: 826, scale: 2 })?.held).toBe(true);
    expect(recordAsk(first, wanted, 9).attempts).toBe(2);
    expect(recordAsk(first, wantedViewport(390, 700, 1), 9).attempts).toBe(1);
  });
});
