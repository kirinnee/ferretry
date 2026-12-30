/**
 * THE BIG NUMBER (the owner's wish, 2026-12-28): the badge on the
 * agenda button counts ONLY what needs the owner (the list's "Needs you" group, one source), is not drawn at 0, says "9+" from 10 on, is not counted
 * by an information item, falls when an item is answered elsewhere, and is spoken as "Agenda, 2 wait for you". Made-up items only.
 */

import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { ensureDom, interact, type Mounted, settleUntil } from '@ferretry/app/testing';
import type { PanelProps } from '@ferretry/kernel/manifest';
import type { ReactNode } from 'react';
import { needsBadge, spokenPart } from '../../../app/lib/chip-count.ts';
import { groupAsks } from '../../../app/lib/group-asks.ts';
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
const Foot = ({ children }: { readonly children: ReactNode }) => (
  <div className="fy-chat-input">
    <div>
      <span className="fy-composer-agenda" data-dock-place="agenda" />
    </div>
    {children}
  </div>
);
const mine = (n: number) => row(n, { title: `Question ${n}`, from: 'ferret-1', at: '2026-12-09T10:05:00.000Z' });
const info = (n: number) => row(n, { title: `Note ${n}`, from: 'ferret-1', type: 'notice' });
const many = (count: number) => Array.from({ length: count }, (_, index) => mine(index + 1));

describe('the badge text', () => {
  const badge = (rows: Parameters<typeof groupAsks>[0], cut = false) => needsBadge(groupAsks(rows), cut);
  it('is nothing at 0, the number at 1 and 2, and 9+ from 10 on', () => {
    expect(badge([])).toBeUndefined();
    expect(badge(many(1))).toBe('1');
    expect(badge(many(2))).toBe('2');
    expect(badge(many(9))).toBe('9');
    expect(badge(many(10))).toBe('9+');
    expect(badge(many(12))).toBe('9+');
  });
  it('does not count an information item, an item with the ferret, or a new answer', () => {
    expect(badge([info(1), info(2)])).toBeUndefined();
    expect(
      badge([row(1, { waiting: 'ferret' }), row(2, { type: 'agenda', waiting: 'ferret', gotIt: 'first' })]),
    ).toBeUndefined();
    expect(badge([...many(2), info(7)])).toBe('2');
  });
  it('says n+ while more pages wait behind a list that was cut short', () => {
    expect(badge(many(2), true)).toBe('2+');
    expect(badge(many(12), true)).toBe('9+');
  });
  it('speaks what needs the owner as "wait for you" and leaves the other parts as they are', () => {
    expect(spokenPart({ number: '1', text: '1 needs you' }, 'needs-you')).toBe('1 waits for you');
    expect(spokenPart({ number: '2', text: '2 need you, 1 urgent' }, 'needs-you')).toBe('2 wait for you, 1 urgent');
    expect(spokenPart({ number: '1+', text: '1+ need you' }, 'needs-you')).toBe('1+ wait for you');
    expect(spokenPart({ number: '2', text: '2 with the ferret' }, 'waiting')).toBe('2 with the ferret');
  });
});

describe('the badge on the button', () => {
  const mountLine = async (rows: ReturnType<typeof mine>[]) => {
    const world = askWorld({ '': page(rows) });
    const table = tableOf(world, DAEMON);
    table.modes['ferret-1'] = true;
    const Panel = createAgendaLinePanel(table.runtime);
    mounted = await mountShell(
      <Foot>
        <Panel {...props('ferret-1')} />
      </Foot>,
      AGENDA_SCREENS,
    );
    await spin();
    const root = mounted.container;
    return {
      world,
      root,
      badge: () => root.querySelector('[data-agenda-badge]'),
      key: () => root.querySelector('[data-agenda-line]'),
    };
  };

  it('draws 1, then 2, as a big number that the screen reader does not read twice; the button says it', async () => {
    const one = await mountLine([mine(1)]);
    expect(one.badge()?.textContent).toBe('1');
    expect(one.badge()?.getAttribute('aria-hidden')).toBe('true');
    expect(one.key()?.getAttribute('aria-label')).toBe('Agenda, 1 waits for you, open it');
    await mounted?.unmount();
    const two = await mountLine([mine(1), mine(2)]);
    expect(two.badge()?.textContent).toBe('2');
    expect(two.key()?.getAttribute('aria-label')).toBe('Agenda, 2 wait for you');
  });

  it('says 9+ for 12 waiting items, and the button keeps its words exact: "12 wait for you"', async () => {
    const twelve = await mountLine(many(12));
    expect(twelve.badge()?.textContent).toBe('9+');
    expect(twelve.key()?.getAttribute('aria-label')).toBe('Agenda, 12 wait for you');
  });

  it('draws no badge for information alone (the button stays, with the number of what is to read)', async () => {
    const only = await mountLine([info(1), info(2)]);
    expect(only.badge()).toBeNull();
    expect(only.key()?.getAttribute('data-tone')).toBe('quiet');
  });

  it('goes down at once when an item is answered somewhere else', async () => {
    const line = await mountLine([mine(1), mine(2)]);
    expect(line.badge()?.textContent).toBe('2');
    line.world.daemon.pages[''] = page([mine(2)]);
    line.world.changed();
    await spin();
    expect(line.badge()?.textContent).toBe('1');
  });
  it('starts with ONE waiting item, which is answered somewhere else: no button, no badge', async () => {
    const line = await mountLine([mine(1)]);
    expect(line.badge()?.textContent).toBe('1');
    line.world.daemon.pages[''] = page([]);
    line.world.changed();
    // The list is read at most once a second, so the fall to nothing may take that long.
    await settleUntil(() => line.key() === null, 'the button goes with the last item', interact);
    expect(line.badge()).toBeNull();
  });
});
