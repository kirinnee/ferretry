/**
 * A FERRET'S PAGE OPENS ITS FIRST ITEM (`hooks/use-first-item.ts`, the agenda line panel): once per opening, while something needs the person; never over
 * somebody who types or reads, never from a list this device only held, never when the address names something. Made-up items only.
 */

import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { ensureDom, forgetDeviceBusy, interact, type Mounted, mount } from '@ferretry/app/testing';
import { holdDeviceBusy } from '@ferretry/app';
import type { PanelProps } from '@ferretry/kernel/manifest';
import type { ReactNode } from 'react';
import { useSeenPage } from '../../../app/hooks/use-seen-notices.ts';
import { forgetOpenedByItself, markOpenedByItself, openedByItself, resetSpoken } from '../../../app/lib/first-item.ts';
import { closedItems } from '../../../app/lib/closed-items.ts';
import type { AgendaRuntime } from '../../../app/lib/agenda-runtime.ts';
import { daemonHomeHref } from '../../../app/shell.ts';
import { createAgendaLinePanel } from '../../../app/views/agenda-line-panel.tsx';
import { askWorld, full, page, row } from '../../support/app/ask-world.ts';
import { AGENDA_SCREENS, goTo, here, Shell, spin, tableOf } from '../../support/app/agenda-mount.tsx';

ensureDom();

const DAEMON = 'fy_daemon_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
/** What the address of this ferret's own page is under the test's routes (the chat screen is not declared there). */
const CHAT = `${daemonHomeHref(DAEMON)}/agenda`;
let mounted: Mounted | null = null;
beforeEach(() => {
  forgetDeviceBusy();
  resetSpoken();
  globalThis.localStorage.clear();
  goTo(CHAT);
});
/** The chat's page goes. */
const takeDown = async (): Promise<void> => {
  await mounted?.unmount();
  mounted = null;
};
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
  for (const id of ['A1', 'A2', 'A3', 'A4']) forgetOpenedByItself(id);
  resetSpoken();
});
const props = (subject?: string): PanelProps => ({ subject }) as unknown as PanelProps;
const Foot = ({ children }: { readonly children: ReactNode }) => (
  <div className="fy-chat-input">
    <div>
      <span className="fy-composer-agenda" data-dock-place="agenda" />
    </div>
    {children}
  </div>
);
const at = '2026-12-09T10:05:00.000Z';
const mine = (n: number, over: Parameters<typeof row>[1] = {}) =>
  row(n, { title: `Question ${n}`, from: 'ferret-1', at, ...over });

/** The ferret's page with its line panel, drawn once: `spun` lets the list come. */
const draw = async (rows: ReturnType<typeof mine>[], options: { readonly refused?: boolean } = {}) => {
  const world = askWorld({ '': page(rows) });
  if (options.refused === true) world.daemon.refuse = 500;
  const table = tableOf(world, DAEMON);
  table.modes['ferret-1'] = true;
  const Panel = createAgendaLinePanel(table.runtime);
  mounted = await mount(
    <Shell screens={AGENDA_SCREENS}>
      <Foot>
        <Panel {...props('ferret-1')} />
      </Foot>
    </Shell>,
  );
  await spin();
  return { world, table };
};

describe('opening a ferret', () => {
  it('opens its first item at once: the questions before the Got its, the urgent first, then the one that waited longest', async () => {
    await draw([
      mine(1, { type: 'notice', noticeAs: 'counts' }),
      mine(2, { urgency: 1 }),
      mine(3, { urgency: 3 }),
      mine(4, { urgency: 1, at: '2026-12-09T09:00:00.000Z' }),
    ]);
    expect(here(), 'the urgent question, over its own ferret').toMatch(/\/agenda\/ferret-1\/A3(\?|$)/u);
    expect(openedByItself('A3')).toBe(true);
  });

  it('stays the chat while nothing needs the person: a new answer, a notice for information, Later, a wait on a ferret', async () => {
    await draw([
      mine(1, { type: 'notice', noticeAs: 'told' }),
      mine(2, { waiting: 'snoozed' }),
      mine(3, { type: 'agenda', waiting: 'ferret' }),
    ]);
    expect(here()).toBe(CHAT);
  });

  it('opens nothing once something was pressed, typed or put in a box before the list came; the number is there as it was', async () => {
    const { world } = await draw([mine(1)], { refused: true });
    await interact(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true }));
    });
    world.daemon.refuse = undefined;
    world.changed();
    await spin();
    expect(here()).toBe(CHAT);
    expect(mounted?.container.querySelector('[data-agenda-line]'), 'the number stands as today').not.toBeNull();
  });

  it('opens nothing when the address names something: a message, a file, a tab, a side panel', async () => {
    for (const search of ['?message=m1', '?file=a.ts', '?tab=agenda', '#side']) {
      goTo(`${CHAT}${search}`);
      await draw([mine(1)]);
      expect(window.location.pathname, search).toBe(CHAT);
      expect(`${window.location.search}${window.location.hash}`, search).toBe(search);
      await mounted?.unmount();
      mounted = null;
    }
  });

  it('opens nothing while a call or a dictation runs, and nothing later when it ends', async () => {
    const release = holdDeviceBusy('call');
    try {
      await draw([mine(1)]);
      expect(here()).toBe(CHAT);
    } finally {
      release();
    }
    await spin();
    expect(here(), 'it was said once: the chat').toBe(CHAT);
  });

  it('opens nothing from a list the machine did not answer', async () => {
    const world = askWorld({ '': page([mine(1)]) });
    world.daemon.refuse = 500;
    const table = tableOf(world, DAEMON);
    table.modes['ferret-1'] = true;
    const Panel = createAgendaLinePanel(table.runtime);
    mounted = await mount(
      <Shell screens={AGENDA_SCREENS}>
        <Foot>
          <Panel {...props('ferret-1')} />
        </Foot>
      </Shell>,
    );
    await spin();
    expect(here()).toBe(CHAT);
  });

  it('opens nothing over an item’s own box, where the panel is drawn a second time for that item', async () => {
    const world = askWorld({ '': page([mine(1)]) });
    const table = tableOf(world, DAEMON);
    table.modes['ferret-1'] = true;
    const Panel = createAgendaLinePanel(table.runtime);
    mounted = await mount(
      <Shell screens={AGENDA_SCREENS}>
        <Foot>
          <Panel {...({ subject: 'ferret-1', item: 'A1' } as unknown as PanelProps)} />
        </Foot>
      </Shell>,
    );
    await spin();
    expect(here()).toBe(CHAT);
  });

  it('opens an item nobody has seen open every time the ferret is opened anew, and not again after its X shows the chat', async () => {
    await draw([mine(1)]);
    expect(here()).toMatch(/\/agenda\/ferret-1\/A1(\?|$)/u);
    // The X: the chat, and it stays the chat although the item still needs the person.
    goTo(CHAT);
    window.dispatchEvent(new PopStateEvent('popstate'));
    await spin();
    expect(here()).toBe(CHAT);
    // The chat's page is drawn anew at once (the item stood over it): it is the same opening, and the chat stays.
    await takeDown();
    await draw([mine(1)]);
    expect(here(), 'Back must stay the chat, not open the item again').toBe(CHAT);
    // The person leaves this ferret (another page) and comes again: a fresh page, a fresh word.
    goTo('/');
    await takeDown();
    goTo(CHAT);
    await draw([mine(1)]);
    expect(here()).toMatch(/\/agenda\/ferret-1\/A1(\?|$)/u);
  });

  it('opens no item that was closed on this device, but the next one; and it again once it rested, for then it is a new one', async () => {
    closedItems.note(DAEMON, mine(1), 'what it asked');
    await draw([mine(1)]);
    expect(here(), 'the chat, over a reload too').toBe(CHAT);
    expect(mounted?.container.querySelector('[data-agenda-line]'), 'the number stays').not.toBeNull();
    resetSpoken();
    await takeDown();
    await draw([mine(1), mine(2, { at: '2026-12-09T11:00:00.000Z' })]);
    expect(here()).toMatch(/\/agenda\/ferret-1\/A2(\?|$)/u);
    resetSpoken();
    goTo(CHAT);
    await takeDown();
    await draw([mine(1, { type: 'agenda', waiting: 'ferret' })]);
    await takeDown();
    resetSpoken();
    await draw([mine(1)]);
    expect(here()).toMatch(/\/agenda\/ferret-1\/A1(\?|$)/u);
  });

  it('is not an answer, a dismissal or a sight: opening asks the machine for nothing but the lists', async () => {
    const { world } = await draw([mine(1, { type: 'notice', noticeAs: 'counts' })]);
    const posted = world.daemon.asked.filter(each => each.route.startsWith('POST'));
    expect(posted).toEqual([]);
  });

  it('opens the thing a press on a notice names, never the first item: an address that names an item is not the bare page', async () => {
    goTo(`${CHAT}/ferret-1/A2`);
    await draw([mine(1), mine(2)]);
    expect(here(), 'A2 was named; A1 does not replace it').toBe(`${CHAT}/ferret-1/A2`);
  });
});

/** One notice's own page, which marks it seen once it is left. */
const NoticePage = ({ runtime, id }: { readonly runtime: AgendaRuntime; readonly id: number }) => {
  useSeenPage(runtime, full(id, { type: 'notice', told: true, state: 'open', version: 1 } as never));
  return null;
};

describe('a page that has waited too long', () => {
  it('shows the chat for good when the machine’s own list comes after three seconds, and the item is not opened under the reader', async () => {
    // The page's own clock, set by the test from the first drawing on.
    let shown = 1_000;
    const clock = spyOn(performance, 'now').mockImplementation(() => shown);
    try {
      const { world } = await draw([mine(1)], { refused: true });
      shown += 3_500;
      world.daemon.refuse = undefined;
      world.changed();
      await spin();
    } finally {
      clock.mockRestore();
    }
    expect(here()).toBe(CHAT);
  });
});

describe('a Got it that opened by itself', () => {
  const seenPosts = (world: ReturnType<typeof askWorld>) =>
    world.daemon.asked.filter(each => each.route === 'POST /v1/agenda/notices');

  it('is not seen by the opening alone, and is an ordinary item when it is opened by a press afterwards', async () => {
    const world = askWorld({ '': page([]) });
    const table = tableOf(world, DAEMON);
    markOpenedByItself('A1');
    mounted = await mount(<NoticePage id={1} runtime={table.runtime} />);
    await spin();
    await mounted.unmount();
    mounted = null;
    await spin();
    expect(seenPosts(world), 'left without a word, nothing was seen').toEqual([]);
    expect(openedByItself('A1'), 'it is an ordinary item once its page is closed').toBe(false);
    mounted = await mount(<NoticePage id={1} runtime={table.runtime} />);
    await spin();
    await mounted.unmount();
    mounted = null;
    await spin();
    expect(seenPosts(world), 'opened by a press, it is seen when the page is left').toHaveLength(1);
  });
});
