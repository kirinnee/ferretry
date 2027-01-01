/**
 * WHAT WOULD HOLD THE PAGE WAITS FOR A PRESS (`contract/heavy-drawings.ts`): a chart or an animation past what its text draws by itself is a line that
 * says how big it is, and a press draws it. It is never code, and nothing else of the text waits for it.
 */
import { describe, expect, it } from 'bun:test';
import { ReferenceSurfaceProvider } from '@ferretry/app';
import { interact, mount, settleUntil } from '@ferretry/app/testing';
import type { Block } from 'durian-markdown';
import type { ReactNode } from 'react';
import { heavyOf } from '../../../../contract/heavy-drawings.ts';
import { HypermediaProse } from '../../../../app/hypermedia/hypermedia-prose.tsx';
import { mustRead } from './must-read.ts';
import { drawAtOnce } from './near-screen.ts';
import { fixture, inShell } from './surface-fixture.tsx';

drawAtOnce();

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
    return [
      block,
      ...(Array.isArray(body) ? inside(body as Block[]) : []),
      ...items.flatMap(item => inside(item.body)),
    ];
  });
/** For each chart and animation of the text, in its order: how big it is when it waits, or `drawn`. */
const read = (...parts: readonly string[]): readonly unknown[] =>
  inside(mustRead(parts.join('\n\n'), 'p-').doc.blocks)
    .filter(block => block.type === 'chart' || block.type === 'animation')
    .map(block => {
      const heavy = heavyOf(block);
      return heavy === undefined ? 'drawn' : { holds: heavy.holds, steps: heavy.steps };
    });

describe('what is drawn by itself', () => {
  it('a chart of 600 values, and not one of more; a round one of 250', () => {
    expect(read(chart(600), chart(601), chart(602, 0, 301))).toEqual([
      'drawn',
      { holds: 601, steps: 0 },
      { holds: 602, steps: 0 },
    ]);
    for (const kind of ['pie', 'doughnut', 'polar', 'radar'])
      expect(
        read(chart(250).replace('kind: line', `kind: ${kind}`), chart(251).replace('kind: line', `kind: ${kind}`)),
      ).toEqual(['drawn', { holds: 251, steps: 0 }]);
  });

  it('450 scattered points and 300 candles, and not one more', () => {
    const points = (kind: string, count: number, one: string, x = ''): string =>
      fence(
        'chart',
        `kind: ${kind}`,
        `x: { label: a${x} }`,
        'series:',
        '  - name: s',
        `    data: [${Array.from({ length: count }, () => one).join(', ')}]`,
      );
    const days = (count: number): string =>
      `, values: [${Array.from({ length: count }, (_, at) => String(at)).join(', ')}]`;
    expect(read(points('scatter', 450, '[1, 2]'), points('scatter', 451, '[1, 2]'))).toEqual([
      'drawn',
      { holds: 451, steps: 0 },
    ]);
    expect(
      read(
        points('candlestick', 300, '[3, 5, 1, 4]', days(300)),
        points('candlestick', 301, '[3, 5, 1, 4]', days(301)),
      ),
    ).toEqual(['drawn', { holds: 301, steps: 0 }]);
  });

  it('each step of a chart counts as a quarter more', () => {
    expect(read(chart(100, 20), chart(101, 20))).toEqual(['drawn', { holds: 101, steps: 20 }]);
  });

  it('an animation of 2,000 things times steps, its first drawing counted as 15: a big short one and a small long one alike', () => {
    expect(read(animation(20, 85), animation(20, 86), animation(80, 10), animation(81, 10))).toEqual([
      'drawn',
      { holds: 20, steps: 86 },
      'drawn',
      { holds: 81, steps: 10 },
    ]);
  });

  it('counts the values of a list as things, as Durian does, and no empty line and no remark', () => {
    const list = (values: number): string =>
      fence(
        'animation',
        '# a remark',
        '',
        `array a: [${Array.from({ length: values }, (_, at) => String(at)).join(', ')}]`,
        '@start Still.',
        ...Array.from({ length: 5 }, () => '@step On.\nhighlight a.0'),
      );
    expect(read(list(100), list(101))).toEqual(['drawn', { holds: 101, steps: 5 }]);
  });

  it('no count stands over a whole text: twelve charts just under it are all drawn by themselves', () => {
    expect(read(...Array.from({ length: 12 }, () => chart(600)))).toEqual(Array.from({ length: 12 }, () => 'drawn'));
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
    await settleUntil(
      () => container.querySelectorAll('.chart[data-dh-part="chart"]').length === 1,
      'the other',
      interact,
    );
    expect(line()?.textContent).toBe('This chart has 1,002 points and may take a while.Draw it');
    expect(container.querySelector('.code-block')).toBeNull();
    await interact(() => line()?.querySelector('button')?.click());
    await settleUntil(
      () => container.querySelectorAll('.chart[data-dh-part="chart"]').length === 2,
      'the chart',
      interact,
    );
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
