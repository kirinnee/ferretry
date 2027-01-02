/**
 * OPEN IN CHAT: from an item, wherever it stands open, to the chat of its ferret, with the item as the subject of the message box there. Over the real item page,
 * the real line over the chat's box and the real router; the message box itself is a stand-in. Made-up content.
 */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { registerComposerQuoteTarget, ScreenHrefProvider, type ScreenRef } from '@ferretry/app';
import { ensureDom, forgetDeviceBusy, interact, type Mounted, mount } from '@ferretry/app/testing';
import { CloseOverlayProvider, OverlayOwnChatProvider, RouterProvider } from '@ferretry/app/testing/router';
import type { PanelProps, ScreenProps } from '@ferretry/kernel/manifest';
import { chatSubject } from '../../../app/lib/chat-subject.ts';
import { resetSpoken } from '../../../app/lib/first-item.ts';
import { useRouter } from '../../../app/shell.ts';
import { createAgendaAskScreen } from '../../../app/views/agenda-ask-screen.tsx';
import { createAgendaLinePanel } from '../../../app/views/agenda-line-panel.tsx';
import { click, goTo, here, spin, tableOf } from '../../support/app/agenda-mount.tsx';
import { askWorld, full, page, row } from '../../support/app/ask-world.ts';
import { parkLongWaits } from '../../support/app/park-long-waits.ts';

ensureDom();
parkLongWaits();

const DAEMON = 'fy_daemon_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const chatOf = (ferret: string) => `/d/${DAEMON}/chat/${ferret}`;
const INBOX = `/d/${DAEMON}/agenda`;
const ITEM = `${INBOX}/ferret-1/A1`;
const SCREENS: ScreenRef[] = [
  { plugin: 'agenda', id: 'agenda', path: 'agenda', label: 'Agenda', layer: 'overlay' },
  { plugin: 'agenda', id: 'agenda-ask', path: 'agenda/:ferret/:ask', label: 'Agenda', layer: 'overlay' },
];
const href = (_daemon: unknown, _plugin: unknown, screen: unknown, params?: Record<string, string>): string =>
  screen === 'chat'
    ? chatOf(params?.ferret ?? '')
    : screen === 'agenda'
      ? INBOX
      : `${INBOX}/${params?.ferret}/${params?.ask}`;

interface AtBox {
  readonly title: string;
  readonly answer?: { readonly send: () => void; readonly takes: (words: string) => boolean };
  readonly about: readonly [{ readonly item: { readonly id: string } }];
}

let mounted: Mounted | null = null;
let release: (() => void) | undefined;
beforeEach(() => {
  forgetDeviceBusy();
  resetSpoken();
  globalThis.localStorage?.clear();
});
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
  release?.();
  release = undefined;
  chatSubject.drop();
  resetSpoken();
});

const ROUND = (over: object = {}) => ({
  id: 'A1',
  etag: 'etag-1',
  state: 'open',
  waiting: 'owner',
  action: { type: 'choice', options: [{ id: 'green', label: 'Green' }] },
  agenda: {
    title: 'The garden door',
    premise: 'The door is bare.',
    context: '',
    whereWeAre: 'Nothing is painted.',
    links: { tasks: [], artifacts: [] },
    rounds: [{ action: { type: 'choice', options: [{ id: 'green', label: 'Green' }] } }],
  },
  ...over,
});

const toItem: { now?: (to: string) => void } = {};
/** The item over `under`, opened by its address or, with `before`, from that page: the chat of its own ferret, another one's, or the Inbox over nothing. */
const open = async (under: string, over: object = {}, before?: string) => {
  const ask = { from: 'ferret-1', type: 'agenda', title: 'The garden door' } as const;
  const world = askWorld({ '': page([row(1, ask)]) });
  world.daemon.asks.A1 = full(1, ask);
  world.daemon.agendas.A1 = ROUND(over);
  const table = tableOf(world, DAEMON);
  const Panel = createAgendaLinePanel(table.runtime);
  const Item = createAgendaAskScreen(table.runtime);
  const state = { draft: '', begun: undefined as number | undefined, box: undefined as AtBox | undefined };
  release = registerComposerQuoteTarget({
    daemonId: DAEMON as never,
    ferretId: 'ferret-1',
    draft: () => state.draft,
    begunAt: () => state.begun,
    replaceDraft: next => {
      state.draft = next;
    },
  });
  const atBox = (item: AtBox | undefined): void => {
    state.box = item;
  };
  const Pages = () => {
    const { navigate } = useRouter();
    toItem.now = navigate;
    const { pathname } = window.location;
    const chat = /\/chat\/([^/]+)$/u.exec(pathname)?.[1] ?? /\/chat\/([^/]+)$/u.exec(under)?.[1];
    const isItem = pathname.endsWith('/A1');
    return (
      <>
        {chat === undefined ? null : (
          <div className="fy-chat-input" data-chat={chat} key={chat}>
            <div>
              <span data-dock-place="agenda" />
              <div data-dock-place="chat-answers" />
            </div>
            <Panel {...({ subject: chat, itemAtBox: atBox } as unknown as PanelProps)} />
          </div>
        )}
        {isItem ? (
          <OverlayOwnChatProvider value={chat === undefined ? undefined : `${DAEMON}/${chat}`}>
            <CloseOverlayProvider value={() => navigate(under, { replace: true })}>
              <Item {...({ params: { ferret: 'ferret-1', ask: 'A1' } } as unknown as ScreenProps)} />
            </CloseOverlayProvider>
          </OverlayOwnChatProvider>
        ) : null}
      </>
    );
  };
  resetSpoken();
  goTo(before ?? ITEM);
  mounted = await mount(
    <ScreenHrefProvider href={href as never}>
      <RouterProvider screens={SCREENS}>
        <Pages />
      </RouterProvider>
    </ScreenHrefProvider>,
  );
  await spin();
  if (before !== undefined) await interact(() => toItem.now?.(ITEM));
  await spin();
  const root = mounted.container;
  return {
    root,
    state,
    subject: () => root.querySelector('[data-chat-subject]')?.getAttribute('data-chat-subject') ?? null,
    world,
    /** He writes it now and sends it; `begun`: when he began, where that was earlier. */
    send: async (
      words: string,
      begun = performance.now(), // not-a-budget: the moment the first letter was typed
    ) => {
      state.draft = words;
      state.begun = begun;
      await interact(() => state.box?.answer?.send());
      await spin();
    },
    sent: () => world.daemon.asked.filter(each => each.route.startsWith('POST ')).map(each => each.body),
  };
};

describe('Open in chat', () => {
  it('leads to the ferret’s chat with the item as the subject of its box, from its own chat, from another one and from the Inbox', async () => {
    for (const under of [chatOf('ferret-1'), chatOf('ferret-2'), INBOX]) {
      const { root, state, subject } = await open(under);
      await click(root, '[data-ask-in-chat]');
      await spin();
      expect(here(), under).toBe(chatOf('ferret-1'));
      expect(root.querySelector('[data-ask-page]'), 'the chat itself is to be seen').toBeNull();
      expect(subject()).toBe('A1');
      expect(root.querySelector('[data-chat-answers]'), 'and not the same question a second time').toBeNull();
      expect(state.box).toMatchObject({
        title: 'The garden door',
        says: 'Write about this item',
        about: [{ item: { id: 'A1' } }],
      });
      await mounted?.unmount();
      mounted = null;
      release?.();
      chatSubject.drop();
    }
  });

  it('takes the item’s place: Back leads to the page it was opened from, and to the Inbox where nothing was open before it', async () => {
    for (const before of [INBOX, chatOf('ferret-2'), undefined]) {
      const { root, send } = await open(INBOX, {}, before);
      expect(here()).toBe(ITEM);
      const steps: [string, string][] = [];
      const { pushState, replaceState } = window.history;
      window.history.pushState = function (this: History, ...step) {
        steps.push(['a step on', String(step[2])]);
        pushState.apply(this, step);
      };
      window.history.replaceState = function (this: History, ...step) {
        steps.push(['in its place', String(step[2])]);
        replaceState.apply(this, step);
      };
      try {
        await click(root, '[data-ask-in-chat]');
        await spin();
        await send('Green, and the handle too.');
      } finally {
        Object.assign(window.history, { pushState, replaceState });
      }
      expect(here()).toBe(chatOf('ferret-1'));
      expect(steps, String(before)).toEqual(
        before === undefined
          ? [
              ['in its place', INBOX],
              ['a step on', chatOf('ferret-1')],
            ]
          : [['in its place', chatOf('ferret-1')]],
      );
      await mounted?.unmount();
      mounted = null;
      release?.();
      chatSubject.drop();
    }
  });

  it('what is sent there is the answer of the item, and then the chat is about nothing', async () => {
    const { root, subject, send, sent, state } = await open(chatOf('ferret-1'));
    await click(root, '[data-ask-in-chat]');
    await spin();
    expect(() => state.box?.answer?.send()).toThrow('Write something first.');
    await send('Green, and the handle too.');
    expect(sent()).toEqual([{ etag: 'etag-1', reply: { type: 'words', text: 'Green, and the handle too.' } }]);
    expect(subject()).toBeNull();
    expect(state.box).toBeUndefined();
    expect(state.draft).toBe('');
  });

  it('words begun under another question, or before the item was the subject, answer nothing: they go to the ferret with the item as it is now', async () => {
    const { root, subject, send, sent, state, world } = await open(chatOf('ferret-1'));
    await click(root, '[data-ask-in-chat]');
    await spin();
    const begun = performance.now(); // not-a-budget: the moment the first letter was typed
    await Bun.sleep(2);
    const title = 'Shall the door be taken off?';
    world.daemon.asks.A1 = full(1, { from: 'ferret-1', type: 'agenda', title, version: 2 });
    const asks = { type: 'choice', options: [{ id: 'off', label: 'Take it off' }] };
    const now = ROUND({ etag: 'etag-2', action: asks });
    world.daemon.agendas.A1 = { ...now, agenda: { ...now.agenda, title, rounds: [{ action: asks }] } };
    await interact(world.changed);
    await spin();
    expect(state.box?.title).toBe(title);
    await send('Yes, go ahead.', begun);
    expect(sent()).toEqual([{ more: 'Yes, go ahead.', etag: 'etag-2' }]);
    expect(subject()).toBeNull();

    await mounted?.unmount();
    release?.();
    chatSubject.drop();
    const before = performance.now(); // not-a-budget: the moment the first letter was typed
    await Bun.sleep(2);
    const draft = await open(chatOf('ferret-1'));
    await click(draft.root, '[data-ask-in-chat]');
    await spin();
    await draft.send('This stood in the box already.', before);
    expect(draft.sent()).toEqual([{ more: 'This stood in the box already.', etag: 'etag-1' }]);
  });

  it('a question of deleting, of money or of going public is never answered by words here', async () => {
    const asks = { type: 'choice', options: [{ id: 'del', label: 'Delete them' }] };
    const agenda = { ...ROUND().agenda, rounds: [{ action: asks }] };
    const { root, send, sent } = await open(chatOf('ferret-1'), { action: asks, agenda });
    await click(root, '[data-ask-in-chat]');
    await spin();
    await send('Yes, go ahead.');
    expect(sent()).toEqual([{ more: 'Yes, go ahead.', etag: 'etag-1' }]);
  });

  it('nothing is sent while the item is still being read, neither with it nor without it', async () => {
    const { root, subject, state, sent, world } = await open(chatOf('ferret-1'));
    await click(root, '[data-ask-in-chat]');
    await spin();
    world.daemon.routes = { 'GET /v1/agendas/:id': () => new Promise(() => undefined) };
    world.daemon.asks.A9 = full(9, { from: 'ferret-1', type: 'agenda', title: 'The bench' });
    await interact(() =>
      chatSubject.take({ daemon: DAEMON, ferret: 'ferret-1', row: row(9, { type: 'agenda', title: 'The bench' }) }),
    );
    await spin();
    state.draft = 'Why there?';
    expect(() => state.box?.answer?.send()).toThrow('Still reading what is asked.');
    expect([sent(), subject(), state.draft]).toEqual([[], 'A9', 'Why there?']);
  });

  it('while a yes waits on the item the words go with it and press nothing', async () => {
    const { root, subject, send, sent } = await open(chatOf('ferret-1'), {
      requests: [{ id: 'A3', state: 'open', kind: 'merge', title: 'Merge it' }],
    });
    await click(root, '[data-ask-in-chat]');
    await spin();
    await send('Why now?');
    expect(sent()).toEqual([{ more: 'Why now?', etag: 'etag-1' }]);
    expect(subject()).toBeNull();
  });

  it('the X takes it off and the name opens the item', async () => {
    const { root, subject, state, sent } = await open(chatOf('ferret-1'));
    await click(root, '[data-ask-in-chat]');
    await spin();
    await click(root, '[data-chat-subject-away]');
    expect(subject()).toBeNull();
    expect(state.box).toBeUndefined();
    expect(sent()).toEqual([]);
    const again = await interact(() =>
      chatSubject.take({ daemon: DAEMON, ferret: 'ferret-1', row: row(1, { type: 'agenda' }) }),
    );
    expect(again).toBeUndefined();
    await spin();
    await click(root, '[data-chat-subject-open]');
    await spin();
    expect(here()).toBe(ITEM);
    expect(subject()).toBeNull();
    expect(root.querySelector('[data-ask-page]')).not.toBeNull();
    expect(root.querySelector('[data-ask-in-chat]'), 'opened from that chat, its X leads there').toBeNull();
  });

  it('is gone once he goes to another ferret', async () => {
    const { root, subject } = await open(chatOf('ferret-1'));
    await click(root, '[data-ask-in-chat]');
    await spin();
    await interact(() => {
      goTo(chatOf('ferret-2'));
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await spin();
    expect(subject()).toBeNull();
    expect(chatSubject.now()).toBeUndefined();
  });
});
