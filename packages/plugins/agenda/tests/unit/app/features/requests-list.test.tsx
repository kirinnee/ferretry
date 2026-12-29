/**
 * THE CARDS IN THE LIST OF REQUESTS: a press on a row unfolds the one card of the shell under it, with its own buttons; a second press folds it; one at a time.
 * Over, wherever it was answered, it is one line from the machine's record. A kind with a field shows only the way to the window.
 */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import {
  forgetStoodPress,
  publishRequestFeed,
  RequestButtons,
  type RequestCard,
  requestOpens,
  STOOD_STILL,
} from '@ferretry/app';
import { ensureDom, installManualClock, interact, type ManualClock, type Mounted } from '@ferretry/app/testing';
import type { AskRow } from '../../../../contract/index.ts';
import { PlacesPage } from '../../../../app/features/places/places-page.tsx';
import { click, mountShell, spin, tableOf } from '../../../support/app/agenda-mount.tsx';
import { full, row } from '../../../support/app/ask-world.ts';
import { calledOn, placesWorld } from '../../../support/app/places-world.ts';

ensureDom();

const DAEMON = 'fy_daemon_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
let clock: ManualClock;
let mounted: Mounted | null = null;
let pressed: string[] = [];

beforeEach(() => {
  clock = installManualClock();
  pressed = [];
  forgetStoodPress();
});
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
  await interact(() => publishRequestFeed(DAEMON, undefined));
  requestOpens.take(DAEMON);
  clock.restore();
});

/** The half second a card stands before it takes a press, moved by hand. */
const stand = (): Promise<void> =>
  interact(async () => {
    for (let spent = 0; spent <= STOOD_STILL.ms + 40; spent += 10) {
      clock.advance(10);
      await new Promise<void>(resolve => setImmediate(resolve));
    }
  });

const request = (n: number, title: string, over: Partial<AskRow> = {}): AskRow =>
  row(n, { title, type: 'choice', request: 'own', ...over });
const PUSH = request(1, 'Tal wants to push the garden', { urgency: 3 });
const LABEL = request(2, 'Tal wants to delete a label', { urgency: 2 });
const CODE = request(3, 'Enter the code', { type: 'input', urgency: 1 });

const cardOf = (each: AskRow, over: Partial<RequestCard> = {}): RequestCard => ({
  key: each.id,
  ask: each.id,
  pending: true,
  anywhere: true,
  rank: 1,
  raisedAt: each.at,
  version: '1',
  title: each.title,
  render: ({ onDone, surface }) => (
    <div data-kind={surface}>
      <p data-words="">What it does</p>
      <RequestButtons>
        <button
          data-yes=""
          onClick={() => {
            pressed.push(each.id);
            onDone();
          }}
          type="button"
        >
          Allow once
        </button>
      </RequestButtons>
    </div>
  ),
  ...over,
});
const { anywhere: _, ...CODE_CARD } = cardOf(CODE, { render: () => <input data-code="" /> });

const feed = (cards: readonly RequestCard[]): Promise<void> =>
  interact(() => publishRequestFeed(DAEMON, { cards, reading: 0, failed: 0, read: () => undefined }));

const draw = async () => {
  const lists = { open: [PUSH, LABEL, CODE, row(9, { title: 'Pick a colour', type: 'choice' })] as readonly AskRow[] };
  const world = placesWorld(lists);
  await feed([cardOf(PUSH), cardOf(LABEL), CODE_CARD]);
  const pages: string[] = [];
  mounted = await mountShell(
    <PlacesPage
      onOpen={each => void pages.push(each.id)}
      onOpenCard={() => undefined}
      runtime={tableOf(world, DAEMON).runtime}
    />,
  );
  const root = mounted.container;
  return {
    root,
    world,
    pages,
    at: (ask: AskRow, inside = '') => root.querySelector<HTMLElement>(`[data-ask="${ask.id}"] ${inside}`.trim()),
    press: (ask: AskRow) => click(root, `[data-ask="${ask.id}"] .fy-ask-row__open`),
    /** The machine took an answer: the Request leaves the list, and its record says how it ended. */
    ends: async (ask: AskRow, end: Record<string, unknown>) => {
      world.daemon.asks[ask.id] = full(Number(ask.id.slice(1)), { ...ask, ...end } as never);
      lists.open = lists.open.filter(each => each.id !== ask.id);
      await interact(() => world.changed());
      await spin();
    },
    unfolded: () =>
      [...root.querySelectorAll('[data-request-card]')].map(each =>
        each.closest('[data-ask]')?.getAttribute('data-ask'),
      ),
    order: () =>
      [...root.querySelectorAll('[data-place-group="requests"] [data-ask]')].map(each => each.getAttribute('data-ask')),
  };
};

describe('a press on a row of the list of Requests', () => {
  it('unfolds its card under the row, answers there with the card’s own button, and says how it ended in its place', async () => {
    const page = await draw();
    expect(page.at(PUSH, '.fy-ask-row__open')?.getAttribute('aria-expanded')).toBe('false');
    await page.press(PUSH);
    expect(page.at(PUSH, '[data-kind]')?.getAttribute('data-kind')).toBe('list');
    expect(page.at(PUSH, '.fy-ask-row__open')?.getAttribute('aria-expanded')).toBe('true');
    expect(page.at(PUSH, '[data-request-act]')?.textContent).toBe('Close');
    expect([requestOpens.take(DAEMON), page.pages]).toEqual([undefined, []]);
    // The press that unfolded it is no answer, and nor is a second one right after it.
    await click(page.root, '[data-yes]');
    expect(pressed).toEqual([]);
    await stand();
    await click(page.root, '[data-yes]');
    expect(pressed).toEqual(['A1']);
    expect(page.at(PUSH, '[data-yes]')).toBeNull();
    await feed([cardOf(LABEL), CODE_CARD]);
    await page.ends(PUSH, {
      state: 'answered',
      closeReason: 'approved',
      closedAt: '2026-12-28T23:14:00.000Z',
      answeredBy: 'device:phone',
    });
    expect(page.at(PUSH, '[data-request-card]')?.textContent).toBe('Allowed · you · 3:14 PM');
    expect(page.order()).toEqual(['A1', 'A2', 'A3']);
    expect(page.root.querySelector('.fy-requests-group__count')?.textContent).toBe('2');
    await page.press(PUSH);
    expect(page.order()).toEqual(['A2', 'A3']);
  });

  it('shows one that was answered elsewhere as the line, with no button left', async () => {
    const page = await draw();
    await page.press(LABEL);
    await feed([cardOf(PUSH), CODE_CARD]);
    await page.ends(LABEL, {
      state: 'answered',
      closeReason: 'refused',
      closedAt: '2026-12-28T23:20:00.000Z',
      answeredBy: 'ferret-2',
    });
    expect(page.at(LABEL, '[data-request-card]')?.textContent).toBe('Not allowed · another ferret · 3:20 PM');
    // What is left to press is the row itself, which folds.
    expect([...(page.at(LABEL)?.querySelectorAll('button') ?? [])].map(each => each.className)).toEqual([
      'fy-ask-row__open',
    ]);
    expect(page.order()).toEqual(['A1', 'A2', 'A3']);
  });

  it('shows of a kind with a field only the way to the window', async () => {
    const page = await draw();
    await page.press(CODE);
    expect(page.at(CODE, '[data-code]')).toBeNull();
    expect(page.at(CODE, '[data-request-card]')?.textContent).toBe('Enter the codeOpen the request');
    await click(page.root, '[data-ask="A3"] [data-request-card] button');
    expect(requestOpens.take(DAEMON)).toBe('A3');
  });

  it('keeps one unfolded at a time, and one press goes to one Request', async () => {
    const page = await draw();
    await page.press(PUSH);
    await stand();
    await page.press(LABEL);
    expect(page.unfolded()).toEqual(['A2']);
    await stand();
    await click(page.root, '[data-yes]');
    await click(page.root, '[data-ask="A2"] [data-request-card]');
    expect(pressed).toEqual(['A2']);
    expect(page.unfolded()).toEqual(['A2']);
    await page.press(LABEL);
    expect(page.unfolded()).toEqual([]);
  });

  it('keeps the row under the finger when the one above it folds', async () => {
    const page = await draw();
    await page.press(PUSH);
    const line = page.at(LABEL) as HTMLElement;
    // Its place on the screen: 400 px while the card above stands, 180 px once that has folded.
    line.getBoundingClientRect = () => ({ top: page.unfolded().includes('A1') ? 400 : 180 }) as DOMRect;
    const scroller = document.scrollingElement as Element;
    let scrolled = 500;
    Object.defineProperty(scroller, 'scrollTop', {
      configurable: true,
      get: () => scrolled,
      set: (next: number) => (scrolled = next),
    });
    await page.press(LABEL);
    Reflect.deleteProperty(scroller, 'scrollTop');
    expect(scrolled).toBe(280);
  });

  it('leaves the card’s own presses to the card: a right-click or a held finger on it opens no menu of the row', async () => {
    const page = await draw();
    await page.press(PUSH);
    await interact(
      () =>
        void page
          .at(PUSH, '[data-words]')
          ?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })),
    );
    expect(document.querySelector('[role="menu"]')).toBeNull();
    expect(page.unfolded()).toEqual(['A1']);
  });

  it('asks the machine how one ended only once it has left the list, and says nothing of one that is only put off', async () => {
    const page = await draw();
    const read = 'GET /v1/agenda/asks/:ask';
    await page.press(PUSH);
    expect(calledOn(page.world, read)).toEqual([]);
    await page.ends(PUSH, { state: 'open' });
    expect(calledOn(page.world, read).length).toBeGreaterThan(0);
    expect(page.at(PUSH, '[data-request-here="over"]')).toBeNull();
  });
});
