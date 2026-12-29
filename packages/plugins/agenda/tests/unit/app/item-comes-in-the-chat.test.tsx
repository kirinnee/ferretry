/**
 * SOMEBODY SITS IN A FERRET'S CHAT AND AN ITEM COMES (`hooks/use-item-comes.ts`): it opens once, by itself, over a chat nobody touches. Everything
 * else leaves the number alone. The page's own clock is set by the test.
 */
import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { ensureDom, forgetDeviceBusy, interact, mount, type Mounted } from '@ferretry/app/testing';
import type { PanelProps } from '@ferretry/kernel/manifest';
import { forgetOpenedByItself, openedByItself, resetSpoken } from '../../../app/lib/first-item.ts';
import { holdDeviceBusy, registerComposerQuoteTarget } from '@ferretry/app';
import { daemonHomeHref } from '../../../app/shell.ts';
import { createAgendaLinePanel } from '../../../app/views/agenda-line-panel.tsx';
import { askWorld, page, row } from '../../support/app/ask-world.ts';
import { AGENDA_SCREENS, goTo, here, Shell, spin, tableOf } from '../../support/app/agenda-mount.tsx';

ensureDom();

const DAEMON = 'fy_daemon_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const CHAT = `${daemonHomeHref(DAEMON)}/agenda`;
const at = '2026-12-09T10:05:00.000Z';
const mine = (n: number, over: Parameters<typeof row>[1] = {}) =>
  row(n, { title: `Question ${n}`, from: 'ferret-1', at, ...over });
const OPENED = (id: string) => new RegExp(`/agenda/ferret-1/${id}(\\?|$)`, 'u');

let mounted: Mounted | null = null;
let clock: ReturnType<typeof spyOn> | undefined;
let shown = 100_000;
beforeEach(() => {
  forgetDeviceBusy();
  resetSpoken();
  goTo(CHAT);
  shown = 100_000;
  clock = spyOn(performance, 'now').mockImplementation(() => shown);
});
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
  clock?.mockRestore();
  for (const id of ['A1', 'A2', 'A3']) forgetOpenedByItself(id);
  resetSpoken();
});

/** The chat, open for a while already with `first` in its list. */
const sit = async (first: ReturnType<typeof mine>[] = [], more: Parameters<typeof askWorld>[0] = {}) => {
  const world = askWorld({ '': page(first), ...more });
  const table = tableOf(world, DAEMON);
  table.modes['ferret-1'] = true;
  const Panel = createAgendaLinePanel(table.runtime);
  mounted = await mount(
    <Shell screens={AGENDA_SCREENS}>
      <div className="fy-chat-input">
        <div>
          <span className="fy-composer-agenda" data-dock-place="agenda" />
        </div>
        <textarea data-box="" />
        <Panel {...({ subject: 'ferret-1' } as unknown as PanelProps)} />
      </div>
    </Shell>,
  );
  await spin();
  shown += 60_000;
  const comes = async (rows: ReturnType<typeof mine>[]): Promise<void> => {
    world.daemon.pages[''] = page(rows);
    // Read right now: what the machine calls out is read at most once a second, and a unit row waits for no real clock.
    await interact(() => table.runtime.store.refresh(table.runtime.connection.daemonId, table.runtime.client, true));
    await spin();
  };
  return { world, table, comes };
};

describe('an item that comes while the person sits in the chat', () => {
  it('opens by itself, once; its X is the chat, and it does not come again', async () => {
    const { comes } = await sit();
    expect(here()).toBe(CHAT);
    await comes([mine(1)]);
    expect(here()).toMatch(OPENED('A1'));
    expect(openedByItself('A1'), 'opened by nobody, so a Got it is not seen by that alone').toBe(true);
    goTo(CHAT);
    window.dispatchEvent(new PopStateEvent('popstate'));
    await spin();
    await comes([mine(1, { title: 'Question 1, said better' })]);
    expect(here()).toBe(CHAT);
  });

  it('is the one that came, not one that waited there and was left', async () => {
    const { comes } = await sit([mine(1)]);
    goTo(CHAT);
    window.dispatchEvent(new PopStateEvent('popstate'));
    await spin();
    await comes([mine(1), mine(2)]);
    expect(here()).toMatch(OPENED('A2'));
  });

  it('an old one that is read only now, from a further page of a long list, has not come', async () => {
    const old = mine(2, { at: '2026-12-08T10:05:00.000Z' });
    // More pages than the chat reads by itself.
    const { comes } = await sit([], {
      '': page([mine(1)], 'p2'),
      p2: page([], 'p3'),
      p3: page([], 'p4'),
      p4: page([], 'p5'),
    });
    goTo(CHAT);
    window.dispatchEvent(new PopStateEvent('popstate'));
    await spin();
    await comes([mine(1), old]);
    expect(here()).toBe(CHAT);
    await comes([mine(1), old, mine(3, { at: '2026-12-09T11:00:00.000Z' })]);
    expect(here()).toMatch(OPENED('A3'));
  });

  it('with the caret in the empty message box it opens; with words or a file in it, or the caret in another field, only the number is there', async () => {
    const { comes } = await sit();
    const box = document.querySelector<HTMLTextAreaElement>('[data-box]');
    box?.focus();
    await comes([mine(1)]);
    expect(here()).toMatch(OPENED('A1'));
    for (const held of ['words', 'file', 'elsewhere'] as const) {
      await mounted?.unmount();
      goTo(CHAT);
      const next = await sit();
      const drop = registerComposerQuoteTarget({
        daemonId: DAEMON,
        ferretId: 'ferret-1',
        draft: () => (held === 'words' ? 'half a thought' : ''),
        holdsMore: () => held === 'file',
        replaceDraft: () => undefined,
      } as never);
      const search = document.createElement('input');
      document.body.append(search);
      if (held === 'elsewhere') search.focus();
      await next.comes([mine(1)]);
      expect(here(), held).toBe(CHAT);
      expect(mounted?.container.querySelector('[data-agenda-line]'), held).not.toBeNull();
      search.remove();
      drop();
    }
  });

  it('a call, an open window, a reader who scrolled up: only the number, and nothing later when that ends', async () => {
    const mark = (html: string) => {
      const host = document.createElement('div');
      host.innerHTML = html;
      document.body.append(host);
      return () => host.remove();
    };
    for (const begin of [
      () => holdDeviceBusy('call'),
      () => mark('<div role="dialog">Something</div>'),
      () => mark('<button data-reader-above="">Latest</button>'),
    ]) {
      const { comes } = await sit();
      const end = begin();
      await spin();
      await comes([mine(1)]);
      expect(here()).toBe(CHAT);
      end();
      shown += 60_000;
      await spin();
      document.dispatchEvent(new Event('visibilitychange'));
      await spin();
      expect(here()).toBe(CHAT);
      await mounted?.unmount();
    }
  });

  it('after a touch it waits for five quiet seconds', async () => {
    const { comes } = await sit();
    await interact(() => document.dispatchEvent(new Event('wheel', { bubbles: true })));
    shown += 4_980;
    // The hook's own wait is run by hand: a unit row waits for no real clock.
    let ask: (() => void) | undefined;
    const real = globalThis.setTimeout;
    const timers = spyOn(globalThis, 'setTimeout').mockImplementation(((
      run: () => void,
      ms?: number,
      ...rest: unknown[]
    ) => {
      if (Number(ms) !== 50) return real(run, ms, ...(rest as []));
      ask = run;
      return real(() => undefined, 0);
    }) as unknown as typeof setTimeout);
    try {
      await comes([mine(1)]);
    } finally {
      timers.mockRestore();
    }
    expect(here()).toBe(CHAT);
    expect(ask, 'it asks again when the five seconds are over').toBeDefined();
    shown += 30;
    await interact(() => ask?.());
    expect(here()).toMatch(OPENED('A1'));
  });

  it('one that is back because its answer was taken back does not open; a question asked anew does', async () => {
    const { comes, table } = await sit([mine(1)]);
    goTo(CHAT);
    window.dispatchEvent(new PopStateEvent('popstate'));
    await spin();
    const undone = spyOn(table.runtime.answers, 'wasUndone').mockImplementation(() => true);
    await comes([]);
    await comes([mine(1)]);
    expect(here()).toBe(CHAT);
    undone.mockRestore();
    await comes([]);
    await comes([mine(1)]);
    expect(here()).toMatch(OPENED('A1'));
  });
});
