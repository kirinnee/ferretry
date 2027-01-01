/**
 * WHAT WOULD HOLD THE PAGE WAITS FOR A PRESS (`app/hypermedia/heavy.ts`): a chart or an animation past what its text draws by itself is a line that
 * says how big it is, and a press draws it. It is never code, and nothing else of the text waits for it.
 */
import { describe, expect, it } from 'bun:test';
import { ReferenceSurfaceProvider } from '@ferretry/app';
import { interact, mount, settleUntil } from '@ferretry/app/testing';
import type { Block } from 'durian-markdown';
import type { ReactNode } from 'react';
import { heavyOf, withHeavyMarked } from '../../../../app/hypermedia/heavy.ts';
import { HypermediaProse } from '../../../../app/hypermedia/hypermedia-prose.tsx';
import { mustRead } from './must-read.ts';
import { fixture, inShell } from './surface-fixture.tsx';

const FENCE = '`'.repeat(3);
const fence = (info: string, ...body: readonly string[]): string => [`${FENCE}${info}`, ...body, FENCE].join('\n');
/** A chart of `values` values in lines of `per` each, with `steps` steps. */
const chart = (values: number, steps = 0, per = values): string =>
  fence(
    'chart',
    'kind: line',
    'let:',
    `  a: range(1,${String(per)})`,
    'x: a',
    'series:',
    ...Array.from({ length: values / per }, (_, at) => `  - { name: s${String(at)}, data: a }`),
    ...(steps === 0 ? [] : ['steps:', ...Array.from({ length: steps }, (_, at) => `  - title: Step ${String(at)}.`)]),
  );
/** An animation of `things` boxes and `steps` steps. */
const animation = (things: number, steps: number): string =>
  fence(
    'animation',
    ...Array.from({ length: things }, (_, at) => `box b${String(at)} "b"`),
    '@start Still.',
    ...Array.from({ length: steps }, () => '@step On.\nhighlight b0'),
  );

const inside = (blocks: readonly Block[]): readonly Block[] =>
  blocks.flatMap(block => {
    const { body, items = [] } = block as { body?: unknown; items?: readonly { body: readonly Block[] }[] };
    return [block, ...(Array.isArray(body) ? inside(body as Block[]) : []), ...items.flatMap(item => inside(item.body))];
  });
/** For each chart and animation of the text, in its order: how big it is when it waits, or `drawn`. */
const read = (...parts: readonly string[]): readonly unknown[] =>
  inside(mustRead(parts.join('\n\n'), 'p-').doc.blocks)
    .filter(block => block.type === 'chart' || block.type === 'animation')
    .map(block => heavyOf(block) ?? 'drawn');

describe('what a text draws by itself', () => {
  it('a chart of 1,000 values, and not one of more', () => {
    expect(read(chart(1_000))).toEqual(['drawn']);
    expect(read(chart(1_002, 0, 501))).toEqual([{ holds: 1_002, steps: 0 }]);
  });

  it('charts of 3,000 values together, each step counted; a smaller one after a big one is still drawn', () => {
    expect(read(chart(1_000), chart(1_000), chart(1_000), chart(1))).toEqual([
      'drawn',
      'drawn',
      'drawn',
      { holds: 1, steps: 0 },
    ]);
    expect(read(chart(150, 20))).toEqual(['drawn']);
    expect(read(chart(151, 20), chart(1_000))).toEqual([{ holds: 151, steps: 20 }, 'drawn']);
  });

  it('animations of 7,200 things together, each step counted: a big short one and a small long one alike', () => {
    expect(read(animation(36, 200))).toEqual(['drawn']);
    expect(read(animation(37, 200))).toEqual([{ holds: 37, steps: 200 }]);
    expect(read(animation(40, 90), animation(40, 90), animation(1, 1))).toEqual([
      'drawn',
      'drawn',
      { holds: 1, steps: 1 },
    ]);
  });

  it('counts a chart in a tab, a fold and a part for people with the others, and leaves every other block the one it was', () => {
    const tabs = `:::tabs\n#### One\n${chart(1_000)}\n#### Two\n${chart(1_000)}\n:::`;
    const human = `:::human\n${chart(1_000)}\n\n${chart(2)}\n:::`;
    expect(read(tabs, human)).toEqual(['drawn', 'drawn', 'drawn', { holds: 2, steps: 0 }]);
    const { blocks } = mustRead(`Words.\n\n${tabs}`, 'p-').doc;
    expect(withHeavyMarked(blocks)).toBe(blocks);
  });
});

describe('a drawing that waits for a press', () => {
  const show = async (text: string) => {
    const mounted = await mount(
      inShell(
        <ReferenceSurfaceProvider surface={fixture().surface}>
          <HypermediaProse text={text} />
        </ReferenceSurfaceProvider>,
      ) as ReactNode as never,
    );
    await interact(() => Promise.resolve());
    const line = () => mounted.container.querySelector('[data-fy-heavy]');
    await settleUntil(() => line() !== null, 'the line', interact);
    return { ...mounted, line };
  };

  it('a chart says how many points it has, is no code, and a press draws it; the chart beside it did not wait', async () => {
    const { container, line, unmount } = await show(`${chart(1_002, 0, 501)}\n\n${chart(3)}`);
    await settleUntil(() => container.querySelectorAll('.chart[data-dh-part="chart"]').length === 1, 'the other', interact);
    expect(line()?.textContent).toBe('This chart has 1,002 points and may take a while.Draw it');
    expect(container.querySelector('.code-block')).toBeNull();
    await interact(() => line()?.querySelector('button')?.click());
    await settleUntil(() => container.querySelectorAll('.chart[data-dh-part="chart"]').length === 2, 'the chart', interact);
    expect(line()).toBeNull();
    await unmount();
  });

  it('an animation says its things and its steps', async () => {
    const { container, line, unmount } = await show(animation(37, 200));
    expect(line()?.textContent).toBe('This animation has 37 things in 200 steps and may take a while.Draw it');
    expect(container.querySelector('.eng-stage, .code-block')).toBeNull();
    await unmount();
  });
});
