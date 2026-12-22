import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { interact, mount, pressKey } from '@ferretry/app/testing';
import { startFilters, withKind } from '../../../app/features/time/flame-model.ts';
import { buildSankey, type SankeyInput } from '../../../app/features/time/sankey-model.ts';
import { nodeReadout, SankeyView, type SankeyLook } from '../../../app/features/time/sankey-view.tsx';
import { TimePanel } from '../../../app/features/time/time-panel.tsx';
import { fakeClient } from './support/client.ts';
import { pageClock } from './support/page-clock.ts';
import { FERRET, timeAnalysis } from './support/time-analysis.ts';
import { breakdownOfSpans, richPack, richSpans } from './support/time-rich.ts';

const clock = pageClock();
const rows = breakdownOfSpans(richSpans().main);
const inputs: readonly SankeyInput[] = [{ ferret: undefined, name: 'This ferret', rows }];
const graphOf = (left = startFilters(), open: ReadonlySet<number> = new Set()) => buildSankey(inputs, left, open);

const realRect = Element.prototype.getBoundingClientRect;
const widthOf = (px: number): void => {
  Element.prototype.getBoundingClientRect = function () {
    return { x: 0, y: 0, top: 0, left: 0, right: px, bottom: 100, width: px, height: 100, toJSON: () => ({}) };
  };
};
beforeEach(() => globalThis.localStorage?.clear());
afterEach(() => {
  Element.prototype.getBoundingClientRect = realRect;
});

const render = async (props: { look?: SankeyLook | undefined; graph?: ReturnType<typeof graphOf> } = {}) => {
  const looks: SankeyLook[] = [];
  const opened: number[] = [];
  const view = await mount(
    <SankeyView
      graph={props.graph ?? graphOf()}
      look={props.look}
      onLook={look => looks.push(look)}
      onOpen={column => opened.push(column)}
      open={new Set()}
      scope="Covers the whole time."
    />,
  );
  return { view, looks, opened };
};

describe('the sankey view', () => {
  it('draws a node for each name, says each in words, and says what it covers', async () => {
    const { view } = await render();
    const graph = graphOf();
    expect(view.container.querySelector('[data-sankey-scope]')?.textContent).toBe('Covers the whole time.');
    const nodes = [...view.container.querySelectorAll('[data-node]')];
    expect(nodes.length).toBe(graph.columns.flat().length);
    const first = graph.columns[1]?.[0];
    if (first === undefined) throw new Error('no node');
    expect(view.container.querySelector(`[data-node="${first.id}"]`)?.getAttribute('aria-label')).toBe(
      nodeReadout(graph, first),
    );
    expect(view.container.querySelectorAll('[data-sankey-list] li').length).toBe(0);
    expect(view.container.querySelectorAll('.fy-sk-cols span').length).toBe(4);
    expect(view.container.querySelector('[data-sankey-left-out]')?.textContent).toContain('Left out:');
    // the readout follows focus, and clears again
    const node = view.container.querySelector(`[data-node="${first.id}"]`) as Element;
    await interact(() => node.dispatchEvent(new FocusEvent('focusin', { bubbles: true })));
    await interact(() => (node as HTMLElement).focus());
    expect(view.container.querySelector('[data-sankey-readout]')?.textContent).toBe(nodeReadout(graph, first));
    await interact(() => (node as HTMLElement).blur());
    expect(view.container.querySelector('[data-sankey-readout]')?.textContent).toContain('Point at a flow');
    await interact(() => node.dispatchEvent(new PointerEvent('pointerover', { bubbles: true })));
    await view.unmount();
  });

  it('reads the same facts as a list, under the diagram', async () => {
    const { view } = await render();
    const details = view.container.querySelector('details.fy-fl-table') as HTMLDetailsElement;
    await interact(() => {
      details.open = true;
      details.dispatchEvent(new Event('toggle'));
    });
    const graph = graphOf();
    const items = view.container.querySelectorAll('[data-sankey-list] li');
    expect(items.length).toBe(graph.columns.flat().length);
    expect(view.container.querySelector('[data-sankey-list]')?.textContent).toContain('This ferret');
    await view.unmount();
  });

  it('says so when everything is left out', async () => {
    const none = buildSankey(inputs, { kinds: new Set(rows.map(row => row.kind)), commands: new Set() });
    const { view } = await render({ graph: none });
    expect(view.container.querySelector('[data-sankey-empty]')?.textContent).toContain('everything is left out');
    await view.unmount();
  });

  it('opens a column of "N more" on a tap or Enter', async () => {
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
    const graph = buildSankey(crowded, withKind(startFilters(), 'idle', true));
    const { view, opened } = await render({ graph });
    const more = view.container.querySelector('[data-node="more:2"]') as Element;
    expect(more.getAttribute('aria-label')).toContain('9 more');
    await interact(() => more.dispatchEvent(new MouseEvent('click', { bubbles: true })));
    await interact(() => pressKey(more, 'Enter'));
    await interact(() => pressKey(more, ' '));
    await interact(() => pressKey(more, 'a'));
    expect(opened).toEqual([2, 2, 2]);
    // a node that is not a "more" opens nothing
    const plain = view.container.querySelector('[data-node="k:command"]') as Element;
    await interact(() => plain.dispatchEvent(new MouseEvent('click', { bubbles: true })));
    await interact(() => pressKey(plain, 'Enter'));
    expect(opened.length).toBe(3);
    await view.unmount();
  });

  it('runs top to bottom on a phone, with a list to choose', async () => {
    widthOf(390);
    const { view, looks } = await render();
    expect(view.container.querySelector('[data-sankey-order]')?.textContent).toBe(
      'Top to bottom: Ferrets, then Kind of work, then Command or tool, then Program.',
    );
    expect(view.container.querySelector('.fy-sk-cols')).toBeNull();
    const buttons = [...view.container.querySelectorAll('.fy-fl-modes button')] as HTMLElement[];
    expect(buttons.map(button => button.textContent)).toEqual(['Diagram', 'List']);
    expect(view.container.querySelector('[data-sankey-list]')).toBeNull();
    await interact(() => buttons[1]?.click());
    await interact(() => buttons[0]?.click());
    expect(looks).toEqual(['list', 'diagram']);
    await view.unmount();

    const list = await render({ look: 'list' });
    const items = list.view.container.querySelectorAll('[data-sankey-list] li');
    expect(items.length).toBe(graphOf().columns.flat().length);
    expect(list.view.container.querySelector('svg')).toBeNull();
    await list.view.unmount();
  });

  it('opens a column from the list, and goes back to the largest', async () => {
    widthOf(390);
    const crowded: SankeyInput[] = [
      {
        ferret: undefined,
        name: 'This ferret',
        rows: Array.from({ length: 20 }, (_, n) => ({
          kind: 'command' as const,
          waiting: n === 0,
          tool: `tool${String(n).padStart(2, '0')}`,
          ms: 100 + n,
          count: 1,
        })),
      },
    ];
    const folded = buildSankey(crowded, startFilters());
    const opened: number[] = [];
    const view = await mount(
      <SankeyView
        graph={folded}
        look="list"
        onLook={() => {}}
        onOpen={column => opened.push(column)}
        open={new Set()}
        scope="x"
      />,
    );
    await interact(() => (view.container.querySelector('[data-sankey-list] button') as HTMLElement).click());
    expect(opened).toEqual([2]);
    await view.unmount();
    const open = buildSankey(crowded, startFilters(), new Set([2]));
    const back = await mount(
      <SankeyView
        graph={open}
        look="list"
        onLook={() => {}}
        onOpen={column => opened.push(column)}
        open={new Set([2])}
        scope="x"
      />,
    );
    const button = [...back.container.querySelectorAll('[data-sankey-list] button')].find(each =>
      each.textContent?.startsWith('Show the largest'),
    ) as HTMLElement;
    await interact(() => button.click());
    expect(opened).toEqual([2, 2]);
    await back.unmount();
  });

  it('says a pack is ferret time, longer than the clock', () => {
    const pack = buildSankey(
      [
        { ferret: 'a', name: 'Lead', rows },
        { ferret: 'b', name: 'Helper', rows },
      ],
      startFilters(),
    );
    expect(nodeReadout(pack, pack.columns[0]?.[0] as never)).toContain('of the ferret time');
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
    expect(view.container.querySelector('[data-sankey-scope]')?.textContent).toBe(
      'Covers the whole time, not the part you zoomed to.',
    );
    expect(view.container.querySelectorAll('[data-node]').length).toBeGreaterThan(3);
    // the filters are the page's own: ticking a kind off takes it out of the flows too
    const before = view.container.querySelectorAll('[data-node]').length;
    await interact(() => (view.container.querySelector('[data-flame-kind="you"]') as HTMLInputElement).click());
    expect(view.container.querySelectorAll('[data-node]').length).toBeLessThan(before);
    await interact(() => (fold.querySelector('[data-fold-toggle]') as HTMLElement).click());
    await clock.wait(20);
    expect(client.calls.at(-1)?.query?.breakdown).toBeUndefined();
    await view.unmount();
  });

  it('over a pack, says it is ferret time, longer than the clock, and asks the pack for the sum only while open', async () => {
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
    expect(view.container.querySelector('[data-sankey-scope]')?.textContent).toContain(
      'ferret time, longer than the clock',
    );
    expect(view.container.querySelectorAll('[data-node]').length).toBeGreaterThan(6);
    await view.unmount();
  });
});
