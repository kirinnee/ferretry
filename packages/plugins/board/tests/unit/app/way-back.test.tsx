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
/** happy-dom's own viewport switch: assigning `window.innerWidth` would break `setViewport` for every later file in the process. */
const setWidth = (to: number): void =>
  (window as unknown as { happyDOM: { setViewport(v: { width: number }): void } }).happyDOM.setViewport({ width: to });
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
/** The task's link: its own page, or (on a wide Board) its ferret's chat with the task beside it. */
const link = () => q('a[href$="/F1"], a[href$="?task=F1"]');
const until = async (ready: () => boolean, what: string): Promise<void> =>
  await settleUntil(
    ready,
    () => `${what}; at ${window.location.pathname}: ${document.body.textContent?.slice(0, 200)}`,
    interact,
  );
const open = async (): Promise<void> => {
  await until(() => link() !== null, 'the card’s link');
  await interact(() => must(link(), 'the link').click());
  await until(() => q('.fy-board-detail__id')?.textContent === '&F1', 'the card');
};
const button = () => must(q('.fy-board-detail__close'), 'the card’s way out');
const press = async (): Promise<void> => await interact(() => button().click());
const back = async (): Promise<void> => await interact(() => window.history.back());
/** The card has gone and the reader stands on `path`, with the card's link there again. */
const standsOn = async (path: string): Promise<void> => {
  await until(() => q('.fy-board-detail') === null && link() !== null, `back on ${path}`);
  expect(window.location.pathname).toBe(path);
};

for (const size of [390, 1280]) {
  describe(`the way back from a card (${size})`, () => {
    beforeEach(() => setWidth(size));

    for (const [name, path] of [
      ...(size === 390 ? ([['a project’s Board tab', PROJECT_PAGE]] as const) : []),
      ['a topic', '/d/garden/topic/A7'],
      ['a text that names it', TALK],
    ] as const)
      it(`opened from ${name}: its button and Back both go there, also after a reload`, async () => {
        await start(path);
        await open();
        expect(window.location.pathname).not.toBe(path);
        await press();
        await standsOn(path);
        await open();
        await back();
        await standsOn(path);
        await open();
        await reload();
        await until(() => q('.fy-board-detail__id') !== null, 'the card after a reload');
        await press();
        await standsOn(path);
      });

    it('opened from a ferret’s Tasks: its button and Back both leave the reader on those Tasks', async () => {
      await start(TALK);
      await view?.unmount();
      await start(CHAT);
      await open();
      await press();
      await standsOn(CHAT);
      await open();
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
      await start(PROJECT_PAGE);
      await view?.unmount();
      await start(TALK);
      await open();
      await interact(() => {
        const out = button();
        out.click();
        out.click();
      });
      await standsOn(TALK);
      // The same page may be left the same way again.
      await open();
      await press();
      await standsOn(TALK);
    });
  });
}

it('a card opened from a card goes back to that one, then to the page the first was opened from', async () => {
  setWidth(1280);
  await start(TALK);
  await open();
  await interact(() => must(q('[data-task-tab="related"]'), 'the tab Related').click());
  await until(() => q('[data-kind="children"] button') !== null, 'the child in the first card');
  await interact(() => must(q('[data-kind="children"] button'), 'the child').click());
  await until(() => q('.fy-board-detail__id')?.textContent === '&F2', 'the child card');
  await press();
  await until(() => q('.fy-board-detail__id')?.textContent === '&F1', 'the first card');
  await press();
  await standsOn(TALK);
});

it('from a wide Board a card opens beside its ferret’s chat, and Back brings the Board', async () => {
  setWidth(1280);
  await start(PROJECT_PAGE);
  await until(() => q('a[href$="task=F1"]') !== null, 'the card on the Board');
  await interact(() => must(q('a[href$="task=F1"]'), 'the card').click());
  await until(() => q('[data-scene-page="chat"]') !== null, 'the chat');
  expect(window.location.pathname + window.location.search).toBe(`${CHAT}?task=F1`);
  await back();
  await until(() => q('a[href$="task=F1"]') !== null, 'the Board again');
  expect(window.location.pathname).toBe(PROJECT_PAGE);
});

it('says Back at every width: a card is never a sheet with an X over the page', async () => {
  for (const size of [390, 1280]) {
    setWidth(size);
    await start(TALK);
    await open();
    expect([button().textContent, button().getAttribute('aria-label')]).toEqual(['Back', 'Back']);
    await view?.unmount();
  }
});
