/**
 * DURIAN'S CHART, drawn: from the fence a ferret writes to the shapes on the page, wherever it stands. What does not read as a chart, and what is
 * past Durian's own caps, is the code it is, that one alone.
 */
import { describe, expect, it } from 'bun:test';
import { ReferenceSurfaceProvider } from '@ferretry/app';
import { interact, mount, settleUntil } from '@ferretry/app/testing';
import type { ReactNode } from 'react';
import { UNTRUSTED_LIMITS } from 'durian-markdown';
import { HypermediaProse } from '../../../../app/hypermedia/hypermedia-prose.tsx';
import { checkMessage } from '../../../../cli/reading/check.ts';
import { mustRead } from './must-read.ts';
import { drawAtOnce, NEAR_SCREEN } from './near-screen.ts';
import { fixture, inShell } from './surface-fixture.tsx';

drawAtOnce();

const FENCE = '`'.repeat(3);
const fence = (info: string, ...body: readonly string[]): string => [`${FENCE}${info}`, ...body, FENCE].join('\n');
const typesOf = (text: string): readonly string[] => mustRead(text, 'p-').doc.blocks.map(block => block.type);
const series = (...data: readonly (number | string)[]): readonly string[] => [
  'series:',
  '  - name: Litres',
  `    data: [${data.join(', ')}]`,
];

const BARS = fence('chart', 'kind: bar', 'title: Water for each bed', 'x: [Roses, Herbs]', ...series(12, 4));
const GOOD: Readonly<Record<string, string>> = {
  bar: BARS,
  line: fence('chart', 'kind: line', 'x: { label: day, values: [1, 2, 3] }', ...series(3, 2, 1)),
  area: fence('chart', 'kind: area', 'x: [1, 2, 3]', ...series(3, 2, 1)),
  scatter: fence('chart', 'kind: scatter', ...series('[1, 2]', '[2, 3]')),
  pie: fence('chart', 'kind: pie', 'x: [Roses, Herbs]', ...series(5, 3)),
  doughnut: fence('chart', 'kind: doughnut', 'x: [Roses, Herbs]', ...series(5, 3)),
  polar: fence('chart', 'kind: polar', 'x: [Roses, Herbs, Beans]', ...series(5, 3, 2)),
  radar: fence('chart', 'kind: radar', 'x: [Sun, Water, Soil]', ...series(5, 3, 4)),
};
const SLIDER = fence(
  'chart',
  'kind: bar',
  'controls:',
  '  - { slider: beds, min: 1, max: 8, step: 1, value: 2, label: beds }',
  'let:',
  '  use: beds * 10',
  'x: [dry, wet]',
  'series:',
  '  - name: Days',
  '    data: "[300 / use, 600 / use]"',
);

const { surface } = fixture();
const shown = (text: string) =>
  inShell(
    <ReferenceSurfaceProvider surface={surface}>
      <HypermediaProse text={text} />
    </ReferenceSurfaceProvider>,
  ) as ReactNode as never;

const draw = async (text: string) => {
  const mounted = await mount(shown(text));
  await interact(() => Promise.resolve());
  const chart = () => mounted.container.querySelector('.dh-doc .chart[data-dh-part="chart"]');
  return { ...mounted, chart, drawn: () => settleUntil(() => chart() !== null, 'the chart', interact) };
};

describe('a chart', () => {
  for (const [kind, text] of Object.entries(GOOD))
    it(`${kind}: is drawn as shapes, passes fy render check, and shows no code and no error`, async () => {
      expect(typesOf(`Before.\n\n${text}\n\nAfter.`)).toEqual(['markdown', 'chart', 'markdown']);
      expect(checkMessage(text)).toEqual([]);
      const { container, chart, drawn, unmount } = await draw(text);
      await drawn();
      expect(chart()?.querySelectorAll('svg [data-k], svg path, svg rect').length).toBeGreaterThan(0);
      expect(container.querySelector('.code-block, .dh-error, .cw-error, [data-lazy-piece-failed], canvas')).toBeNull();
      await unmount();
    });

  it('shows its title, its numbers as a table, and moves with its slider', async () => {
    const first = await draw(BARS);
    await first.drawn();
    expect(first.chart()?.textContent).toContain('Water for each bed');
    expect(first.chart()?.querySelector('details.chart-table')?.textContent).toContain('Herbs');
    await first.unmount();
    const { chart, drawn, unmount } = await draw(SLIDER);
    await drawn();
    const table = (): string => chart()?.querySelector('details.chart-table')?.textContent ?? '';
    expect(table()).toContain('15');
    const slider = chart()?.querySelector<HTMLInputElement>('input[type="range"]') as HTMLInputElement;
    await interact(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(slider, '3');
      slider.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(table()).toContain('10');
    await unmount();
  });

  it('is drawn inside tabs and rows, and keeps an author’s text for another agent beside it', async () => {
    const text = [
      ':::tabs',
      '#### One',
      BARS,
      '#### Two',
      'x',
      ':::',
      '',
      BARS,
      '',
      ':::llm',
      'Roses drink most.',
      ':::',
    ];
    const { container, drawn, unmount } = await draw(text.join('\n'));
    await drawn();
    const both = () => container.querySelectorAll('.chart[data-dh-part="chart"]').length === 2;
    await settleUntil(both, 'the second chart', interact);
    expect(container.querySelector('details[data-fy-llm-only] pre')?.textContent).toBe('Roses drink most.');
    await unmount();
  });
});

describe('a chart before it is drawn', () => {
  it('holds its place until it is near the screen, and a new reading that says the same is not drawn again', async () => {
    let tell: IntersectionObserverCallback = () => undefined;
    globalThis.IntersectionObserver = class {
      constructor(callback: IntersectionObserverCallback) {
        tell = callback;
      }
      observe(): void {}
      disconnect(): void {}
    } as unknown as typeof IntersectionObserver;
    try {
      const { container, chart, drawn, render, unmount } = await draw(BARS);
      await settleUntil(() => container.querySelector('.fy-hm-drawing-far') !== null, 'its place', interact);
      expect(chart()).toBeNull();
      await interact(() => tell([{ isIntersecting: false } as IntersectionObserverEntry], {} as IntersectionObserver));
      expect(chart()).toBeNull();
      await interact(() => tell([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver));
      await drawn();
      const first = chart();
      await render(shown(`${BARS}\n\nMore words.`));
      await settleUntil(() => container.textContent?.includes('More words.') === true, 'the new words', interact);
      expect(chart()).toBe(first);
      await unmount();
    } finally {
      globalThis.IntersectionObserver = NEAR_SCREEN;
    }
  });

  it('many that are near at once are drawn one after the other, and the page answers in between', async () => {
    const given = globalThis.setTimeout;
    /** What stands and what is to come, each time the page is given back to who uses it. */
    const seen = new Set<string>();
    globalThis.setTimeout = ((work: () => void, after?: number) => {
      const charts = document.querySelectorAll('.chart[data-dh-part="chart"]').length;
      if (after === 0 && charts > 0)
        seen.add(`${String(charts)},${String(document.querySelectorAll('.fy-hm-drawing-far').length)}`);
      return given(work, after);
    }) as typeof setTimeout;
    try {
      const mounted = await mount(shown(Array.from({ length: 4 }, () => BARS).join('\n\n')));
      const charts = () => mounted.container.querySelectorAll('.chart[data-dh-part="chart"]').length;
      await settleUntil(() => charts() === 4, 'all four', interact);
      expect([...seen]).toEqual(['1,3', '2,2', '3,1', '4,0']);
      await mounted.unmount();
    } finally {
      globalThis.setTimeout = given;
    }
  });

  it('one that goes before its turn, or while it is drawn, keeps nobody waiting', async () => {
    const first = await mount(shown([BARS, BARS, BARS].join('\n\n')));
    await settleUntil(() => first.container.querySelector('.fy-hm-drawing-far, .chart') !== null, 'a place', interact);
    await first.unmount();
    const { drawn, unmount } = await draw(BARS);
    await drawn();
    await unmount();
  });
});

describe('a chart that is not drawn is the code it is, and the text around it stays', () => {
  const functions = [
    '  a: range(1,10000)',
    '  h0(x): x+x',
    ...Array.from({ length: 14 }, (_, at) => `  h${at + 1}(x): h${at}(x)+h${at}(x)`),
  ];
  const tooMany = UNTRUSTED_LIMITS.maxChartPoints / 1_000 + 1;
  const CODE: Readonly<Record<string, readonly string[]>> = {
    'an old word that meant code': ['a -> b -> c'],
    'not YAML': ['kind: [bar'],
    'an unknown kind': ['kind: blobs', 'x: [1]', ...series(1)],
    'nothing but a kind': ['kind: bar'],
    'no series': ['kind: bar', 'x: [Mon]'],
    'a formula with an unknown name': ['kind: bar', 'x: [1]', 'series:', '  - { name: s, data: nothing }'],
    'formulas past the budget': [
      'kind: line',
      'let:',
      ...functions,
      '  b: h14(a)',
      'x: a',
      'series:',
      '  - { name: s, data: b }',
    ],
    'a fill in a fill': [
      'kind: line',
      'let:',
      '  big: fill(fill(fill(1,300),300),300)+1',
      'x: [1]',
      'series:',
      '  - { name: s, data: big }',
    ],
    'more values than one may draw': [
      'kind: line',
      'let:',
      '  a: range(1,1000)',
      'x: a',
      'series:',
      ...Array.from({ length: tooMany }, (_, at) => `  - { name: s${String(at)}, data: a }`),
    ],
  };
  for (const [name, body] of Object.entries(CODE))
    it(name, async () => {
      const text = ['**Before.**', fence('chart', ...body), BARS, 'After.'].join('\n\n');
      expect(typesOf(text)).toEqual(['markdown', 'chart', 'markdown']);
      const { container, drawn, unmount } = await draw(text);
      await drawn();
      const [block, ...rest] = [...container.querySelectorAll('.dh-doc .code-block')];
      expect(rest).toEqual([]);
      expect(block?.querySelector('.code-lang')?.textContent).toBe('chart');
      expect(block?.querySelector('pre')?.textContent).toBe(body.join('\n'));
      expect(container.querySelector('.dh-error')).toBeNull();
      await unmount();
    });

  it('no count of ours stands over Durian’s: ten charts of 400 values are ten charts', () => {
    const big = fence(
      'chart',
      'kind: line',
      'let:',
      '  a: range(1,400)',
      'x: a',
      'series:',
      '  - { name: s, data: a }',
    );
    const read = mustRead(Array.from({ length: 10 }, () => big).join('\n\n'), 'p-').doc.blocks;
    expect(read.filter(block => block.type === 'chart')).toHaveLength(10);
  });
});
