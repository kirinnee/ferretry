import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { rememberOwn } from '@ferretry/std/testing/own-property';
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
import { backGesture, mockUi, sidePanelRequests, testClock } from '../../support/ui-doubles.tsx';
import { steeredClock } from '../../support/timers.ts';
import { showList } from '../../support/pack-list.ts';

mockUi();
const { membersOf, depthsOf, totalsOf } = await import('../../../../app/lib/pack-model.ts');
const { PackLedger, missingReasons } = await import('../../../../app/features/pack-tree/pack-ledger.tsx');
const { LastReported } = await import('../../../../app/features/pack-tree/last-reported.tsx');
const { StateLog } = await import('../../../../app/features/pack-tree/state-log.tsx');
const { DetailsBody } = await import('../../../../app/features/pack-graph/pack-details.tsx');
const { PackCard } = await import('../../../../app/features/pack-graph/pack-card.tsx');
const { CardActionsContext } = await import('../../../../app/features/pack-graph/helper-card.tsx');
const cardActions = { hrefOf: () => undefined, open: () => {}, toggle: () => {}, report: () => {}, select: () => {} };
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

describe('the last line of a narrow card', () => {
  it('says "9 turns · 3.8M · 81%" in short words on screen and the full words for a screen reader', async () => {
    view = await mount(
      <CardActionsContext.Provider value={cardActions}>
        <PackCard here={false} member={mockupPack().rows[0] as PackRow} narrow />
      </CardActionsContext.Provider>,
    );
    const line = view.container.querySelector('.fy-tc-l4') as HTMLElement;
    expect(line.querySelector('[aria-hidden="true"]')?.textContent).toMatch(/^\d+ turns? · [\d.]+[kM]? · \d+%$/);
    expect(line.querySelector('.fy-tc-sr')?.textContent).toMatch(/tokens · \d+% context$/);
    await view.render(
      <CardActionsContext.Provider value={cardActions}>
        <PackCard here={false} member={mockupPack().rows[0] as PackRow} narrow={false} />
      </CardActionsContext.Provider>,
    );
    expect(view.container.querySelector('.fy-tc-l4')?.textContent).toMatch(/tokens · \d+% context$/);
    expect(view.container.querySelector('.fy-tc-sr')).toBeNull();
  });
});

describe('the details of a ferret', () => {
  it('shows the last words in full, the figures, Open chat, and Reply only for a ferret waiting on you', async () => {
    const opened: string[] = [];
    view = await mount(<DetailsBody member={WREN} nowMs={PACK_NOW} onOpenChat={id => opened.push(id)} />);
    const shown = view;
    const buttons = () => [...shown.container.querySelectorAll('.fy-pd-actions button')].map(node => node.textContent);
    expect(buttons()).toEqual(['Open chat', 'Reply']);
    expect(view.container.textContent).toContain('I need your call');
    expect(view.container.querySelector('.fy-pd-facts')?.textContent).toContain('turns');
    await click(view.container.querySelectorAll('.fy-pd-actions button')[1] ?? null);
    expect(opened).toEqual(['f-wren']);
    await view.render(<DetailsBody member={ODO} nowMs={PACK_NOW} onOpenChat={() => {}} />);
    expect(buttons()).toEqual(['Open chat']);
    await view.render(<DetailsBody member={{ ...ODO, last: undefined }} nowMs={PACK_NOW} onOpenChat={() => {}} />);
    expect(view.container.textContent).toContain('has not reported yet');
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
  const restoreRect = rememberOwn(HTMLElement.prototype, 'getBoundingClientRect');
  HTMLElement.prototype.getBoundingClientRect = () =>
    ({ width, height: 400, top: 0, left: 0, right: width, bottom: 400, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
  try {
    await run();
  } finally {
    restoreRect();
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
    await showList((view as Mounted).container);
    expect(fake.calls).toEqual(['GET /v1/ferrets/:ferretId/pack', 'GET /v1/ferrets/:ferretId/pack/events']);
    const text = view.container.textContent ?? '';
    for (const word of [
      '5 ferrets',
      '1 needs you',
      '$19.53',
      'Ledger',
      'Last reported',
      'State changes',
      'tobi’s #3874: CI failing',
    ])
      expect(text).toContain(word);
    expect(view.container.querySelector('[data-pack-panel]')?.getAttribute('data-layout')).toBe('wide');
    expect(view.container.querySelectorAll('.fy-pg-card')).toHaveLength(2);
    expect(view.container.querySelectorAll('[data-pack-here]')).toHaveLength(1);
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
  it('switches between the graph and the list', async () => {
    const Panel = draw(createPanel(client(mockupPack()) as never));
    view = await mount(<Panel subject="f-mara" />);
    await settle();
    await click(
      [...view.container.querySelectorAll('[data-pack-switch] button')].find(node => node.textContent === 'List') ??
        null,
    );
    expect(view.container.querySelector('[data-pack-graph="list"]')).not.toBeNull();
    expect(view.container.querySelector('[data-pack-canvas]')).toBeNull();
    await click(
      [...view.container.querySelectorAll('[data-pack-switch] button')].find(node => node.textContent === 'Graph') ??
        null,
    );
    expect(view.container.querySelector('[data-pack-canvas]')).not.toBeNull();
  });
  it('is the list with a compact ledger in a narrow column, and the last report opens from the quoted line', async () => {
    await withWidth(390, async () => {
      const Panel = draw(createPanel(client(mockupPack()) as never));
      view = await mount(<Panel subject="f-mara" />);
      const root = view;
      await settle();
      expect(view.container.querySelector('[data-pack-panel]')?.getAttribute('data-layout')).toBe('narrow');
      expect(view.container.querySelector('[data-pack-canvas]')).not.toBeNull();
      await showList(view.container);
      expect(view.container.querySelector('[data-pack-graph="list"]')).not.toBeNull();
      expect(view.container.querySelectorAll('[data-pack-ledger] thead th')).toHaveLength(4);
      await click(root.container.querySelector('[data-pack-said="f-tobi"]'));
      expect(view.container.querySelector('[data-pack-sheet="f-tobi"]')).not.toBeNull();
      expect(backGesture.active).toBe(true);
      await act(async () => {
        backGesture.dismiss();
      });
      expect(view.container.querySelector('[data-pack-sheet]')).toBeNull();
      expect(backGesture.active).toBe(false);
      await click(root.container.querySelector('[data-pack-said="f-tobi"]'));
      await click(view.container.querySelector('[aria-label="Close details"]'));
      expect(view.container.querySelector('[data-pack-sheet]')).toBeNull();
    });
  });
  it('opens a big pack as the six it started with the rest folded, ended ferrets hidden, and shows them on request', async () => {
    const Panel = draw(createPanel(client(bigPack(60, 300)) as never));
    view = await mount(<Panel subject="f-mara" />);
    await settle();
    await showList((view as Mounted).container);
    expect(view.container.querySelectorAll('.fy-pg-card')).toHaveLength(6);
    expect(view.container.querySelectorAll('.fy-pg-mini')).toHaveLength(0);
    expect(view.container.querySelector('[data-pack-fold="f-lead0"]')?.textContent).toContain('9 more below');
    // The button says what a tap does: "Show 300 ended" while they are hidden, "Hide ended" while they are shown.
    const toggle = view.container.querySelector('[data-pack-hide-ended]') as HTMLElement;
    expect(toggle.textContent).toBe('Show 300 ended');
    await click(toggle);
    expect(toggle.textContent).toBe('Hide ended');
    expect(view.container.querySelector('[data-pack-fold="f-lead0"]')?.textContent).toContain('59 more below');
    expect(view.container.querySelectorAll('.fy-pg-card')).toHaveLength(6);
  });
  it('says so when the lead has no sub-ferrets, and why it cannot read', async () => {
    const Panel = draw(createPanel(client({ ...mockupPack(), rows: [] }) as never));
    view = await mount(<Panel subject="f-mara" />);
    await settle();
    await showList((view as Mounted).container);
    expect(view.container.querySelector('[data-pack-empty]')?.textContent).toContain('No helpers yet');
    expect(view.container.querySelectorAll('.fy-pg-card')).toHaveLength(0);
    expect(view.container.querySelector('[data-pack-here]')?.textContent).toBe('You are here');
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
    // "You are here" and the ferrets it started are open; the ones below those are folded.
    expect(view.container.querySelectorAll('[data-pack-node]')).toHaveLength(3);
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
      await showList((view as Mounted).container);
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
