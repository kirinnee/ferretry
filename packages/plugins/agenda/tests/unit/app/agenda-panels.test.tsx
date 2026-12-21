/**
 * THE TWO PANELS BESIDE A FERRET'S CHAT (G1): its agenda grouped by whose turn it is, and the one line above the composer
 * that counts what needs the owner and opens the oldest such ask.
 */

import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { ensureDom, type Mounted, ShellContext } from '@ferretry/app/testing';
import type { PanelProps } from '@ferretry/kernel/manifest';
import type { ReactNode } from 'react';
import { createAgendaLinePanel } from '../../../app/views/agenda-line-panel.tsx';
import { createAgendaPanel } from '../../../app/views/agenda-panel.tsx';
import { chatLineMode } from '../../../app/lib/chat-line-mode.ts';
import { askWorld, page, row } from '../../support/app/ask-world.ts';
import {
  AGENDA_SCREENS,
  click,
  goTo,
  here,
  listRequests,
  mountShell,
  tableOf,
} from '../../support/app/agenda-mount.tsx';

ensureDom();

const DAEMON = 'fy_daemon_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
let mounted: Mounted | null = null;
beforeEach(() => goTo('/'));
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});
const draw = async (view: ReactNode): Promise<HTMLElement> => {
  mounted = await mountShell(view, AGENDA_SCREENS);
  return mounted.container;
};
const props = (subject?: string): PanelProps => ({ subject }) as unknown as PanelProps;

const MIXED = [
  row(1, { title: 'Pick a colour', from: 'ferret-1', at: '2026-12-09T10:05:00.000Z' }),
  row(2, { title: 'Pick a size', from: 'ferret-1', at: '2026-12-09T10:01:00.000Z' }),
  row(3, { title: 'Build runs', from: 'ferret-1', waiting: 'ferret', at: '2026-12-09T10:09:00.000Z' }),
];

describe('a ferret’s agenda panel', () => {
  it('draws nothing without a ferret', async () => {
    const Panel = createAgendaPanel(tableOf(askWorld({ '': page(MIXED) }), DAEMON).runtime);
    const root = await draw(<Panel {...props(undefined)} />);
    expect(root.innerHTML).toBe('');
  });

  it('reads that ferret’s open asks in ONE query and groups them by whose turn it is', async () => {
    const table = tableOf(askWorld({ '': page(MIXED) }), DAEMON);
    table.ferrets = [{ id: 'ferret-1', name: 'ms-98' }];
    const Panel = createAgendaPanel(table.runtime);
    const root = await draw(<Panel {...props('ferret-1')} />);
    expect(table.world.daemon.asked.find(each => each.route === 'GET /v1/agenda/asks')?.query?.in).toBe(
      'ferret:ferret-1',
    );
    expect(listRequests(table)).toBe(1);
    const group = (id: string) =>
      [...root.querySelectorAll(`[data-asks-group="${id}"] .fy-ask-row__title`)].map(t => t.textContent);
    expect(group('needs-you')).toEqual(['Pick a colour', 'Pick a size']);
    expect(group('waiting')).toEqual(['Build runs']);
    expect(root.querySelector('[data-asks-group="needs-you"] .fy-ask-row__from')?.textContent).toBe('Ms-98');
  });

  it('opens an ask on its own page', async () => {
    const table = tableOf(askWorld({ '': page(MIXED) }), DAEMON);
    const Panel = createAgendaPanel(table.runtime);
    const root = await draw(<Panel {...props('ferret-1')} />);
    await click(root, '[data-ask="A3"] button');
    expect(here()).toBe(`/d/${DAEMON}/agenda/ferret-1/A3`);
  });

  it('says “Nothing asked.” of a ferret whose whole list is empty, and “Reading…” until it has read it all', async () => {
    const empty = tableOf(askWorld({ '': page([]) }), DAEMON);
    const Panel = createAgendaPanel(empty.runtime);
    let root = await draw(<Panel {...props('ferret-1')} />);
    expect(root.querySelector('[data-agenda-tab-empty]')?.textContent).toBe('Nothing asked.');
    await mounted?.unmount();
    const w = askWorld({ '': page([]) });
    w.daemon.hang = true;
    const Reading = createAgendaPanel(tableOf(w, DAEMON).runtime);
    root = await draw(<Reading {...props('ferret-1')} />);
    expect(root.querySelector('[data-agenda-tab-empty]')?.textContent).toBe('Reading…');
  });

  it('says it could not read, never an empty agenda, when the machine refuses', async () => {
    const w = askWorld({ '': page(MIXED) });
    w.daemon.refuse = 500;
    const Panel = createAgendaPanel(tableOf(w, DAEMON).runtime);
    const root = await draw(<Panel {...props('ferret-1')} />);
    const failed = root.querySelector('[data-agenda-tab-failed]');
    expect(failed?.textContent).toBe('Couldn’t read this ferret’s agenda.');
    expect(failed?.getAttribute('role')).toBe('alert');
    expect(root.querySelector('[data-agenda-tab-empty]')).toBeNull();
  });
});

describe('the agenda line above the composer', () => {
  const line = (root: HTMLElement) => root.querySelector('[data-agenda-line]');

  it('draws nothing without a ferret, or for an empty one', async () => {
    const Panel = createAgendaLinePanel(tableOf(askWorld({ '': page(MIXED) }), DAEMON).runtime);
    expect((await draw(<Panel {...props(undefined)} />)).innerHTML).toBe('');
    await mounted?.unmount();
    expect((await draw(<Panel {...props('')} />)).innerHTML).toBe('');
  });

  it('counts what needs the owner, and a tap opens the OLDEST such ask on its own page', async () => {
    const table = tableOf(askWorld({ '': page(MIXED) }), DAEMON);
    table.modes['ferret-1'] = true;
    const Panel = createAgendaLinePanel(table.runtime);
    const root = await draw(<Panel {...props('ferret-1')} />);
    expect(line(root)?.textContent).toBe('Agenda · 2 need you');
    // The ferret's own list, no names read for a line that never says them.
    expect(table.routes).not.toContain('GET /v1/ferrets');
    await click(root, '[data-agenda-line]');
    expect(here()).toBe(`/d/${DAEMON}/agenda/ferret-1/A2`);
  });

  it('says “1 needs you” for one', async () => {
    const table = tableOf(askWorld({ '': page([MIXED[0] as never, MIXED[2] as never]) }), DAEMON);
    table.modes['ferret-1'] = true;
    const Panel = createAgendaLinePanel(table.runtime);
    const root = await draw(<Panel {...props('ferret-1')} />);
    expect(line(root)?.textContent).toBe('Agenda · 1 needs you');
  });

  it('counts what is open, and opens the first, when only the ferret has a turn', async () => {
    const table = tableOf(askWorld({ '': page([MIXED[2] as never]) }), DAEMON);
    table.modes['ferret-1'] = true;
    const Panel = createAgendaLinePanel(table.runtime);
    const root = await draw(<Panel {...props('ferret-1')} />);
    expect(line(root)?.textContent).toBe('Agenda · 1 open');
    await click(root, '[data-agenda-line]');
    expect(here()).toBe(`/d/${DAEMON}/agenda/ferret-1/A3`);
  });

  // A ferret waiting on a harness dialog has the harness's own card in its chat, so the line does not count that wait.
  const DIALOG = row(4, {
    title: 'Derron is waiting on a dialog',
    from: 'ferret-1',
    raiser: 'conversation',
    raisedBy: 'daemon',
    harnessPrompt: true,
    at: '2026-12-09T10:00:00.000Z',
  });

  it('does not count a ferret’s wait on a harness dialog, which its chat already has a card for', async () => {
    const table = tableOf(askWorld({ '': page([DIALOG, MIXED[0] as never]) }), DAEMON);
    table.modes['ferret-1'] = true;
    const Panel = createAgendaLinePanel(table.runtime);
    const root = await draw(<Panel {...props('ferret-1')} />);
    expect(line(root)?.textContent).toBe('Agenda · 1 needs you');
    // A tap opens the oldest ask that is NOT the dialog's.
    await click(root, '[data-agenda-line]');
    expect(here()).toBe(`/d/${DAEMON}/agenda/ferret-1/A1`);
  });

  it('draws no line at all when the dialog wait is the only open ask', async () => {
    const table = tableOf(askWorld({ '': page([DIALOG]) }), DAEMON);
    table.modes['ferret-1'] = true;
    const Panel = createAgendaLinePanel(table.runtime);
    expect(line(await draw(<Panel {...props('ferret-1')} />))).toBeNull();
  });

  it('counts the dialog wait when the plugin that draws the harness card is off, since nothing else shows it', async () => {
    const off = {
      runtime: {
        appHook: () => undefined,
        surfaces: [{ id: 'claude-code' }],
        listedSurfaces: () => [],
        standing: () => ({ state: 'blocked', reason: 'off' }),
        subscribe: () => () => undefined,
        version: () => 0,
      },
      // No plugin declares a screen here, so every link is the Agenda's own.
      views: { screens: new Map() },
      routes: {
        href: () => {
          throw new Error('no screen');
        },
      },
      plan: { panels: () => [] },
    };
    const table = tableOf(askWorld({ '': page([DIALOG]) }), DAEMON);
    table.modes['ferret-1'] = true;
    const Panel = createAgendaLinePanel(table.runtime);
    mounted = await mountShell(
      <ShellContext.Provider value={off as never}>
        <Panel {...props('ferret-1')} />
      </ShellContext.Provider>,
      AGENDA_SCREENS,
    );
    expect(line(mounted.container)?.textContent).toBe('Agenda · 1 needs you');
  });

  it('draws nothing when nothing is open', async () => {
    const table = tableOf(askWorld({ '': page([]) }), DAEMON);
    table.modes['ferret-1'] = true;
    const Panel = createAgendaLinePanel(table.runtime);
    expect(line(await draw(<Panel {...props('ferret-1')} />))).toBeNull();
  });

  it('draws nothing while the ferret does not work in agenda mode, and tells the chat so', async () => {
    const table = tableOf(askWorld({ '': page(MIXED) }), DAEMON);
    table.modes['ferret-1'] = false;
    const Panel = createAgendaLinePanel(table.runtime);
    const root = await draw(<Panel {...props('ferret-1')} />);
    expect(line(root)).toBeNull();
    expect(chatLineMode.shown(DAEMON, 'ferret-1')).toBe(false);
    // The panel going away forgets it: a count is never hidden for a line nobody draws.
    await mounted?.unmount();
    mounted = null;
    expect(chatLineMode.shown(DAEMON, 'ferret-1')).toBe(true);
  });

  it('takes a mode it cannot read as “no”, so the chat never draws a line it cannot back', async () => {
    const table = tableOf(askWorld({ '': page(MIXED) }), DAEMON);
    const Panel = createAgendaLinePanel(table.runtime);
    const root = await draw(<Panel {...props('ferret-2')} />);
    expect(line(root)).toBeNull();
    expect(chatLineMode.shown(DAEMON, 'ferret-2')).toBe(false);
  });

  it('says nothing of a list it only holds, until the machine has answered', async () => {
    const w = askWorld({ '': page(MIXED) });
    const first = tableOf(w, DAEMON);
    first.modes['ferret-1'] = true;
    const Panel = createAgendaLinePanel(first.runtime);
    await draw(<Panel {...props('ferret-1')} />);
    await mounted?.unmount();
    // A new page load: the machine has not answered, so the list is only held, and a held list is never counted.
    w.daemon.hang = true;
    const again = tableOf(w, DAEMON);
    again.modes['ferret-1'] = true;
    const Held = createAgendaLinePanel(again.runtime);
    const root = await draw(<Held {...props('ferret-1')} />);
    expect(line(root)).toBeNull();
  });
});
