import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { act, type ComponentType } from 'react';
import type { PackEvents, PackRow, PackTable } from '../../../../contract/index.ts';
import { type Mounted, mount } from '../../support/dom.ts';
import {
  bigPack,
  hiddenPack,
  pendingPack,
  usageOffPack,
  zeroPack,
  INES,
  MARA,
  mockupEvents,
  mockupPack,
  readingPack,
  ODO,
  PACK_NOW,
  TOBI,
  WREN,
} from '../../support/pack-fixtures.ts';
import { mockUi, sidePanelRequests, testClock } from '../../support/ui-doubles.tsx';
import { steeredClock } from '../../support/timers.ts';

mockUi();
const { membersOf, depthsOf, totalsOf, treeOf } = await import('../../../../app/lib/pack-model.ts');
const { PackLedger, missingReasons } = await import('../../../../app/features/pack-tree/pack-ledger.tsx');
const { LastReported } = await import('../../../../app/features/pack-tree/last-reported.tsx');
const { StateLog } = await import('../../../../app/features/pack-tree/state-log.tsx');
const { PhoneList } = await import('../../../../app/features/pack-tree/phone-list.tsx');
const { ReportSheet } = await import('../../../../app/features/pack-tree/report-sheet.tsx');
const { TreeCanvas } = await import('../../../../app/features/pack-tree/tree-canvas.tsx');
const { createPanel } = await import('../../../../app/views/pack-panel.tsx');
const { createPanel: createRowPanel } = await import('../../../../app/views/pack-row-panel.tsx');

let view: Mounted | null = null;
afterEach(async () => {
  await view?.unmount();
  view = null;
  testClock.impl = steeredClock(PACK_NOW);
});
beforeEach(() => {
  testClock.impl = steeredClock(PACK_NOW);
  sidePanelRequests.length = 0;
});

/** The panels are `AppComponent`s (a function the shell draws); a test draws them as plain React components. */
const draw = (component: unknown) => component as ComponentType<{ subject?: string }>;
const drawRow = (component: unknown) => component as ComponentType<Record<string, unknown>>;

const members = membersOf(mockupPack());
const depths = depthsOf(members);
const totals = totalsOf(members);
const click = async (element: Element | null): Promise<void> => {
  await act(async () => {
    (element as HTMLElement).click();
  });
};

describe('the ledger', () => {
  it('lists every ferret with its figures and a totals row', async () => {
    view = await mount(
      <PackLedger
        compact={false}
        depths={depths}
        hiddenEnded={0}
        members={members}
        onOpen={() => {}}
        totals={totals}
      />,
    );
    const text = view.container.textContent ?? '';
    for (const word of [
      'mara',
      'tobi',
      'Opus 5.5',
      '#3874 · CI failing',
      '7.97M',
      '93%',
      '81%',
      '$8.83',
      '$19.53',
      '29',
    ])
      expect(text).toContain(word);
    expect(view.container.querySelectorAll('[data-pack-row]')).toHaveLength(5);
    // Nothing is missing or only a floor; the one note says what the ~ on a ferret still at work means.
    expect(view.container.querySelector('[data-pack-ledger-note]')?.textContent).toBe(
      'Cost: ~ the cost so far, still at work',
    );
    expect(view.container.querySelector('[data-pack-row="f-tobi"] [data-cost]')?.textContent).toBe('~$5.98');
    expect(view.container.querySelector('[data-pack-row="f-odo"] [data-cost]')?.textContent).toBe('$0.70');
  });
  it('keeps four columns and plain names when narrow, and opens a ferret’s chat from its name when wide', async () => {
    const opened: string[] = [];
    view = await mount(
      <PackLedger
        compact
        depths={depths}
        hiddenEnded={0}
        members={members}
        onOpen={id => opened.push(id)}
        totals={totals}
      />,
    );
    expect(view.container.querySelectorAll('thead th')).toHaveLength(4);
    expect(view.container.querySelectorAll('[data-pack-row] button')).toHaveLength(0);
    await view.render(
      <PackLedger
        compact={false}
        depths={depths}
        hiddenEnded={0}
        members={members}
        onOpen={id => opened.push(id)}
        totals={totals}
      />,
    );
    await click(view.container.querySelector('[data-pack-row="f-tobi"] button'));
    expect(opened).toEqual(['f-tobi']);
  });
  it('says why a price is missing, and that the total is a floor', async () => {
    const unpriced = [
      {
        ...TOBI,
        spend: {
          ...(TOBI.spend as NonNullable<PackRow['spend']>),
          costUsd: undefined,
          costWhy: 'Usage is off, so nothing here is priced.',
        },
      },
      { ...INES, spend: undefined, spendWhy: 'Its harness cannot be asked for usage.' },
    ];
    const rows = [MARA, ...unpriced];
    view = await mount(
      <PackLedger
        compact={false}
        depths={depthsOf(rows)}
        hiddenEnded={3}
        members={rows}
        onOpen={() => {}}
        totals={totalsOf(rows)}
      />,
    );
    const note = view.container.querySelector('[data-pack-ledger-note]')?.textContent ?? '';
    expect(note).toContain('is a floor: 2 of 3 ferrets have no complete price');
    expect(note).toContain('1 have no token reading');
    expect(note).toContain('Usage is off');
    expect(view.container.querySelector('[data-pack-total]')?.textContent).toContain('3 ended not counted');
    expect(view.container.querySelectorAll('.fy-pk-na').length).toBeGreaterThan(0);
    expect(missingReasons(rows)).toHaveLength(2);
    expect(missingReasons([{ ...TOBI, spend: undefined, spendWhy: undefined }])).toEqual([
      'tobi: No cost was read for this ferret.',
    ]);
    // One sentence for many ferrets is one line that names the first few.
    const many = ['a', 'b', 'c', 'd', 'e'].map(name => ({
      ...TOBI,
      id: name,
      name,
      spend: undefined,
      spendWhy: 'Queued.',
    }));
    expect(missingReasons(many)).toEqual(['a, b and 3 more: Queued.']);
    expect(missingReasons(many.slice(0, 2))).toEqual(['a, b: Queued.']);
  });
  it('marks token totals as a floor when a session is unread or part-read, and leaves the explaining to the list above when it has one', async () => {
    const rows = membersOf(readingPack());
    const drawn = (explained: boolean) => (
      <PackLedger
        compact={false}
        depths={depthsOf(rows)}
        explained={explained}
        hiddenEnded={0}
        members={rows}
        onOpen={() => {}}
        totals={totalsOf(rows)}
      />
    );
    view = await mount(drawn(false));
    const total = view.container.querySelector('[data-pack-total]')?.textContent ?? '';
    expect(total).toMatch(/≥\d+.*≥/u);
    expect(view.container.querySelector('[data-pack-ledger-note] .fy-pk-reasons li')?.textContent).toContain(
      'tobi: Usage has not read this session yet',
    );
    await view.render(drawn(true));
    expect(view.container.querySelector('[data-pack-ledger-note]')?.textContent).toContain('is a floor');
    expect(view.container.querySelector('[data-pack-ledger-note] .fy-pk-reasons')).toBeNull();
  });
  it('pages a long list and says how many are held back', async () => {
    const big = membersOf(bigPack(60, 300));
    view = await mount(
      <PackLedger
        compact={false}
        depths={depthsOf(big)}
        hiddenEnded={0}
        members={big}
        onOpen={() => {}}
        totals={totalsOf(big)}
      />,
    );
    expect(view.container.querySelectorAll('[data-pack-row]')).toHaveLength(60);
    expect(view.container.querySelector('[data-pack-held="ledger"]')?.textContent).toContain(
      '301 more ferrets not shown',
    );
    await click(view.container.querySelector('[data-pack-held="ledger"] button'));
    expect(view.container.querySelectorAll('[data-pack-row]')).toHaveLength(120);
  });
});

describe('last reported and state changes', () => {
  it('lists the newest report first and marks a ferret that needs you', async () => {
    view = await mount(<LastReported members={members} nowMs={PACK_NOW} />);
    const names = [...view.container.querySelectorAll('li .fy-pk-name')].map(node => node.textContent);
    expect(names).toEqual(['tobi', 'mara', 'wren', 'ines', 'odo']);
    expect(view.container.querySelector('[data-needs]')?.textContent).toContain('wren');
    expect(view.container.textContent).toContain('1h ago');
  });
  it('bounds the feed and says so; says why it is empty', async () => {
    const big = membersOf(bigPack(60, 0));
    view = await mount(<LastReported members={big} nowMs={PACK_NOW} />);
    expect(view.container.querySelectorAll('li')).toHaveLength(12);
    expect(view.container.textContent).toContain('more reports not shown');
    await view.render(<LastReported members={[]} nowMs={PACK_NOW} />);
    expect(view.container.textContent).toContain('has reported yet');
  });
  it('shows the log with its own times, bounded, and says why it is missing', async () => {
    const events: PackEvents = { ...mockupEvents(), total: 40 };
    view = await mount(<StateLog nowMs={PACK_NOW} read={{ kind: 'ready', events }} />);
    expect(view.container.querySelectorAll('li')).toHaveLength(9);
    expect(view.container.textContent).toContain('tobi’s #3874: CI failing');
    expect(view.container.textContent).toContain('33 more changes not shown');
    // What has no time of its own is said as a present-tense line under "Right now", with no time beside it.
    const now = view.container.querySelector('[data-pack-status]');
    expect([...(now?.querySelectorAll('li') ?? [])].map(item => item.textContent)).toEqual([
      'wren is waiting on you',
      'tobi’s #3874: CI failing',
    ]);
    expect(now?.querySelector('time')).toBeNull();
    expect(view.container.querySelectorAll('[data-pack-changes] time')).toHaveLength(7);
    await view.render(
      <StateLog
        nowMs={PACK_NOW}
        read={{ kind: 'ready', events: { ...events, events: [], total: 0, statusTotal: 52 } }}
      />,
    );
    expect(view.container.textContent).toContain('50 more lines not shown');
    expect(view.container.textContent).toContain('No change with a known time yet.');
    await view.render(
      <StateLog
        nowMs={PACK_NOW}
        read={{ kind: 'ready', events: { ...events, events: [], total: 0, status: [], statusTotal: 0 } }}
      />,
    );
    expect(view.container.textContent).toContain('Nothing has changed');
    await view.render(<StateLog nowMs={PACK_NOW} read={{ kind: 'failed', message: 'This machine did not answer.' }} />);
    expect(view.container.querySelector('[role="alert"]')?.textContent).toContain('could not be read');
    await view.render(<StateLog nowMs={PACK_NOW} read={{ kind: 'loading' }} />);
    expect(view.container.textContent).toContain('Reading');
  });
});

describe('the phone list', () => {
  const list = (onOpen: (id: string) => void, onReport: (id: string) => void, set = members) => (
    <PhoneList depths={depthsOf(set)} members={set} onOpen={onOpen} onReport={onReport} />
  );
  it('indents by depth, shows a question under a ferret that needs you, and replies by opening its chat', async () => {
    const opened: string[] = [];
    view = await mount(
      list(
        id => opened.push(id),
        () => {},
      ),
    );
    expect(view.container.querySelectorAll('[data-pack-row]')).toHaveLength(5);
    expect((view.container.querySelector('[data-pack-row="f-wren"]') as HTMLElement).style.paddingLeft).toBe('28px');
    expect(view.container.querySelector('[data-pack-row="f-wren"] .fy-pk-ask')?.textContent).toContain(
      'I need your call',
    );
    expect(view.container.querySelector('[data-pack-row="f-tobi"] .fy-pk-ask')).toBeNull();
    await click(
      [...view.container.querySelectorAll('[data-pack-row="f-wren"] button')].find(
        node => node.textContent === 'Reply',
      ) ?? null,
    );
    expect(opened).toEqual(['f-wren']);
  });
  it('opens the chat on a tap and the last report on a long press, never both', async () => {
    const opened: string[] = [];
    const reported: string[] = [];
    view = await mount(
      list(
        id => opened.push(id),
        id => reported.push(id),
      ),
    );
    const main = view.container.querySelector('[data-pack-row="f-tobi"] .fy-pk-prow-main') as HTMLElement;
    await click(main);
    expect(opened).toEqual(['f-tobi']);
    await act(async () => {
      main.dispatchEvent(new window.PointerEvent('pointerdown', { bubbles: true, pointerType: 'touch' }));
      (testClock.impl as ReturnType<typeof steeredClock>).advance(500);
    });
    expect(reported).toEqual(['f-tobi']);
    await click(main);
    expect(opened).toEqual(['f-tobi']);
    await click(main);
    expect(opened).toEqual(['f-tobi', 'f-tobi']);
  });
  it('treats a short press, a moved finger and a secondary mouse button as no long press; right-click and the menu key show the report', async () => {
    const reported: string[] = [];
    view = await mount(
      list(
        () => {},
        id => reported.push(id),
      ),
    );
    const main = view.container.querySelector('[data-pack-row="f-ines"] .fy-pk-prow-main') as HTMLElement;
    const fire = (type: string, init: Record<string, unknown> = {}) =>
      main.dispatchEvent(new window.PointerEvent(type, { bubbles: true, pointerType: 'touch', ...init }));
    await act(async () => {
      fire('pointerdown');
      (testClock.impl as ReturnType<typeof steeredClock>).advance(100);
      fire('pointerup');
      (testClock.impl as ReturnType<typeof steeredClock>).advance(1_000);
      fire('pointerdown');
      fire('pointerout');
      (testClock.impl as ReturnType<typeof steeredClock>).advance(1_000);
      fire('pointerdown');
      fire('pointercancel');
      (testClock.impl as ReturnType<typeof steeredClock>).advance(1_000);
      const secondary = new window.PointerEvent('pointerdown', { bubbles: true });
      Object.defineProperty(secondary, 'pointerType', { value: 'mouse' });
      Object.defineProperty(secondary, 'button', { value: 2 });
      main.dispatchEvent(secondary);
      (testClock.impl as ReturnType<typeof steeredClock>).advance(1_000);
    });
    expect(reported).toEqual([]);
    await act(async () => {
      main.dispatchEvent(new window.MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    });
    expect(reported).toEqual(['f-ines']);
    await act(async () => {
      main.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ContextMenu', bubbles: true }));
      main.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'F10', shiftKey: true, bubbles: true }));
      main.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'a', bubbles: true }));
    });
    expect(reported).toEqual(['f-ines', 'f-ines', 'f-ines']);
  });
  it('pages a long list', async () => {
    const big = membersOf(bigPack(60, 300));
    view = await mount(
      list(
        () => {},
        () => {},
        big,
      ),
    );
    expect(view.container.querySelectorAll('[data-pack-row]')).toHaveLength(60);
    expect(view.container.querySelector('[data-pack-held="list"]')?.textContent).toContain(
      '301 more ferrets not shown',
    );
    await click(view.container.querySelector('[data-pack-held="list"] button'));
    expect(view.container.querySelectorAll('[data-pack-row]')).toHaveLength(120);
  });
});

describe('the last-report sheet', () => {
  it('shows the line with Open chat, and Reply only for a ferret waiting on you', async () => {
    const opened: string[] = [];
    view = await mount(
      <ReportSheet member={WREN} nowMs={PACK_NOW} onClose={() => {}} onOpenChat={id => opened.push(id)} />,
    );
    const shown = view;
    const buttons = () =>
      [...shown.container.querySelectorAll('.fy-pk-sheet-actions button')].map(node => node.textContent);
    expect(buttons()).toEqual(['Open chat', 'Reply']);
    expect(view.container.textContent).toContain('I need your call');
    expect(view.container.textContent).toContain('first 100 characters');
    await click(view.container.querySelectorAll('.fy-pk-sheet-actions button')[1] ?? null);
    expect(opened).toEqual(['f-wren']);
    await view.render(<ReportSheet member={ODO} nowMs={PACK_NOW} onClose={() => {}} onOpenChat={() => {}} />);
    expect(buttons()).toEqual(['Open chat']);
    await view.render(
      <ReportSheet member={{ ...ODO, last: undefined }} nowMs={PACK_NOW} onClose={() => {}} onOpenChat={() => {}} />,
    );
    expect(view.container.textContent).toContain('has not reported yet');
    await view.render(<ReportSheet member={undefined} nowMs={PACK_NOW} onClose={() => {}} onOpenChat={() => {}} />);
    expect(view.container.querySelector('[data-pack-sheet]')).toBeNull();
  });
});

describe('the canvas', () => {
  const tree = treeOf(members);
  const canvas = (extra: Partial<Parameters<typeof TreeCanvas>[0]> = {}, onOpen: (id: string) => void = () => {}) => (
    <TreeCanvas limit={150} nodes={tree.nodes} nowMs={PACK_NOW} onOpen={onOpen} root={tree.root} {...extra} />
  );
  it('draws a card per ferret with its figures, an underline for context, and joins them', async () => {
    view = await mount(canvas());
    expect(view.container.querySelectorAll('[data-pack-node]')).toHaveLength(5);
    expect(view.container.querySelector('svg.fy-pk-links')?.querySelectorAll('path[marker-end]')).toHaveLength(4);
    const tobi = view.container.querySelector('[data-pack-node="f-tobi"]')?.textContent ?? '';
    for (const word of ['tobi', 'Sonnet 5.5', 'Working', '&F11924', '#3874 · CI failing', '$5.98'])
      expect(tobi).toContain(word);
    expect(view.container.querySelector('[data-pack-node="f-wren"]')?.textContent).toContain('no PR');
    expect((view.container.querySelector('[data-pack-node="f-tobi"] .fy-pk-ctx') as HTMLElement).style.width).toBe(
      '84%',
    );
    expect(view.container.querySelector('[data-pack-node="f-mara"]')?.hasAttribute('data-root')).toBe(true);
  });
  it('shows what a ferret last reported while it is hovered or focused, and opens its chat on a click', async () => {
    const opened: string[] = [];
    view = await mount(canvas({}, id => opened.push(id)));
    const wren = view.container.querySelector('[data-pack-node="f-wren"]') as HTMLElement;
    await act(async () => {
      wren.dispatchEvent(new window.PointerEvent('pointerover', { bubbles: true }));
    });
    expect(view.container.querySelector('[data-pack-tip]')?.textContent).toContain('I need your call');
    await act(async () => {
      wren.dispatchEvent(new window.PointerEvent('pointerout', { bubbles: true }));
    });
    expect(view.container.querySelector('[data-pack-tip]')).toBeNull();
    await act(async () => {
      wren.focus();
    });
    expect(view.container.querySelector('[data-pack-tip]')).not.toBeNull();
    await act(async () => {
      wren.blur();
    });
    expect(view.container.querySelector('[data-pack-tip]')).toBeNull();
    await click(wren);
    expect(opened).toEqual(['f-wren']);
  });
  it('pans by dragging and by keys, zooms by buttons, keys and Ctrl-wheel, and fits again', async () => {
    view = await mount(canvas());
    const root = view;
    const frame = view.container.querySelector('[data-pack-canvas]') as HTMLElement;
    const layer = () => root.container.querySelector('.fy-pk-layer') as HTMLElement;
    const before = layer().style.transform;
    const pointer = (type: string, x: number, y: number) =>
      frame.dispatchEvent(new window.PointerEvent(type, { bubbles: true, clientX: x, clientY: y, pointerId: 1 }));
    await act(async () => {
      pointer('pointermove', 5, 5);
      pointer('pointerdown', 10, 10);
      pointer('pointermove', 40, 30);
      pointer('pointerup', 40, 30);
      pointer('pointermove', 90, 90);
    });
    expect(layer().style.transform).not.toBe(before);
    const key = async (name: string) =>
      await act(async () => {
        frame.dispatchEvent(new window.KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true }));
      });
    const scaleNow = () => Number(frame.dataset.scale);
    const start = scaleNow();
    await key('+');
    expect(scaleNow()).toBeGreaterThan(start);
    await key('-');
    await key('-');
    expect(scaleNow()).toBeLessThan(start);
    await key('=');
    for (const name of ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'q']) await key(name);
    await click(view.container.querySelector('[aria-label="Zoom in"]'));
    await click(view.container.querySelector('[aria-label="Zoom out"]'));
    await act(async () => {
      frame.dispatchEvent(
        new window.WheelEvent('wheel', {
          bubbles: true,
          cancelable: true,
          ctrlKey: true,
          deltaY: -100,
          clientX: 50,
          clientY: 50,
        }),
      );
    });
    const zoomed = scaleNow();
    await act(async () => {
      frame.dispatchEvent(new window.WheelEvent('wheel', { bubbles: true, cancelable: true, deltaX: 5, deltaY: 7 }));
    });
    expect(scaleNow()).toBe(zoomed);
    await click([...view.container.querySelectorAll('button')].find(node => node.textContent === 'Fit') ?? null);
    await key('0');
  });
  it('does not start a pan on a card or a control', async () => {
    view = await mount(canvas());
    const layer = view.container.querySelector('.fy-pk-layer') as HTMLElement;
    const before = layer.style.transform;
    const card = view.container.querySelector('[data-pack-node="f-tobi"]') as HTMLElement;
    await act(async () => {
      card.dispatchEvent(
        new window.PointerEvent('pointerdown', { bubbles: true, clientX: 1, clientY: 1, pointerId: 1 }),
      );
      card.dispatchEvent(
        new window.PointerEvent('pointermove', { bubbles: true, clientX: 200, clientY: 200, pointerId: 1 }),
      );
    });
    expect(layer.style.transform).toBe(before);
  });
  it('draws at most its limit and says how many it left out', async () => {
    const big = treeOf(membersOf(bigPack(60, 300)));
    view = await mount(<TreeCanvas limit={150} nodes={big.nodes} nowMs={PACK_NOW} onOpen={() => {}} root={big.root} />);
    expect(view.container.querySelectorAll('[data-pack-node]')).toHaveLength(150);
    expect(view.container.querySelector('[data-pack-held="canvas"]')?.textContent).toContain(
      '211 more ferrets not shown',
    );
  });
  it('draws nothing for an empty tree', async () => {
    view = await mount(
      <TreeCanvas limit={150} nodes={new Map()} nowMs={PACK_NOW} onOpen={() => {}} root={undefined} />,
    );
    expect(view.container.querySelectorAll('[data-pack-node]')).toHaveLength(0);
  });
});

/** A client answering the table and the log, counting every call. */
const client = (table: PackTable | Error, events: PackEvents | Error = mockupEvents()) => {
  const calls: string[] = [];
  return {
    calls,
    call: async (route: string) => {
      calls.push(route);
      const answer = route.endsWith('/pack/events') ? events : table;
      if (answer instanceof Error) throw answer;
      return answer;
    },
  };
};

const withWidth = async (width: number, run: () => Promise<void>): Promise<void> => {
  const original = HTMLElement.prototype.getBoundingClientRect;
  HTMLElement.prototype.getBoundingClientRect = () =>
    ({ width, height: 400, top: 0, left: 0, right: width, bottom: 400, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
  try {
    await run();
  } finally {
    HTMLElement.prototype.getBoundingClientRect = original;
  }
};

const settle = async (): Promise<void> => {
  await act(async () => {
    await new Promise<void>(done => setTimeout(done, 5));
  });
};

describe('the Pack panel', () => {
  it('reads the table and the log once each for the whole pack, and draws every part', async () => {
    const fake = client(mockupPack());
    const Panel = draw(createPanel(fake as never));
    view = await mount(<Panel subject="f-mara" />);
    await settle();
    expect(fake.calls).toEqual(['GET /v1/ferrets/:ferretId/pack', 'GET /v1/ferrets/:ferretId/pack/events']);
    const text = view.container.textContent ?? '';
    for (const word of [
      '5 ferrets',
      '2 working',
      '1 needs you',
      '1 at prompt',
      '1 done',
      '$19.53',
      'Ledger',
      'Last reported',
      'State changes',
      'tobi’s #3874: CI failing',
    ])
      expect(text).toContain(word);
    expect(view.container.querySelector('[data-pack-panel]')?.getAttribute('data-layout')).toBe('wide');
    expect(view.container.querySelectorAll('[data-pack-node]')).toHaveLength(5);
    expect(view.container.querySelector('[data-pack-list]')).toBeNull();
  });
  it('says in the summary and the ledger which ferrets are not shown to this device, and keeps them out of the total', async () => {
    const Panel = draw(createPanel(client(hiddenPack()) as never));
    view = await mount(<Panel subject="f-tobi" />);
    await settle();
    const summary = view.container.querySelector('[data-pack-summary]')?.textContent ?? '';
    expect(summary).toContain('5 ferrets');
    expect(summary).toContain('3 ferrets are not shown to this device and left out of this total');
    expect(summary).toContain('~$7.37');
    expect(view.container.querySelector('[data-pack-ledger-note] [data-pack-hidden]')?.textContent).toContain(
      '3 ferrets are not shown to this device',
    );
    const lead = view.container.querySelector('[data-pack-row="f-mara"] [data-cost-hidden]');
    expect(lead?.textContent).toContain('not shown');
    expect(lead?.getAttribute('title')).toBe('Not shown to this device.');
    expect(view.container.querySelector('[data-pack-row="f-tobi"] [data-cost-hidden]')).toBeNull();
    // They are not "no price yet" either: nothing in the notes calls them unpriced.
    expect(view.container.querySelector('[data-pack-ledger-note]')?.textContent).not.toContain('no complete price');
  });
  it('shows no total, no ≥ and no zero, only the reason, when nothing has been read (cold first load)', async () => {
    const Panel = draw(createPanel(client(pendingPack()) as never));
    view = await mount(<Panel subject="f-mara" />);
    await settle();
    const summary = view.container.querySelector('[data-pack-summary]')?.textContent ?? '';
    expect(summary).toContain('No total yet');
    expect(summary).toContain('Usage has not read this session yet');
    expect(summary).not.toContain('$');
    expect(summary).not.toContain('≥');
    const foot = view.container.querySelector('[data-pack-total]')?.textContent ?? '';
    expect(foot).not.toContain('≥');
    expect(foot).not.toMatch(/\$|\b0\b/u);
    expect(
      [...(view.container.querySelectorAll('[data-pack-total] td.r') ?? [])].map(cell => cell.textContent),
    ).toEqual(['—', '—', '—', '—', '—']);
    expect(view.container.querySelector('[data-pack-ledger-note] [data-pack-unavailable]')?.textContent).toContain(
      'No total yet: Usage has not read this session yet',
    );
  });
  it('says Usage is off as the reason for the missing total', async () => {
    const Panel = draw(createPanel(client(usageOffPack()) as never));
    view = await mount(<Panel subject="f-mara" />);
    await settle();
    expect(view.container.querySelector('[data-pack-total-cost]')?.textContent).toBe(
      'No total yet · Usage is off, so no spend is read.',
    );
  });
  it('shows a pack that really spent nothing as a plain $0.00 with no floor mark', async () => {
    const Panel = draw(createPanel(client(zeroPack()) as never));
    view = await mount(<Panel subject="f-mara" />);
    await settle();
    expect(view.container.querySelector('[data-pack-total-cost]')?.textContent).toBe('$0.00 so far');
    const foot = view.container.querySelector('[data-pack-total]')?.textContent ?? '';
    expect(foot).toContain('$0.00');
    expect(foot).not.toContain('≥');
    expect(view.container.querySelector('[data-pack-unavailable]')).toBeNull();
  });
  it('reads again every ten seconds, with two reads and never one per ferret', async () => {
    const fake = client(mockupPack());
    const Panel = draw(createPanel(fake as never));
    view = await mount(<Panel subject="f-mara" />);
    await settle();
    await act(async () => {
      (testClock.impl as ReturnType<typeof steeredClock>).advance(10_000);
    });
    await settle();
    expect(fake.calls).toHaveLength(4);
  });
  it('switches between the tree and the list', async () => {
    const Panel = draw(createPanel(client(mockupPack()) as never));
    view = await mount(<Panel subject="f-mara" />);
    await settle();
    await click(
      [...view.container.querySelectorAll('[data-pack-switch] button')].find(node => node.textContent === 'List') ??
        null,
    );
    expect(view.container.querySelector('[data-pack-list]')).not.toBeNull();
    expect(view.container.querySelector('[data-pack-canvas]')).toBeNull();
    await click(
      [...view.container.querySelectorAll('[data-pack-switch] button')].find(node => node.textContent === 'Tree') ??
        null,
    );
    expect(view.container.querySelector('[data-pack-canvas]')).not.toBeNull();
  });
  it('is an indented list with a compact ledger in a narrow column, and the long-press sheet opens', async () => {
    await withWidth(390, async () => {
      const Panel = draw(createPanel(client(mockupPack()) as never));
      view = await mount(<Panel subject="f-mara" />);
      const root = view;
      await settle();
      expect(view.container.querySelector('[data-pack-panel]')?.getAttribute('data-layout')).toBe('narrow');
      expect(view.container.querySelector('[data-pack-list]')).not.toBeNull();
      expect(view.container.querySelector('[data-pack-switch]')).toBeNull();
      expect(view.container.querySelectorAll('[data-pack-ledger] thead th')).toHaveLength(4);
      await act(async () => {
        root.container
          .querySelector('[data-pack-list] [data-pack-row="f-wren"] .fy-pk-prow-main')
          ?.dispatchEvent(new window.MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
      });
      expect(view.container.querySelector('[data-pack-sheet="f-wren"]')).not.toBeNull();
      await click(view.container.querySelector('[aria-label="Close last report"]'));
      expect(view.container.querySelector('[data-pack-sheet]')).toBeNull();
    });
  });
  it('opens a big pack as a list with its ended ferrets hidden, says how many, and shows them on request', async () => {
    const Panel = draw(createPanel(client(bigPack(60, 300)) as never));
    view = await mount(<Panel subject="f-mara" />);
    await settle();
    expect(view.container.querySelector('[data-pack-list]')).not.toBeNull();
    expect(view.container.querySelectorAll('[data-pack-list] [data-pack-row]')).toHaveLength(60);
    // The button says what a tap does: "Show 300 ended" while they are hidden, "Hide ended" while they are shown.
    const toggle = view.container.querySelector('[data-pack-hide-ended]') as HTMLElement;
    expect(toggle.textContent).toBe('Show 300 ended');
    await click(toggle);
    expect(toggle.textContent).toBe('Hide ended');
    expect(view.container.querySelectorAll('[data-pack-list] [data-pack-row]')).toHaveLength(60);
    expect(view.container.querySelector('[data-pack-held="list"]')?.textContent).toContain(
      '301 more ferrets not shown',
    );
  });
  it('says so when the lead has no sub-ferrets, and why it cannot read', async () => {
    const Panel = draw(createPanel(client({ ...mockupPack(), rows: [] }) as never));
    view = await mount(<Panel subject="f-mara" />);
    await settle();
    expect(view.container.querySelector('[data-pack-empty]')?.textContent).toContain('mara has no sub-ferrets yet');
    expect(view.container.querySelectorAll('[data-pack-node],[data-pack-canvas]')).toHaveLength(0);
    await view.unmount();
    const Failing = draw(createPanel(client(new Error('boom'), new Error('boom')) as never));
    view = await mount(<Failing subject="f-mara" />);
    await settle();
    expect(view.container.querySelector('[role="alert"]')?.textContent).toContain('The pack could not be read');
  });
  it('keeps the last reading and says so when a refresh fails; a failed log says why', async () => {
    let fail = false;
    const flaky = {
      call: async (route: string) => {
        if (fail) throw new Error('This machine did not answer.');
        return route.endsWith('/pack/events') ? mockupEvents() : mockupPack();
      },
    };
    const Panel = draw(createPanel(flaky as never));
    view = await mount(<Panel subject="f-mara" />);
    await settle();
    fail = true;
    await act(async () => {
      (testClock.impl as ReturnType<typeof steeredClock>).advance(10_000);
    });
    await settle();
    expect(view.container.querySelector('[role="status"]')?.textContent).toContain('Showing the last reading');
    expect(view.container.querySelectorAll('[data-pack-node]')).toHaveLength(5);
    await view.unmount();
    const LogDown = draw(createPanel(client(mockupPack(), new Error('no log')) as never));
    view = await mount(<LogDown subject="f-mara" />);
    await settle();
    expect(view.container.textContent).toContain('State changes could not be read');
  });
  it('draws nothing without a ferret', async () => {
    const Panel = draw(createPanel(client(mockupPack()) as never));
    view = await mount(<Panel />);
    await settle();
    expect(view.container.querySelector('[data-pack-panel]')).toBeNull();
  });
});

describe('Open Pack in the ferret menu', () => {
  it('offers one row that asks the workspace for the Pack tab, and takes it back', async () => {
    const offered: Record<string, unknown> = {};
    const offer = (id: string, row: unknown) => {
      if (row === null) delete offered[id];
      else offered[id] = row;
    };
    const Row = drawRow(createRowPanel({ call: async () => ({}) } as never));
    view = await mount(<Row canControl ferret="f-mara" name="mara" offer={offer as never} />);
    const row = offered['pack-open'] as { label: string; run: () => void };
    expect(row.label).toBe('Open Pack');
    await act(async () => {
      row.run();
    });
    expect(sidePanelRequests).toEqual([{ daemon: 'daemon-1', ferret: 'f-mara', panelId: 'pack' }]);
    await view.unmount();
    view = null;
    expect(offered['pack-open']).toBeUndefined();
  });
  it('offers nothing when the menu is not its host', async () => {
    const Row = drawRow(createRowPanel({ call: async () => ({}) } as never));
    view = await mount(<Row subject="f-mara" />);
    expect(view.container.textContent).toBe('');
  });
  it('says why each reading state has no figure or only a floor, in one line under the phone list, and totals say floor', async () => {
    await withWidth(390, async () => {
      const Panel = draw(createPanel(client(readingPack()) as never));
      view = await mount(<Panel subject="f-mara" />);
      await settle();
      const summary = view.container.querySelector('[data-pack-summary]')?.textContent ?? '';
      expect(summary).toContain('≥$');
      expect(summary).toContain('4 not fully priced');
      const note = view.container.querySelector('[data-pack-price-note]')?.textContent ?? '';
      for (const sentence of [
        'Usage has not read this session yet',
        'Usage has read about 40% of this transcript so far.',
        'Its transcript could not be read',
        'No rate for gpt-6.2-sol on 2 of its calls.',
      ])
        expect(note).toContain(sentence);
      expect(view.container.textContent).not.toContain('$0.00');
    });
  });
  it('draws a ferret at work with ~ and a finished one without, and the total follows', async () => {
    const Panel = draw(createPanel(client(mockupPack()) as never));
    view = await mount(<Panel subject="f-mara" />);
    await settle();
    expect(view.container.querySelector('[data-pack-summary]')?.textContent).toContain('~$19.53 so far');
    expect(view.container.querySelector('[data-pack-price-note]')).toBeNull();
  });
});
