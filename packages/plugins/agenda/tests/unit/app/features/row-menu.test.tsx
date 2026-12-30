/**
 * THE MENU OF A ROW: a ferret's list drawn as the side tab and the overlay draw it, with "…", a right-click, a held finger and the keyboard
 * opening one menu that offers only what works for that row.
 */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { ensureDom, forgetPageLines, interact, type Mounted, pageSays } from '@ferretry/app/testing';
import type { PanelProps } from '@ferretry/kernel/manifest';
import type { AskRow } from '../../../../contract/index.ts';
import { pageLines } from '../../../../app/shell.ts';
import { createAgendaPanel } from '../../../../app/views/agenda-panel.tsx';
import { type AskWorld, askWorld, full, page, row } from '../../../support/app/ask-world.ts';
import {
  AGENDA_SCREENS,
  click,
  goTo,
  here,
  mountShell,
  spin,
  tableOf,
  typeInto,
} from '../../../support/app/agenda-mount.tsx';
import { parkLongWaits } from '../../../support/app/park-long-waits.ts';

ensureDom();
parkLongWaits();

const DAEMON = 'fy_daemon_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const own = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
let mounted: Mounted | null = null;
let copied: string[] = [];
const clipboard = (value: unknown): void => {
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value });
};
beforeEach(() => {
  goTo('/');
  copied = [];
  clipboard({ writeText: async (text: string) => void copied.push(text) });
});
afterEach(async () => {
  forgetPageLines();
  await mounted?.unmount();
  mounted = null;
  if (own === undefined) Reflect.deleteProperty(navigator, 'clipboard');
  else Object.defineProperty(navigator, 'clipboard', own);
});

const draw = async (rows: readonly AskRow[], setup: (world: AskWorld) => void = () => undefined) => {
  const world = askWorld({ '': page(rows) });
  setup(world);
  const table = tableOf(world, DAEMON);
  table.ferrets = [{ id: 'ferret-1', name: 'zoe' }];
  const Panel = createAgendaPanel(table.runtime);
  mounted = await mountShell(<Panel {...({ subject: 'ferret-1' } as unknown as PanelProps)} />, AGENDA_SCREENS);
  return { root: mounted.container, world, table };
};
const item = (key: string): HTMLButtonElement | null => document.querySelector(`[data-menu-key="${key}"]`);
const keys = (): (string | null)[] =>
  [...document.querySelectorAll('[data-menu-key]')].map(each => each.getAttribute('data-menu-key'));
const more = (root: ParentNode, id: string): Promise<void> => click(root, `[data-ask="${id}"] [data-row-more]`);
const choose = async (root: ParentNode, id: string, key: string): Promise<void> => {
  await more(root, id);
  await click(document, `[data-menu-key="${key}"]`);
  await spin();
};
const said = (root: ParentNode, id: string) => root.querySelector(`[data-ask="${id}"] [data-row-said]`)?.textContent;
const posts = (world: AskWorld) => world.daemon.asked.filter(each => each.route.startsWith('POST '));
const LATER = ['hour', 'four-hours', 'tomorrow', 'own'];
const agenda = (n: number, over: Partial<AskRow> = {}) => row(n, { type: 'agenda', ...over });
const round = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  etag: `${id}.v1`,
  state: 'open',
  action: { type: 'got-it' },
  agenda: { premise: '', context: '', whereWeAre: '', links: {}, rounds: [] },
  ...over,
});

describe('opening the menu of a row', () => {
  const button = (root: ParentNode) => root.querySelector('[data-ask="A1"] .fy-ask-row__open') as HTMLButtonElement;

  it('opens from “…”, which says it is a menu, and asks the machine for nothing until something is chosen', async () => {
    const { root, world } = await draw([row(1, { type: 'permission' })]);
    const dots = root.querySelector('[data-ask="A1"] [data-row-more]') as HTMLButtonElement;
    expect(dots.getAttribute('aria-haspopup')).toBe('menu');
    expect(dots.getAttribute('aria-label')).toBe('More for Ask 1');
    const before = world.daemon.asked.length;
    await more(root, 'A1');
    expect(dots.getAttribute('aria-expanded')).toBe('true');
    expect(keys()).toEqual(['open', 'answer', ...LATER, 'reference', 'link', 'not-needed']);
    expect(item('answer')?.textContent).toBe('Approve');
    // Every entry has the place of a sign (an empty one where it has none), so the words stand on one line.
    for (const key of keys())
      expect(item(key ?? '')?.querySelector(':scope > span.shrink-0'), `the sign's place of ${key}`).not.toBeNull();
    expect(item('open')?.querySelector('svg')).toBeNull();
    expect(item('link')?.querySelector('svg')).not.toBeNull();
    expect(world.daemon.asked.length).toBe(before);
    await more(root, 'A1');
    expect(keys()).toEqual([]);
  });

  it('opens on a right-click and on the Menu key, and a tap still opens the item', async () => {
    const { root } = await draw([row(1)]);
    await interact(() =>
      button(root).dispatchEvent(
        new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 5, clientY: 5 }),
      ),
    );
    expect(keys()).toContain('open');
    await interact(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    expect(keys()).toEqual([]);
    await interact(() =>
      button(root).dispatchEvent(
        new KeyboardEvent('keydown', { key: 'F10', shiftKey: true, bubbles: true, cancelable: true }),
      ),
    );
    expect(keys()).toContain('open');
    await click(document, '[data-menu-key="open"]');
    expect(here()).toBe(`/d/${DAEMON}/agenda/ferret-1/A1`);
  });

  it('opens on a held finger, and the click the finger ends with does not open the item', async () => {
    const { root } = await draw([row(1)]);
    const press = new Event('pointerdown', { bubbles: true });
    Object.assign(press, { pointerType: 'touch', clientX: 5, clientY: 5 });
    // The dwell of a held finger, without waiting for it: the timer the press starts is run by hand.
    const real = globalThis.setTimeout;
    let dwell: (() => void) | undefined;
    globalThis.setTimeout = ((run: () => void, ms?: number, ...rest: unknown[]) => {
      if (ms !== 500) return real(run, ms, ...rest);
      dwell = run;
      return undefined;
    }) as unknown as typeof setTimeout;
    try {
      await interact(() => button(root).dispatchEvent(press));
    } finally {
      globalThis.setTimeout = real;
    }
    expect(keys()).toEqual([]);
    await interact(() => dwell?.());
    expect(keys()).toContain('open');
    await click(root, '[data-ask="A1"] .fy-ask-row__open');
    expect(here()).toBe('/');
  });
});

describe('what the menu offers', () => {
  it('is only what works for that row', async () => {
    const { root } = await draw([
      row(1, { type: 'notice' }),
      row(2, { waiting: 'snoozed', snoozedUntil: '2099-01-01T17:00:00.000Z' }),
      row(3, { waiting: 'ferret' }),
      agenda(4, { waiting: 'ferret', gotIt: 'first' }),
      row(5, { type: 'permission', raisedBy: 'daemon', raiser: 'accounts' }),
      agenda(6, { waiting: 'ferret' }),
    ]);
    const offered = async (id: string) => {
      await more(root, id);
      const now = keys();
      await more(root, id);
      return now;
    };
    expect(await offered('A1'), 'a notice is read, never put off; its Got it stands on the row').toEqual([
      'open',
      'reference',
      'link',
    ]);
    expect(root.querySelector('[data-ask="A1"] [data-row-answer]')?.textContent).toBe('Got it');
    expect(await offered('A2')).toEqual(['open', 'answer', 'back', ...LATER, 'reference', 'link', 'not-needed']);
    expect(await offered('A3'), 'nothing to put off while the ferret has it').toEqual([
      'open',
      'answer',
      'reference',
      'link',
      'not-needed',
    ]);
    expect(await offered('A4'), 'answered: it only has new words').toEqual(['open', 'reference', 'link']);
    expect(await offered('A5'), 'its own card has its own No').toEqual(['open', 'reference', 'link']);
    expect(await offered('A6'), 'he asked back and it is on it: nothing to put off, and he may still close it').toEqual(
      ['open', 'answer', 'reference', 'link', 'not-needed'],
    );
  });

  it('is nothing at all for a list this device only held: it is read-only, and a tap still opens an item', async () => {
    const first = await draw([row(1)]);
    await mounted?.unmount();
    first.world.daemon.hang = true;
    const Panel = createAgendaPanel(tableOf(first.world, DAEMON).runtime);
    mounted = await mountShell(<Panel {...({ subject: 'ferret-1' } as unknown as PanelProps)} />, AGENDA_SCREENS);
    const held = mounted.container.querySelector('[data-ask="A1"][data-held]');
    expect(held?.querySelectorAll('button')).toHaveLength(1);
    await interact(() =>
      held?.querySelector('button')?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })),
    );
    expect(keys()).toEqual([]);
    await click(mounted.container, '[data-ask="A1"] .fy-ask-row__open');
    expect(here()).toBe(`/d/${DAEMON}/agenda/ferret-1/A1`);
  });
});

describe('what the menu does', () => {
  it('answers in one press, as the Inbox row does', async () => {
    const { root, world } = await draw([row(1, { type: 'permission' })]);
    await choose(root, 'A1', 'answer');
    expect(posts(world).map(each => each.body)).toEqual([
      { action: 'resolve', id: 'A1', response: { kind: 'permission', decision: 'approve' } },
    ]);
    expect(root.querySelector('[data-ask="A1"]')).toBeNull();
  });

  it('puts a plain item off, and brings one back', async () => {
    const { root, world } = await draw([row(1), row(2, { waiting: 'snoozed' })]);
    const from = Date.now();
    await choose(root, 'A1', 'hour');
    await choose(root, 'A2', 'back');
    const [off, back] = posts(world).map(each => each.body as { action: string; until?: string });
    expect(off?.action).toBe('snooze');
    expect(Math.abs(Date.parse(off?.until ?? '') - from - 3_600_000)).toBeLessThan(60_000);
    expect(back).toEqual({ action: 'unsnooze', id: 'A2' } as never);
  });

  it('puts an agenda off by its own round, read at the press, and says when that round is over or unreadable', async () => {
    const { root, world } = await draw([agenda(1), agenda(2), agenda(3)], w => {
      w.daemon.agendas = { A1: round('A1'), A2: round('A2', { state: 'answered' }), A3: { id: 'A3' } };
      w.daemon.asks = { A1: full(1, { type: 'agenda' }) };
    });
    await choose(root, 'A1', 'tomorrow');
    expect(posts(world).map(each => [each.route, each.params])).toEqual([
      ['POST /v1/agendas/:id/answer', { id: 'A1' }],
    ]);
    expect(posts(world)[0]?.body).toMatchObject({ etag: 'A1.v1', reply: { type: 'later' } });
    await choose(root, 'A2', 'tomorrow');
    expect(said(root, 'A2')).toBe('That round is not open any more.');
    await choose(root, 'A3', 'tomorrow');
    expect(said(root, 'A3')).toBe('The item could not be read.');
    expect(posts(world)).toHaveLength(1);
  });

  it('does not put off an agenda that was rewritten since the list was read, and shows the new words', async () => {
    const { root, world } = await draw([agenda(1)], w => {
      w.daemon.agendas = { A1: round('A1') };
      w.daemon.asks = { A1: full(1, { type: 'agenda', title: 'Another question' }) };
    });
    world.daemon.pages[''] = page([agenda(1, { title: 'Another question' })]);
    await choose(root, 'A1', 'tomorrow');
    expect(posts(world)).toEqual([]);
    expect(said(root, 'A1')).toBe('It was rewritten meanwhile. Look at it again first.');
    expect(root.querySelector('[data-ask="A1"] .fy-ask-row__title')?.textContent).toBe('Another question');
    world.daemon.agendas = { A1: round('A1') };
    await choose(root, 'A1', 'tomorrow');
    expect(posts(world)).toHaveLength(1);
  });

  it('takes a time of the owner’s own, and Cancel sends nothing', async () => {
    const { root, world } = await draw([row(1)]);
    await choose(root, 'A1', 'own');
    await click(root, { text: 'Cancel' });
    expect(root.querySelector('[data-ask-own-time]')).toBeNull();
    await choose(root, 'A1', 'own');
    await typeInto(root.querySelector('[data-ask-own-time] input') as HTMLInputElement, '2099-01-02T09:00');
    await click(root, { text: 'Set' });
    expect(posts(world).map(each => each.body)).toEqual([
      { action: 'snooze', id: 'A1', until: new Date(2099, 0, 2, 9).toISOString() },
    ]);
  });

  it('Not needed closes the version it read at the press, with no question: the row goes, and an Undo brings it back unsent', async () => {
    const { root, world, table } = await draw([row(1), row(2)], w => {
      w.daemon.asks = { A1: full(1, { version: 4 }), A2: full(2) };
    });
    await choose(root, 'A1', 'not-needed');
    expect(root.querySelector('[data-ask="A1"]')).toBeNull();
    expect(root.querySelector('[data-ask="A2"]')).not.toBeNull();
    expect(pageSays()).toEqual(['Closed as not needed.']);
    expect(posts(world)).toEqual([]);
    await interact(() => pageLines.read()[0]?.press?.run());
    await spin();
    expect(root.querySelector('[data-ask="A1"]')).not.toBeNull();
    expect(pageSays()).toEqual(['Undone. It is back in your list.']);
    await choose(root, 'A1', 'not-needed');
    await interact(() => table.runtime.answers.outbox.sendHeld());
    await spin();
    expect(posts(world).map(each => each.body)).toEqual([{ action: 'dismiss', id: 'A1', askVersion: 4 }]);
  });

  it('an item that was rewritten since its row was drawn is not closed unseen: the row is back and says so', async () => {
    const { root, world } = await draw([row(1, { title: 'Old title' })], w => {
      w.daemon.asks = { A1: full(1, { title: 'New title', version: 4 }) };
    });
    await choose(root, 'A1', 'not-needed');
    expect(said(root, 'A1')).toBe('It was rewritten meanwhile. Look at it again first.');
    expect(pageSays()).toEqual([]);
    expect(posts(world)).toEqual([]);
  });

  it('says what the machine refused, under the row, which stays', async () => {
    const { root, table } = await draw([row(1)], w => {
      w.daemon.asks = { A1: full(1) };
      w.daemon.answer = { status: 409, code: 'changed', message: 'It changed meanwhile.' };
    });
    await choose(root, 'A1', 'not-needed');
    await interact(() => table.runtime.answers.outbox.sendHeld());
    await spin();
    expect(root.querySelector('[data-ask="A1"] [data-row-refused]')?.textContent).toBe('It changed meanwhile.');
    expect(pageSays('refused')).toEqual(['Your answer to “Ask 1” was not taken. It changed meanwhile.']);
  });

  it('copies the reference a ferret understands, and the item’s own link', async () => {
    const { root } = await draw([row(1)]);
    await choose(root, 'A1', 'reference');
    expect(said(root, 'A1')).toBe('Copied ^A1.');
    await choose(root, 'A1', 'link');
    expect(said(root, 'A1')).toBe('Link copied.');
    expect(copied).toEqual(['^A1', `${window.location.origin}/d/${DAEMON}/agenda/ferret-1/A1`]);
    clipboard(undefined);
    await choose(root, 'A1', 'link');
    expect(said(root, 'A1')).toBe('Could not copy.');
  });
});
