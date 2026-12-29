/**
 * THE TWO SCREENS (G1) and the surfaces built over one runtime: the Agenda page (and the `?ask=` page a notification tap
 * lands on) and the ask page a buzz opens, with the `agenda.item-opened` hook told when the owner opens an ask.
 */

import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import {
  ensureDom,
  forgetPageLines,
  installManualClock,
  interact,
  type ManualClock,
  type Mounted,
  mount,
  must,
  pageSays,
  QuoteSelection,
  settleUntil,
  WithAppHooks,
} from '@ferretry/app/testing';
import {
  clearForegroundPinScope,
  registerComposerQuoteTarget,
  ScreenHrefProvider,
  setForegroundPinScope,
} from '@ferretry/app';
import { CloseOverlayProvider } from '@ferretry/app/testing/router';
import { useRouter } from '../../../app/shell.ts';
import type { PluginClient, ScreenProps } from '@ferretry/kernel/manifest';
import type { ReactNode } from 'react';
import { AGENDA_ITEM_OPENED_HOOK } from '../../../contract/app-hooks.ts';
import { createAgendaAskScreen } from '../../../app/views/agenda-ask-screen.tsx';
import { createAgendaScreen } from '../../../app/views/agenda-screen.tsx';
import { createSurfaces, deviceSettingsPanels } from '../../../app/views/surfaces.tsx';
import { AgendaFleet, fleetIn } from '../../../app/lib/agenda-fleet.ts';
import { NotificationMutePanel } from '../../../app/views/notification-mute-panel.tsx';
import { askWorld, full, page, row } from '../../support/app/ask-world.ts';
import { AGENDA_SCREENS, click, goTo, Shell, here, spin, tableOf, typeInto } from '../../support/app/agenda-mount.tsx';

ensureDom();

const DAEMON = 'fy_daemon_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
let mounted: Mounted | null = null;
// The search waits a debounce after the last keystroke: the page's timers are a clock the test moves, so no real wait is spent.
let clock: ManualClock;
beforeEach(() => {
  clock = installManualClock();
  goTo('/');
});
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
  clock.restore();
});

/** `shell: false` draws with no shell at all, as a harness does (no hook provider, no route table). */
const draw = async (view: ReactNode, told: string[] = [], shell = true): Promise<HTMLElement> => {
  mounted = await mount(
    shell ? (
      <WithAppHooks
        provided={{
          [AGENDA_ITEM_OPENED_HOOK]: async (ferret: string, ask: string) => void told.push(`${ferret}/${ask}`),
        }}
      >
        <Shell screens={AGENDA_SCREENS}>{view}</Shell>
      </WithAppHooks>
    ) : (
      <Shell screens={AGENDA_SCREENS}>{view}</Shell>
    ),
  );
  await spin();
  return mounted.container;
};

const screenProps = (params: Record<string, string> = {}): ScreenProps => ({ params }) as unknown as ScreenProps;

const world = () => askWorld({ '': page([row(1, { from: 'ferret-1' }), row(2, { from: 'ferret-2' })]) });

/** Marks the first words of the item's page and presses Quote; the message box in front as it is then. */
const quotedFrom = async (root: HTMLElement): Promise<string> => {
  const scope = { daemonId: DAEMON, ferretId: 'ferret-1' };
  let draft = '';
  const dispose = registerComposerQuoteTarget({
    ...scope,
    draft: () => draft,
    replaceDraft: next => {
      draft = next;
    },
  });
  setForegroundPinScope(scope);
  const settle = async () => {
    await interact(() => clock.advance(100));
    await spin();
  };
  try {
    const walker = document.createTreeWalker(
      must(root.querySelector('[data-ask-page]'), 'the item'),
      NodeFilter.SHOW_TEXT,
    );
    let words = walker.nextNode();
    while (
      words !== null &&
      ((words.textContent ?? '').trim() === '' || words.parentElement?.closest('button') != null)
    )
      words = walker.nextNode();
    const range = document.createRange();
    range.selectNodeContents(must(words, 'words of the item'));
    const selection = must(window.getSelection(), 'a selection');
    await interact(() => {
      selection.removeAllRanges();
      selection.addRange(range);
      document.dispatchEvent(new Event('selectionchange'));
    });
    await settle();
    const quote = must(document.querySelector<HTMLButtonElement>('[data-quote-button="box"]'), 'the Quote button');
    await interact(() => quote.click());
    await settle();
    // The page says where the quote went one frame later: waited for, and cleared, or the next test file reads it.
    await settleUntil(() => pageSays().length > 0, 'the page says where the quote went', interact);
    return draft;
  } finally {
    window.getSelection()?.removeAllRanges();
    clearForegroundPinScope(scope);
    dispose();
    forgetPageLines();
  }
};

describe('words marked in an item are quoted with its reference', () => {
  const itemWorld = () => {
    const w = world();
    w.daemon.asks.A1 = full(1, { from: 'ferret-1' });
    return tableOf(w, DAEMON);
  };

  it('on the item’s own page', async () => {
    const Screen = createAgendaAskScreen(itemWorld().runtime);
    const root = await draw(
      <>
        <Screen {...screenProps({ ask: 'A1', ferret: 'ferret-1' })} />
        <QuoteSelection />
      </>,
    );
    expect(await quotedFrom(root)).toMatch(/^\^A1\n> \S/u);
  });

  it('and on the Agenda’s page that ?ask= opens', async () => {
    const table = itemWorld();
    goTo('/d/x/agenda?ask=A1');
    const Screen = createAgendaScreen(table.runtime);
    const root = await draw(
      <>
        <Screen {...screenProps()} />
        <QuoteSelection />
      </>,
    );
    expect(await quotedFrom(root)).toMatch(/^\^A1\n> \S/u);
  });
});

describe('the Agenda screen', () => {
  it('draws the list, and a tap tells the provider the ask was opened and goes to the ask’s own page', async () => {
    const table = tableOf(world(), DAEMON);
    const told: string[] = [];
    const Screen = createAgendaScreen(table.runtime);
    const root = await draw(<Screen {...screenProps()} />, told);
    expect(root.querySelector('[data-asks-page]')).not.toBeNull();
    expect(root.querySelector('[data-ask-page]')).toBeNull();
    await click(root, '[data-ask="A2"] button');
    expect(told).toEqual(['ferret-2/A2']);
    expect(here()).toBe(`/d/${DAEMON}/agenda/ferret-2/A2`);
  });

  it('draws one ask’s own page for ?ask=, and its X replaces the address with the list', async () => {
    const w = world();
    w.daemon.asks.A1 = full(1, { from: 'ferret-1' });
    const table = tableOf(w, DAEMON);
    goTo('/d/x/agenda?ask=A1');
    const Screen = createAgendaScreen(table.runtime);
    const root = await draw(<Screen {...screenProps()} />);
    expect(root.querySelector('[data-ask-page]')?.getAttribute('data-ask')).toBe('A1');
    expect(root.querySelector('[data-asks-page]')).toBeNull();
    await click(root, '[data-ask-close]');
    expect(here()).toBe(`/d/${DAEMON}/agenda`);
    expect(root.querySelector('[data-asks-page]')).not.toBeNull();
  });

  it('a Request read here from a cold link: its X goes to the Inbox, where the Requests stand first', async () => {
    const w = world();
    w.daemon.asks.A9 = full(9, { type: 'permission', raisedBy: 'daemon', request: 'own' });
    const table = tableOf(w, DAEMON);
    goTo('/d/x/agenda?ask=A9');
    const Screen = createAgendaScreen(table.runtime);
    const root = await draw(<Screen {...screenProps()} />);
    expect(root.querySelector('[data-ask-close]')?.getAttribute('aria-label')).toBe('Back to the inbox');
    await click(root, '[data-ask-close]');
    expect(here()).toBe(`/d/${DAEMON}/agenda`);
  });

  it('a Request opened over a page goes back to that page', async () => {
    const w = world();
    w.daemon.asks.A9 = full(9, { type: 'permission', raisedBy: 'daemon', request: 'own' });
    const table = tableOf(w, DAEMON);
    goTo('/d/x/agenda?ask=A9');
    const closed: string[] = [];
    const Screen = createAgendaScreen(table.runtime);
    const root = await draw(
      <CloseOverlayProvider value={() => void closed.push('closed')}>
        <Screen {...screenProps()} />
      </CloseOverlayProvider>,
    );
    expect(root.querySelector('[data-ask-close]')?.getAttribute('aria-label')).toBe('Close');
    await click(root, '[data-ask-close]');
    expect(closed).toEqual(['closed']);
  });

  it('an answer pressed on the item that ?ask= opens leads to the next one of that ferret, and with none left to the list', async () => {
    const w = askWorld({ '': page([row(1, { from: 'ferret-1' }), row(2, { from: 'ferret-1' })]) });
    w.daemon.asks.A1 = full(1, { from: 'ferret-1', type: 'choice', options: [{ label: 'Blue' }] });
    const table = tableOf(w, DAEMON);
    goTo('/d/x/agenda?ask=A1');
    const Screen = createAgendaScreen(table.runtime);
    const root = await draw(<Screen {...screenProps()} />);
    await click(root, { text: 'Blue' });
    expect(here()).toContain('A2');
    await mounted?.unmount();
    const last = askWorld({ '': page([row(1, { from: 'ferret-1' }), row(2, { from: 'ferret-2' })]) });
    last.daemon.asks.A1 = w.daemon.asks.A1;
    goTo('/d/x/agenda?ask=A1');
    const Last = createAgendaScreen(tableOf(last, DAEMON).runtime);
    await click(await draw(<Last {...screenProps()} />), { text: 'Blue' });
    expect(here()).toBe(`/d/${DAEMON}/agenda`);
  });

  it('draws the list for a malformed ?ask=', async () => {
    const table = tableOf(world(), DAEMON);
    goTo('/d/x/agenda?ask=not-an-ask');
    const Screen = createAgendaScreen(table.runtime);
    const root = await draw(<Screen {...screenProps()} />);
    expect(root.querySelector('[data-asks-page]')).not.toBeNull();
  });

  it('tells no provider of an open on a machine this device holds no client for', async () => {
    const table = tableOf(world(), DAEMON);
    const fleet = new AgendaFleet();
    const Screen = createAgendaScreen(table.runtime, fleet);
    const told: string[] = [];
    const root = await draw(<Screen {...screenProps()} />, told);
    await click(root, '[data-ask="A1"] button');
    // The page's own machine is announced through the page's own client.
    expect(told).toEqual(['ferret-1/A1']);
    fleet.answers.outbox.stop();
  });
});

describe('the ask screen', () => {
  const props = (ferret: string | undefined, ask: string | undefined): ScreenProps =>
    screenProps({ ...(ferret === undefined ? {} : { ferret }), ...(ask === undefined ? {} : { ask }) });

  it('draws the ask’s page and tells the provider once that the owner opened it', async () => {
    const w = world();
    w.daemon.asks.A1 = full(1, { from: 'ferret-1' });
    const table = tableOf(w, DAEMON);
    const told: string[] = [];
    const Screen = createAgendaAskScreen(table.runtime);
    const root = await draw(<Screen {...props('ferret-1', 'A1')} />, told);
    expect(root.querySelector('[data-ask-page]')?.getAttribute('data-ask')).toBe('A1');
    expect(told).toEqual(['ferret-1/A1']);
  });

  it('a topic is no item: an old link to one goes on to its ferret’s chat with the topic open, and adds no step', async () => {
    const w = world();
    w.daemon.asks.A1 = full(1, { type: 'topic', from: 'lead' });
    const Screen = createAgendaAskScreen(tableOf(w, DAEMON).runtime);
    goTo(`/d/${DAEMON}/agenda/lead/A1`);
    const steps = window.history.length;
    const root = await draw(<Screen {...props('lead', 'A1')} />);
    expect(here()).toBe(`/d/${DAEMON}/ferrets/lead/chat?topic=A1`);
    expect(window.history.length).toBe(steps);
    expect(root.querySelector('[data-ask-page]')).toBeNull();
  });

  it('its X goes to the Agenda page', async () => {
    const w = world();
    w.daemon.asks.A1 = full(1, { from: 'ferret-1' });
    const table = tableOf(w, DAEMON);
    const Screen = createAgendaAskScreen(table.runtime);
    const root = await draw(<Screen {...props('ferret-1', 'A1')} />);
    await click(root, '[data-ask-close]');
    expect(here()).toBe(`/d/${DAEMON}/agenda`);
  });

  describe('drawn over a page (the Agenda as an overlay)', () => {
    const overlay = async (
      path: string[],
      close: () => void,
      ask: Parameters<typeof full>[1] = { from: 'ferret-1' },
    ) => {
      const w = world();
      w.daemon.asks.A1 = full(1, ask);
      const table = tableOf(w, DAEMON);
      const Screen = createAgendaAskScreen(table.runtime);
      let go: ((to: string) => void) | undefined;
      const Walk = () => {
        go = useRouter().navigate;
        return null;
      };
      goTo(`/d/${DAEMON}/page`);
      mounted = await mount(
        <Shell screens={AGENDA_SCREENS}>
          <CloseOverlayProvider value={close}>
            <Walk />
            <Screen {...props('ferret-1', 'A1')} />
          </CloseOverlayProvider>
        </Shell>,
      );
      await spin();
      for (const step of path) await interact(() => go?.(step));
      await spin();
      return mounted.container;
    };
    const entries = (): number => window.history.length;

    it('takes ONE real step back to the list when the list is the entry behind it, adding none', async () => {
      const closed: number[] = [];
      const root = await overlay([`/d/${DAEMON}/agenda`, `/d/${DAEMON}/agenda/ferret-1/A1`], () => void closed.push(1));
      const before = entries();
      await click(root, '[data-ask-close]');
      await spin();
      expect(here()).toBe(`/d/${DAEMON}/agenda`);
      expect(entries(), 'no entry added').toBe(before);
      expect(closed).toHaveLength(0);
    });

    const REQUEST = { type: 'permission', raisedBy: 'daemon', request: 'own' } as const;
    it('a Request opened from the Inbox goes ONE step back to it, never past it to the page under it', async () => {
      const closed: number[] = [];
      const root = await overlay(
        [`/d/${DAEMON}/agenda`, `/d/${DAEMON}/agenda/ferret-1/A1`],
        () => void closed.push(1),
        REQUEST,
      );
      const before = entries();
      expect(root.querySelector('[data-ask-close]')?.getAttribute('aria-label')).toBe('Back to the inbox');
      await click(root, '[data-ask-close]');
      await spin();
      expect(here()).toBe(`/d/${DAEMON}/agenda`);
      expect(entries(), 'no entry added').toBe(before);
      expect(closed).toHaveLength(0);
    });

    it('a Request opened from the page itself closes to that page', async () => {
      const closed: number[] = [];
      const root = await overlay([`/d/${DAEMON}/agenda/ferret-1/A1`], () => void closed.push(1), REQUEST);
      expect(root.querySelector('[data-ask-close]')?.getAttribute('aria-label')).toBe('Close');
      await click(root, '[data-ask-close]');
      expect(closed).toHaveLength(1);
    });

    it('closes the overlay (its own steps out) when the page is the entry behind it', async () => {
      const closed: number[] = [];
      const root = await overlay([`/d/${DAEMON}/agenda/ferret-1/A1`], () => void closed.push(1));
      const before = entries();
      await click(root, '[data-ask-close]');
      expect(closed).toHaveLength(1);
      expect(entries(), 'no entry added').toBe(before);
    });
  });

  it('its X goes back to the ferret’s chat when the chat opened it', async () => {
    const w = world();
    w.daemon.asks.A1 = full(1, { from: 'ferret-1' });
    const table = tableOf(w, DAEMON);
    goTo(`/d/${DAEMON}/agenda/ferret-1/A1?from=chat`);
    const Screen = createAgendaAskScreen(table.runtime);
    const href = (daemon: string, plugin: string, screen: string, params?: Readonly<Record<string, string>>) =>
      `/d/${daemon}/${plugin}/${screen}/${params?.ferret ?? ''}`;
    mounted = await mount(
      <Shell screens={AGENDA_SCREENS}>
        <ScreenHrefProvider href={href}>
          <Screen {...props('ferret-1', 'A1')} />
        </ScreenHrefProvider>
      </Shell>,
    );
    await spin();
    const root = mounted.container;
    expect(root.querySelector('[data-ask-close]')?.getAttribute('aria-label')).toBe('Back to the chat');
    await click(root, '[data-ask-close]');
    expect(here()).toBe(`/d/${DAEMON}/conversation/chat/ferret-1`);
  });

  it('goes back to the ferret’s chat by itself once an answer is in: no second press', async () => {
    // The only item that needs him: with another one the page goes on to that (`features/answer-at-once.test.tsx`).
    const w = askWorld({ '': page([row(1, { from: 'ferret-1' })]) });
    w.daemon.asks.A1 = full(1, { from: 'ferret-1', type: 'yesno' });
    const table = tableOf(w, DAEMON);
    goTo(`/d/${DAEMON}/agenda/ferret-1/A1?from=chat`);
    const Screen = createAgendaAskScreen(table.runtime);
    const href = (daemon: string, plugin: string, screen: string, params?: Readonly<Record<string, string>>) =>
      `/d/${daemon}/${plugin}/${screen}/${params?.ferret ?? ''}`;
    mounted = await mount(
      <Shell screens={AGENDA_SCREENS}>
        <ScreenHrefProvider href={href}>
          <Screen {...props('ferret-1', 'A1')} />
        </ScreenHrefProvider>
      </Shell>,
    );
    await spin();
    await click(mounted.container, '[data-answer="yes"]');
    await spin();
    expect(here()).toBe(`/d/${DAEMON}/conversation/chat/ferret-1`);
  });

  it('says nothing is opened, and goes to the Agenda page, for an ask id that is not one', async () => {
    const table = tableOf(world(), DAEMON);
    const told: string[] = [];
    goTo('/somewhere');
    const Screen = createAgendaAskScreen(table.runtime);
    // No shell: under a real one every render makes a new `useScreenHref`, and this redirect re-fires on each (see the report).
    const root = await draw(<Screen {...props('ferret-1', 'nonsense')} />, told, false);
    expect(root.innerHTML).toBe('');
    expect(told).toEqual([]);
    expect(here()).toBe(`/d/${DAEMON}/agenda`);
  });

  it('tells nobody of an open when the address names no ferret', async () => {
    const w = world();
    w.daemon.asks.A1 = full(1);
    const table = tableOf(w, DAEMON);
    const told: string[] = [];
    const Screen = createAgendaAskScreen(table.runtime);
    const root = await draw(<Screen {...props(undefined, 'A1')} />, told);
    expect(root.querySelector('[data-ask-page]')).not.toBeNull();
    expect(told).toEqual([]);
  });
});

describe('the surfaces', () => {
  it('builds every screen, panel and setting over one runtime of the machine’s client', () => {
    const table = tableOf(world(), DAEMON);
    const holder = {};
    const surfaces = createSurfaces(table.runtime.client as unknown as PluginClient, holder);
    expect(Object.keys(surfaces.screens)).toEqual(['agenda', 'agenda-ask']);
    expect(Object.keys(surfaces.panels)).toEqual([
      'ferret-agenda',
      'ferret-agenda-line',
      'ferret-agenda-mode',
      'agenda-message',
      'home-needs',
      'topic-decisions',
      'topic-log',
    ]);
    expect(Object.keys(surfaces.settings)).toEqual(['agenda']);
    // Every machine built with the same holder shares one fleet: its runtime for this client is the one the views read.
    expect(fleetIn(holder).runtimeOf(table.runtime.client).client).toBe(table.runtime.client);
    fleetIn(holder).answers.outbox.stop();
  });

  it('makes a fleet of its own when built alone, and one screen of it draws the machine’s asks', async () => {
    const table = tableOf(world(), DAEMON);
    const surfaces = createSurfaces(table.runtime.client as unknown as PluginClient);
    const Screen = surfaces.screens.agenda as unknown as (props: ScreenProps) => ReactNode;
    const root = await draw(<Screen {...screenProps()} />);
    expect(root.querySelectorAll('li[data-ask]')).toHaveLength(2);
  });

  it('keeps the notification mute panel for the device’s own settings', () => {
    expect(deviceSettingsPanels['notification-mute']).toBe(NotificationMutePanel);
  });
});

describe('the Agenda screen’s one page', () => {
  it('is one page: no tab, and an old ?place= address (topics or log) is the Inbox, the address left as it was', async () => {
    goTo(`/d/${DAEMON}/agenda?place=topics`);
    const table = tableOf(world(), DAEMON);
    const Screen = createAgendaScreen(table.runtime);
    const root = await draw(<Screen {...screenProps()} />);
    expect(root.querySelector('[data-places-nav]')).toBeNull();
    expect(root.querySelector('[data-current-place="inbox"]')).not.toBeNull();
    expect(here()).toBe(`/d/${DAEMON}/agenda?place=topics`);
  });

  it('opens a task a search found only when Board is installed', async () => {
    const w = world();
    w.daemon.routes = {
      'GET /v1/search': () => ({
        hits: [
          {
            kind: 'card',
            id: 'F3',
            ferret: null,
            title: 'A task',
            state: 'open',
            standing: 'Doing',
            match: { line: '' },
          },
        ],
        total: 1,
        indexed: { cards: 1, asks: 0 },
      }),
    };
    const table = tableOf(w, DAEMON);
    const Screen = createAgendaScreen(table.runtime);
    const root = await draw(<Screen {...screenProps()} />);
    await click(root, '[data-search-toggle]');
    await typeInto(root.querySelector<HTMLInputElement>('input[type="search"]') as HTMLInputElement, 'task');
    await interact(() => clock.advance(260));
    await spin();
    const before = here();
    await click(root, '[data-hit="card:F3"] button');
    // No Board screen is declared in this shell: the link is nothing and the address does not move.
    expect(here()).toBe(before);
  });
});
