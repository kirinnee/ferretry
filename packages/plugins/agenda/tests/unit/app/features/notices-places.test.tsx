/**
 * NOTICES ON THE INBOX: seen is what was really on the screen and then left (never a row further down, never while the page is behind another), and
 * the one press for the older ones ends exactly the rows that were drawn.
 */

import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { ensureDom, installManualClock, interact, type ManualClock, type Mounted } from '@ferretry/app/testing';
import type { AskRow } from '../../../../contract/index.ts';
import { PlacesPage } from '../../../../app/features/places/places-page.tsx';
import { click, mountShell, spin, tableOf } from '../../../support/app/agenda-mount.tsx';
import { calledOn, placesWorld } from '../../../support/app/places-world.ts';
import { row } from '../../../support/app/ask-world.ts';

ensureDom();

const DAEMON = 'fy_daemon_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const ROUTE = 'POST /v1/agenda/notices';
let mounted: Mounted | null = null;
let clock: ManualClock;

/** What the browser would say is on the screen: a test puts a row in or takes it out. */
class Screen {
  static open: Screen[] = [];
  readonly #rows = new Set<Element>();
  constructor(
    private readonly heard: (
      entries: { target: Element; isIntersecting: boolean; intersectionRatio: number }[],
    ) => void,
  ) {
    Screen.open.push(this);
  }
  observe(row: Element): void {
    this.#rows.add(row);
  }
  unobserve(): void {}
  disconnect(): void {
    this.#rows.clear();
  }
  /** `ratio`: how much of the row is on the screen. A browser calls a mere strip intersecting too. */
  static move(id: string, isIntersecting: boolean, ratio = isIntersecting ? 1 : 0): void {
    for (const screen of Screen.open)
      for (const target of screen.#rows)
        if (target.getAttribute('data-ask') === id)
          screen.heard([{ target, isIntersecting, intersectionRatio: ratio }]);
  }
}
const real = globalThis.IntersectionObserver;
let visibility: DocumentVisibilityState = 'visible';

beforeEach(() => {
  clock = installManualClock();
  Screen.open = [];
  visibility = 'visible';
  (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver = Screen;
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility });
});
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
  clock.restore();
  globalThis.IntersectionObserver = real;
  Reflect.deleteProperty(document, 'visibilityState');
});

const notice = (n: number, noticeAs: 'counts' | 'told' | 'seen' | 'old', over: Partial<AskRow> = {}): AskRow =>
  row(n, {
    type: 'notice',
    noticeAs,
    version: n,
    title: `Notice ${String(n)}`,
    ...(noticeAs === 'told' || noticeAs === 'seen' ? { told: true as const } : {}),
    ...over,
  });

const draw = async (open: AskRow[], answer: () => unknown = () => ({ done: [] })) => {
  const world = placesWorld({ open });
  world.daemon.routes = { [ROUTE]: answer };
  const table = tableOf(world, DAEMON);
  mounted = await mountShell(
    <PlacesPage onOpen={() => undefined} onOpenCard={() => undefined} runtime={table.runtime} />,
  );
  return { root: mounted.container, world };
};
const show = async (root: ParentNode, filter: string) => await click(root, `[data-inbox-filter="${filter}"]`);
const titles = (root: ParentNode): string[] =>
  [...root.querySelectorAll('.fy-ask-row__title')].map(each => each.textContent ?? '');
const sent = (world: ReturnType<typeof placesWorld>): unknown[] => calledOn(world, ROUTE).map(each => each.body);

describe('a notice that only tells', () => {
  it('has nothing to press; it is seen when its row was on the screen and Updates is left, with the version that was drawn', async () => {
    const { root, world } = await draw([notice(1, 'told'), notice(2, 'told'), row(3)]);
    await show(root, 'updates');
    expect(titles(root)).toEqual(['Notice 1', 'Notice 2']);
    expect(root.querySelector('[data-row-answer]')).toBeNull();
    await interact(() => Screen.move('A1', true));
    expect(sent(world), 'not while it is looked at').toEqual([]);
    await show(root, 'needs');
    expect(sent(world), 'never the row that stood further down').toEqual([
      { act: 'seen', asks: [{ id: 'A1', version: 1 }] },
    ]);
    await show(root, 'updates');
    await show(root, 'needs');
    expect(sent(world), 'nothing was on the screen this time').toHaveLength(1);
  });

  it('is seen in a list that was first drawn from what this device held, with the same rows', async () => {
    const world = placesWorld({ open: [notice(1, 'told')] });
    world.daemon.routes = { [ROUTE]: () => ({ done: [] }) };
    const open = async () => {
      const { runtime } = tableOf(world, DAEMON);
      mounted = await mountShell(
        <PlacesPage onOpen={() => undefined} onOpenCard={() => undefined} runtime={runtime} />,
      );
      return mounted.container;
    };
    await show(await open(), 'updates');
    await mounted?.unmount();
    world.daemon.refuse = 503;
    const root = await open();
    await show(root, 'updates');
    expect(root.querySelector('[data-asks-held]')).not.toBeNull();
    expect(root.querySelector('[data-told]'), 'nobody watches a held row').toBeNull();
    world.daemon.refuse = undefined;
    await interact(() => world.changed());
    await spin();
    expect(root.querySelector('[data-asks-held]')).toBeNull();
    const before = sent(world).length;
    await interact(() => Screen.move('A1', true));
    await show(root, 'needs');
    expect(sent(world).slice(before)).toEqual([{ act: 'seen', asks: [{ id: 'A1', version: 1 }] }]);
  });

  it('is not seen when only a strip of its row was on the screen', async () => {
    const { root, world } = await draw([notice(1, 'told')]);
    await show(root, 'updates');
    await interact(() => Screen.move('A1', true, 0.2));
    await show(root, 'needs');
    expect(sent(world)).toEqual([]);
  });

  it('is not seen while the page is behind another; it is once the page is in front, and then put away', async () => {
    const { root, world } = await draw([notice(1, 'told')]);
    visibility = 'hidden';
    await show(root, 'updates');
    await interact(() => Screen.move('A1', true));
    await show(root, 'needs');
    expect(sent(world)).toEqual([]);
    await show(root, 'updates');
    await interact(() => Screen.move('A1', true));
    const turn = async (to: DocumentVisibilityState) =>
      await interact(() => {
        visibility = to;
        document.dispatchEvent(new Event('visibilitychange'));
      });
    await turn('visible');
    await turn('hidden');
    expect(sent(world)).toEqual([{ act: 'seen', asks: [{ id: 'A1', version: 1 }] }]);
  });

  it('an open item or Request the owner wrote on stands under Done while its ferret is stopped, and says so, with nothing to press', async () => {
    const reply = { ferret: 'f1', state: 'stopped', at: '2026-12-08T12:00:00.000Z' } as const;
    const { root } = await draw([
      row(1, { type: 'agenda', waiting: 'ferret', title: 'Which colour?', reply }),
      row(2, { type: 'permission', request: 'own', waiting: 'ferret', title: 'Merge it?', reply }),
      row(3, { type: 'agenda', waiting: 'ferret', title: 'Which wood?', reply: { ...reply, state: 'working' } }),
    ]);
    for (const filter of ['needs', 'updates', 'later']) {
      await show(root, filter);
      expect(titles(root), filter).toEqual([]);
    }
    await show(root, 'done');
    expect([...titles(root)].sort()).toEqual(['Merge it?', 'Which colour?']);
    for (const id of ['A1', 'A2'])
      expect(root.querySelector(`[data-ask="${id}"] [data-row-replied="stopped"]`)?.textContent).toContain(
        'was stopped before it finished',
      );
    expect(root.querySelector('[data-row-answer]')).toBeNull();
  });

  it('stands under Done as Seen, though its raiser still holds it open', async () => {
    const { root } = await draw([notice(1, 'seen')]);
    await show(root, 'updates');
    expect(titles(root)).toEqual([]);
    await show(root, 'done');
    expect(titles(root)).toEqual(['Notice 1']);
    expect(root.querySelector('[data-ask="A1"] [data-row-over]')?.textContent, 'open, but over').toBe('seen');
    expect(root.querySelector('[data-ask="A1"] [data-row-state]'), 'no badge under Done').toBeNull();
  });
});

describe('the older notices', () => {
  it('stand under Updates below the rest as one closed line, with how many and one press that ends exactly them', async () => {
    const open = [notice(1, 'old'), notice(2, 'told'), notice(3, 'old')];
    const { root, world } = await draw(open, () => {
      open.splice(0, open.length, notice(2, 'told'));
      return { done: ['A1', 'A3'] };
    });
    await show(root, 'updates');
    expect(titles(root)).toEqual(['Notice 2', '2 older notices']);
    expect(root.querySelector('[data-notice-pile="older"]')?.textContent, 'nothing else is said').toBe(
      '2 older noticesGot it, all 2',
    );
    await click(root, '[data-notice-pile-open]');
    expect(titles(root)).toEqual(['Notice 2', '2 older notices', 'Notice 1', 'Notice 3']);
    await click(root, '[data-notice-pile-open]');
    expect(titles(root)).toHaveLength(2);
    await click(root, '[data-notice-pile-got-it]');
    expect(sent(world)).toEqual([
      {
        act: 'got-it',
        asks: [
          { id: 'A1', version: 1 },
          { id: 'A3', version: 3 },
        ],
      },
    ]);
    expect(titles(root)).toEqual(['Notice 2']);
    expect(root.querySelector('[data-notice-pile]')).toBeNull();
  });

  it('come back with the reason when the machine refuses, and one whose words changed says so', async () => {
    const open = [notice(1, 'old'), notice(3, 'old')];
    const { root, world } = await draw(open, () => {
      throw Object.assign(new Error('This device may not answer.'), { status: 403, code: 'forbidden' });
    });
    await show(root, 'updates');
    await click(root, '[data-notice-pile-got-it]');
    expect(titles(root)).toEqual(['2 older notices']);
    expect(root.querySelector('[data-notice-pile-said]')?.textContent).toContain('This device may not answer.');
    world.daemon.routes = {
      [ROUTE]: () => {
        open.splice(0, 1);
        return { done: ['A1'] };
      },
    };
    await click(root, '[data-notice-pile-got-it]');
    expect(titles(root)).toEqual(['1 older notice']);
    expect(root.querySelector('[data-notice-pile-got-it]')?.textContent).toBe('Got it');
    expect(root.querySelector('[data-notice-pile-said]')?.textContent).toContain('Some changed');
  });

  it('stand open when one of them says why its answer was not taken', async () => {
    const { root, world } = await draw([notice(1, 'old'), notice(3, 'old')]);
    world.daemon.answer = { status: 403, code: 'forbidden', message: 'This device may not answer.' };
    await show(root, 'updates');
    await click(root, '[data-notice-pile-open]');
    await click(root, '[data-ask="A1"] [data-row-answer]');
    expect(root.querySelector('[data-ask="A1"] [data-row-refused]')?.textContent).toContain('may not answer');
    await show(root, 'needs');
    await show(root, 'updates');
    expect(root.querySelector('[data-notice-pile-open]')?.getAttribute('aria-expanded')).toBe('true');
    expect(root.querySelector('[data-ask="A1"] [data-row-refused]')).not.toBeNull();
  });
});

describe('the Warden’s notices about single ferrets', () => {
  const flags = (count: number): AskRow[] =>
    Array.from({ length: count }, (_, at) =>
      notice(at + 1, 'counts', {
        from: undefined,
        raisedBy: 'daemon',
        raiser: 'warden',
        about: { kind: 'ferret', ref: `ferret-${String(at + 1)}` },
      }),
    );

  it('stand one by one up to five; from six on they are one row that opens, and count as one', async () => {
    const few = await draw([...flags(5), row(20)]);
    expect(few.root.querySelector('[data-notice-pile]')).toBeNull();
    expect(few.root.querySelector('[data-inbox-filter="needs"]')?.textContent).toBe('Needs you 6');
    await mounted?.unmount();
    const open = [...flags(6), row(20)];
    const { root, world } = await draw(open, () => {
      open.splice(0, 6);
      return { done: ['A1', 'A2', 'A3', 'A4', 'A5', 'A6'] };
    });
    expect(root.querySelector('[data-inbox-filter="needs"]')?.textContent).toBe('Needs you 2');
    expect(titles(root)).toEqual(['Ask 20', 'Warden: 6 ferrets to look at']);
    expect(root.querySelector('[data-notice-pile-got-it]'), 'no press for all on the closed row').toBeNull();
    await click(root, '[data-notice-pile-open]');
    expect(titles(root)).toHaveLength(8);
    expect(root.querySelector('[data-notice-pile-got-it]')?.textContent).toBe('Got it, all 6');
    await click(root, '[data-notice-pile-got-it]');
    expect(sent(world)).toHaveLength(1);
    expect(titles(root)).toEqual(['Ask 20']);
  });
});
