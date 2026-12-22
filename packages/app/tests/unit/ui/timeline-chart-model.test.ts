import { describe, expect, it } from 'bun:test';
import {
  barText,
  droppedTicks,
  clampWindow,
  crowding,
  dragOverview,
  grabOffset,
  laneSummary,
  orderedBars,
  overviewBlocks,
  packRows,
  pinchWindow,
  revealBar,
  stepIndex,
  type TimelineBar,
  windowOnBar,
  zoomWindow,
} from '../../../src/ui/timeline-chart-model.ts';

const bar = (key: string, from: number, to: number, extra: Partial<TimelineBar> = {}): TimelineBar => ({
  key,
  from,
  to,
  label: key,
  tone: 'var(--viz-1)',
  readout: key,
  ...extra,
});

describe('timeline chart maths', () => {
  it('keeps a window on the axis and no narrower than the least span', () => {
    expect(clampWindow({ from: -50, to: 40 }, 1000, 10)).toEqual({ from: 0, to: 90 });
    expect(clampWindow({ from: 990, to: 1100 }, 1000, 10)).toEqual({ from: 890, to: 1000 });
    expect(clampWindow({ from: 5, to: 6 }, 1000, 10)).toEqual({ from: 5, to: 15 });
    expect(clampWindow({ from: 0, to: 1 }, 0, 10)).toEqual({ from: 0, to: 0 });
  });

  it('zooms about the point under the pointer, which stays where it is', () => {
    const next = zoomWindow({ from: 200, to: 400 }, 1000, 0.5, 1, 0.25);
    expect(next).toEqual({ from: 225, to: 325 });
    expect(next.from + (next.to - next.from) * 0.25).toBeCloseTo(250);
  });

  it('pinches by the ratio of the finger gap, from the window the gesture began with', () => {
    const start = { from: 0, to: 400 };
    expect(pinchWindow(start, 1000, 100, 200, 0.5, 1)).toEqual({ from: 100, to: 300 });
    expect(pinchWindow(start, 1000, 200, 100, 0, 1)).toEqual({ from: 0, to: 800 });
    expect(pinchWindow(start, 1000, 0, 100, 0.5, 1)).toBe(start);
  });

  it('zooms to a bar with room round it, never narrower than the least span', () => {
    expect(windowOnBar({ from: 400, to: 500 }, 1000, 1)).toEqual({ from: 370, to: 530 });
    expect(windowOnBar({ from: 500, to: 501 }, 1000, 1)).toEqual({ from: 490.5, to: 510.5 });
  });

  it('drags the strip by the grabbed point when pressed inside the window, else centres on the press', () => {
    const window = { from: 200, to: 400 };
    const grab = grabOffset(window, 1000, 0.35);
    expect(grab).toBe(50);
    expect(dragOverview(window, 1000, 0.45, grab)).toEqual({ from: 300, to: 500 });
    expect(grabOffset(window, 1000, 0.8)).toBeUndefined();
    expect(dragOverview(window, 1000, 0.8, undefined)).toEqual({ from: 700, to: 900 });
  });

  it('moves the window the least that shows a bar', () => {
    const window = { from: 100, to: 200 };
    expect(revealBar(window, 1000, bar('in', 120, 150))).toBe(window);
    expect(revealBar(window, 1000, bar('later', 300, 330))).toEqual({ from: 230, to: 330 });
    expect(revealBar(window, 1000, bar('earlier', 20, 40))).toEqual({ from: 20, to: 120 });
  });

  it('stacks overlapping bars into rows and leaves the rest in one', () => {
    const bars = orderedBars([bar('c', 5, 20), bar('a', 0, 10), bar('b', 10, 30)]);
    expect(bars.map(b => b.key)).toEqual(['a', 'c', 'b']);
    expect(packRows(bars)).toEqual([0, 1, 0]);
  });

  it('merges 1,500 neighbours into a bounded strip and keeps a look change', () => {
    const many = Array.from({ length: 1500 }, (_, i) =>
      bar(`b${String(i)}`, i, i + 1, i < 750 ? {} : { striped: true }),
    );
    const blocks = overviewBlocks(many, 1500);
    expect(blocks).toHaveLength(2);
    expect(blocks[1]?.striped).toBe(true);
    // Bars with width of their own stay blocks, and one that touches a block of its look is a shade apart from it.
    const turns = overviewBlocks([bar('a', 0, 250), bar('b', 250, 500), bar('c', 500, 750)], 1000);
    expect(turns.map(block => block.alt)).toEqual([false, true, false]);
    expect(overviewBlocks([bar('tiny', 0, 0.0001)], 1_000_000)[0]?.width).toBe(1);
  });

  it('cuts a label to its short form, to a ✕ alone, or leaves it out, by the pixels it has', () => {
    const wide = { label: 'Tests (bun)', short: 'Tests' };
    expect(barText(wide, 0)).toBe('Tests (bun)');
    expect(barText(wide, 60)).toBe('Tests');
    // No label is cut to two letters and an ellipsis: under the floor the bar is left empty.
    expect(barText(wide, 40)).toBe('');
    expect(barText(wide, 20)).toBe('');
    expect(barText({ ...wide, failed: true }, 60)).toBe('✕ Tests');
    expect(barText({ ...wide, failed: true }, 14)).toBe('✕');
  });

  it('a whole-name bar says its name whole or leaves it out, and the Time page bars are cut as before', () => {
    const cost = { label: 'milo and helpers $17.56', short: 'milo', whole: true };
    expect([barText(cost, 300), barText(cost, 80), barText(cost, 38), barText(cost, 20)]).toEqual([
      'milo and helpers $17.56',
      'milo',
      '',
      '',
    ]);
    expect(barText({ label: 'milo and helpers $17.56', short: 'milo' }, 50)).toBe('milo');
  });

  it('drops the axis labels that would touch, by their measured widths, keeping the first and the last', () => {
    const box = (left: number, width: number) => ({ left, right: left + width });
    expect(droppedTicks([box(0, 60), box(100, 60), box(200, 60), box(300, 70)], 10)).toEqual([]);
    expect(droppedTicks([box(0, 60), box(70, 60), box(150, 60), box(200, 70)], 10)).toEqual([2]);
    expect(droppedTicks([box(0, 60), box(65, 60), box(215, 60)], 10)).toEqual([1]);
  });

  it('says when most bars on screen are too thin to read', () => {
    const many = Array.from({ length: 100 }, (_, i) => bar(`b${String(i)}`, i * 10, i * 10 + 5));
    expect(crowding(many, { from: 0, to: 1000 }, 300)).toEqual({ thin: 100, all: 100 });
    expect(crowding(many, { from: 0, to: 100 }, 300)).toEqual({ thin: 0, all: 10 });
    expect(crowding(many, { from: 0, to: 100 }, 0)).toEqual({ thin: 0, all: 0 });
  });

  it('walks bars with the arrows from the first on screen, and to the ends with Home and End', () => {
    expect(stepIndex(5, -1, 'ArrowRight', 2)).toBe(2);
    expect(stepIndex(5, 2, 'ArrowLeft', 0)).toBe(1);
    expect(stepIndex(5, 4, 'ArrowRight', 0)).toBe(4);
    expect(stepIndex(5, 2, 'End', 0)).toBe(4);
  });

  it('tells a screen reader how many bars a lane has and its longest', () => {
    const lane = { label: 'Main', bars: [bar('a', 0, 5), bar('b', 5, 100), bar('c', 100, 130), bar('d', 130, 131)] };
    expect(laneSummary(lane, ms => `${String(ms)} ms`)).toContain(
      'Main: 4 bars. Longest: b, 95 ms; c, 30 ms; a, 5 ms.',
    );
    expect(laneSummary({ label: 'Main', bars: [] }, String)).toBe('Main: no bars.');
  });
});
