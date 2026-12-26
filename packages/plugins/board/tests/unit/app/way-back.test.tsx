/**
 * A CARD GOES BACK TO WHERE IT WAS OPENED: the real board surfaces under the shell's real router (`way-back-scene.tsx`), on every kind of
 * page a card is opened from, at a phone's width and a wide one. The card's own button and the browser's Back end on the same page; only
 * a card opened cold by its link goes to the Board.
 */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { ensureDom, interact, type Mounted, mount, must, settleUntil } from '@ferretry/app/testing';
import { WayBackScene } from '../../support/app/way-back-scene.tsx';
import { PROJECT } from './board-support.ts';

ensureDom();

const PROJECT_PAGE = `/d/garden/projects/${PROJECT}`;
const CHAT = '/d/garden/ferrets/ferret-1/chat';
const TALK = '/d/garden/talk';

const width = window.innerWidth;
const setWidth = (to: number): void => void Object.assign(window, { innerWidth: to });
let view: Mounted | null = null;
beforeEach(() => window.sessionStorage.clear());
afterEach(async () => {
  await view?.unmount();
  view = null;
  setWidth(width);
  window.sessionStorage.clear();
  window.history.pushState(null, '', '/');
});

/** The app started on `path`, as a new document of this tab: nothing of the router's is on the entry yet. */
const start = async (path: string): Promise<void> => {
  window.history.pushState(null, '', path);
  view = await mount(<WayBackScene />);
};
const reload = async (): Promise<void> => {
  await view?.unmount();
  view = await mount(<WayBackScene />);
};
const q = (selector: string): HTMLElement | null => document.querySelector<HTMLElement>(selector);
const link = (id: string) => q(`a[href$="/${id}"]`);
const until = async (ready: () => boolean, what: string): Promise<void> =>
  await settleUntil(
    ready,
    () => `${what}; at ${window.location.pathname}: ${document.body.textContent?.slice(0, 200)}`,
    interact,
  );
const follow = async (id: string, within = ''): Promise<void> => {
  await until(() => q(`${within} a[href$="/${id}"]`) !== null, `the link to ${id}`);
  await interact(() => must(q(`${within} a[href$="/${id}"]`), 'the link').click());
  await until(() => q('.fy-board-detail__id')?.textContent === `&${id}`, `the card ${id}`);
};
const button = () => must(q('.fy-board-detail__close'), 'the card’s way out');
const press = async (): Promise<void> => await interact(() => button().click());
const back = async (): Promise<void> => await interact(() => window.history.back());
/** The card has gone and the reader stands on `path`, with the card's link there again. */
const standsOn = async (path: string): Promise<void> => {
  await until(() => q('.fy-board-detail') === null && link('F1') !== null, `back on ${path}`);
  expect(window.location.pathname).toBe(path);
};

for (const size of [390, 1280]) {
  describe(`the way back from a card (${size})`, () => {
    beforeEach(() => setWidth(size));

    for (const [name, path] of [
      ['a project’s Board tab', PROJECT_PAGE],
      ['a topic', '/d/garden/topic/A7'],
      ['a text that names it', TALK],
    ] as const)
      it(`opened from ${name}: its button and Back both go there, also after a reload`, async () => {
        await start(path);
        await follow('F1');
        expect(window.location.pathname).not.toBe(path);
        expect(button().textContent).toBe(size === 390 ? 'Back' : '');
        await press();
        await standsOn(path);
        await follow('F1');
        await back();
        await standsOn(path);
        await follow('F1');
        await reload();
        await until(() => q('.fy-board-detail__id') !== null, 'the card after a reload');
        await press();
        await standsOn(path);
      });

    it('opened from a ferret’s Tasks: its button and Back both leave the reader on those Tasks', async () => {
      await start(TALK);
      await view?.unmount();
      await start(CHAT);
      await follow('F1');
      await press();
      await standsOn(CHAT);
      await follow('F1');
      await back();
      await standsOn(CHAT);
    });

    it('opened cold by a link, the present or the former address: the Board', async () => {
      for (const cold of ['/d/garden/task/F1', '/d/garden/card/F1', '/d/garden/board/F1']) {
        await start(cold);
        await until(() => q('.fy-board-detail__id') !== null, `the card at ${cold}`);
        await press();
        await standsOn('/d/garden/board');
        await view?.unmount();
        window.sessionStorage.clear();
      }
    });

    it('two presses before the step has landed are one step', async () => {
      await start(TALK);
      await view?.unmount();
      await start(PROJECT_PAGE);
      await follow('F1');
      await interact(() => {
        const out = button();
        out.click();
        out.click();
      });
      await standsOn(PROJECT_PAGE);
      // The same page may be left the same way again.
      await follow('F1');
      await press();
      await standsOn(PROJECT_PAGE);
    });
  });
}

it('a card opened from a card goes back to that one, then to the page the first was opened from', async () => {
  setWidth(1280);
  await start(PROJECT_PAGE);
  await follow('F1');
  await follow('F2', '.fy-board-detail');
  await press();
  await until(() => q('.fy-board-detail__id')?.textContent === '&F1', 'the first card');
  await press();
  await standsOn(PROJECT_PAGE);
});
