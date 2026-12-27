/**
 * THE AGENDA NUMBER CALLS (Kirin, 2026-12-26: "icon on the bottom right IS nice, but it should call to attention MORE"): its tone says what
 * waits (the ground is the stylesheet's), and ONE gentle movement plays when the number of waiting items GROWS: never when the number is first
 * drawn (opening a chat, a reload), never when it falls. Two names ('a', 'b') for the one movement, so a second rise replays it.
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

describe('the agenda number when something waits', () => {
  it('says its tone, and moves on a rise, never on the first drawing or a fall', async () => {
    let clock = 1_000;
    const world = askWorld({ '': page([mine(1), mine(2)]) }, () => clock);
    const table = tableOf(world, DAEMON);
    table.modes['ferret-1'] = true;
    const Panel = createAgendaLinePanel(table.runtime);
    const root = await draw(
      <Foot>
        <Panel {...props('ferret-1')} />
      </Foot>,
    );
    await spin();
    const key = () => root.querySelector('[data-agenda-line]');
    expect(key()?.getAttribute('data-tone'), 'two items need the owner').toBe('needs');
    expect(key()?.hasAttribute('data-grew'), 'the first drawing moves nothing').toBe(false);

    world.daemon.pages[''] = page([mine(1), mine(2), mine(3)]);
    clock += 120_000;
    world.changed();
    await spin();
    expect(key()?.getAttribute('data-grew'), 'a rise from 2 to 3 plays the movement').toBe('a');

    await interact(() => {
      key()?.dispatchEvent(new Event('animationend', { bubbles: true }));
    });
    expect(key()?.hasAttribute('data-grew'), 'the movement ends and is taken away').toBe(false);

    world.daemon.pages[''] = page([mine(1)]);
    clock += 120_000;
    world.changed();
    await spin();
    expect(key()?.hasAttribute('data-grew'), 'a fall moves nothing').toBe(false);

    world.daemon.pages[''] = page([mine(1), mine(4)]);
    clock += 120_000;
    world.changed();
    await spin();
    expect(key()?.hasAttribute('data-grew'), 'a second rise plays the movement again').toBe(true);
  });

  it('moves for the FIRST item that arrives in a chat whose list was read and empty (none to one), and is taken away when the movement ends', async () => {
    const world = askWorld({ '': page([]) });
    const table = tableOf(world, DAEMON);
    table.modes['ferret-1'] = true;
    const Panel = createAgendaLinePanel(table.runtime);
    const root = await draw(
      <Foot>
        <Panel {...props('ferret-1')} />
      </Foot>,
    );
    await spin();
    expect(root.querySelector('[data-agenda-line]'), 'no open item: not drawn').toBeNull();
    world.daemon.pages[''] = page([mine(1)]);
    clock += 120_000;
    world.changed();
    await spin();
    const key = () => root.querySelector('[data-agenda-line]');
    expect(key()?.getAttribute('data-grew'), 'none to one calls').toBe('a');
    await interact(() => {
      key()?.dispatchEvent(new Event('animationend', { bubbles: true }));
    });
    expect(
      key()?.hasAttribute('data-grew'),
      'the movement is taken away when it ends: a button that comes back plays nothing',
    ).toBe(false);
  });

  it('a chat opened with three items moves nothing', async () => {
    const world = askWorld({ '': page([mine(1), mine(2), mine(3)]) });
    const table = tableOf(world, DAEMON);
    table.modes['ferret-1'] = true;
    const Panel = createAgendaLinePanel(table.runtime);
    const root = await draw(
      <Foot>
        <Panel {...props('ferret-1')} />
      </Foot>,
    );
    await spin();
    expect(root.querySelector('[data-agenda-line]')?.hasAttribute('data-grew')).toBe(false);
  });
});
