/**
 * WHAT MAY TURN OUT NOT TO BE A PART: a code walk whose files are not in its fence, and tabs or rows Durian cannot read. Each costs only itself.
 */
import { describe, expect, it } from 'bun:test';
import { ReferenceSurfaceProvider } from '@ferretry/app';
import { interact, mount } from '@ferretry/app/testing';
import type { CodeWalkBlock } from 'durian-markdown';
import type { ReactNode } from 'react';
import { CodeWalk } from '../../../../app/hypermedia/code-walk.tsx';
import { HypermediaProse } from '../../../../app/hypermedia/hypermedia-prose.tsx';
import { holdFences } from '../../../../app/hypermedia/held-fence-parse.ts';
import { mustRead } from './must-read.ts';
import { fixture, inShell } from './surface-fixture.tsx';

const FENCE = '`'.repeat(3);
const fence = (info: string, ...body: readonly string[]): string => [`${FENCE}${info}`, ...body, FENCE].join('\n');
const llm = (...body: readonly string[]): string => [':::llm', ...body, ':::'].join('\n');
const disclosures = (root: ParentNode): Element[] => [...root.querySelectorAll('details[data-fy-llm-only]')];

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

const WALK = fence(
  'codewalk',
  '@file src/shed.ts',
  'const beans = 3;',
  'const peas = beans + 1;',
  'water(beans);',
  'water(peas);',
  'water(beans + peas);',
  'lock();',
  '@step src/shed.ts#L1-L2',
  'The beans are counted **first**.',
  '@step src/shed.ts#L4-L6 focus=6',
  'The shed is locked last.',
);
const walkOf = (container: HTMLElement) =>
  mustFind(container.querySelector<HTMLElement>('.dh-doc .cw'), 'the code walk');
const mustFind = <E,>(found: E | null, what: string): E => {
  if (found === null) throw new Error(`no ${what}`);
  return found;
};
/** The code that is on the screen: a fold holds a button in its line, and no code. */
const codeOf = (container: HTMLElement): string =>
  mustFind(walkOf(container).querySelector('.cw-code'), 'its code').textContent ?? '';

describe('a code walk is drawn where its fence holds the files it walks through', () => {
  it('shows the code of a step, its note with its Markdown, and goes to the next step at a press', async () => {
    const { container, unmount } = await draw(WALK);
    expect(codeOf(container)).toContain('const beans = 3;');
    expect(codeOf(container)).not.toContain('lock();');
    expect(walkOf(container).querySelector('.cw-notes strong')?.textContent).toBe('first');
    expect(walkOf(container).textContent).toContain('src/shed.ts');
    const next = [...walkOf(container).querySelectorAll<HTMLButtonElement>('button')].filter(
      each => !each.disabled && /next/iu.test(`${each.getAttribute('aria-label') ?? ''}${each.textContent ?? ''}`),
    );
    expect(next).toHaveLength(1);
    await interact(() => next[0]?.click());
    expect(codeOf(container)).toContain('lock();');
    expect(container.querySelector('.dh-doc .code-block, .dh-error, [data-dh-missing]')).toBeNull();
    await unmount();
  });

  it('draws another walk in the same place as another: never the old code under the new notes', async () => {
    const walk = (said: string) =>
      inShell(<CodeWalk block={mustRead(said, 'p-').doc.blocks[0] as CodeWalkBlock} />) as never;
    const code = (root: ParentNode) => root.querySelector('.cw .cw-code')?.textContent;
    const { container, render, unmount } = await mount(walk(WALK));
    expect(code(container)).toContain('const beans = 3;');
    await render(walk(WALK.replace('const beans = 3;', 'const beans = 7;')));
    expect(code(container)).toContain('const beans = 7;');
    expect(code(container)).not.toContain('const beans = 3;');
    await unmount();
  });

  it('keeps an author’s :::llm text as the disclosure beside it', async () => {
    const { container, unmount } = await draw([WALK, '', llm('Counts, then locks.')].join('\n'));
    expect(disclosures(container).map(each => each.querySelector('pre')?.textContent)).toEqual(['Counts, then locks.']);
    expect(walkOf(container).textContent).not.toContain('Counts, then locks.');
    await unmount();
  });

  it('is the code it is, that one alone, when a step names a file that is not in the fence, or there is no step', async () => {
    for (const walk of [
      WALK.replace('@step src/shed.ts#L4-L6', '@step src/garden.ts#L4-L6'),
      fence('codewalk repo=garden', '@step src/shed.ts#L1-L2', 'The beans.'),
      fence('codewalk', '- file: src/shed.ts', '  note: the beans'),
    ]) {
      const { container, unmount } = await draw(['Before.', walk, WALK, 'After.'].join('\n\n'));
      const [code, ...more] = [...container.querySelectorAll('.dh-doc .code-block')];
      expect(more).toEqual([]);
      expect(code?.querySelector('.code-lang')?.textContent).toBe('codewalk');
      expect(code?.querySelector('pre')?.textContent).toBe(walk.split('\n').slice(1, -1).join('\n'));
      expect(container.querySelectorAll('.dh-doc .cw')).toHaveLength(1);
      expect(container.querySelector('.dh-error, .cw-error')).toBeNull();
      expect(container.textContent).toContain('Before.');
      expect(container.textContent).toContain('After.');
      await unmount();
    }
  });

  it('loses no word of the :::llm text behind one that is code', async () => {
    const walk = fence('codewalk', '- file: src/shed.ts', '  note: the beans');
    const { container, unmount } = await draw([walk, '', llm('Counts, then locks.')].join('\n'));
    expect(container.querySelector('.dh-doc .code-block pre')?.textContent).toBe(
      '- file: src/shed.ts\n  note: the beans',
    );
    expect(container.textContent).toContain('Counts, then locks.');
    expect(container.querySelector('.dh-error')).toBeNull();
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
      fence('codewalk', 'file: a.ts'),
    ];
    const { container, unmount } = await draw([':::tabs', ...inside, ':::'].join('\n'));
    expect(container.querySelector('[role="tabpanel"] [data-dh-part="terminal"]')).not.toBeNull();
    const code = [...container.querySelectorAll('[role="tabpanel"] .code-block pre')].map(each => each.textContent);
    expect(code).toEqual([':::\nx', 'file: a.ts']);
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
