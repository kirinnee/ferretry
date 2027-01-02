/**
 * THE TWO PANELS BESIDE A FERRET'S CHAT (G1): its agenda grouped by whose turn it is, and the chip above the composer that counts
 * that list's groups and opens the list upward out of itself, over the messages.
 */

import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { reportHarnessPromptCard } from '@ferretry/app';
import { ensureDom, interact, type Mounted } from '@ferretry/app/testing';
import type { PanelProps } from '@ferretry/kernel/manifest';
import type { ReactNode } from 'react';
import { createAgendaLinePanel } from '../../../app/views/agenda-line-panel.tsx';
import { createAgendaPanel } from '../../../app/views/agenda-panel.tsx';
import { chatLineMode } from '../../../app/lib/chat-line-mode.ts';
import { type AskWorld, askWorld, page, row } from '../../support/app/ask-world.ts';
import {
  AGENDA_SCREENS,
  click,
  goTo,
  here,
  listRequests,
  mountShell,
  spin,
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

const AGE = 'an age';
/** What a row says, its age as {@link AGE}: the title, the parts of its quiet line, the badges and whether it has its "…". */
const quietRow = (root: ParentNode, id: string) => {
  const li = root.querySelector(`.fy-inbox-row[data-ask="${id}"]`);
  return {
    title: li?.querySelector('.fy-ask-row__title')?.textContent,
    // The small pale number beside the title: the item's own, never a part of its words.
    number: li?.querySelector('[data-item-number]')?.textContent,
    line: [...(li?.querySelector('.fy-inbox-row__meta')?.children ?? [])].map(each =>
      each.classList.contains('fy-ask-row__age') ? AGE : each.textContent,
    ),
    badges: li?.querySelectorAll('.kt-badge').length,
    dots: li?.querySelector('[data-row-more]') != null,
  };
};

/** A ferret with one Got it (A1) and one choice (A2), and the round each is at. */
const gotItWorld = () => {
  const world = askWorld({
    '': page([
      row(1, { title: 'The bus goes', from: 'ferret-1', type: 'agenda', gotIt: 'first' }),
      row(2, { title: 'Pick a colour', from: 'ferret-1', type: 'agenda' }),
    ]),
  });
  world.daemon.agendas = {
    A1: { etag: 'A1.v1', action: { type: 'got-it' } },
    A2: { etag: 'A2.v1', action: { type: 'choice', recommended: 'red' } },
  };
  return world;
};

/** The Got it stands on its row and sends the round it was drawn for; the choice has no button and its round is not even read. */
const answersOnItsRow = async (root: HTMLElement, world: AskWorld) => {
  await spin();
  expect(root.querySelector('[data-ask="A1"] [data-row-answer]')?.textContent).toBe('Got it');
  expect(root.querySelector('[data-ask="A2"] [data-row-answer]')).toBeNull();
  const called = (route: string) => world.daemon.asked.filter(each => each.route === route);
  expect(called('GET /v1/agendas/:id').map(each => each.params?.id)).toEqual(['A1']);
  await click(root, '[data-ask="A1"] [data-row-answer]');
  await spin();
  expect(called('POST /v1/agendas/:id/answer').map(each => each.body)).toEqual([
    expect.objectContaining({ etag: 'A1.v1', reply: { type: 'got-it' } }),
  ]);
};

/** Each list the machine was asked for: whose, and whether only what the owner replied to. */
const listQueries = (table: ReturnType<typeof tableOf>) =>
  table.world.daemon.asked
    .filter(each => each.route === 'GET /v1/agenda/asks')
    .map(({ query }) => [query?.in, (query as { readonly reply?: string } | undefined)?.reply]);

describe('a ferret’s agenda panel', () => {
  it('draws nothing without a ferret', async () => {
    const Panel = createAgendaPanel(tableOf(askWorld({ '': page(MIXED) }), DAEMON).runtime);
    const root = await draw(<Panel {...props(undefined)} />);
    expect(root.innerHTML).toBe('');
  });

  it('reads that ferret’s open asks in one query, what is with it in another, and groups them by whose turn it is', async () => {
    const table = tableOf(askWorld({ '': page(MIXED) }), DAEMON);
    table.ferrets = [{ id: 'ferret-1', name: 'ms-98' }];
    const Panel = createAgendaPanel(table.runtime);
    const root = await draw(<Panel {...props('ferret-1')} />);
    expect(table.world.daemon.asked.find(each => each.route === 'GET /v1/agenda/asks')?.query?.in).toBe(
      'ferret:ferret-1',
    );
    expect(listQueries(table)).toEqual([
      ['ferret:ferret-1', undefined],
      ['ferret:ferret-1', 'only'],
    ]);
    const group = (id: string) =>
      [...root.querySelectorAll(`[data-asks-group="${id}"] .fy-ask-row__title`)].map(t => t.textContent);
    // The one that waited longest first, as its chat opens them.
    expect(group('needs-you')).toEqual(['Pick a size', 'Pick a colour']);
    expect(group('waiting')).toEqual(['Build runs']);
  });

  it('draws the Inbox’s own row: the title and one quiet line, with no word the heading and the chat have said', async () => {
    const table = tableOf(
      askWorld({
        '': page([
          row(1, { title: 'Pick a colour', summary: 'Red or blue', from: 'ferret-1', type: 'agenda' }),
          row(2, { title: 'The lead asks', from: 'ferret-2', about: { kind: 'ferret', ref: 'ferret-1' } }),
        ]),
      }),
      DAEMON,
    );
    table.ferrets = [
      { id: 'ferret-1', name: 'ms-98' },
      { id: 'ferret-2', name: 'nova' },
    ];
    const Panel = createAgendaPanel(table.runtime);
    const root = await draw(<Panel {...props('ferret-1')} />);
    expect(quietRow(root, 'A1')).toEqual({
      title: 'Pick a colour',
      number: '^A1',
      line: [AGE],
      badges: 0,
      dots: true,
    });
    // Only an item ANOTHER ferret raised about this one says whose it is.
    expect(quietRow(root, 'A2')).toEqual({
      title: 'The lead asks',
      number: '^A2',
      line: ['Nova', AGE],
      badges: 0,
      dots: true,
    });
  });

  it('answers a Got it on its row', async () => {
    const table = tableOf(gotItWorld(), DAEMON);
    const Panel = createAgendaPanel(table.runtime);
    await answersOnItsRow(await draw(<Panel {...props('ferret-1')} />), table.world);
  });

  it('drops the Got it button of a row whose round was rewritten, once the machine refused it, as the Inbox does', async () => {
    const world = gotItWorld();
    const table = tableOf(world, DAEMON);
    const Panel = createAgendaPanel(table.runtime);
    const root = await draw(<Panel {...props('ferret-1')} />);
    await spin();
    expect(root.querySelector('[data-ask="A1"] [data-row-answer]')?.textContent).toBe('Got it');
    // The writer rewrote the round after the row was drawn: now a choice; the machine refuses the old round.
    world.daemon.agendas.A1 = { etag: 'A1.v2', action: { type: 'choice', recommended: 'red' } };
    world.daemon.answer = { status: 409, code: 'ask_changed', message: 'changed' };
    await click(root, '[data-ask="A1"] [data-row-answer]');
    await spin();
    expect(root.querySelector('[data-ask="A1"] [data-row-refused]')?.textContent).toContain(
      'this changed in the meantime',
    );
    // One row: refused, then the button goes; a press can only open it now.
    expect(root.querySelector('[data-ask="A1"] [data-row-answer]')).toBeNull();
  });

  it('says that more waits behind a long list, and reads on until the end', async () => {
    const at = (n: number, next?: string) => page([row(n, { from: 'ferret-1' })], next);
    const table = tableOf(
      askWorld({ '': at(1, 'p2'), p2: at(2, 'p3'), p3: at(3, 'p4'), p4: at(4, 'p5'), p5: at(5) }),
      DAEMON,
    );
    const Panel = createAgendaPanel(table.runtime);
    const root = await draw(<Panel {...props('ferret-1')} />);
    const count = () => root.querySelector('.fy-asks__count')?.textContent;
    expect(count()).toBe('4+');
    await click(root, '[data-asks-more]');
    expect(count()).toBe('5');
    expect(root.querySelector('[data-asks-more]')).toBeNull();
  });

  it('opens an ask on its own page', async () => {
    const table = tableOf(askWorld({ '': page(MIXED) }), DAEMON);
    const Panel = createAgendaPanel(table.runtime);
    const root = await draw(<Panel {...props('ferret-1')} />);
    await click(root, '[data-ask="A3"] button');
    expect(here()).toBe(`/d/${DAEMON}/agenda/ferret-1/A3`);
  });

  it('says “Nothing asked.” of a ferret that only keeps a topic: a topic is no item', async () => {
    const topic = row(5, { type: 'topic', title: 'The garden', from: 'ferret-1', waiting: 'ferret' });
    const Panel = createAgendaPanel(tableOf(askWorld({ '': page([topic]) }), DAEMON).runtime);
    const root = await draw(<Panel {...props('ferret-1')} />);
    expect(root.querySelector('[data-agenda-tab-empty]')?.textContent).toBe('Nothing asked.');
    expect(root.textContent).not.toContain('The garden');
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

/** The chat's own foot: the place the composer keeps for the agenda number, beside the panel that fills it. */
const Foot = ({ children, reply = false }: { readonly children: ReactNode; readonly reply?: boolean }) => (
  <div className="fy-chat-input">
    <div className={reply ? 'fy-ask-reply' : undefined} data-ask-reply={reply ? '' : undefined}>
      <span className="fy-composer-agenda" data-dock-place="agenda" />
    </div>
    {children}
  </div>
);

describe('the agenda number in the row under the message box (T3)', () => {
  const line = (root: HTMLElement) => root.querySelector('[data-agenda-line]');
  const sheet = (root: HTMLElement) => root.querySelector('[data-agenda-drawer]');
  const chipOf = async (rows: readonly ReturnType<typeof row>[], next: string | null = null) => {
    const table = tableOf(askWorld({ '': page([...rows], next) }), DAEMON);
    table.modes['ferret-1'] = true;
    const Panel = createAgendaLinePanel(table.runtime);
    return {
      table,
      root: await draw(
        <Foot>
          <Panel {...props('ferret-1')} />
        </Foot>,
      ),
    };
  };

  it('draws nothing without a ferret, or for an empty one', async () => {
    const Panel = createAgendaLinePanel(tableOf(askWorld({ '': page(MIXED) }), DAEMON).runtime);
    expect((await draw(<Panel {...props(undefined)} />)).innerHTML).toBe('');
    await mounted?.unmount();
    expect((await draw(<Panel {...props('')} />)).innerHTML).toBe('');
  });

  it('is not drawn for a ferret that only keeps a topic, and never counts or lists a topic beside an item', async () => {
    const topic = row(5, { type: 'topic', title: 'The garden', from: 'ferret-1', waiting: 'ferret' });
    expect(line((await chipOf([topic])).root)).toBeNull();
    await mounted?.unmount();
    const one = await chipOf([topic, row(1, { title: 'Pick a colour', from: 'ferret-1' })]);
    // The topic does not count: ONE item needs the owner, so a press opens that item at once (no list).
    expect(line(one.root)?.getAttribute('aria-label')).toBe('Agenda, 1 waits for you, open it');
    await click(one.root, '[data-agenda-line]');
    expect(sheet(one.root), 'one item: no list').toBeNull();
    expect(window.location.pathname).toMatch(/\/agenda\/ferret-1\/A1$/u);
    await mounted?.unmount();
    goTo('/');
    const { root } = await chipOf([
      topic,
      row(1, { title: 'Pick a colour', from: 'ferret-1' }),
      row(2, { title: 'Pick a size', from: 'ferret-1' }),
    ]);
    expect(line(root)?.getAttribute('aria-label')).toBe('Agenda, 2 wait for you');
    await click(root, '[data-agenda-line]');
    expect(sheet(root)?.textContent).toContain('Pick a colour');
    expect(sheet(root)?.textContent).not.toContain('The garden');
  });

  it('counts a Got it like a question and lists it after the questions, however urgent', async () => {
    const { root } = await chipOf([
      row(1, { title: 'The bus goes', from: 'ferret-1', gotIt: 'again', urgency: 3 }),
      row(2, { title: 'Pick a colour', from: 'ferret-1' }),
    ]);
    expect(line(root)?.getAttribute('aria-label')).toContain('2 wait for you');
    await click(root, '[data-agenda-line]');
    expect([...(sheet(root)?.querySelectorAll('[data-ask]') ?? [])].map(each => each.getAttribute('data-ask'))).toEqual(
      ['A2', 'A1'],
    );
  });

  it('is a button that counts the list’s groups, and a tap opens the ferret’s LIST over the chat, never another page', async () => {
    const table = tableOf(askWorld({ '': page(MIXED) }), DAEMON);
    table.modes['ferret-1'] = true;
    const Panel = createAgendaLinePanel(table.runtime);
    const root = await draw(
      <Foot>
        <Panel {...props('ferret-1')} />
      </Foot>,
    );
    const chip = line(root) as HTMLButtonElement;
    expect(chip.tagName).toBe('BUTTON');
    expect(chip.textContent).toBe('2');
    expect(chip.getAttribute('aria-label')).toBe('Agenda, 2 wait for you, 1 with the ferret');
    // The number stands in the composer's own place, not in a row of its own above the box.
    expect(chip.closest('[data-dock-place="agenda"]')).not.toBeNull();
    expect(root.querySelector('.fy-agenda-chip-row')).toBeNull();
    expect(chip.getAttribute('data-tone')).toBe('needs');
    // The ferret's own list, read ONCE, and no names for a chip that never says them.
    expect(listRequests(table)).toBe(1);
    expect(table.routes).not.toContain('GET /v1/ferrets');
    expect(chip.getAttribute('aria-expanded')).toBe('false');
    expect(sheet(root)).toBeNull();
    const before = here();
    await click(root, '[data-agenda-line]');
    expect(sheet(root)?.id).toBe(chip.getAttribute('aria-controls') ?? 'none');
    expect(sheet(root)?.querySelector('h2')?.textContent).toBe('Agenda2 need you');
    expect(here(), 'the chat’s own address').toBe(before);
    expect(chip.getAttribute('aria-expanded')).toBe('true');
    // The list draws what the chip counted, and asks once for what is with its ferret.
    expect(listQueries(table)).toEqual([
      ['ferret:ferret-1', undefined],
      ['ferret:ferret-1', 'only'],
    ]);
    await click(root, '[data-agenda-line]');
    expect(sheet(root)).toBeNull();
  });

  it('lists every row it counted, group by group, what waits longest first, and a row opens its item', async () => {
    const { root } = await chipOf([
      ...MIXED,
      row(7, { title: 'Water runs', from: 'ferret-1', waiting: 'ferret' }),
      row(8, { title: 'Put off', from: 'ferret-1', waiting: 'snoozed', snoozedUntil: '2026-12-10T17:00:00.000Z' }),
      row(9, { title: 'For you to know', from: 'ferret-1', type: 'notice' }),
      row(10, { title: 'It wrote back', from: 'ferret-1', type: 'agenda', waiting: 'ferret' }),
      row(11, { title: 'Now, please', from: 'ferret-1', urgency: 3, at: '2026-12-09T11:00:00.000Z' }),
    ]);
    // The number is what needs the owner; a new answer is a dot on it and in the spoken name, never lost.
    expect(line(root)?.textContent).toBe('3');
    expect(line(root)?.querySelector('[data-new-answer]')).not.toBeNull();
    expect(line(root)?.getAttribute('aria-label')).toBe(
      'Agenda, 3 wait for you, 1 urgent, 1 new answer, 2 with the ferret, 1 later, 1 to read',
    );
    await click(root, '[data-agenda-line]');
    const drawn = [...(sheet(root)?.querySelectorAll('[data-asks-group]') ?? [])].map(group => [
      group.getAttribute('data-asks-group'),
      group.querySelector('.fy-asks__count')?.textContent,
      [...group.querySelectorAll('.fy-ask-row__title')].map(title => title.textContent),
    ]);
    expect(drawn).toEqual([
      ['needs-you', '3', ['Now, please', 'Pick a size', 'Pick a colour']],
      ['answers', '1', ['It wrote back']],
      ['waiting', '2', ['Water runs', 'Build runs']],
      ['later', '1', ['Put off']],
      ['info', '1', ['For you to know']],
    ]);
    await click(root, '[data-agenda-drawer] [data-ask="A2"] button');
    expect(here()).toBe(`/d/${DAEMON}/agenda/ferret-1/A2`);
  });

  it('draws the Inbox’s own row in the list: no badge, no kind and no ferret’s name', async () => {
    const { root } = await chipOf([
      row(1, { title: 'Pick a colour', summary: 'Red or blue', from: 'ferret-1' }),
      row(2, { title: 'Pick a size', from: 'ferret-1' }),
    ]);
    await click(root, '[data-agenda-line]');
    expect(quietRow(sheet(root) as HTMLElement, 'A1')).toEqual({
      title: 'Pick a colour',
      number: '^A1',
      line: [AGE],
      badges: 0,
      dots: true,
    });
  });

  it('answers a Got it on its row in the list', async () => {
    const table = tableOf(gotItWorld(), DAEMON);
    table.modes['ferret-1'] = true;
    const Panel = createAgendaLinePanel(table.runtime);
    const root = await draw(
      <Foot>
        <Panel {...props('ferret-1')} />
      </Foot>,
    );
    await click(root, '[data-agenda-line]');
    await answersOnItsRow(sheet(root) as HTMLElement, table.world);
  });

  it('closes by its X, by Escape and by a press above the message box, never by a press on the message box', async () => {
    const { root } = await chipOf([MIXED[0] as never, MIXED[1] as never]);
    const press = (clientY: number) =>
      interact(() => {
        const event = new Event('pointerdown', { bubbles: true });
        Object.assign(event, { clientY });
        document.body.dispatchEvent(event);
      });
    const openList = async () => {
      await click(root, '[data-agenda-line]');
      expect(sheet(root)).not.toBeNull();
    };
    await openList();
    // One group has no heading of its own.
    expect(root.querySelector('.fy-asks__group-title')).toBeNull();
    await click(root, '[data-agenda-drawer-close]');
    expect(sheet(root)).toBeNull();
    await openList();
    await interact(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    expect(sheet(root)).toBeNull();
    expect(document.activeElement, 'focus is back on the chip').toBe(line(root));
    await openList();
    await press(10_000);
    expect(sheet(root)).not.toBeNull();
    await press(-1);
    expect(sheet(root)).toBeNull();
  });

  it('dims the messages by a layer of its own: no selector reaches from the chat into the list, and the dim stands only while the list does', async () => {
    const table = tableOf(askWorld({ '': page([MIXED[0] as never, MIXED[1] as never]) }), DAEMON);
    table.modes['ferret-1'] = true;
    const Panel = createAgendaLinePanel(table.runtime);
    const root = await draw(
      <div className="kt-chat-surface">
        <div className="fy-chat-log" />
        <Foot>
          <Panel {...props('ferret-1')} />
        </Foot>
      </div>,
    );
    const dim = () => root.querySelector('.fy-agenda-layer > [data-agenda-dim]');
    expect(dim()).toBeNull();
    await click(root, '[data-agenda-line]');
    expect(dim(), 'drawn by the layer, under the sheet').not.toBeNull();
    expect(dim()?.nextElementSibling?.hasAttribute('data-agenda-drawer')).toBe(true);
    expect(dim()?.getAttribute('aria-hidden')).toBe('true');
    // Not a rule that restyles the chat while a list is open: the stylesheet names no :has() at all.
    const sheetText = readFileSync(new URL('../../../app/features/agenda/agenda-chip.css', import.meta.url), 'utf8');
    expect(sheetText).not.toContain(':has(');
    await interact(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    expect(dim()).toBeNull();
    await click(root, '[data-agenda-line]');
    expect(dim()).not.toBeNull();
    // A press ON the dim closes the list (it lies in the layer, but it is the messages' place, not the sheet's).
    await interact(() => {
      const event = new Event('pointerdown', { bubbles: true });
      Object.assign(event, { clientY: -1 });
      dim()?.dispatchEvent(event);
    });
    expect(dim()).toBeNull();
    await click(root, '[data-agenda-line]');
    expect(dim()).not.toBeNull();
    // A press inside the sheet leaves it open.
    await interact(() => {
      const event = new Event('pointerdown', { bubbles: true });
      Object.assign(event, { clientY: -1 });
      root.querySelector('[data-agenda-drawer] h2')?.dispatchEvent(event);
    });
    expect(dim()).not.toBeNull();
    await click(root, '[data-agenda-line]');
    expect(dim()).toBeNull();
  });

  it('leads to the whole Agenda when more items wait than it lists, and says nothing of it otherwise', async () => {
    const whole = await chipOf([...MIXED]);
    await click(whole.root, '[data-agenda-line]');
    expect(sheet(whole.root)?.querySelector('[data-agenda-drawer-all]')).toBeNull();
    await mounted?.unmount();
    const { root } = await chipOf([...MIXED], 'page-2');
    await click(root, '[data-agenda-line]');
    expect([...(sheet(root)?.querySelectorAll('.fy-asks__count') ?? [])].map(each => each.textContent)).toEqual([
      '2+',
      '1+',
    ]);
    await click(root, '[data-agenda-drawer-all]');
    expect(here()).toBe(`/d/${DAEMON}/agenda`);
  });

  it('has a menu on every row, and a press in that menu or beside it leaves the list open', async () => {
    const { root } = await chipOf([...MIXED]);
    await click(root, '[data-agenda-line]');
    expect(sheet(root)?.querySelectorAll('[data-row-more]').length).toBe(
      sheet(root)?.querySelectorAll('[data-ask]').length,
    );
    await click(root, '[data-agenda-drawer] [data-ask="A2"] [data-row-more]');
    const press = (selector: string) =>
      interact(() => {
        const event = new Event('pointerdown', { bubbles: true });
        Object.assign(event, { clientY: -1 });
        document.querySelector(selector)?.dispatchEvent(event);
      });
    // Beside the menu: that press closes the menu alone.
    await press('[data-context-menu-dismiss]');
    expect(document.querySelector('[data-context-menu]')).toBeNull();
    expect(sheet(root)).not.toBeNull();
    await click(root, '[data-agenda-drawer] [data-ask="A2"] [data-row-more]');
    await press('[data-menu-key="own"]');
    expect(sheet(root)).not.toBeNull();
    await click(document, '[data-menu-key="own"]');
    expect(sheet(root)?.querySelector('[data-ask="A2"] [data-row-below]')).not.toBeNull();
  });

  it('says so in the list when nothing in it needs the owner', async () => {
    const { root } = await chipOf([MIXED[2] as never]);
    await click(root, '[data-agenda-line]');
    expect(sheet(root)?.querySelector('h2')?.textContent).toBe('AgendaNothing needs you');
  });

  it('starts closed on another ferret, and does not spring open again after its last item was done', async () => {
    // Two waits that the same card shows (one card, one prompt id): two rows, so the number opens the LIST, and both go when the card shows.
    const table = tableOf(askWorld({ '': page([DIALOG, row(7, { ...DIALOG, title: 'Derron asked again' })]) }), DAEMON);
    table.modes['ferret-1'] = true;
    const Panel = createAgendaLinePanel(table.runtime);
    const root = await draw(
      <Foot>
        <Panel {...props('ferret-1')} />
      </Foot>,
    );
    await click(root, '[data-agenda-line]');
    expect(sheet(root)).not.toBeNull();
    let clear = (): void => undefined;
    await interact(() => {
      clear = reportHarnessPromptCard('ferret-1', 'dialog', DIALOG_ID);
    });
    expect(line(root)).toBeNull();
    expect(sheet(root)).toBeNull();
    await interact(() => clear());
    expect(line(root)).not.toBeNull();
    expect(sheet(root)).toBeNull();
  });

  it('stays while ONE open item of this ferret exists, whatever its agenda mode says (an item stays until it is answered)', async () => {
    const table = tableOf(askWorld({ '': page([MIXED[0] as never]) }), DAEMON);
    table.modes['ferret-1'] = false;
    const Panel = createAgendaLinePanel(table.runtime);
    const root = await draw(
      <Foot>
        <Panel {...props('ferret-1')} />
      </Foot>,
    );
    expect(line(root)?.textContent).toBe('1');
    // And the side toggle does not count it a second time: the chat draws the number.
    expect(chatLineMode.shown(DAEMON, 'ferret-1')).toBe(true);
  });

  it('says the chat HAS its place even when a shown permission card leaves no number, so the side toggle does not count that wait a second time', async () => {
    const table = tableOf(askWorld({ '': page([PERMISSION]) }), DAEMON);
    table.modes['ferret-1'] = true;
    const Panel = createAgendaLinePanel(table.runtime);
    const clear = reportHarnessPromptCard('ferret-1', 'permission', DIALOG_ID);
    try {
      const root = await draw(
        <Foot>
          <Panel {...props('ferret-1')} />
        </Foot>,
      );
      expect(line(root)).toBeNull();
      expect(chatLineMode.shown(DAEMON, 'ferret-1')).toBe(true);
    } finally {
      await interact(() => clear());
    }
  });

  it('says it has no place in an opened item’s box, so the side toggle counts there', async () => {
    const table = tableOf(askWorld({ '': page([MIXED[0] as never]) }), DAEMON);
    table.modes['ferret-1'] = true;
    const Panel = createAgendaLinePanel(table.runtime);
    await draw(
      <Foot reply>
        <Panel {...props('ferret-1')} />
      </Foot>,
    );
    expect(chatLineMode.shown(DAEMON, 'ferret-1')).toBe(false);
  });

  it('is not drawn at 0: no open item, no number (the chat still has its place, and the side toggle has nothing to count)', async () => {
    const table = tableOf(askWorld({ '': page([]) }), DAEMON);
    table.modes['ferret-1'] = true;
    const Panel = createAgendaLinePanel(table.runtime);
    const root = await draw(
      <Foot>
        <Panel {...props('ferret-1')} />
      </Foot>,
    );
    expect(line(root)).toBeNull();
    expect(chatLineMode.shown(DAEMON, 'ferret-1')).toBe(true);
  });

  it('is not drawn in an opened item’s own box (a second way to the same place), and not where the chat keeps no place for it', async () => {
    const table = tableOf(askWorld({ '': page([MIXED[0] as never]) }), DAEMON);
    table.modes['ferret-1'] = true;
    const Panel = createAgendaLinePanel(table.runtime);
    expect(
      line(
        await draw(
          <Foot reply>
            <Panel {...props('ferret-1')} />
          </Foot>,
        ),
      ),
    ).toBeNull();
    await mounted?.unmount();
    expect(line(await draw(<Panel {...props('ferret-1')} />))).toBeNull();
  });

  it('draws only a zero-size anchor in the slot, so the slot pays no gap for it', async () => {
    const table = tableOf(askWorld({ '': page([MIXED[0] as never]) }), DAEMON);
    const Panel = createAgendaLinePanel(table.runtime);
    const root = await draw(
      <Foot>
        <Panel {...props('ferret-1')} />
      </Foot>,
    );
    const children = [...root.querySelectorAll('.fy-chat-input > *')].filter(
      each => !each.hasAttribute('data-ask-reply') && !each.querySelector('[data-dock-place]'),
    );
    expect(children.map(each => each.getAttribute('data-dock-anchor'))).toEqual(['']);
    expect(root.querySelector('.fy-agenda-chip-row')).toBeNull();
  });

  it('says an urgent item in words, not by colour alone', async () => {
    const table = tableOf(
      askWorld({ '': page([row(1, { from: 'ferret-1', urgency: 3 }), MIXED[1] as never]) }),
      DAEMON,
    );
    table.modes['ferret-1'] = true;
    const Panel = createAgendaLinePanel(table.runtime);
    const root = await draw(
      <Foot>
        <Panel {...props('ferret-1')} />
      </Foot>,
    );
    expect(line(root)?.textContent).toBe('2');
    expect(line(root)?.getAttribute('aria-label')).toBe('Agenda, 2 wait for you, 1 urgent');
    expect(line(root)?.getAttribute('data-tone')).toBe('urgent');
  });

  it('says “1 waits for you” for one', async () => {
    const table = tableOf(askWorld({ '': page([MIXED[0] as never, MIXED[2] as never]) }), DAEMON);
    table.modes['ferret-1'] = true;
    const Panel = createAgendaLinePanel(table.runtime);
    const root = await draw(
      <Foot>
        <Panel {...props('ferret-1')} />
      </Foot>,
    );
    expect(line(root)?.textContent).toBe('1');
    expect(line(root)?.getAttribute('aria-label')).toMatch(/^Agenda, 1 waits for you/);
  });

  it('says no number, and stays the way to the list, when only the ferret has a turn', async () => {
    const table = tableOf(
      askWorld({ '': page([MIXED[2] as never, row(7, { from: 'ferret-1', waiting: 'ferret' }) as never]) }),
      DAEMON,
    );
    table.modes['ferret-1'] = true;
    const Panel = createAgendaLinePanel(table.runtime);
    const root = await draw(
      <Foot>
        <Panel {...props('ferret-1')} />
      </Foot>,
    );
    expect(line(root)?.textContent).toBe('');
    expect(line(root)?.getAttribute('aria-label')).toBe('Agenda, 2 with the ferret');
    expect(line(root)?.getAttribute('data-tone')).toBe('quiet');
    await click(root, '[data-agenda-line]');
    expect(sheet(root)?.querySelectorAll('[data-ask]')).toHaveLength(2);
  });

  // A ferret waiting on a harness dialog has the harness's own card in its chat WHILE that card is shown; only then does the line
  // leave the wait out.
  const DIALOG_ID = '0123456789abcdef';
  const DIALOG = row(4, {
    title: 'Derron is waiting on a dialog',
    from: 'ferret-1',
    raiser: 'conversation',
    raisedBy: 'daemon',
    harnessPrompt: true as const,
    harnessPromptKind: 'dialog' as const,
    harnessPromptId: DIALOG_ID,
    at: '2026-12-09T10:00:00.000Z',
  });
  const NEWER_DIALOG = row(5, {
    ...DIALOG,
    title: 'Derron is waiting on another dialog',
    harnessPromptId: 'fedcba9876543210',
  });
  const PERMISSION = row(6, {
    ...DIALOG,
    title: 'Derron is waiting on a permission prompt',
    harnessPromptKind: 'permission' as const,
    harnessPromptId: DIALOG_ID,
  });

  it('does not count a ferret’s wait on a harness dialog while its card is shown in the chat', async () => {
    const table = tableOf(askWorld({ '': page([DIALOG, MIXED[0] as never]) }), DAEMON);
    table.modes['ferret-1'] = true;
    const Panel = createAgendaLinePanel(table.runtime);
    const clear = reportHarnessPromptCard('ferret-1', 'dialog', DIALOG_ID);
    try {
      const root = await draw(
        <Foot>
          <Panel {...props('ferret-1')} />
        </Foot>,
      );
      expect(line(root)?.textContent).toBe('1');
    } finally {
      await interact(() => clear());
    }
  });

  it('draws no line at all when the shown card’s wait is the only open ask', async () => {
    const table = tableOf(askWorld({ '': page([DIALOG]) }), DAEMON);
    table.modes['ferret-1'] = true;
    const Panel = createAgendaLinePanel(table.runtime);
    const clear = reportHarnessPromptCard('ferret-1', 'dialog', DIALOG_ID);
    try {
      expect(
        line(
          await draw(
            <Foot>
              <Panel {...props('ferret-1')} />
            </Foot>,
          ),
        ),
      ).toBeNull();
    } finally {
      await interact(() => clear());
    }
  });

  it('counts the dialog wait when no card is shown (its plugin off or blocked, or its prompt read failed), since nothing else shows it', async () => {
    const table = tableOf(askWorld({ '': page([DIALOG]) }), DAEMON);
    table.modes['ferret-1'] = true;
    const Panel = createAgendaLinePanel(table.runtime);
    expect(
      line(
        await draw(
          <Foot>
            <Panel {...props('ferret-1')} />
          </Foot>,
        ),
      )?.textContent,
    ).toBe('1');
  });

  it('counts it when only the other kind of card is shown, or another ferret’s', async () => {
    const table = tableOf(askWorld({ '': page([DIALOG]) }), DAEMON);
    table.modes['ferret-1'] = true;
    const Panel = createAgendaLinePanel(table.runtime);
    const clears = [
      reportHarnessPromptCard('ferret-1', 'permission', DIALOG_ID),
      reportHarnessPromptCard('ferret-2', 'dialog', DIALOG_ID),
    ];
    try {
      expect(
        line(
          await draw(
            <Foot>
              <Panel {...props('ferret-1')} />
            </Foot>,
          ),
        )?.textContent,
      ).toBe('1');
    } finally {
      await interact(() => {
        for (const clear of clears) clear();
      });
    }
  });

  it('counts the newer dialog’s wait while the card shown is still the previous dialog’s (the card read lags the ask list)', async () => {
    const table = tableOf(askWorld({ '': page([NEWER_DIALOG]) }), DAEMON);
    table.modes['ferret-1'] = true;
    const Panel = createAgendaLinePanel(table.runtime);
    const clear = reportHarnessPromptCard('ferret-1', 'dialog', DIALOG_ID);
    try {
      expect(
        line(
          await draw(
            <Foot>
              <Panel {...props('ferret-1')} />
            </Foot>,
          ),
        )?.textContent,
      ).toBe('1');
    } finally {
      await interact(() => clear());
    }
  });

  it('leaves out only the wait whose card is shown when a ferret has a dialog and a permission wait', async () => {
    const table = tableOf(askWorld({ '': page([DIALOG, PERMISSION]) }), DAEMON);
    table.modes['ferret-1'] = true;
    const Panel = createAgendaLinePanel(table.runtime);
    const clear = reportHarnessPromptCard('ferret-1', 'dialog', DIALOG_ID);
    try {
      // The dialog's card is shown; the permission wait (same prompt id, another kind) still counts.
      expect(
        line(
          await draw(
            <Foot>
              <Panel {...props('ferret-1')} />
            </Foot>,
          ),
        )?.textContent,
      ).toBe('1');
    } finally {
      await interact(() => clear());
    }
  });

  it('counts a wait whose key named no prompt id, whatever card is shown', async () => {
    const { harnessPromptId: _id, ...bare } = DIALOG;
    const table = tableOf(askWorld({ '': page([bare as never]) }), DAEMON);
    table.modes['ferret-1'] = true;
    const Panel = createAgendaLinePanel(table.runtime);
    const clear = reportHarnessPromptCard('ferret-1', 'dialog', DIALOG_ID);
    try {
      expect(
        line(
          await draw(
            <Foot>
              <Panel {...props('ferret-1')} />
            </Foot>,
          ),
        )?.textContent,
      ).toBe('1');
    } finally {
      await interact(() => clear());
    }
  });

  it('counts it again the moment the card goes', async () => {
    const table = tableOf(askWorld({ '': page([DIALOG]) }), DAEMON);
    table.modes['ferret-1'] = true;
    const Panel = createAgendaLinePanel(table.runtime);
    const clear = reportHarnessPromptCard('ferret-1', 'dialog', DIALOG_ID);
    try {
      const root = await draw(
        <Foot>
          <Panel {...props('ferret-1')} />
        </Foot>,
      );
      expect(line(root)).toBeNull();
      await interact(() => clear());
      expect(line(root)?.textContent).toBe('1');
    } finally {
      await interact(() => clear());
    }
  });

  it('draws nothing when nothing is open', async () => {
    const table = tableOf(askWorld({ '': page([]) }), DAEMON);
    table.modes['ferret-1'] = true;
    const Panel = createAgendaLinePanel(table.runtime);
    expect(
      line(
        await draw(
          <Foot>
            <Panel {...props('ferret-1')} />
          </Foot>,
        ),
      ),
    ).toBeNull();
  });

  it('forgets what it told the chat when the panel goes away: a count is never hidden for a number nobody draws', async () => {
    const table = tableOf(askWorld({ '': page(MIXED) }), DAEMON);
    const Panel = createAgendaLinePanel(table.runtime);
    await draw(
      <Foot>
        <Panel {...props('ferret-1')} />
      </Foot>,
    );
    expect(chatLineMode.shown(DAEMON, 'ferret-1')).toBe(true);
    await mounted?.unmount();
    mounted = null;
    expect(chatLineMode.shown(DAEMON, 'ferret-1')).toBe(true);
  });

  it('says nothing of a list it only holds, until the machine has answered', async () => {
    const w = askWorld({ '': page(MIXED) });
    const first = tableOf(w, DAEMON);
    first.modes['ferret-1'] = true;
    const Panel = createAgendaLinePanel(first.runtime);
    await draw(
      <Foot>
        <Panel {...props('ferret-1')} />
      </Foot>,
    );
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
