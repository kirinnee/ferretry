/**
 * THE AGENDA NUMBER, ONE PRESS (lizzette, 2026-12-26: 5.0 comes to 2 presses): when exactly ONE item of this ferret needs the owner, a press on the
 * number opens THAT item at once, over the chat; its spoken name says so. With two or more the list opens, as before.
 */

import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { ensureDom, interact, type Mounted } from '@ferretry/app/testing';
import type { PanelProps } from '@ferretry/kernel/manifest';
import type { ReactNode } from 'react';
import { createAgendaLinePanel } from '../../../app/views/agenda-line-panel.tsx';
import { askWorld, page, row } from '../../support/app/ask-world.ts';
import { AGENDA_SCREENS, goTo, mountShell, spin, tableOf } from '../../support/app/agenda-mount.tsx';

ensureDom();

const DAEMON = 'fy_daemon_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
let mounted: Mounted | null = null;
beforeEach(() => goTo('/'));
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});
const props = (subject?: string): PanelProps => ({ subject }) as unknown as PanelProps;
const draw = async (view: ReactNode): Promise<HTMLElement> => {
  mounted = await mountShell(view, AGENDA_SCREENS);
  return mounted.container;
};
const Foot = ({ children }: { readonly children: ReactNode }) => (
  <div className="fy-chat-input">
    <div>
      <span className="fy-composer-agenda" data-dock-place="agenda" />
    </div>
    {children}
  </div>
);
const mine = (n: number) => row(n, { title: `Question ${n}`, from: 'ferret-1', at: '2026-12-09T10:05:00.000Z' });
const mountLine = async (rows: ReturnType<typeof mine>[]): Promise<HTMLElement> => {
  const world = askWorld({ '': page(rows) });
  const table = tableOf(world, DAEMON);
  table.modes['ferret-1'] = true;
  const Panel = createAgendaLinePanel(table.runtime);
  const root = await draw(
    <Foot>
      <Panel {...props('ferret-1')} />
    </Foot>,
  );
  await spin();
  return root;
};
const press = (root: HTMLElement) =>
  interact(() => {
    root.querySelector<HTMLElement>('[data-agenda-line]')?.click();
  });

describe('the agenda number, one press', () => {
  it('opens the item at once when exactly ONE item needs the owner, and says so', async () => {
    const root = await mountLine([mine(1)]);
    const button = root.querySelector('[data-agenda-line]');
    expect(button?.getAttribute('aria-label'), 'the name says what a press does').toContain('1 waits for you, open it');
    expect(button?.hasAttribute('aria-haspopup'), 'it opens no list').toBe(false);
    await press(root);
    await spin();
    expect(window.location.pathname, 'the item, over the chat').toMatch(/\/agenda\/[^/]+\/[^/]+$/u);
    expect(root.querySelector('[data-agenda-drawer]'), 'no list in between').toBeNull();
  });

  it('opens the LIST with two items, as before, and the name says nothing about opening an item', async () => {
    const root = await mountLine([mine(1), mine(2)]);
    expect(root.querySelector('[data-agenda-line]')?.getAttribute('aria-label')).not.toContain('open it');
    await press(root);
    await spin();
    expect(root.querySelector('[data-agenda-drawer]'), 'the list opens').not.toBeNull();
    expect(window.location.pathname, 'nothing was opened over the chat').toBe('/');
  });

  it('opens the LIST when the one that needs the owner has a resting one beside it (not one item in all groups)', async () => {
    const root = await mountLine([
      mine(1),
      row(2, { title: 'Question 2', from: 'ferret-1', waiting: 'snoozed', at: '2026-12-09T10:05:00.000Z' }),
    ]);
    expect(root.querySelector('[data-agenda-line]')?.getAttribute('aria-label')).not.toContain('open it');
    await press(root);
    await spin();
    expect(root.querySelector('[data-agenda-drawer]'), 'the list opens').not.toBeNull();
  });

  it('keeps the focus on the number when it is pressed, and a second item that arrives later changes nothing but the number', async () => {
    const world = askWorld({ '': page([mine(1)]) });
    const table = tableOf(world, DAEMON);
    table.modes['ferret-1'] = true;
    const Panel = createAgendaLinePanel(table.runtime);
    const root = await draw(
      <Foot>
        <Panel {...props('ferret-1')} />
      </Foot>,
    );
    await spin();
    await press(root);
    await spin();
    const where = window.location.pathname;
    expect(where).toMatch(/\/agenda\/[^/]+\/[^/]+$/u);
    expect(document.activeElement, 'the focus stands on the number, where it comes back to').toBe(
      root.querySelector('[data-agenda-line]'),
    );
    world.daemon.pages[''] = page([mine(1), mine(2)]);
    world.changed();
    await spin();
    expect(window.location.pathname, 'the item stays open: nothing else moves').toBe(where);
    expect(root.querySelector('[data-agenda-drawer]'), 'no list springs open').toBeNull();
    expect(root.querySelector('[data-agenda-line]')?.getAttribute('aria-label'), 'only the number changes').toContain(
      '2 wait for you',
    );
  });
});
