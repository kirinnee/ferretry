/**
 * A FERRET'S PAGE OPENS ITS FIRST ITEM (`hooks/use-first-item.ts`, the agenda line panel): once per opening, while something needs the person; never over
 * somebody who types or reads, never from a list this device only held, never when the address names something. Made-up items only.
 */

import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { ensureDom, interact, type Mounted, mount } from '@ferretry/app/testing';
import { holdDeviceBusy } from '@ferretry/app';
import type { PanelProps } from '@ferretry/kernel/manifest';
import type { ReactNode } from 'react';
import { forgetOpenedByItself, openedByItself } from '../../../app/lib/first-item.ts';
import { daemonHomeHref } from '../../../app/shell.ts';
import { createAgendaLinePanel } from '../../../app/views/agenda-line-panel.tsx';
import { askWorld, page, row } from '../../support/app/ask-world.ts';
import { AGENDA_SCREENS, goTo, here, Shell, spin, tableOf } from '../../support/app/agenda-mount.tsx';

ensureDom();

const DAEMON = 'fy_daemon_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
/** What the address of this ferret's own page is under the test's routes (the chat screen is not declared there). */
const CHAT = `${daemonHomeHref(DAEMON)}/agenda`;
let mounted: Mounted | null = null;
beforeEach(() => goTo(CHAT));
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
  for (const id of ['A1', 'A2', 'A3', 'A4']) forgetOpenedByItself(id);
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
const draw = async (rows: ReturnType<typeof mine>[], options: { readonly hang?: boolean } = {}) => {
  const world = askWorld({ '': page(rows) });
  world.daemon.hang = options.hang === true;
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
      mine(3, { urgency: 5 }),
      mine(4, { urgency: 1, at: '2026-12-09T09:00:00.000Z' }),
    ]);
    expect(here(), 'the urgent question, over its own ferret').toMatch(/\/agenda\/ferret-1\/A3(\?|$)/u);
    expect(openedByItself('A3')).toBe(true);
  });

  it('stays the chat while nothing needs the person: a new answer, a notice for information, Later, a wait on a ferret', async () => {
    await draw([
      mine(1, { type: 'notice', noticeAs: 'info' }),
      mine(2, { waiting: 'snoozed' }),
      mine(3, { type: 'agenda', waiting: 'ferret' }),
    ]);
    expect(here()).toBe(CHAT);
  });

  it('opens nothing once something was pressed, typed or put in a box before the list came; the number is there as it was', async () => {
    const { world } = await draw([mine(1)], { hang: true });
    await interact(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true }));
    });
    world.daemon.hang = false;
    world.changed();
    await spin();
    expect(here()).toBe(CHAT);
    expect(mounted?.container.querySelector('[data-agenda-line]'), 'the number stands as today').not.toBeNull();
  });

  it('opens nothing when the address names something: a message, a file, a tab, a side panel', async () => {
    for (const search of ['?message=m1', '?file=a.ts', '?tab=agenda', '#side']) {
      goTo(`${CHAT}${search}`);
      await draw([mine(1)]);
      expect(here().startsWith(`${CHAT}${search}`), search).toBe(true);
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

  it('opens again every time the ferret is opened anew, and not again after its X shows the chat', async () => {
    await draw([mine(1)]);
    expect(here()).toMatch(/\/agenda\/ferret-1\/A1(\?|$)/u);
    // The X: the chat, and it stays the chat although the item still needs the person.
    goTo(CHAT);
    window.dispatchEvent(new PopStateEvent('popstate'));
    await spin();
    expect(here()).toBe(CHAT);
    // The person leaves this ferret and comes again: a fresh page, a fresh word.
    await mounted?.unmount();
    mounted = null;
    await draw([mine(1)]);
    expect(here()).toMatch(/\/agenda\/ferret-1\/A1(\?|$)/u);
  });

  it('is not an answer, a dismissal or a sight: opening asks the machine for nothing but the lists', async () => {
    const { world } = await draw([mine(1, { type: 'notice', noticeAs: 'counts' })]);
    const posted = world.daemon.asked.filter(each => each.route.startsWith('POST'));
    expect(posted).toEqual([]);
  });
});
