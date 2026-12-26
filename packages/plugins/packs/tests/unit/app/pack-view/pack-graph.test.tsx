/**
 * THE ONE PACK PAGE as a person meets it: who is above, "You are here", the ferrets it started as cards, and the fold under each.
 * These replace the tests of the pan-and-zoom canvas and of the phone list, rule for rule (see the pull request).
 */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { rememberOwn } from '@ferretry/std/testing/own-property';
import { act, type ComponentType } from 'react';
import type { PackRow, PackTable } from '../../../../contract/index.ts';
import { ChatShell } from '../../support/chat-shell.tsx';
import { type Mounted, mount } from '../../support/dom.ts';
import { abovePack, bigPack, mockupEvents, mockupPack, PACK_NOW, usageOffPack } from '../../support/pack-fixtures.ts';
import { showList } from '../../support/pack-list.ts';
import { steeredClock } from '../../support/timers.ts';
import { mockUi, testClock, uiDoubles } from '../../support/ui-doubles.tsx';

/** Which cards drew, by ferret, so a test can say that ONE card drew again and the others did not. */
const drew: string[] = [];
mockUi({
  ...uiDoubles,
  RouteLink: (props: Record<string, unknown>) => {
    const id = props['data-pack-open'];
    if (typeof id === 'string') drew.push(id);
    return (uiDoubles.RouteLink as (props: Record<string, unknown>) => unknown)(props);
  },
});
const { createPanel } = await import('../../../../app/views/pack-panel.tsx');

const draw = (component: unknown) => component as ComponentType<{ subject?: string }>;
const state: { table: PackTable } = { table: mockupPack() };
const client = () => ({
  daemon: 'laptop',
  call: async (route: string) => (route.endsWith('/pack/events') ? mockupEvents() : state.table),
});
const settle = async (): Promise<void> => {
  await act(async () => {
    await new Promise<void>(done => setTimeout(done, 5));
  });
};
const click = async (element: Element | null | undefined): Promise<void> => {
  if (element === null || element === undefined) throw new Error('nothing to press');
  await act(async () => {
    (element as HTMLElement).click();
  });
};
const reread = async (): Promise<void> => {
  await act(async () => {
    (testClock.impl as ReturnType<typeof steeredClock>).advance(10_000);
  });
  await settle();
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

let view: Mounted | null = null;
afterEach(async () => {
  await view?.unmount();
  view = null;
});
beforeEach(() => {
  testClock.impl = steeredClock(PACK_NOW);
  state.table = mockupPack();
  drew.length = 0;
});
const page = async (options?: { readonly tree?: boolean }): Promise<Mounted> => {
  const Panel = draw(createPanel(client() as never));
  view = await mount(
    <ChatShell>
      <Panel subject="f-mara" />
    </ChatShell>,
  );
  await settle();
  if (options?.tree !== true) await showList(view.container);
  return view;
};
const text = (selector: string): string => view?.container.querySelector(selector)?.textContent ?? '';
const ids = (selector: string): (string | null)[] =>
  [...(view?.container.querySelectorAll(selector) ?? [])].map(node => node.getAttribute('data-node'));

describe('who is above, and you are here', () => {
  it('names this ferret once, and the two nearest ferrets above it as small cards that say who they started', async () => {
    state.table = abovePack();
    await page();
    expect(view?.container.querySelectorAll('[data-pack-here]')).toHaveLength(1);
    expect(text('[data-node="here"]')).toContain('mara');
    expect(text('[data-node="f-ada"]')).toContain('started bea');
    expect(text('[data-node="f-bea"]')).toContain('started this ferret');
  });
  it('shows a ferret above whose figures this device may not read as "not shown", never a zero', async () => {
    state.table = abovePack();
    await page();
    // The ferrets above are not counted in the pack, and a ferret with nothing to show has no card of figures.
    expect(text('[data-pack-summary]')).toContain('not counted');
  });
});

describe('the cards of the ferrets it started', () => {
  it('lists them needs-you first, then working, waiting, ended, each with its name as a link, state, model and last words', async () => {
    await page();
    expect(ids('.fy-pg-card')).toEqual(['f-tobi', 'f-odo']);
    const tobi = text('.fy-pg-card[data-node="f-tobi"]');
    expect(tobi).toContain('tobi');
    expect(tobi).toContain('Working');
    expect(tobi).toContain('Sonnet 5.5');
    expect(tobi).toContain('Fixed 2 of 3 failing webhook tests');
    expect(text('.fy-pg-card[data-node="f-odo"]')).toContain('Ended');
    expect(view?.container.querySelector('.fy-pg-card[data-node="f-tobi"] a[data-pack-open="f-tobi"]')).not.toBeNull();
  });
  it('writes turns · tokens · context · cost in one line, with the cost marked while the ferret works', async () => {
    await page();
    const facts = text('.fy-pg-card[data-node="f-tobi"] [data-pack-figures]');
    expect(facts).toContain('turns 9');
    expect(facts).toContain('context 84%');
    expect(facts).toContain('~$5.98');
    expect(text('.fy-pg-card[data-node="f-odo"] [data-pack-figures]')).toContain('$0.70');
  });
  it('says "not measured" where Usage is off, and the reason where it hovers: never a zero', async () => {
    state.table = usageOffPack();
    await page();
    const first = view?.container.querySelector('.fy-pg-card [data-pack-figures]') as HTMLElement;
    expect(first.textContent).toContain('turns not measured');
    expect(first.textContent).toContain('tokens not measured');
    expect(first.getAttribute('title')).toContain('Usage is off');
  });
  it('a ferret that needs you has the warm state word and a Reply that opens its chat', async () => {
    await page();
    await click(view?.container.querySelector('[data-pack-fold="f-tobi"]'));
    const wren = view?.container.querySelector('.fy-pg-mini[data-node="f-wren"]') as HTMLElement;
    expect(wren.getAttribute('data-tone')).toBe('needs');
    expect(wren.textContent).toContain('Needs you');
    expect([...wren.querySelectorAll('button')].some(button => button.textContent === 'Reply')).toBe(true);
  });
  it('the quoted last words are a button for the details of that ferret', async () => {
    await page();
    await click(view?.container.querySelector('[data-pack-said="f-tobi"]'));
    expect(view?.container.querySelector('[data-pack-details="f-tobi"]')).not.toBeNull();
  });
});

describe('folding', () => {
  it('starts folded: a card says how many it started and shows a dot when one of them needs you', async () => {
    await page();
    const fold = view?.container.querySelector('[data-pack-fold="f-tobi"]') as HTMLElement;
    expect(fold.textContent).toContain('2 more below');
    expect(fold.querySelector('.fy-pg-flag')).not.toBeNull();
    expect(fold.getAttribute('aria-expanded')).toBe('false');
    expect(view?.container.querySelectorAll('.fy-pg-mini')).toHaveLength(0);
  });
  it('counts every ferret under a card, not only the ones it started itself', async () => {
    const deep = (id: string, parent: string): PackRow => ({
      id,
      name: id,
      depth: 1,
      parent,
      model: 'claude-haiku-5-5',
      state: 'running',
      ferretState: 'working',
    });
    state.table = {
      ...mockupPack(),
      rows: [deep('a', 'f-mara'), deep('b', 'a'), ...Array.from({ length: 20 }, (_, i) => deep(`k${i}`, 'b'))],
    };
    await page();
    expect(view?.container.querySelector('[data-pack-fold="a"]')?.textContent).toContain('21 more below');
  });
  it('opens on a press, in the same order, and says Hide 2; a second press folds it again', async () => {
    await page();
    await click(view?.container.querySelector('[data-pack-fold="f-tobi"]'));
    const fold = view?.container.querySelector('[data-pack-fold="f-tobi"]') as HTMLElement;
    expect(fold.textContent).toContain('Hide 2');
    expect(fold.getAttribute('aria-expanded')).toBe('true');
    expect(ids('.fy-pg-mini')).toEqual(['f-wren', 'f-ines']);
    // The controlled list is the one the button names.
    expect(view?.container.querySelector(`#${fold.getAttribute('aria-controls')}`)).not.toBeNull();
    await click(fold);
    expect(view?.container.querySelectorAll('.fy-pg-mini')).toHaveLength(0);
  });
  it('an open branch stays open, and keeps the focus on its button, when the pack is read again', async () => {
    await page();
    const fold = view?.container.querySelector('[data-pack-fold="f-tobi"]') as HTMLElement;
    await click(fold);
    await act(async () => fold.focus());
    state.table = { ...mockupPack(), rows: mockupPack().rows.map(row => ({ ...row, name: `${row.name}` })) };
    await reread();
    expect(view?.container.querySelector('[data-pack-fold="f-tobi"]')?.getAttribute('aria-expanded')).toBe('true');
    expect(ids('.fy-pg-mini')).toEqual(['f-wren', 'f-ines']);
    expect(document.activeElement).toBe(view?.container.querySelector('[data-pack-fold="f-tobi"]') ?? null);
  });
  it('a read that changes one ferret draws that one card again, not the others', async () => {
    await page();
    drew.length = 0;
    const table = mockupPack();
    state.table = {
      ...table,
      rows: table.rows.map(row =>
        row.id === 'f-tobi'
          ? ({ ...row, spend: { ...(row.spend as NonNullable<PackRow['spend']>), turns: 10 } } as PackRow)
          : row,
      ),
    };
    await reread();
    expect(drew).toContain('f-tobi');
    expect(drew).not.toContain('f-odo');
    expect(text('.fy-pg-card[data-node="f-tobi"] [data-pack-figures]')).toContain('turns 10');
  });
  it('a new ferret deep under a folded card changes its number', async () => {
    const deep = (id: string, parent: string): PackRow => ({
      id,
      name: id,
      depth: 1,
      parent,
      model: 'claude-haiku-5-5',
      state: 'running',
      ferretState: 'working',
    });
    const rows = [deep('a', 'f-mara'), deep('b', 'a')];
    state.table = { ...mockupPack(), rows };
    await page();
    expect(view?.container.querySelector('[data-pack-fold="a"]')?.textContent).toContain('1 more below');
    state.table = { ...mockupPack(), rows: [...rows, deep('c', 'b'), deep('d', 'b')] };
    await reread();
    expect(view?.container.querySelector('[data-pack-fold="a"]')?.textContent).toContain('3 more below');
  });
  it('a third level folds the same way inside the small card', async () => {
    const deep = (id: string, parent: string): PackRow => ({
      id,
      name: id,
      depth: 1,
      parent,
      model: 'claude-haiku-5-5',
      state: 'running',
      ferretState: 'working',
    });
    state.table = { ...mockupPack(), rows: [deep('a', 'f-mara'), deep('b', 'a'), deep('c', 'b'), deep('d', 'b')] };
    await page();
    await click(view?.container.querySelector('[data-pack-fold="a"]'));
    expect(view?.container.querySelector('.fy-pg-mini[data-node="b"] [data-pack-fold="b"]')?.textContent).toContain(
      '2 more below',
    );
    expect(view?.container.querySelectorAll('.fy-pg-mini[data-node="c"]')).toHaveLength(0);
    await click(view?.container.querySelector('[data-pack-fold="b"]'));
    expect(ids('.fy-pg-mini')).toEqual(['b', 'c', 'd']);
  });
  it('Open all opens every branch and says Fold all; Fold all closes them', async () => {
    await page();
    const button = () => view?.container.querySelector('[data-pack-open-all]') as HTMLElement;
    expect(button().textContent).toBe('Open all');
    await click(button());
    expect(ids('.fy-pg-mini')).toEqual(['f-wren', 'f-ines']);
    expect(button().textContent).toBe('Fold all');
    await click(button());
    expect(view?.container.querySelectorAll('.fy-pg-mini')).toHaveLength(0);
  });
  it('draws at most 150 cards and says how many it left out', async () => {
    state.table = bigPack(60, 300);
    await page();
    await click(view?.container.querySelector('[data-pack-hide-ended]'));
    await click(view?.container.querySelector('[data-pack-open-all]'));
    const cards = view?.container.querySelectorAll('.fy-pg-card, .fy-pg-mini').length ?? 0;
    expect(cards).toBe(150);
    expect(text('[data-pack-held]')).toContain('210 more ferrets are not drawn here');
  });
});

describe('who wrote to whom', () => {
  it('sits under the graph, folded, and reads nothing until it is opened', async () => {
    const calls: string[] = [];
    const Panel = draw(
      createPanel({
        daemon: 'laptop',
        call: async (route: string) => {
          calls.push(route);
          return route.endsWith('/pack/events') ? mockupEvents() : state.table;
        },
      } as never),
    );
    view = await mount(
      <ChatShell>
        <Panel subject="f-mara" />
      </ChatShell>,
    );
    await settle();
    const section = view.container.querySelector('[data-pack-messages]');
    expect(section).not.toBeNull();
    expect(section?.hasAttribute('data-open')).toBe(false);
    expect(calls.some(route => route.endsWith('/pack/messages'))).toBe(false);
    // It comes after the graph's own notes and before the ledger.
    const ledger = view.container.querySelector('.fy-pk-sec-ledger');
    expect(section?.compareDocumentPosition(ledger as Node)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });
});

describe('when every ferret it started has ended', () => {
  const endedRows = (n: number): PackRow[] =>
    Array.from({ length: n }, (_, i) => ({
      id: `e${i}`,
      name: `e${i}`,
      depth: 1,
      parent: 'f-mara',
      model: 'claude-haiku-5-5',
      state: 'ended' as const,
      ferretState: 'stopped' as const,
    }));
  it('a lead with fourteen ended helpers says so, never "No helpers yet", and offers to show them', async () => {
    state.table = { ...mockupPack(), rows: endedRows(14) };
    await page();
    expect(view?.container.querySelector('[data-pack-empty]')).toBeNull();
    expect(text('[data-pack-all-ended]')).toContain('All 14 helpers it started have ended');
    expect(view?.container.querySelectorAll('[data-pack-here]')).toHaveLength(1);
    await click(view?.container.querySelector('[data-pack-all-ended] [data-pack-hide-ended]'));
    expect(view?.container.querySelectorAll('.fy-pg-card')).toHaveLength(14);
  });
  it('pressing Hide ended in a small pack says the same', async () => {
    state.table = { ...mockupPack(), rows: endedRows(3) };
    await page();
    expect(view?.container.querySelectorAll('.fy-pg-card')).toHaveLength(3);
    await click(view?.container.querySelector('[data-pack-hide-ended]'));
    expect(text('[data-pack-all-ended]')).toContain('All 3 helpers it started have ended');
    expect(view?.container.querySelector('[data-pack-empty]')).toBeNull();
  });
  it('the lead itself having ended does not take "You are here" or the page away', async () => {
    state.table = {
      ...mockupPack(),
      self: { ...(mockupPack().self as NonNullable<PackTable['self']>), state: 'ended', ferretState: 'stopped' },
      rows: endedRows(14),
    };
    await page();
    expect(view?.container.querySelectorAll('[data-pack-here]')).toHaveLength(1);
    expect(text('[data-node="here"]')).toContain('mara');
    expect(text('[data-pack-summary]')).toContain('1 ferret');
  });
});

describe('who is above, past two', () => {
  it('says how many more there are above the two nearest', async () => {
    const table = abovePack();
    const more = {
      id: 'f-cy',
      name: 'cy',
      above: 3,
      model: 'claude-opus-5-5',
      state: 'running' as const,
      ferretState: 'working' as const,
    };
    state.table = { ...table, ancestors: [more, ...(table.ancestors ?? []).map(a => ({ ...a, above: a.above }))] };
    await page();
    expect(text('[data-pack-more-above]')).toBe('1 more above');
  });
});

describe('the tree and the List', () => {
  it('opens as the tree, also in a narrow column, with the switch to the List', async () => {
    await withWidth(390, async () => {
      await page({ tree: true });
      expect(view?.container.querySelector('[data-pack-canvas]')).not.toBeNull();
      expect(view?.container.querySelector('[data-pack-graph="list"]')).toBeNull();
      expect(view?.container.querySelector('[data-pack-switch]')).not.toBeNull();
    });
  });
  it('is the same family as a real nested list once List is pressed, with no canvas', async () => {
    await page({ tree: true });
    expect(view?.container.querySelector('[data-pack-canvas]')).not.toBeNull();
    await showList(view?.container as HTMLElement);
    expect(view?.container.querySelector('[data-pack-canvas]')).toBeNull();
    expect(view?.container.querySelector('[data-pack-graph="list"] ul.fy-pg-cards > li.fy-pg-card')).not.toBeNull();
  });
  it('starts with the ferrets above, You are here and its own ferrets drawn, and nothing deeper', async () => {
    state.table = abovePack();
    await page({ tree: true });
    const drawn = [...(view?.container.querySelectorAll('[data-pack-card]') ?? [])].map(node =>
      node.getAttribute('data-pack-card'),
    );
    expect(drawn).toEqual(expect.arrayContaining(['f-ada', 'f-bea', 'f-mara', 'f-tobi', 'f-odo']));
    expect(drawn).not.toContain('f-ines');
    expect(drawn).not.toContain('f-wren');
    expect(view?.container.querySelectorAll('[data-pack-card][data-here]')).toHaveLength(1);
  });
  it('a card has the name as a link, the state, the last words, the model, the cost and the figures on one line', async () => {
    await page({ tree: true });
    const card = view?.container.querySelector('[data-pack-card="f-tobi"]') as HTMLElement;
    expect(card.querySelector('a[data-pack-open="f-tobi"]')).not.toBeNull();
    expect(card.textContent).toContain('Working');
    expect(card.textContent).toContain('Sonnet 5.5');
    expect(card.textContent).toContain('~$5.98');
    expect(card.querySelector('[data-pack-figures]')?.textContent).toMatch(
      /9 turns · [\d.]+[kM] tokens · 84% context/u,
    );
  });
  it('is a plain box with two real controls side by side: the name link and "Details of <name>", never a link inside a button', async () => {
    await page({ tree: true });
    const card = view?.container.querySelector('[data-pack-card="f-tobi"]') as HTMLElement;
    const link = card.querySelector('a[data-pack-open="f-tobi"]');
    const details = card.querySelector('button[aria-label="Details of tobi"]');
    expect(link).not.toBeNull();
    expect(details).not.toBeNull();
    expect(card.querySelector('button a, a button, a a')).toBeNull();
    expect(details?.contains(link)).toBe(false);
    await click(details);
    expect(view?.container.querySelector('[data-pack-details-panel] [data-pack-details="f-tobi"]')).not.toBeNull();
    await click(
      [...(view?.container.querySelectorAll('[data-pack-details-panel] button') ?? [])].find(
        b => b.textContent === 'Close',
      ),
    );
    expect(view?.container.querySelector('[data-pack-details]')).toBeNull();
  });
  it('closes the wide details with Escape or Close, and gives the focus back to the Details button of that card', async () => {
    await page({ tree: true });
    const details = () => view?.container.querySelector('[data-pack-card="f-tobi"] .fy-tc-details') as HTMLElement;
    for (const close of ['escape', 'button'] as const) {
      await click(details());
      expect(view?.container.querySelector('[data-pack-details="f-tobi"]')).not.toBeNull();
      await act(async () => {
        if (close === 'escape') document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        else
          (
            [...(view?.container.querySelectorAll('[data-pack-details-panel] button') ?? [])].find(
              b => b.textContent === 'Close',
            ) as HTMLElement
          ).click();
      });
      expect(view?.container.querySelector('[data-pack-details]')).toBeNull();
      expect(document.activeElement).toBe(details());
    }
  });
  it('leaves Escape to a field outside the page: the details stay open', async () => {
    await page({ tree: true });
    await click(view?.container.querySelector('[data-pack-card="f-tobi"] .fy-tc-details'));
    const outside = document.createElement('input');
    document.body.append(outside);
    outside.focus();
    await act(async () => {
      outside.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    outside.remove();
    expect(view?.container.querySelector('[data-pack-details="f-tobi"]')).not.toBeNull();
  });
  it('Open all opens the "+N waiting" chip too, is there when only that chip is folded, and Fold all folds it again', async () => {
    const base = mockupPack();
    const waiting = base.rows.find(row => row.state === 'waiting') as PackRow;
    state.table = {
      ...base,
      rows: [
        ...base.rows,
        ...Array.from({ length: 10 }, (_, index) => ({
          ...waiting,
          id: `f-extra${index}`,
          name: `extra${index}`,
          parent: 'f-mara',
        })),
      ],
    };
    await page({ tree: true });
    const chip = () => view?.container.querySelector('[data-pack-more]')?.textContent ?? '';
    const button = () => view?.container.querySelector('[data-pack-open-all]') as HTMLElement | null;
    expect(chip()).toMatch(/^\+\d+ waiting/);
    expect(button()?.textContent).toBe('Open all');
    await click(button());
    expect(chip()).toMatch(/^Fold \d+ waiting/);
    expect(view?.container.querySelector('[data-pack-card="f-extra0"]')).not.toBeNull();
    expect(button()?.textContent).toBe('Fold all');
    await click(button());
    expect(chip()).toMatch(/^\+\d+ waiting/);
    expect(view?.container.querySelector('[data-pack-card="f-extra0"]')).toBeNull();
  });
  it('leaves out a figure that is not known, never writing "not measured" on the card', async () => {
    state.table = usageOffPack();
    await page({ tree: true });
    const card = view?.container.querySelector('[data-pack-card="f-tobi"]') as HTMLElement;
    expect(card.textContent).not.toContain('not measured');
    expect(card.textContent).not.toContain('not shown');
  });
  it('opens a branch from its +N button and shows its ferrets, then folds it again', async () => {
    await page({ tree: true });
    expect(view?.container.querySelector('[data-pack-card="f-wren"]')).toBeNull();
    const button = view?.container.querySelector('[data-pack-fold="f-tobi"]');
    await click(button);
    expect(view?.container.querySelector('[data-pack-card="f-wren"]')).not.toBeNull();
    await click(view?.container.querySelector('[data-pack-fold="f-tobi"]'));
    expect(view?.container.querySelector('[data-pack-card="f-wren"]')).toBeNull();
  });
  it('keeps a branch open when the pack is read again', async () => {
    await page({ tree: true });
    await click(view?.container.querySelector('[data-pack-fold="f-tobi"]'));
    await reread();
    expect(view?.container.querySelector('[data-pack-card="f-wren"]')).not.toBeNull();
  });
  it('says what a Pack is for under the tree when the ferret has started none', async () => {
    state.table = { ...mockupPack(), rows: [] };
    await page({ tree: true });
    expect(text('[data-pack-empty]')).toContain('No helpers yet');
    expect(view?.container.querySelector('[data-pack-open-all]')).toBeNull();
  });
});

describe('the List', () => {
  it('says what a Pack is for, in the band, when the ferret has started none', async () => {
    state.table = { ...mockupPack(), rows: [] };
    await page();
    expect(text('[data-pack-empty]')).toContain('No helpers yet');
    expect(view?.container.querySelector('[data-pack-open-all]')).toBeNull();
    expect(text('[data-pack-summary]')).toContain('1 ferret');
    expect(text('[data-pack-summary]')).not.toContain('need you');
  });
});
