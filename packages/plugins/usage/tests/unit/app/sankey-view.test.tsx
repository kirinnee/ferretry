import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { useState } from 'react';
import { interact, mount, pressKey } from '@ferretry/app/testing';
import { type Filters, startFilters, withKind } from '../../../app/features/time/flame-model.ts';
import {
  buildSankey,
  introLine,
  buildSankeyTree,
  MAX_NODES,
  nodeSentence,
  pickSentence,
  type SankeyInput,
  type SankeyNode,
} from '../../../app/features/time/sankey-model.ts';
import { SankeyView, type SankeyLook } from '../../../app/features/time/sankey-view.tsx';
import { TimePanel } from '../../../app/features/time/time-panel.tsx';
import { fakeClient } from './support/client.ts';
import { openSection, startClosed } from './support/folds.ts';
import { pageClock } from './support/page-clock.ts';
import { FERRET, timeAnalysis } from './support/time-analysis.ts';
import { breakdownOfSpans, richPack, richSpans } from './support/time-rich.ts';

import { packHow, timeHow } from '../../../app/features/time/time-preferences.ts';
const clock = pageClock();
startClosed();
// Added up is the first view; these tests are of the other one, so each starts from "in order" and "lanes".
beforeEach(() => {
  timeHow.write('order');
  packHow.write('lanes');
});

const rows = breakdownOfSpans(richSpans().main);
const inputs: readonly SankeyInput[] = [{ ferret: undefined, name: 'This ferret', rows }];
const pack3: readonly SankeyInput[] = [
  { ferret: 'a', name: 'milo', rows },
  { ferret: 'b', name: 'tess', rows: rows.map(row => ({ ...row, ms: Math.max(1, Math.round(row.ms / 4)) })) },
  { ferret: 'c', name: 'otto', rows: rows.map(row => ({ ...row, ms: Math.max(1, Math.round(row.ms / 9)) })) },
];
const graphOf = (left = startFilters()) => buildSankey(inputs, left);

// Both prototypes, put back from their own descriptor: a file that ran before this one may have left a property on HTMLElement,
// which would hide a fake set on Element; where there was none, it is deleted again.
type Proto = typeof Element.prototype | typeof HTMLElement.prototype;
const saved = new Map<Proto, PropertyDescriptor | undefined>();
const widthOf = (px: number): void => {
  const fake = () => ({
    x: 0,
    y: 0,
    top: 0,
    left: 0,
    right: px,
    bottom: 100,
    width: px,
    height: 100,
    toJSON: () => ({}),
  });
  for (const proto of [Element.prototype, HTMLElement.prototype]) {
    if (!saved.has(proto)) saved.set(proto, Object.getOwnPropertyDescriptor(proto, 'getBoundingClientRect'));
    Object.defineProperty(proto, 'getBoundingClientRect', { configurable: true, writable: true, value: fake });
  }
};
beforeEach(() => globalThis.localStorage?.clear());
afterEach(() => {
  for (const [proto, descriptor] of saved)
    if (descriptor === undefined) Reflect.deleteProperty(proto, 'getBoundingClientRect');
    else Object.defineProperty(proto, 'getBoundingClientRect', descriptor);
  saved.clear();
});

const render = async (
  props: {
    look?: SankeyLook | undefined;
    from?: readonly SankeyInput[];
    left?: Filters;
    openParents?: ReadonlySet<string>;
    toggled?: ReadonlySet<string>;
  } = {},
) => {
  const looks: SankeyLook[] = [];
  const shows: SankeyNode[] = [];
  const parents: string[] = [];
  const toggles: string[] = [];
  const from = props.from ?? inputs;
  const left = props.left ?? startFilters();
  function Harness() {
    // the list under the diagram is opened by the view's own switch, as the section does
    const [listShown, setListShown] = useState(false);
    return (
      <SankeyView
        filters={
          <button data-test-filters="" type="button">
            Filter
          </button>
        }
        graph={buildSankey(from, left)}
        listShown={listShown}
        look={props.look}
        onListShown={setListShown}
        onLook={look => looks.push(look)}
        onShowInList={node => shows.push(node)}
        onToggleParent={parent => parents.push(parent)}
        onToggleRow={id => toggles.push(id)}
        rows={buildSankeyTree(from, left, props.openParents, props.toggled)}
        scope="Covers the whole time."
      />
    );
  }
  const view = await mount(<Harness />);
  return { view, looks, shows, parents, toggles };
};

describe('the sankey view', () => {
  it('draws a node for each name, says each in words, and says what it covers', async () => {
    const { view } = await render();
    const graph = graphOf();
    // one line: the total, what was left out, and what it covers
    expect(view.container.querySelector('[data-sankey-scope]')?.textContent).toBe(
      `${introLine(graph)} Covers the whole time.`,
    );
    expect(view.container.querySelector('[data-sankey-scope]')?.textContent).toContain('Left out:');
    // the invisible places that keep room for a flow with no type are not drawn, and cannot be focused
    const nodes = [...view.container.querySelectorAll('[data-node]')];
    expect(nodes.length).toBe(graph.columns.flat().filter(node => node.through !== true).length);
    const first = graph.columns[0]?.[0];
    if (first === undefined) throw new Error('no node');
    expect(view.container.querySelector(`[data-node="${first.id}"]`)?.getAttribute('aria-label')).toBe(
      nodeSentence(graph, first),
    );
    expect(view.container.querySelectorAll('[data-sankey-list] li').length).toBe(0);
    // the column headings are on the picture, over one ferret there is no ferret column
    expect([...view.container.querySelectorAll('.fy-sk-head')].map(head => head.textContent)).toEqual([
      'Kind of work',
      'Type of command',
      'Program or tool',
    ]);
    // the readout follows focus, and clears again
    const node = view.container.querySelector(`[data-node="${first.id}"]`) as Element;
    await interact(() => node.dispatchEvent(new FocusEvent('focusin', { bubbles: true })));
    await interact(() => (node as HTMLElement).focus());
    expect(view.container.querySelector('[data-sankey-readout]')?.textContent).toBe(nodeSentence(graph, first));
    await interact(() => (node as HTMLElement).blur());
    expect(view.container.querySelector('[data-sankey-readout]')?.textContent).toContain('Tap or focus a node');
    await interact(() => node.dispatchEvent(new PointerEvent('pointerover', { bubbles: true })));
    expect(view.container.querySelector('[data-sankey-readout]')?.textContent).toBe(nodeSentence(graph, first));
    await interact(() => node.dispatchEvent(new PointerEvent('pointerout', { bubbles: true })));
    expect(view.container.querySelector('[data-sankey-readout]')?.textContent).toContain('Tap or focus a node');
    await view.unmount();
  });

  it('reads the same facts as an indented list with a bar a row, under the diagram', async () => {
    const { view } = await render();
    const details = view.container.querySelector('details.fy-fl-table') as HTMLDetailsElement;
    await interact(() => {
      details.open = true;
      details.dispatchEvent(new Event('toggle'));
    });
    const rows = buildSankeyTree(inputs, startFilters());
    const items = [...view.container.querySelectorAll('[data-sankey-list] li')];
    expect(items.length).toBe(rows.length);
    expect(items.map(item => item.getAttribute('data-depth'))).toEqual(rows.map(row => String(row.depth)));
    // over one ferret the list starts at the kind of work: there is no row for the ferret
    expect(items[0]?.textContent).toContain(rows[0]?.name);
    expect(items.some(item => item.textContent?.includes('This ferret'))).toBe(false);
    expect(view.container.querySelectorAll('[data-sankey-list] .fy-sk-fill').length).toBe(rows.length);
    // a file name under a tool is not a program, and a name its parent already says is drawn once
    expect(rows.some(row => row.name.endsWith('.ts'))).toBe(false);
    await view.unmount();
  });

  it('says "Nothing recorded yet" when there is nothing at all, not that everything is left out', async () => {
    const { view } = await render({ from: [{ ferret: undefined, name: 'This ferret', rows: [] }] });
    expect(view.container.querySelector('[data-sankey-empty]')?.textContent).toBe('Nothing recorded yet.');
    await view.unmount();
  });

  it('says so when everything is left out', async () => {
    const none = { kinds: new Set(rows.map(row => row.kind)), commands: new Set<string>() };
    const { view } = await render({ left: none });
    expect(view.container.querySelector('[data-sankey-empty]')?.textContent).toContain('everything is left out');
    expect(view.container.querySelector('[data-sankey-scope]')?.textContent).toContain('Left out:');
    // the Filter stays on the line of the words over the picture, so a kind can be brought back
    expect(view.container.querySelector('.fy-sk-intro [data-test-filters]')).not.toBeNull();
    await view.unmount();
  });

  it('picks a "N more" node like any other, says what is in it, and has one button that shows them in the list', async () => {
    const crowded: SankeyInput[] = [
      {
        ferret: undefined,
        name: 'This ferret',
        rows: Array.from({ length: 20 }, (_, n) => ({
          kind: 'command' as const,
          waiting: false,
          tool: `tool${String(n).padStart(2, '0')}`,
          ms: 100 + n,
          count: 1,
        })),
      },
    ];
    const { view, shows, parents } = await render({ from: crowded, look: 'diagram' });
    const more = view.container.querySelector('[data-node="more:3"]') as Element;
    expect(more.getAttribute('aria-label')).toContain(`${String(20 - (MAX_NODES - 1))} more`);
    // no button until it is picked; a tap picks it (its path lights), the sentence names what is in it
    expect(view.container.querySelector('[data-sankey-show-list]')).toBeNull();
    await interact(() => more.dispatchEvent(new MouseEvent('click', { bubbles: true })));
    expect(view.container.querySelector('[data-sankey-readout]')?.textContent).toContain('13 more programs or tools');
    expect(view.container.querySelector('[data-following]')).not.toBeNull();
    expect(more.getAttribute('data-faded')).toBeNull();
    await interact(() => (view.container.querySelector('[data-sankey-show-list]') as HTMLElement).click());
    expect(shows.map(node => node.id)).toEqual(['more:3']);
    // a node that is not a "more" has no such button
    const plain = view.container.querySelector('[data-node="k:command"]') as Element;
    await interact(() => plain.dispatchEvent(new MouseEvent('click', { bubbles: true })));
    expect(view.container.querySelector('[data-sankey-show-list]')).toBeNull();
    const details = view.container.querySelector('details.fy-fl-table') as HTMLDetailsElement;
    await interact(() => {
      details.open = true;
      details.dispatchEvent(new Event('toggle'));
    });
    await interact(() => (view.container.querySelector('[data-sankey-list] button.tm-link') as HTMLElement).click());
    expect(parents).toEqual(['/k:command']);
    await view.unmount();
  });

  it('folds the list: the biggest ferret starts open one level, the others closed, and a tap opens the next level', async () => {
    const pack: SankeyInput[] = [
      { ferret: 'a', name: 'Small', rows: rows.map(row => ({ ...row, ms: Math.max(1, Math.round(row.ms / 10)) })) },
      { ferret: 'b', name: 'Big', rows },
      { ferret: 'c', name: 'Middle', rows: rows.map(row => ({ ...row, ms: Math.max(1, Math.round(row.ms / 3)) })) },
    ];
    const start = buildSankeyTree(pack, startFilters());
    // three ferrets, then only the biggest one's kinds
    expect(start.filter(row => row.depth === 0).map(row => row.name)).toEqual(['Big', 'Middle', 'Small']);
    expect(start.filter(row => row.depth === 1).every(row => row.id.startsWith('/f:b/'))).toBe(true);
    expect(start.some(row => row.depth === 2)).toBe(false);
    expect(start.find(row => row.name === 'Big')?.expanded).toBe(true);
    expect(start.find(row => row.name === 'Middle')?.expanded).toBe(false);
    expect(start.length).toBeLessThan(20);
    // a tap on a closed ferret opens it, a tap on the open one closes it
    const middle = start.find(row => row.name === 'Middle')?.id as string;
    const big = start.find(row => row.name === 'Big')?.id as string;
    const next = buildSankeyTree(pack, startFilters(), new Set(), new Set([middle, big]));
    expect(next.find(row => row.name === 'Middle')?.expanded).toBe(true);
    expect(next.find(row => row.name === 'Big')?.expanded).toBe(false);
    expect(next.filter(row => row.depth === 1).every(row => row.id.startsWith('/f:c/'))).toBe(true);
    // a command row opens the programs under it
    const kind = start.find(row => row.depth === 1 && row.children > 0) as { id: string };
    const deeper = buildSankeyTree(pack, startFilters(), new Set(), new Set([kind.id]));
    expect(deeper.some(row => row.depth === 2)).toBe(true);

    widthOf(390);
    const { view, toggles } = await render({ from: pack, look: 'list' });
    const button = view.container.querySelector('[data-sankey-toggle]') as HTMLElement;
    expect(button.getAttribute('aria-expanded')).toBe('true');
    await interact(() => button.click());
    expect(toggles).toEqual([button.getAttribute('data-sankey-toggle') as string]);
    const closed = view.container.querySelector('[data-sankey-list] li[data-depth="0"] [aria-expanded="false"]');
    expect(closed).not.toBeNull();
    await view.unmount();
  });

  it('measures its box once, so the chart has the width of its box when a kind is brought back after an empty first draw', async () => {
    widthOf(1000);
    const none = { kinds: new Set(rows.map(each => each.kind)), commands: new Set<string>() };
    function Bring() {
      const [left, setLeft] = useState<Filters>(none);
      return (
        <>
          <button data-bring="" onClick={() => setLeft(startFilters())} type="button">
            bring back
          </button>
          <SankeyView
            filters={null}
            graph={buildSankey(inputs, left)}
            look="diagram"
            onLook={() => undefined}
            listShown={false}
            onListShown={() => undefined}
            onShowInList={() => undefined}
            onToggleParent={() => undefined}
            onToggleRow={() => undefined}
            rows={buildSankeyTree(inputs, left)}
            scope={undefined}
          />
        </>
      );
    }
    const view = await mount(<Bring />);
    expect(view.container.querySelector('[data-sankey-empty]')).not.toBeNull();
    expect(view.container.querySelector('svg')).toBeNull();
    await interact(() => (view.container.querySelector('[data-bring]') as HTMLElement).click());
    expect(view.container.querySelector('[data-sankey-empty]')).toBeNull();
    expect(view.container.querySelector('svg')?.getAttribute('width')).toBe('1000');
    await view.unmount();
  });

  it('says a name and, under it, its time and share, when there is room', async () => {
    widthOf(1000);
    const { view } = await render({ look: 'diagram' });
    const labels = [...view.container.querySelectorAll('.fy-sk-label')];
    expect(labels.length).toBeGreaterThan(2);
    const figures = [...view.container.querySelectorAll('.fy-sk-figures-svg')].map(each => each.textContent ?? '');
    expect(figures.length).toBeGreaterThan(0);
    for (const text of figures) expect(text).toMatch(/^\d.* · \d+%$/);
    // the last level has its words too
    const last = buildSankey(inputs, startFilters()).columns.at(-1) ?? [];
    const names = labels.map(label => label.firstChild?.textContent ?? '');
    expect(last.some(node => names.includes(node.name))).toBe(true);
    await view.unmount();
  });

  it('gives a phone diagram labels, cut before the next one, and none where there is no room', async () => {
    widthOf(390);
    const { view } = await render({ look: 'diagram' });
    const names = [...view.container.querySelectorAll('.fy-sk-label')].map(
      label => label.firstChild?.textContent ?? '',
    );
    expect(names.length).toBeGreaterThan(0);
    for (const name of names) expect(name.length).toBeLessThanOrEqual(62);
    // a name cut short ends in an ellipsis
    for (const name of names) if (name.endsWith('…')) expect(name.length).toBeGreaterThan(1);
    await view.unmount();
  });

  it('follows a node: its path stays, the rest fades, one line says it, and a second tap or Escape lets go', async () => {
    widthOf(1000);
    const { view } = await render({ from: pack3, look: 'diagram' });
    const graph = buildSankey(pack3, startFilters());
    const faded = () => view.container.querySelectorAll('[data-faded]').length;
    const readout = () => view.container.querySelector('[data-sankey-readout]')?.textContent;
    expect(faded()).toBe(0);
    const kind = graph.columns[1]?.find(node => node.kind === 'build');
    if (kind === undefined) throw new Error('no node');
    const node = view.container.querySelector(`[data-node="${kind.id}"]`) as HTMLElement;
    const tap = () => interact(() => node.dispatchEvent(new MouseEvent('click', { bubbles: true })));
    await tap();
    expect(faded()).toBeGreaterThan(0);
    expect(readout()).toBe(pickSentence(graph, { node: kind.id }));
    expect(node.hasAttribute('data-active')).toBe(true);
    // the node itself is not faded
    expect(node.hasAttribute('data-faded')).toBe(false);
    await tap();
    expect(faded()).toBe(0);
    await tap();
    expect(faded()).toBeGreaterThan(0);
    await interact(() => pressKey(node, 'Escape'));
    expect(faded()).toBe(0);
    expect(readout()).toContain('Tap or focus a node');
    // Enter and Space follow it as well
    await interact(() => pressKey(node, 'Enter'));
    expect(faded()).toBeGreaterThan(0);
    await interact(() => pressKey(node, ' '));
    expect(faded()).toBe(0);
    await view.unmount();
  });

  it('follows a flow too, by a tap or a pointer', async () => {
    widthOf(1000);
    const { view } = await render({ from: pack3, look: 'diagram' });
    const link = view.container.querySelector('[data-flow]') as Element;
    await interact(() => link.dispatchEvent(new PointerEvent('pointerover', { bubbles: true })));
    expect(view.container.querySelector('[data-sankey-readout]')?.textContent).toContain(' to ');
    await interact(() => link.dispatchEvent(new PointerEvent('pointerout', { bubbles: true })));
    expect(view.container.querySelectorAll('[data-faded]').length).toBe(0);
    await interact(() => link.dispatchEvent(new MouseEvent('click', { bubbles: true })));
    expect(view.container.querySelectorAll('[data-faded]').length).toBeGreaterThan(0);
    expect(view.container.querySelectorAll('[data-on]').length).toBeGreaterThan(0);
    await interact(() => link.dispatchEvent(new MouseEvent('click', { bubbles: true })));
    expect(view.container.querySelectorAll('[data-faded]').length).toBe(0);
    await view.unmount();
  });

  it('closes an opened column again, in the diagram and in the list', async () => {
    widthOf(1000);
    const crowded: SankeyInput[] = [
      {
        ferret: undefined,
        name: 'This ferret',
        rows: Array.from({ length: 20 }, (_, n) => ({
          kind: 'command' as const,
          waiting: false,
          tool: `tool${String(n).padStart(2, '0')}`,
          ms: 100 + n,
          count: 1,
        })),
      },
    ];
    const closed = await render({ from: crowded, look: 'diagram' });
    expect(closed.view.container.querySelector('.fy-sk-close')).toBeNull();
    await closed.view.unmount();
    const { view, parents } = await render({
      from: crowded,
      look: 'diagram',
      openParents: new Set(['/k:command']),
    });
    const details = view.container.querySelector('details.fy-fl-table') as HTMLDetailsElement;
    await interact(() => {
      details.open = true;
      details.dispatchEvent(new Event('toggle'));
    });
    const fewer = [...view.container.querySelectorAll('[data-sankey-list] button.tm-link')].find(
      each => each.textContent === 'Show fewer',
    ) as HTMLElement;
    await interact(() => fewer.click());
    expect(parents).toEqual(['/k:command']);
    await view.unmount();
  });

  it('follows only what is still in the picture: a pick that a filter takes away lights nothing and fades nothing, and nothing is moved', async () => {
    widthOf(1000);
    function Filtering() {
      const [left, setLeft] = useState<Filters>(startFilters());
      return (
        <>
          <button data-leave="" onClick={() => setLeft(withKind(left, 'build', false))} type="button">
            leave out
          </button>
          <SankeyView
            filters={null}
            graph={buildSankey(inputs, left)}
            listShown={false}
            look="diagram"
            onListShown={() => undefined}
            onLook={() => undefined}
            onShowInList={() => undefined}
            onToggleParent={() => undefined}
            onToggleRow={() => undefined}
            rows={buildSankeyTree(inputs, left)}
            scope={undefined}
          />
        </>
      );
    }
    const view = await mount(<Filtering />);
    const build = view.container.querySelector('[data-node="k:build"]') as HTMLElement;
    build.focus();
    await interact(() => build.dispatchEvent(new MouseEvent('click', { bubbles: true })));
    expect(view.container.querySelector('[data-following]')).not.toBeNull();
    expect(view.container.querySelectorAll('[data-faded]').length).toBeGreaterThan(0);
    await interact(() => (view.container.querySelector('[data-leave]') as HTMLElement).click());
    // the node is gone: nothing is followed, nothing is faded, the readout is the plain one
    expect(view.container.querySelector('[data-node="k:build"]')).toBeNull();
    expect(view.container.querySelector('[data-following]')).toBeNull();
    expect(view.container.querySelectorAll('[data-faded]').length).toBe(0);
    expect(view.container.querySelector('[data-sankey-readout]')?.textContent).toBe(
      'Tap or focus a node or a flow to follow it.',
    );
    // the focus is not moved to any node: nothing was picked
    expect((document.activeElement as HTMLElement | null)?.closest('[data-node]') ?? null).toBeNull();
    await view.unmount();
  });

  it('puts every word inside the picture, for one ferret and a pack, from 320 to 1280 px', async () => {
    for (const width of [320, 390, 559, 560, 700, 1280]) {
      for (const from of [inputs, pack3]) {
        widthOf(width);
        const { view } = await render({ from, look: 'diagram' });
        const svg = view.container.querySelector('svg') as SVGSVGElement;
        const [, , boxW, boxH] = (svg.getAttribute('viewBox') ?? '0 0 0 0').split(' ').map(Number) as [
          number,
          number,
          number,
          number,
        ];
        for (const text of svg.querySelectorAll('text')) {
          const x = Number(text.getAttribute('x'));
          // the groups of the picture are moved down by the room kept for the words over it
          const shift = Number(
            /translate\(0 (\d+(?:\.\d+)?)\)/.exec(text.closest('g[transform]')?.getAttribute('transform') ?? '')?.[1] ??
              0,
          );
          const y = Number(text.getAttribute('y')) + shift;
          expect(x).toBeGreaterThanOrEqual(0);
          expect(x).toBeLessThanOrEqual(boxW);
          // the middle of a line of text is inside the box: its top is a little above it
          expect(y - 7).toBeGreaterThanOrEqual(-0.5);
          expect(y + 7).toBeLessThanOrEqual(boxH + 0.5);
          // a name drawn left of its x does not run past the right edge
          const name = [...text.childNodes].find(child => child.nodeType === 3)?.textContent ?? '';
          expect(x + name.length * 6.4).toBeLessThanOrEqual(boxW + 1);
        }
        await view.unmount();
      }
    }
  });

  it('runs top to bottom on a phone, the list first and the diagram one tap away', async () => {
    widthOf(390);
    const first = await render();
    expect(first.view.container.querySelector('[data-sankey-list]')).not.toBeNull();
    expect(first.view.container.querySelector('svg')).toBeNull();
    // which one is on is shown like the other switches: the chosen segment is checked
    const list = first.view.container.querySelector('[data-segment="list"]') as HTMLElement;
    const diagramButton = first.view.container.querySelector('[data-segment="diagram"]') as HTMLElement;
    expect(list.getAttribute('aria-checked')).toBe('true');
    expect(diagramButton.getAttribute('aria-checked')).toBe('false');
    await interact(() => diagramButton.click());
    // the one that is on does nothing when it is pressed again
    await interact(() => list.click());
    expect(first.looks).toEqual(['diagram']);
    await first.view.unmount();

    const diagram = await render({ look: 'diagram' });
    // no heading lies on the flows: one line over the picture says the levels, once
    expect(diagram.view.container.querySelectorAll('.fy-sk-head').length).toBe(0);
    expect(diagram.view.container.querySelector('[data-sankey-levels]')?.textContent).toBe(
      'Top to bottom: kind of work, type of command, program or tool.',
    );
    expect(diagram.view.container.querySelector('svg')).not.toBeNull();
    // the kinds say their short word over their bars; the long words are not on the picture
    const words = [...diagram.view.container.querySelectorAll('[data-node] text')].map(text => text.textContent);
    expect(words).toContain('Build');
    expect(words).not.toContain('Builds and tests here');
    await diagram.view.unmount();
  });

  it('says the ferrets side by side, once, in the line over the picture', () => {
    const pack = buildSankey(
      [
        { ferret: 'a', name: 'Lead', rows },
        { ferret: 'b', name: 'Helper', rows },
      ],
      startFilters(),
    );
    expect(introLine(pack)).toContain('2 ferrets side by side');
    expect(nodeSentence(pack, pack.columns[0]?.[0] as never)).not.toContain('ferret time');
  });
});

describe('the Time page with the Sankey', () => {
  const ROUTE = 'GET /v1/ferrets/:ferretId/time';
  const open = async () => {
    const client = fakeClient({
      [ROUTE]: (call: { query?: Readonly<Record<string, string>> | undefined }) => {
        const base = timeAnalysis();
        return call.query?.breakdown === '1' ? base : (({ breakdown: _sum, ...rest }) => rest)(base);
      },
    });
    const view = await mount(<TimePanel client={client} subject={FERRET} />);
    await clock.wait(20);
    return { client, view };
  };

  it('starts closed and reads nothing, then asks for the exact sum only while it is open', async () => {
    const { client, view } = await open();
    const fold = view.container.querySelector('[data-fold="sankey"]') as Element;
    expect(fold.querySelector('[data-fold-summary]')?.textContent).not.toBe('');
    expect(fold.querySelector('[data-sankey]')).toBeNull();
    expect(client.calls.every(call => call.query?.breakdown === undefined)).toBe(true);
    await interact(() => (fold.querySelector('[data-fold-toggle]') as HTMLElement).click());
    await clock.wait(20);
    expect(client.calls.at(-1)?.query?.breakdown).toBe('1');
    expect(view.container.querySelector('[data-sankey-scope]')?.textContent).toContain(
      'Covers the whole time, not the part you zoomed to.',
    );
    expect(view.container.querySelectorAll('[data-node]').length).toBeGreaterThan(3);
    // the section has its own Filter button, on the page's one state: ticking a kind off here takes it out of the flows and says so
    const here = fold.querySelector('[data-flame-filter-button]') as HTMLElement;
    expect(here).not.toBeNull();
    await interact(() => here.click());
    await interact(() => (fold.querySelector('[data-flame-kind="you"]') as HTMLInputElement).click());
    expect(fold.querySelector('[data-sankey-scope]')?.textContent).toContain('waiting for you');
    await interact(() => (fold.querySelector('[data-flame-kind="you"]') as HTMLInputElement).click());
    await interact(() => here.click());
    // the same state is the flame chart's: ticking a kind off there takes it out of the flows too
    const before = view.container.querySelectorAll('[data-node]').length;
    await openSection(view.container, 'timeline');
    await interact(() => (view.container.querySelector('[data-flame-filter-button]') as HTMLElement).click());
    await interact(() => (view.container.querySelector('[data-flame-kind="you"]') as HTMLInputElement).click());
    expect(view.container.querySelectorAll('[data-node]').length).toBeLessThan(before);
    await interact(() => (fold.querySelector('[data-fold-toggle]') as HTMLElement).click());
    await clock.wait(20);
    expect(client.calls.at(-1)?.query?.breakdown).toBeUndefined();
    await view.unmount();
  });

  it('over a pack, says the ferrets run side by side, and asks the pack for the sum only while open', async () => {
    const client = fakeClient({
      'GET /v1/ferrets/:ferretId/time': () => ({ ...timeAnalysis(), helpers: 5 }),
      'GET /v1/ferrets/:ferretId/time/pack': (call: { query?: Readonly<Record<string, string>> | undefined }) => {
        const pack = richPack();
        return call.query?.breakdown === '1'
          ? pack
          : { ...pack, lanes: pack.lanes.map(({ breakdown: _sum, ...lane }) => lane) };
      },
    });
    const view = await mount(<TimePanel client={client} subject={FERRET} />);
    await clock.wait(20);
    const pack = [...view.container.querySelectorAll('[role="radio"], button')].find(
      each => each.textContent === 'Pack',
    ) as HTMLElement;
    await interact(() => pack.click());
    await clock.wait(20);
    const packCalls = () => client.calls.filter(call => call.route.endsWith('/time/pack'));
    expect(packCalls().every(call => call.query?.breakdown === undefined)).toBe(true);
    const fold = view.container.querySelector('[data-fold="pack-sankey"]') as Element;
    expect(fold.querySelector('[data-sankey]')).toBeNull();
    await interact(() => (fold.querySelector('[data-fold-toggle]') as HTMLElement).click());
    await clock.wait(20);
    expect(packCalls().at(-1)?.query?.breakdown).toBe('1');
    expect(view.container.querySelector('[data-sankey-scope]')?.textContent).toContain('ferrets side by side');
    expect(view.container.querySelectorAll('[data-node]').length).toBeGreaterThan(6);
    await view.unmount();
  });
});
