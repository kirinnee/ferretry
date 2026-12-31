/**
 * r12 H4 review R1 — S1 (a chart's formulas are unbounded work, so no chart is evaluated), G1 (a held code walk keeps its
 * source and notes beside the `:::llm` disclosure). CORRECTNESS, at a small size: the charts here have the shape of the
 * reviewer's two (user functions calling user functions; a fill nested in a fill) but would evaluate in microseconds, so
 * what is asserted is that the evaluator is never reached (the block is a host block, with no `initial` data). The SPEED
 * claim (the reviewer's own charts, 3.2 s and 27 million values on the unguarded pin, read in under 50 ms) is measured
 * in real Chromium: `tests/integration/app/hypermedia-csp.visual.test.ts`.
 */
import { describe, expect, it } from 'bun:test';
import { ReferenceSurfaceProvider } from '@ferretry/app';
import { interact, mount } from '@ferretry/app/testing';
import type { ReactNode } from 'react';
import { HypermediaProse } from '../../../../app/hypermedia/hypermedia-prose.tsx';
import { holdFences } from '../../../../app/hypermedia/held-fence-parse.ts';
import { mustRead } from './must-read.ts';
import { fixture, inShell } from './surface-fixture.tsx';

const FENCE = '`'.repeat(3);
const fence = (info: string, ...body: readonly string[]): string => [`${FENCE}${info}`, ...body, FENCE].join('\n');
const llm = (...body: readonly string[]): string => [':::llm', ...body, ':::'].join('\n');
const disclosures = (root: ParentNode): Element[] => [...root.querySelectorAll('details[data-fy-llm-only]')];

/** The shape of the reviewer's first chart: user functions calling user functions over a list (small here). */
const nestedFunctions = (): string =>
  fence(
    'chart',
    'kind: line',
    'let:',
    '  a: range(1,4)',
    '  h0(x): x+x',
    '  h1(x): h0(x)+h0(x)',
    '  b: h1(a)',
    'x: a',
    'series:',
    '  - name: s',
    '    data: b',
  );

/** The shape of the reviewer's second chart: a fill nested in a fill (small here). */
const nestedFill = (): string =>
  fence(
    'chart',
    'kind: line',
    'let:',
    '  big: fill(fill(fill(1,2),2),2)+1',
    'x: [1]',
    'series:',
    '  - name: s',
    '    data: big',
  );

const CHARTS = { 'nested user functions': nestedFunctions(), 'nested fill': nestedFill() };

const draw = async (text: string) => {
  const tree = inShell(
    <ReferenceSurfaceProvider surface={fixture().surface}>
      <HypermediaProse text={text} />
    </ReferenceSurfaceProvider>,
  ) as ReactNode;
  const mounted = await mount(tree as never);
  await interact(() => Promise.resolve());
  return mounted;
};

describe('a chart is held as code, never evaluated (S1)', () => {
  for (const [name, chart] of Object.entries(CHARTS)) {
    it(`${name}: is read as a host block that holds the source, never a chart part`, () => {
      const { doc } = mustRead(chart, 'p-');
      expect(doc.blocks.map(block => block.type)).toEqual(['host']);
      expect(doc.blocks[0]).toMatchObject({ type: 'host', name: 'fy-chart-held' });
      expect(JSON.stringify(doc.blocks)).not.toContain('"initial"');
    });

    it(`${name}: is drawn as readable code, with no chart and no error`, async () => {
      const { container, unmount } = await draw(chart);
      const [block, ...rest] = [...container.querySelectorAll('.dh-doc .code-block')];
      expect(rest).toEqual([]);
      expect(block?.querySelector('.code-lang')?.textContent).toBe('chart');
      expect(block?.querySelector('pre')?.textContent).toBe(chart.split('\n').slice(1, -1).join('\n'));
      expect(container.querySelector('.dh-doc [data-dh-part="chart"], .dh-doc .chart')).toBeNull();
      expect(container.querySelector('.dh-error')).toBeNull();
      await unmount();
    });
  }

  it('holds a chart at every depth Durian reads one: in tabs, in an accordion, in a :::human segment, in a tilde fence', () => {
    const body = ['kind: line', 'let:', '  b: fill(fill(1,2),2)+1', 'x: [1]'];
    const text = [
      [':::tabs', '#### One', fence('chart', ...body), '#### Two', 'plain', ':::'].join('\n'),
      [':::accordion', '#### One', fence('chart', ...body), ':::'].join('\n'),
      [':::human', fence('chart', ...body), ':::'].join('\n'),
      ['~~~chart title=x', ...body, '~~~'].join('\n'),
      `  ${FENCE}chart{x}\n${body.join('\n')}\n  ${FENCE}`,
    ].join('\n\n');
    const { doc } = mustRead(text, 'p-');
    expect(JSON.stringify(doc.blocks)).not.toContain('"type":"chart"');
    expect(JSON.stringify(doc.blocks)).not.toContain('"initial"');
    expect(JSON.stringify(doc.blocks).match(/"name":"fy-chart-held"/gu)?.length).toBe(5);
  });

  it('renames only a fence Durian reads as a chart: not a longer word, not a fence inside another fence, not fy-render', () => {
    const text = [
      fence('charts', 'a'),
      fence('Chart', 'b'),
      fence('fy-render', 'type: chart', '---', 'c'),
      // A closed four-backtick fence holding a ```chart pair: the chart is that fence's text, not a part.
      ['````markdown', fence('chart', 'd'), '````'].join('\n'),
      'prose ```chart inline```',
    ].join('\n\n');
    const held = holdFences(text);
    expect(held.match(/fy-chart-held/gu)).toBeNull();
    expect(held).toBe(text);
  });

  it('keeps an author’s :::llm text after a held chart as the disclosure beside the code, and the whole message readable', async () => {
    const { container, unmount } = await draw(
      [nestedFill(), '', llm('About the chart.'), '', 'After the chart.'].join('\n'),
    );
    const [only, ...rest] = disclosures(container);
    expect(rest).toEqual([]);
    expect((only as HTMLDetailsElement).open).toBe(false);
    expect(only?.querySelector('summary')?.textContent).toBe('LLM-only text');
    expect(only?.querySelector('pre')?.textContent).toBe('About the chart.');
    expect(container.textContent).toContain('After the chart.');
    expect(container.querySelector('.dh-error')).toBeNull();
    await unmount();
  });

  it('leaves a chart that fy-render draws (our own bounded reader) alone', () => {
    const text = fence('fy-render', 'type: chart', 'alt: Throughput', '---', 'kind: bar');
    expect(holdFences(text)).toBe(text);
  });
});

describe('a code walk keeps its source and notes beside the :::llm disclosure (G1)', () => {
  const walk = fence('codewalk', '- file: src/api.ts', '  note: the entry point');

  it('draws the walk’s own text as code AND the author’s text as the disclosure', async () => {
    const { container, unmount } = await draw([walk, '', llm('Walks the entry point.')].join('\n'));
    const [block, ...rest] = [...container.querySelectorAll('.dh-doc .code-block')];
    expect(rest).toEqual([]);
    expect(block?.querySelector('.code-lang')?.textContent).toBe('codewalk');
    expect(block?.querySelector('pre')?.textContent).toBe('- file: src/api.ts\n  note: the entry point');
    // Every block of code has the one quiet Copy, beside its text and never inside it.
    expect(container.querySelectorAll('.code-block > .fy-code-copy')).toHaveLength(1);
    const [only, ...others] = disclosures(container);
    expect(others).toEqual([]);
    expect(only?.querySelector('pre')?.textContent).toBe('Walks the entry point.');
    expect(container.querySelector('.cw, [data-dh-part="codewalk"]')).toBeNull();
    expect(container.querySelector('.dh-error')).toBeNull();
    await unmount();
  });

  it('draws the walk’s own text as code when the author wrote no :::llm text, and no disclosure', async () => {
    const { container, unmount } = await draw(walk);
    expect(container.querySelector('.dh-doc .code-block pre')?.textContent).toBe(
      '- file: src/api.ts\n  note: the entry point',
    );
    expect(disclosures(container)).toEqual([]);
    await unmount();
  });
});

const TABS = [
  ':::tabs',
  '',
  '#### npm',
  '',
  'Run `npm install`.',
  '',
  '#### pip',
  '',
  'Run `pip install`.',
  ':::',
].join('\n');

const ACCORDION = [':::accordion', '#### One', 'first', '#### Two', 'second', ':::'].join('\n');
/** Tabs Durian refuses the whole text for: words before the first heading. */
const WORDS_FIRST = [':::tabs id=pick', 'Pick one.', '#### npm', 'x', ':::'].join('\n');
const typesOf = (text: string): readonly string[] => mustRead(text, 'p-').doc.blocks.map(block => block.type);

describe('a :::tabs and a :::accordion are drawn', () => {
  it('reads each as Durian’s own part, in the text around it, whatever stands between the colons and the name', () => {
    const text = ['Intro.', TABS, 'Between.', ACCORDION, 'After.'].join('\n\n');
    expect(holdFences(text)).toBe(text);
    expect(typesOf(text)).toEqual(['markdown', 'tabs', 'markdown', 'accordion', 'markdown']);
    for (const name of ['tabs', 'accordion'])
      for (const gap of [' ', '   ', '\t'])
        expect(typesOf([`:::${gap}${name}`, '#### One', 'x', ':::'].join('\n'))).toEqual([name]);
  });

  it('draws a strip of tabs: the first open, a press opens another', async () => {
    const { container, unmount } = await draw(TABS);
    const tabs = [...container.querySelectorAll<HTMLButtonElement>('.dh-doc [role="tab"]')];
    const panels = [...container.querySelectorAll<HTMLElement>('.dh-doc [role="tabpanel"]')];
    expect(tabs.map(tab => tab.textContent)).toEqual(['npm', 'pip']);
    expect(panels.map(panel => [panel.hidden, panel.querySelector('code')?.textContent])).toEqual([
      [false, 'npm install'],
      [true, 'pip install'],
    ]);
    await interact(() => tabs[1]?.click());
    expect(panels.map(panel => panel.hidden)).toEqual([true, false]);
    expect(container.querySelector('.dh-doc .code-block, .dh-error, [data-dh-missing]')).toBeNull();
    await unmount();
  });

  it('draws a row for each heading of an accordion', async () => {
    const { container, unmount } = await draw(ACCORDION);
    const rows = [...container.querySelectorAll('.dh-doc .accordion details')];
    expect(rows.map(row => row.querySelector('summary')?.textContent)).toEqual(['One', 'Two']);
    expect(rows.map(row => row.querySelector('.acc-body')?.textContent)).toEqual(['first', 'second']);
    expect(container.querySelector('.dh-doc .code-block, .dh-error')).toBeNull();
    await unmount();
  });

  it('draws the parts and the code inside a tab, and holds there what it holds anywhere', async () => {
    const inside = [
      '#### A',
      fence('terminal', '$ ls'),
      fence('ts', ':::', 'x'),
      '#### B',
      fence('chart', 'kind: line'),
    ];
    const { container, unmount } = await draw([':::tabs', ...inside, ':::'].join('\n'));
    expect(container.querySelector('[role="tabpanel"] [data-dh-part="terminal"]')).not.toBeNull();
    const code = [...container.querySelectorAll('[role="tabpanel"] .code-block pre')].map(each => each.textContent);
    expect(code).toEqual([':::\nx', 'kind: line']);
    await unmount();
  });

  it('keeps an author’s :::llm text after it as the disclosure beside the tabs', async () => {
    const { container, unmount } = await draw([TABS, '', llm('Two install commands.')].join('\n'));
    const [only, ...rest] = disclosures(container);
    expect(rest).toEqual([]);
    expect(only?.querySelector('pre')?.textContent).toBe('Two install commands.');
    expect(container.querySelector('[role="tablist"]')).not.toBeNull();
    await unmount();
  });
});

describe('one container Durian cannot read never costs the text around it', () => {
  it('shows tabs with words before the first heading, or with no heading at all, as the text they are', async () => {
    const unnamed = [':::accordion', '# too high', '````', '#### in code', '````', ':::'].join('\n');
    const deeper = [':::tabs', '#### deep', 'x', '### higher', 'y', ':::'].join('\n');
    for (const bad of [WORDS_FIRST, unnamed, deeper]) {
      const text = ['Before.', bad, TABS, 'After.'].join('\n\n');
      expect(holdFences(text).split('\n')).toHaveLength(text.split('\n').length);
      expect(typesOf(text)).toEqual(['markdown', 'host', 'tabs', 'markdown']);
      const { container, unmount } = await draw(text);
      const [block, ...rest] = [...container.querySelectorAll('.dh-doc .code-block pre')];
      expect(rest).toEqual([]);
      expect(block?.textContent).toBe(bad);
      expect(container.querySelector('.dh-error')).toBeNull();
      await unmount();
    }
  });

  it('shows an unknown container inside such tabs as it was written', async () => {
    const bad = [':::tabs', 'Words.', ':::note', 'x', ':::', '#### A', ':::'].join('\n');
    const { container, unmount } = await draw(bad);
    expect(container.querySelector('.code-block pre')?.textContent).toBe(bad);
    await unmount();
  });

  it('reads the rest of a text whose tabs are never closed, or hold another container, or whose ::: closes nothing', async () => {
    const texts = {
      'never closed': ['**Before.**', '', ':::tabs', '#### A', 'x'],
      'another inside': ['**Before.**', '', ':::tabs', '#### A', '', ':::human', 'x', ':::', ':::'],
      'nothing to close': ['**Before.**', '', 'x', '', ':::'],
      'a human segment never closed': ['**Before.**', '', ':::human', 'x'],
      'text for another agent after no part': ['**Before.**', '', llm('x'), '', llm('again')],
      'text for another agent inside tabs': ['**Before.**', '', ':::tabs', '#### A', '', llm('x'), ':::'],
    };
    for (const [name, lines] of Object.entries(texts)) {
      const { container, unmount } = await draw(lines.join('\n'));
      expect({ name, bold: container.querySelector('.dh-doc strong')?.textContent }).toEqual({ name, bold: 'Before.' });
      expect({ name, error: container.querySelector('.dh-error')?.textContent }).toEqual({ name, error: undefined });
      expect(container.textContent).toContain(':::');
      expect(container.textContent).not.toContain('\\:::');
      await unmount();
    }
  });

  it('reads a ::: line inside a fence as text, and leaves a fence never closed to Durian', () => {
    const quoted = fence('md', ':::tabs', '#### A', ':::');
    expect(holdFences(quoted)).toBe(quoted);
  });

  it('keeps the words of a :::note or :::warning block as ordinary text, and leaves the containers Durian knows alone', async () => {
    const note = [':::note', 'Mind the **gap**.', ':::'].join('\n');
    expect(holdFences(note)).toBe(['\\:::note', 'Mind the **gap**.', '\\:::'].join('\n'));
    const { container, unmount } = await draw(
      ['# T', '', ':::warning', 'Careful here.', ':::', '', 'after'].join('\n'),
    );
    expect(container.textContent).toContain('Careful here.');
    expect(container.textContent).not.toContain('is not a part of this format');
    expect(container.querySelector('.dh-doc strong, .dh-doc .error, [role="alert"]')).toBeNull();
    await unmount();
    for (const name of ['human', 'llm']) {
      const text = [`:::${name}`, 'x', ':::'].join('\n');
      expect(holdFences(text)).toBe(text);
    }
    // A fence that quotes one is text already, and a :::note between two known containers does not touch them.
    const quoted = fence('md', ':::note', 'x', ':::');
    expect(holdFences(quoted)).toBe(quoted);
    const between = [':::human', 'a', ':::', ':::note', 'b', ':::', ':::llm', 'c', ':::'].join('\n');
    expect(holdFences(between)).toBe(
      [':::human', 'a', ':::', '\\:::note', 'b', '\\:::', ':::llm', 'c', ':::'].join('\n'),
    );
  });
});

describe('an animation is held as code', () => {
  const animation = fence('animation', 'array a: 5 2 8 1', '@step 5 and 2 swap.', 'swap a.0 a.1');

  it('is a host block that shows the source', async () => {
    expect(mustRead(animation, 'p-').doc.blocks.map(block => block.type)).toEqual(['host']);
    const { container, unmount } = await draw(animation);
    expect(container.querySelector('.dh-doc .code-block .code-lang')?.textContent).toBe('animation');
    expect(container.querySelector('[data-fy-animation], .scn')).toBeNull();
    await unmount();
  });
});
