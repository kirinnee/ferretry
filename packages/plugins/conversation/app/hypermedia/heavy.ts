import type { AnimationBlock, Block, ChartBlock } from 'durian-markdown';

/**
 * WHAT A TEXT DRAWS BY ITSELF. Durian lays a chart and an animation out on the page's own thread, every step of them at once, and its own caps let
 * through what holds a page for minutes (measured in Chrome: four round charts of 1,000 values with 20 steps, 64 seconds; one of 1,000 values alone,
 * 1.8 seconds, and 8.7 on a page four times slower). So one past these bounds is not drawn by itself: a line in its place says how big it is, and a
 * press draws it (`heavy-part.tsx`). TAKE THIS OUT when Durian draws such a one in pieces.
 */
const CHART_VALUES = 1_000;
/** The values all the charts of one text draw by themselves, each step of a chart counted: it is laid out to find the room they all need. */
const TEXT_CHART_VALUES = 3_000;
/** The same for its animations: their things, times their steps. */
const TEXT_ANIMATION_THINGS = 7_200;

/** How big a drawing is that waits for a press. */
export interface Heavy {
  /** The values of a chart, the things of an animation. */
  readonly holds: number;
  readonly steps: number;
}
type Marked = { readonly fyHeavy?: Heavy };

/** How big the drawing is, when it waits for a press; nothing when it is drawn by itself. */
export const heavyOf = (block: Block): Heavy | undefined => (block as Marked).fyHeavy;

function sizeOfChart({ chart, initial }: ChartBlock): Heavy {
  const steps: unknown = (chart as { readonly steps?: unknown } | null)?.steps;
  return {
    holds: initial.series.reduce((sum, each) => sum + each.data.length, 0),
    steps: Array.isArray(steps) ? steps.length : 0,
  };
}

/** Its things are the lines before its first step and the values of its lists: the count Durian itself makes before it lays one out. */
function sizeOfAnimation({ anim }: AnimationBlock): Heavy {
  const lines = anim.head.split('\n').filter(line => line.trim() !== '' && !/^\s*(?:#|\/\/)/u.test(line));
  const values = lines.reduce((sum, line) => sum + line.split(',').length - 1, 0);
  return { holds: lines.length + values, steps: anim.steps.length };
}

/** `blocks` with every chart and animation marked that is past what its text draws by itself: the same ones when there is none. */
export function withHeavyMarked(blocks: readonly Block[]): readonly Block[] {
  let charts = TEXT_CHART_VALUES;
  let animations = TEXT_ANIMATION_THINGS;
  const heavy = (block: Block): Heavy | undefined => {
    if (block.type === 'chart') {
      const size = sizeOfChart(block);
      const cost = size.holds * Math.max(1, size.steps);
      if (size.holds > CHART_VALUES || cost > charts) return size;
      charts -= cost;
    }
    if (block.type === 'animation') {
      const size = sizeOfAnimation(block);
      const cost = size.holds * Math.max(1, size.steps);
      if (cost > animations) return size;
      animations -= cost;
    }
    return undefined;
  };
  const each = (block: Block): Block => {
    const size = heavy(block);
    if (size !== undefined) return { ...block, fyHeavy: size } as Block;
    const { body, items } = block as { readonly body?: unknown; readonly items?: readonly { readonly body?: unknown }[] };
    if (Array.isArray(body)) {
      const marked = all(body as Block[]);
      return marked === body ? block : ({ ...block, body: marked } as unknown as Block);
    }
    if (!Array.isArray(items)) return block;
    const marked = items.map(item => {
      const inside = Array.isArray(item.body) ? all(item.body as Block[]) : item.body;
      return inside === item.body ? item : { ...item, body: inside };
    });
    return marked.every((item, at) => item === items[at]) ? block : ({ ...block, items: marked } as unknown as Block);
  };
  const all = (inside: readonly Block[]): readonly Block[] => {
    const marked = inside.map(each);
    return marked.every((block, at) => block === inside[at]) ? inside : marked;
  };
  return all(blocks);
}
