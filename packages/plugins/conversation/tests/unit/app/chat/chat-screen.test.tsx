import { pageClock } from '../../../support/app/page-clock.ts';
import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { DaemonCallError, useReferenceSurface } from '@ferretry/app';
import {
  ensureDom,
  mount,
  type Mounted,
  RouterProvider,
  runAsync,
  WithSlotPanels,
  WithAppHooks,
  ShellContext,
} from '@ferretry/app/testing';
import { PageCoveredProvider } from '@ferretry/app/testing/router';
import type { EventDef } from '@ferretry/kernel/contract';
import { useContext, useState } from 'react';
import type { DeviceSync, ObjectView } from '@ferretry/app';
import { TOGETHER_MS } from '../../../../app/chat/rows-together.ts';
import { ChatScreen } from '../../../../app/chat/chat-screen.tsx';
import { ConversationClientProvider } from '../../../../app/client.ts';
import { forgetAttachmentShelves, shelfFor } from '../../../../app/composer/attachment-shelf.ts';
import { daemonConnection, daemonFerretKey, daemonFerretScope } from '../../../../app/composer/seam.ts';
import { askWhileGone, GONE_RETRIES_MS } from '../../../../app/chat/use-conversation-log.ts';
import { FRESH_FERRET_MS } from '../../../../app/chat/use-fresh-ferret.ts';
import { FerretsChanged } from '@ferretry/core-ferrets/contract';
import { QueueChanged, turnFileInstruction } from '@ferretry/core-mailbox/contract';
import { QuestionAsked } from '../../../../contract/index.ts';
import { TurnPanel } from '../../../../app/toolbar/turn-panel.tsx';
import { type FakeClient, fakeClient } from '../../../support/app/fake-client.ts';
import { ferretSummary } from '../../../support/app/ferret-view.ts';
import { agendaAnswerId, answerSendId } from '@ferretry/core-asks/contract/v2';
import { CONVERSATION_DEVICE_REPLIES_HOOK } from '../../../../contract/app-hooks.ts';
import { MemoryAgendaOutboxBackend } from '../../../../../agenda/app/features/outbox/agenda-outbox.ts';
import { AgendaAnswers } from '../../../../../agenda/app/lib/ask-answers.ts';
import { AskStore } from '../../../../../agenda/app/lib/ask-store.ts';
import { daemonId } from '../../../../../agenda/app/lib/machine.ts';

ensureDom();

/**
 * THE CHAT SCREEN as the shell mounts it: `screens.chat` at `/ferrets/:ferret/chat`, inside the half's client. It reads
 * the ferret (Ferrets' summary) and its transcript tail through the client, draws the chat once the ferret is read, and
 * nudges its refresh on the half's own wake-ups. A ferret it cannot read still gets its page, with the reason said.
 */

const VIEW = 'GET /v1/ferrets/:ferretId';
const LOG_PAGE = 'GET /v1/ferrets/:ferretId/log-page';
const SENDS = 'GET /v1/ferrets/:ferretId/sends';
const QUEUE = 'GET /v1/ferrets/:ferretId/queue';
const SEND = 'POST /v1/ferrets/:ferretId/send';
const QUESTION = 'GET /v1/ferrets/:ferretId/question';

/** A client whose events the suite delivers by hand. */
const withEvents = (client: FakeClient) => {
  const listeners = new Map<string, Set<(payload: unknown) => void>>();
  const subscribe = <Name extends string, Payload>(event: EventDef<Name, Payload>, listener: (p: Payload) => void) => {
    const set = listeners.get(event.name) ?? new Set();
    set.add(listener as (payload: unknown) => void);
    listeners.set(event.name, set);
    return () => void set.delete(listener as (payload: unknown) => void);
  };
  Object.assign(client, { subscribe });
  return (name: string, payload: unknown) => {
    for (const listener of listeners.get(name) ?? []) listener(payload);
  };
};

const follows: string[] = [];
const synced = new WeakMap<FakeClient, { readonly sync: DeviceSync; readonly publish: () => void }>();
const daemon = (log: () => string, absent: boolean | (() => boolean) = false, createdAt?: string) => {
  const client = fakeClient(
    {
      [VIEW]: call => ferretSummary(call.params['ferretId'] ?? '', createdAt === undefined ? {} : { createdAt }),
      [SENDS]: () => ({ sends: [] }),
      [QUEUE]: () => ({ messages: [] }),
      [QUESTION]: () => ({ question: null }),
    },
    'alpha',
  );
  const listeners = new Set<() => void>();
  let value: ObjectView;
  const publish = () => {
    const gone = typeof absent === 'function' ? absent() : absent;
    const rows = log()
      .split('\n')
      .filter(Boolean)
      .map((line, index) => {
        const match = /^\[([^\]]+)\] (user|assistant)\/message: (.*)$/u.exec(line);
        if (match === null) throw new Error('invented fixture must be a message');
        return {
          id: 'invented-' + index,
          version: { epoch: 1, seq: index + 1 },
          kind: match[2] === 'user' ? 'user' : 'assistant-text',
          text: match[3]!,
          at: match[1]!.includes('T') ? match[1]! : '2026-12-20T' + match[1] + '.000Z',
        };
      });
    value = {
      id: 'conversation:shared',
      generation: 0,
      status: gone ? 'gone' : 'live',
      value: gone ? undefined : rows,
      version: { epoch: 1, seq: rows.length },
      asOf: Date.now(),
      more: false,
      gaps: [],
    };
    for (const listener of listeners) listener();
  };
  publish();
  const sync = {
    register: () => {},
    acquire: () => () => {},
    store: {
      get: () => value,
      follow: (id: string) => {
        follows.push(id);
        return () => {};
      },
      subscribe: (listener: () => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    },
  } as unknown as DeviceSync;
  synced.set(client, { sync, publish });
  return client;
};

function SyncedChatScreen({
  client,
  params,
}: {
  readonly client: FakeClient;
  readonly params: { readonly ferret?: string };
}) {
  const outer = useContext(ShellContext);
  const sync = synced.get(client)?.sync;
  if (outer === null)
    return (
      <WithAppHooks provided={{}} sync={() => sync}>
        <ChatScreen params={params} />
      </WithAppHooks>
    );
  const runtime = new Proxy(outer.runtime, {
    get(target, key) {
      if (key === 'deviceSync') return () => sync;
      const value = Reflect.get(target, key, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  const shell = { ...outer, runtime };
  return (
    <ShellContext.Provider value={shell}>
      <ChatScreen params={params} />
    </ShellContext.Provider>
  );
}

/** Waits on the real clock (the refresh's nudge settles on a timer) until `ready`, at most two seconds. */
const waitFor = async (ready: () => boolean, what: string, seen: () => string = () => ''): Promise<void> => {
  for (let waited = 0; !ready(); waited += 10) {
    if (waited >= 2_000) throw new Error(`waited 2s for ${what}; the screen said: ${seen()}`);
    await clock.wait(10);
  }
};

const views: Mounted[] = [];
afterEach(async () => {
  for (const view of views.splice(0)) await view.unmount();
});

const open = async (client: FakeClient, ferret: string | undefined) => {
  const view = await mount(
    <ConversationClientProvider client={client}>
      <SyncedChatScreen client={client} params={ferret === undefined ? {} : { ferret }} />
    </ConversationClientProvider>,
  );
  views.push(view);
  return view;
};

const clock = pageClock();
const LOCKED = ['alpha'];
const OPEN: readonly string[] = [];

describe('the chat screen', () => {
  test('a message a stop gave back stands there whole; one press sends it once under an id of its own, and the new one takes its place', async () => {
    const client = daemon(() => '[10:20:00] assistant/message: I went on');
    const sentAt = new Date().toISOString();
    const queued = (id: string, state: string) => ({
      v: 1,
      id,
      sender: 'human',
      by: { kind: 'owner' },
      text: 'and run the tests',
      attachmentIds: [],
      enqueuedAt: sentAt,
      state,
      stateAt: sentAt,
      revision: 1,
    });
    const messages = [{ ...queued('waited-1', 'failed'), failure: 'the ferret is stopped, so nothing was typed' }];
    client.on(QUEUE, () => ({ messages }));
    // The ledger's own row of it was taken back: nothing was typed.
    client.on(SENDS, () => ({
      sends: [
        {
          v: 1,
          sendId: 'waited-1',
          acceptedAt: sentAt,
          acceptedTurn: 1,
          path: 'direct',
          message: 'and run the tests',
          attachmentIds: [],
          senderKind: 'human',
          fate: 'accepted',
          withdrawn: true,
        },
      ],
    }));
    client.on(SEND, () => {
      messages.push(queued('waited-1-again-1', 'queued') as never);
      return { ferret: 'shared', disposition: 'queued', sendId: 'waited-1-again-1', fate: 'accepted' };
    });
    const view = await open(client, 'shared');
    const text = () => view.container.textContent ?? '';
    const again = () =>
      [...view.container.querySelectorAll('button')].filter(each => each.textContent === 'Send again');
    await waitFor(() => again().length === 1, 'the message that was not sent, with its button', text);
    expect(text().split('and run the tests')).toHaveLength(2);

    await runAsync(async () => {
      again()[0]?.click();
      again()[0]?.click();
    });
    await waitFor(() => client.callsTo(SEND).length > 0 && again().length === 0, 'the new message in its place', text);
    expect(client.callsTo(SEND).map(call => (call.body as { sendId?: string }).sendId)).toEqual(['waited-1-again-1']);
    expect(text().split('and run the tests')).toHaveLength(2);
  });

  test('an answer nothing was typed of says that the ferret is stopped, by the ferret’s own state; at one that runs, only that it is not there yet', async () => {
    const client = daemon(() => '[10:20:00] assistant/message: I went on');
    let state: 'stopped' | 'working' = 'stopped';
    client.on(VIEW, call => ferretSummary(call.params['ferretId'] ?? '', { state }));
    const sentAt = new Date().toISOString();
    client.on(QUEUE, () => ({
      messages: [
        {
          v: 1,
          id: 'deliver:an_1',
          sender: 'human',
          by: { kind: 'owner', feature: 'Asks' },
          text: 'the ferns by the wall',
          attachmentIds: [],
          enqueuedAt: sentAt,
          state: 'failed',
          stateAt: sentAt,
          revision: 1,
          failure: 'the ferret is stopped, so nothing was typed',
        },
      ],
    }));
    const emit = withEvents(client);
    const view = await open(client, 'shared');
    const text = () => view.container.textContent ?? '';
    await waitFor(() => text().includes('waits, the ferret is stopped'), 'the answer that waits', text);
    expect(text().split('the ferns by the wall')).toHaveLength(2);

    state = 'working';
    await runAsync(async () => emit(FerretsChanged.name, { ferret: 'shared', change: 'state' }));
    await waitFor(() => text().includes('not delivered yet'), 'the same answer at a ferret that runs', text);
    expect(text()).not.toContain('waits, the ferret is stopped');
    expect(text().split('the ferns by the wall')).toHaveLength(2);
  });

  test('a row that landed through a file nobody has named yet is kept back three seconds, and then shows by itself, with nothing new read', async () => {
    const landed = new Date().toISOString();
    const client = daemon(() => `[${landed}] user/message: ${turnFileInstruction('/s/turns/turn-008.md')}`);
    const sentAt = new Date(Date.now() - 1_000).toISOString();
    // Every read answers once and then hangs: nothing but the chat's own clock can draw it anew.
    const once = <T,>(value: T) => {
      let asked = false;
      return () => {
        if (asked) return new Promise<T>(() => undefined);
        asked = true;
        return value;
      };
    };
    client.on(
      SENDS,
      once({
        sends: [
          {
            v: 1,
            sendId: 'own-1',
            acceptedAt: sentAt,
            message: 'the ferns by the wall',
            attachmentIds: [],
            senderKind: 'human',
            fate: 'accepted',
          },
        ],
      }) as never,
    );
    client.on(QUEUE, once({ messages: [] }) as never);
    const view = await open(client, 'shared');
    const text = () => view.container.textContent ?? '';
    await waitFor(() => text().includes('the ferns by the wall'), 'the message on its way', text);
    const row = () => view.container.querySelector('[data-handoff="turn-008"]');
    expect(row()).toBeNull();
    await clock.wait(Math.max(0, Date.parse(landed) + 2_800 - Date.now()));
    expect(row()).toBeNull();
    await clock.wait(500);
    expect(row()).not.toBeNull();
    expect(text()).toContain('the ferns by the wall');
  });

  test('opens an ended ferret from the log when it has no live window', async () => {
    const client = daemon(() => '', true, new Date().toISOString());
    client.on(VIEW, () => ({ ...ferretSummary('shared'), state: 'stopped', finishedAt: '2026-12-20T18:00:00.000Z' }));
    client.on('GET /v1/ferrets/:ferretId/conversation-rows', () => ({
      rows: [
        {
          id: 'ended:1',
          version: { epoch: 1, seq: 1 },
          kind: 'assistant-text',
          text: 'Invented finished conversation',
        },
      ],
      next: '1.1',
      below: 'start',
      head: { epoch: 1, seq: 1 },
    }));
    const view = await open(client, 'shared');
    await waitFor(
      () => view.container.textContent?.includes('Invented finished conversation') === true,
      'ended log to draw',
      () => view.container.textContent ?? '',
    );
    expect(client.callsTo('GET /v1/ferrets/:ferretId/conversation-rows')).toHaveLength(1);
    expect(client.callsTo(LOG_PAGE)).toHaveLength(0);
    expect(view.container.textContent).not.toContain('no replies can be read');
  });

  test('a running ferret whose log cannot be read says so instead of an empty conversation, and asks again', async () => {
    const real = globalThis.setTimeout;
    const asks: (() => void)[] = [];
    const spy = spyOn(globalThis, 'setTimeout').mockImplementation(((tick: () => void, ms?: number) => {
      // Held here and run by hand below, never by the clock too.
      if (ms !== GONE_RETRIES_MS[0]) return real(tick, ms);
      asks.push(tick);
      return real(() => undefined, 0);
    }) as typeof setTimeout);
    try {
      const view = await open(
        daemon(() => '', true),
        'shared',
      );
      await waitFor(
        () => view.container.textContent?.includes('no replies can be read for this ferret right now') === true,
        'the notice',
        () => view.container.textContent ?? '',
      );
      expect(view.container.textContent).not.toContain('Beginning of the conversation');
      const before = follows.length;
      for (const ask of asks.splice(0)) ask();
      expect(follows.slice(before)).toContain('conversation:shared');
    } finally {
      spy.mockRestore();
    }
  });

  test('a ferret started moments ago is starting, not unreadable; after its first seconds the notice comes', async () => {
    const started = new Date(Date.now()).toISOString();
    const view = await open(
      daemon(() => '', true, started),
      'shared',
    );
    const text = () => view.container.textContent ?? '';
    await waitFor(() => text().includes('Starting. The first answer will stand here.'), 'the starting words', text);
    expect(text()).not.toContain('no replies can be read');

    await runAsync(async () => await clock.wait(FRESH_FERRET_MS));
    await waitFor(() => text().includes('no replies can be read for this ferret right now'), 'the notice', text);
    expect(text()).not.toContain('Starting.');
  });

  test('a chat opened on a stopped ferret shows the answers after a resume, with no reload', async () => {
    const real = globalThis.setTimeout;
    const asks: (() => void)[] = [];
    const spy = spyOn(globalThis, 'setTimeout').mockImplementation(((tick: () => void, ms?: number) => {
      if (ms !== GONE_RETRIES_MS[0]) return real(tick, ms);
      asks.push(tick);
      return real(() => undefined, 0);
    }) as typeof setTimeout);
    try {
      let resumed = false;
      const client = daemon(
        () => '[10:11:12] assistant/message: Before the stop\n[10:20:00] assistant/message: The answer after it',
        () => !resumed,
      );
      const emit = withEvents(client);
      client.on(VIEW, () =>
        resumed
          ? ferretSummary('shared')
          : { ...ferretSummary('shared'), state: 'stopped', finishedAt: '2026-12-20T18:00:00.000Z' },
      );
      client.on('GET /v1/ferrets/:ferretId/conversation-rows', () => ({
        rows: [{ id: 'invented-0', version: { epoch: 1, seq: 1 }, kind: 'assistant-text', text: 'Before the stop' }],
        next: null,
        below: 'start',
        head: { epoch: 1, seq: 1 },
      }));
      const view = await open(client, 'shared');
      const shown = () => view.container.textContent ?? '';
      await waitFor(() => shown().includes('Before the stop'), 'the rows read', shown);
      // Its rows are drawn, and the machine is still asked for its live ones.
      const asked = () => {
        const before = follows.length;
        for (const ask of asks.splice(0)) ask();
        return follows.slice(before);
      };
      expect(asked()).toEqual(['conversation:shared']);

      // The resume starts the short waits again: nobody waits for the longest one.
      resumed = true;
      emit(QueueChanged.name, { ferret: 'shared', message: 'm1', change: 'moved' });
      await waitFor(() => asked().length > 0, 'the short wait after the resume', shown);
      await runAsync(async () => synced.get(client)!.publish());
      await waitFor(() => shown().includes('The answer after it'), 'the answer', shown);
      expect(shown().split('Before the stop')).toHaveLength(2);
    } finally {
      spy.mockRestore();
    }
  });

  test('a ferret stopped under its open chat keeps its rows drawn, and reads its newest page once', async () => {
    let stopped = false;
    const client = daemon(
      () => '[10:11:12] assistant/message: Before the stop',
      () => stopped,
    );
    const emit = withEvents(client);
    client.on(VIEW, () =>
      stopped
        ? { ...ferretSummary('shared'), state: 'stopped', finishedAt: '2026-12-20T18:00:00.000Z' }
        : ferretSummary('shared'),
    );
    client.on('GET /v1/ferrets/:ferretId/conversation-rows', () => ({
      rows: [
        { id: 'invented-0', version: { epoch: 1, seq: 1 }, kind: 'assistant-text', text: 'Before the stop' },
        { id: 'invented-1', version: { epoch: 1, seq: 2 }, kind: 'assistant-text', text: 'Its last words' },
      ],
      next: null,
      below: 'start',
      head: { epoch: 1, seq: 2 },
    }));
    const view = await open(client, 'shared');
    const shown = () => view.container.textContent ?? '';
    await waitFor(() => shown().includes('Before the stop'), 'the live rows', shown);
    stopped = true;
    await runAsync(async () => synced.get(client)!.publish());
    expect(shown()).toContain('Before the stop');
    emit(QueueChanged.name, { ferret: 'shared', message: 'm1', change: 'moved' });
    await waitFor(() => shown().includes('Its last words'), 'the newest page', shown);
    expect(shown().split('Before the stop')).toHaveLength(2);
    expect(client.callsTo('GET /v1/ferrets/:ferretId/conversation-rows')).toHaveLength(1);
  });

  test('a log that is gone is asked for soon, then ever later, and no more once the chat has it or leaves', () => {
    const waits: (number | undefined)[] = [];
    let due: (() => void) | undefined;
    let asked = 0;
    const spies = [
      spyOn(globalThis, 'setTimeout').mockImplementation(((tick: () => void, ms?: number) => {
        waits.push(ms);
        due = tick;
        return 7;
      }) as unknown as typeof setTimeout),
      spyOn(globalThis, 'clearTimeout').mockImplementation((() => {
        due = undefined;
      }) as typeof clearTimeout),
    ];
    try {
      const stop = askWhileGone(() => {
        asked += 1;
      });
      for (let turn = 0; turn < 6; turn += 1) due?.();
      expect(asked).toBe(6);
      expect(waits).toEqual([300, 1_000, 2_000, 4_000, 8_000, 15_000, 15_000]);
      stop();
      expect(due).toBeUndefined();

      // The answer can come while it asks: then that question was the last.
      const once = askWhileGone(() => {
        asked += 1;
        once();
      });
      const first = due;
      first?.();
      expect(due).toBeUndefined();
      first?.();
      expect(asked).toBe(7);
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });

  test('a new message draws no other one again, one after the other; a message that changed is drawn with its new words', async () => {
    const lines = ['user/message: Begin', 'assistant/message: One', 'assistant/message: Two'];
    const client = daemon(() => lines.map((line, at) => `[10:20:0${at}] ${line}`).join('\n'));
    // How often each message was drawn: a panel under it, which also reads what every message reads its references through.
    const draws = new Map<string, number>();
    const Under = ({ entry }: { readonly entry: { readonly id: string } }) => {
      useReferenceSurface();
      draws.set(entry.id, (draws.get(entry.id) ?? 0) + 1);
      return null;
    };
    const view = await mount(
      <RouterProvider>
        <ConversationClientProvider client={client}>
          <WithSlotPanels
            slots={{
              'conversation.row': [
                {
                  plugin: 'probe',
                  id: 'under',
                  view: props => <Under entry={props['entry'] as { readonly id: string }} />,
                },
              ],
            }}
          >
            <SyncedChatScreen client={client} params={{ ferret: 'shared' }} />
          </WithSlotPanels>
        </ConversationClientProvider>
      </RouterProvider>,
    );
    views.push(view);
    const text = () => view.container.textContent ?? '';
    const arrives = async (): Promise<void> => {
      await runAsync(async () => synced.get(client)?.publish());
      // Rows that come close together are one draw (`rows-together.ts`): each of these is a draw of its own.
      await runAsync(async () => await clock.wait(TOGETHER_MS + 50));
    };
    await waitFor(() => text().includes('Two') && draws.has('invented-2'), 'the chat', text);
    await arrives();
    const before = new Map(draws);
    for (const words of ['Three', 'Four', 'Five']) {
      lines.push(`assistant/message: ${words}`);
      await arrives();
      expect(text()).toContain(words);
    }
    // The last one of before is no longer the last, which it may say; the others have nothing new.
    for (const id of ['invented-0', 'invented-1']) expect([id, draws.get(id)]).toEqual([id, before.get(id)]);
    // Still being written, or its body came whole: the same message with other words.
    lines[1] = 'assistant/message: One and a half';
    await arrives();
    expect(text()).toContain('One and a half');
    expect(draws.get('invented-1')).toBeGreaterThan(before.get('invented-1') ?? 0);
    expect(draws.get('invented-0')).toBe(before.get('invented-0'));
  });

  test('says the link names no ferret when it has none, and reads nothing', async () => {
    const client = daemon(() => '');
    const view = await open(client, undefined);
    expect(view.container.textContent).toContain('names no ferret');
    expect(client.calls).toEqual([]);
  });

  test('reads the ferret’s view and transcript tail through the half’s client, then draws the chat', async () => {
    const client = daemon(() => '[10:11:12] assistant/message: The daemon answered.');
    const view = await open(client, 'shared');
    await waitFor(
      () => view.container.textContent?.includes('The daemon answered.') === true,
      'the transcript to draw',
      () => view.container.textContent ?? '',
    );

    expect(client.callsTo(VIEW)[0]?.params).toEqual({ ferretId: 'shared' });
    expect(client.callsTo(LOG_PAGE)).toHaveLength(0);
    expect(view.container.querySelector('[data-session-state]')?.getAttribute('data-session-state')).toBe('connected');
  });

  test('under an overlay its message box is out of reach but stays the SAME box, and comes back', async () => {
    const client = daemon(() => '[10:11:12] assistant/message: The daemon answered.');
    const draw = (covered: boolean) => (
      <PageCoveredProvider value={covered}>
        <ConversationClientProvider client={client}>
          <SyncedChatScreen client={client} params={{ ferret: 'shared' }} />
        </ConversationClientProvider>
      </PageCoveredProvider>
    );
    const view = await mount(draw(false));
    views.push(view);
    const box = () => view.container.querySelector<HTMLElement>('[data-session-input]');
    await waitFor(() => box() !== null, 'the message box');
    const before = box();
    expect(before?.hasAttribute('inert')).toBe(false);
    await view.render(draw(true));
    expect(box()).toBe(before);
    expect(before?.hasAttribute('inert')).toBe(true);
    await view.render(draw(false));
    expect(box()).toBe(before);
    expect(before?.hasAttribute('inert')).toBe(false);
  });

  test('a QueueChanged wake-up for this ferret reads again at once; without waiting for the poll', async () => {
    let text = '[10:11:12] assistant/message: first';
    const client = daemon(() => text);
    const emit = withEvents(client);
    const view = await open(client, 'shared');
    await waitFor(() => view.container.textContent?.includes('first') === true, 'the first read');
    await waitFor(() => client.callsTo(VIEW).length > 0, 'the initial companion read');
    const before = client.callsTo(VIEW).length;

    emit(QueueChanged.name, { ferret: 'other', message: 'm1', change: 'moved' });
    text = '[10:11:13] assistant/message: second';
    emit(QueueChanged.name, { ferret: 'shared', message: 'm1', change: 'moved' });
    await runAsync(async () => synced.get(client)!.publish());
    await waitFor(() => view.container.textContent?.includes('second') === true, 'the nudged read');

    await waitFor(() => client.callsTo(VIEW).length > before, 'the companion refresh');
    expect(client.callsTo(LOG_PAGE)).toHaveLength(0);
  });
});

describe('a ferret the chat cannot read still gets its page (degrade, never blank)', () => {
  test('the route answers a shape this build cannot read: the transcript and composer draw, and the issue names it', async () => {
    const client = daemon(() => '[10:11:12] assistant/message: Still here.');
    // A shape no build of the chat reads (the sweep's case was today's whole view, refused by the summary's schema).
    client.on(VIEW, () => ({ unreadable: true }));
    const view = await open(client, 'shared');
    await waitFor(
      () => view.container.textContent?.includes('Still here.') === true,
      'the transcript to draw although the ferret could not be read',
      () => view.container.textContent ?? '',
    );

    expect(view.container.querySelector('[data-session-input]')).not.toBeNull();
    // Nothing was read about the ferret, so nothing may be sent to it.
    expect(view.container.querySelector('[data-composer-unread]')?.textContent).toContain('could not be read');
    expect(view.container.querySelector('[data-session-opening]')).toBeNull();
    expect(view.container.querySelector('[data-session-error]')?.textContent).toContain('Conversation issue: Session:');
    expect(view.container.querySelector('[data-session-state]')?.getAttribute('data-session-state')).toBe('failed');
  });

  test('a deleted ferret’s chat says that it was deleted: no word of checking again, and no box', async () => {
    const client = daemon(() => '');
    client.on(VIEW, () => {
      throw new DaemonCallError(410, 'ferret_purged', 'ferret shared was deleted by retention');
    });
    // Something that was added and never sent (the words themselves: unsent-words.test.tsx).
    shelfFor(daemonFerretKey(daemonFerretScope(daemonConnection('alpha'), 'shared'))).add([
      new File(['a'], 'plan.txt'),
    ]);
    const view = await open(client, 'shared');
    await waitFor(() => view.container.querySelector('[data-session-deleted]') !== null, 'the words');
    await waitFor(() => view.container.querySelector('[data-unsent-words]') !== null, 'what was started');
    expect(view.container.querySelector('[data-unsent-words]')?.textContent).toContain('plan.txt');
    forgetAttachmentShelves();

    expect(view.container.querySelector('[data-session-deleted]')?.textContent).toBe(
      "This ferret was deleted and cannot be brought back. Ferretry did not touch the agent's own files, where the talk may still be.",
    );
    expect(view.container.textContent).not.toContain('keeps checking');
    expect(view.container.textContent).not.toContain('could not be read');
    expect(view.container.querySelector('[data-session-error]')?.textContent).toBe('');
    expect(view.container.querySelector('[data-session-input] [data-placeholder]')).toBeNull();
  });

  test('a ferret deleted under its open page: the head is drawn anew, and no older messages are offered', async () => {
    let gone = false;
    let heads = 0;
    const Head = () => {
      const [head] = useState(() => (heads += 1));
      return <span data-head={head} />;
    };
    const client = daemon(
      () => '',
      () => true,
    );
    client.on(VIEW, call => {
      if (gone) throw new DaemonCallError(410, 'ferret_purged', 'ferret shared was deleted by retention');
      return ferretSummary(call.params['ferretId'] ?? '', { state: 'stopped' });
    });
    const emit = withEvents(client);
    const view = await mount(
      <ConversationClientProvider client={client}>
        <WithSlotPanels slots={{ 'ferret.toolbar': [{ plugin: 'probe', id: 'head', view: () => <Head /> }] }}>
          <SyncedChatScreen client={client} params={{ ferret: 'shared' }} />
        </WithSlotPanels>
      </ConversationClientProvider>,
    );
    views.push(view);
    const older = () => view.container.querySelector('.fy-transcript-history__button');
    await waitFor(
      () => older() !== null,
      'the offer to try again',
      () => view.container.textContent ?? '',
    );
    expect(view.container.querySelector('[data-head]')?.getAttribute('data-head')).toBe('1');

    gone = true;
    await runAsync(async () => emit('ferrets.changed', { ferret: 'shared', generation: 2 }));
    await waitFor(() => view.container.querySelector('[data-session-deleted]') !== null, 'the words');
    expect(view.container.querySelector('[data-head]')?.getAttribute('data-head')).toBe('2');
    expect(older()).toBeNull();
  });

  test('on a locked machine it says so and has the unlock, instead of opening without an end', async () => {
    const client = daemon(() => '');
    client.on(VIEW, async () => await new Promise(() => undefined));
    let unlocks = 0;
    const sync = {
      ...synced.get(client)?.sync,
      unlock: async () => {
        unlocks += 1;
        return true;
      },
    } as unknown as DeviceSync;
    const shown = (locked: readonly string[]) => (
      <ConversationClientProvider client={client}>
        <WithAppHooks locked={locked} provided={{}} sync={() => sync}>
          <ChatScreen params={{ ferret: 'shared' }} />
        </WithAppHooks>
      </ConversationClientProvider>
    );
    const view = await mount(shown(LOCKED));
    views.push(view);
    const line = () => view.container.querySelector('[data-session-locked]');
    expect(line()?.textContent).toContain('This machine is locked. Unlock it to open this ferret’s conversation.');
    expect(view.container.textContent).not.toContain('Opening…');
    await runAsync(async () => line()?.querySelector('button')?.click());
    expect(unlocks).toBe(1);
    await view.render(shown(OPEN));
    expect(line()).toBeNull();
    expect(view.container.querySelector('[data-session-state]')?.getAttribute('data-session-state')).toBe('opening');
  });

  test('a log that arrives before the first read of the ferret says it is opening, never that it could not be read', async () => {
    const client = daemon(() => '[10:11:12] assistant/message: Here first.');
    let answer: (() => void) | undefined;
    const held = new Promise<void>(resolve => {
      answer = resolve;
    });
    client.on(VIEW, async call => {
      await held;
      return ferretSummary(call.params['ferretId'] ?? '');
    });
    const view = await open(client, 'shared');
    const box = () => view.container.querySelector('[data-session-input] [data-placeholder]');
    await waitFor(() => view.container.textContent?.includes('Here first.') === true, 'the transcript');

    expect(view.container.querySelector('[data-composer-unread]')).toBeNull();
    expect(view.container.textContent).not.toContain('could not be read');
    // Still shut: nothing may be sent to a ferret nobody has read yet, and the box says why.
    expect(box()?.getAttribute('aria-disabled')).toBe('true');
    expect(box()?.getAttribute('data-placeholder')).toBe('Opening this ferret…');

    answer?.();
    await waitFor(() => box()?.getAttribute('aria-disabled') === null, 'the message box to open');
    expect(box()?.getAttribute('data-placeholder')).not.toBe('Opening this ferret…');
    expect(view.container.querySelector('[data-composer-unread]')).toBeNull();
  });

  test('a ferret Ferrets reads as stopped (its summary, not a view) opens connected, with no issue', async () => {
    const client = daemon(() => '[10:11:12] assistant/message: Done.');
    client.on(VIEW, call => ferretSummary(call.params['ferretId'] ?? '', { state: 'stopped' }));
    const view = await open(client, 'shared');
    await waitFor(() => view.container.textContent?.includes('Done.') === true, 'the transcript');

    expect(view.container.querySelector('[data-session-state]')?.getAttribute('data-session-state')).toBe('connected');
    expect(view.container.querySelector('[data-session-error]')?.textContent).toBe('');
  });
});

describe('a question read that failed once', () => {
  const ASKED = {
    question: {
      format: 1,
      toolUseId: 'ask-recovered',
      text: 'Recovered question',
      options: [{ label: 'Yes' }],
      multiple: false,
      askedAt: '2026-11-13T18:48:06.695Z',
    },
  };

  test('is read again when the ferret next refreshes, though its status is still running', async () => {
    let state: 'working' | 'idle' = 'working';
    let reads = 0;
    const client = daemon(() => '');
    client.on(VIEW, call => ferretSummary(call.params['ferretId'] ?? '', { state }));
    client.on(QUESTION, () => {
      if (reads++ === 0) throw new Error('temporary read failure');
      return ASKED;
    });
    const emit = withEvents(client);
    const view = await open(client, 'shared');
    await waitFor(() => client.callsTo(QUESTION).length === 1, 'the first question read');
    await waitFor(() => client.callsTo(VIEW).length > 0, 'the initial companion read');
    const before = client.callsTo(VIEW).length;

    state = 'idle';
    emit(FerretsChanged.name, { ferret: 'shared', change: 'state' });
    await waitFor(
      () => view.container.textContent?.includes('Recovered question') === true,
      'the question read to be retried',
      () => view.container.textContent ?? '',
    );

    expect(client.callsTo(VIEW).length).toBeGreaterThan(before);
    expect(client.callsTo(QUESTION).length).toBeGreaterThan(1);
  });

  test('is NOT read again on every refresh once it has succeeded', async () => {
    const client = daemon(() => '');
    const emit = withEvents(client);
    const view = await open(client, 'shared');
    await waitFor(() => client.callsTo(QUESTION).length === 1, 'the first question read');
    await waitFor(() => client.callsTo(VIEW).length > 0, 'the initial companion read');
    const before = client.callsTo(VIEW).length;

    emit(FerretsChanged.name, { ferret: 'shared', change: 'state' });
    await waitFor(
      () => client.callsTo(VIEW).length > before,
      'the refresh',
      () => view.container.textContent ?? '',
    );
    await clock.wait(50);

    expect(client.callsTo(QUESTION)).toHaveLength(1);
  });
});

describe('the slot above the composer, as the screen feeds it', () => {
  test('hands a panel the rows, a live turn and the daemon’s send ids from the screen’s own reads, never a send’s words', async () => {
    const SECRET = 'sk-live-typed-secret';
    const seen: Record<string, unknown>[] = [];
    const client = daemon(() => '[10:11:12] assistant/message: The daemon answered.');
    client.on(SENDS, () => ({
      sends: [
        {
          v: 1,
          sendId: 'send-1',
          acceptedAt: '2026-11-04T11:00:00.000Z',
          acceptedTurn: 1,
          path: 'direct',
          message: SECRET,
          attachmentIds: [],
          fate: 'queued',
        },
      ],
    }));
    const view = await mount(
      <ConversationClientProvider client={client}>
        <WithSlotPanels
          slots={{
            'conversation.above-composer': [
              {
                plugin: 'probe',
                id: 'above',
                view: props => {
                  seen.push(props);
                  return null;
                },
              },
            ],
          }}
        >
          <SyncedChatScreen client={client} params={{ ferret: 'shared' }} />
        </WithSlotPanels>
      </ConversationClientProvider>,
    );
    views.push(view);
    await waitFor(
      () => seen.some(props => (props['sends'] as unknown[] | undefined)?.length === 1),
      'the send ledger to reach the slot',
      () => JSON.stringify(seen),
    );

    const last = seen.at(-1) as Record<string, unknown>;
    expect(last['sends']).toEqual([{ sendId: 'send-1', acceptedAt: '2026-11-04T11:00:00.000Z' }]);
    expect((last['rows'] as { text: string }[]).map(row => row.text)).toContain('The daemon answered.');
    expect((last['turn'] as { live: boolean }).live).toBe(true);
    expect(JSON.stringify(seen)).not.toContain(SECRET);
  });
});

describe('the slot above the composer: a message held by the machine', () => {
  test('a spoken message that only the machine’s queue holds (no ledger row yet) is handed over by its id, so Voice can drop its grey line', async () => {
    const seen: Record<string, unknown>[] = [];
    const client = daemon(() => '[10:11:12] assistant/message: Busy on the last turn.');
    client.on(QUEUE, () => ({
      messages: [
        {
          v: 1,
          id: 'stream-1:2',
          sender: 'human',
          text: '(voice) Okay.',
          attachmentIds: [],
          state: 'queued',
          stateAt: '2026-11-04T11:00:00.000Z',
          revision: 1,
          enqueuedAt: '2026-11-04T11:00:00.000Z',
        },
      ],
    }));
    const view = await mount(
      <ConversationClientProvider client={client}>
        <WithSlotPanels
          slots={{
            'conversation.above-composer': [
              {
                plugin: 'probe',
                id: 'above',
                view: props => {
                  seen.push(props);
                  return null;
                },
              },
            ],
          }}
        >
          <SyncedChatScreen client={client} params={{ ferret: 'shared' }} />
        </WithSlotPanels>
      </ConversationClientProvider>,
    );
    views.push(view);
    await waitFor(
      () =>
        seen.some(props =>
          (props['sends'] as { sendId: string }[] | undefined)?.some(send => send.sendId === 'stream-1:2'),
        ),
      'the queued message to reach the slot by its id',
      () => JSON.stringify(seen.at(-1)),
    );
    expect(JSON.stringify(seen)).not.toContain('Okay.');
  });
});

describe('the toolbar turn word, as the screen feeds it', () => {
  const PROMPT = 'GET /v1/ferrets/:ferretId/prompt';

  /** The chat screen with Conversation's turn panel placed in `ferret.toolbar`, as the shell lays it out. */
  const openWithTurnPanel = async (client: FakeClient, placed = true) => {
    const view = await mount(
      <ConversationClientProvider client={client}>
        <WithSlotPanels
          slots={{
            'ferret.toolbar': placed
              ? [
                  {
                    plugin: 'probe',
                    id: 'turn',
                    view: props => <TurnPanel subject={props['subject'] as string | undefined} />,
                  },
                ]
              : [],
          }}
        >
          <SyncedChatScreen client={client} params={{ ferret: 'shared' }} />
        </WithSlotPanels>
      </ConversationClientProvider>,
    );
    views.push(view);
    return view;
  };
  const word = (view: Mounted): string | null =>
    view.container.querySelector<HTMLElement>('[data-ferret-turn]')?.textContent ?? null;

  /** Moves the turn needs-input <-> your-turn while the lifecycle stays idle; says the words, and how many reads it took. */
  const idleTurnChanges = async (placed: boolean): Promise<number> => {
    let turnState = 'your-turn';
    const client = daemon(() => '');
    // Idle throughout: the registry writes no change for a turn that moves inside `idle`.
    client.on(VIEW, call => ferretSummary(call.params['ferretId'] ?? '', { state: 'idle' }));
    client.on(PROMPT, () => ({ turnState }));
    const emit = withEvents(client);
    const view = await openWithTurnPanel(client, placed);
    await waitFor(() => client.callsTo(PROMPT).length >= 1, 'the first read');
    const said = async (expected: string | null, why: string) => {
      if (placed)
        await waitFor(
          () => word(view) === expected,
          why,
          () => view.container.textContent ?? '',
        );
    };
    await said(null, 'no turn word: the status mark says Your turn');

    turnState = 'needs-input';
    emit(FerretsChanged.name, { ferret: 'shared', change: 'state' });
    await waitFor(() => client.callsTo(PROMPT).length >= 2, 'the second read');
    await said('Needs you', 'Needs you');

    turnState = 'your-turn';
    emit(FerretsChanged.name, { ferret: 'shared', change: 'state' });
    await waitFor(() => client.callsTo(PROMPT).length >= 3, 'the third read');
    await said(null, 'no turn word again');
    await clock.wait(30);
    return client.callsTo(PROMPT).length;
  };

  test('follows needs-input <-> your-turn while the lifecycle stays idle, with no read of its own', async () => {
    // The same reads happen with the panel in the toolbar as without it: the panel is no second poll.
    const without = await idleTurnChanges(false);
    const withPanel = await idleTurnChanges(true);
    expect(withPanel).toBe(without);
  });

  test('a stopped ferret never shows Working because an older read landed late', async () => {
    let state: 'working' | 'stopped' = 'working';
    let hold = false;
    const held: ((answer: unknown) => void)[] = [];
    const client = daemon(() => '');
    client.on(VIEW, call => ferretSummary(call.params['ferretId'] ?? '', { state }));
    client.on(PROMPT, () =>
      hold
        ? new Promise(resolve => {
            held.push(resolve);
          })
        : state === 'working'
          ? { turnState: 'working' }
          : {},
    );
    const emit = withEvents(client);
    const view = await openWithTurnPanel(client);
    await waitFor(
      () => word(view) === 'Working',
      'Working',
      () => view.container.textContent ?? '',
    );

    // A read begun while it works is held; the ferret then stops and a newer read is asked for.
    hold = true;
    emit(FerretsChanged.name, { ferret: 'shared', change: 'state' });
    await waitFor(() => held.length >= 1, 'the held read');
    hold = false;
    state = 'stopped';
    emit(FerretsChanged.name, { ferret: 'shared', change: 'state' });
    const reads = client.callsTo(VIEW).length;
    await runAsync(async () => {
      for (const release of held) release({ turnState: 'working' });
    });
    await waitFor(
      () => client.callsTo(VIEW).length > reads,
      'the newer read',
      () => view.container.textContent ?? '',
    );
    await clock.wait(50);
    expect(word(view)).toBeNull();
  });

  test('says nothing for a stopped ferret, whatever the observer last said', async () => {
    const client = daemon(() => '');
    client.on(VIEW, call => ferretSummary(call.params['ferretId'] ?? '', { state: 'stopped' }));
    client.on(PROMPT, () => ({ turnState: 'working' }));
    const view = await openWithTurnPanel(client);
    await waitFor(() => client.callsTo(PROMPT).length > 0, 'the read');
    await clock.wait(20);
    expect(word(view)).toBeNull();
  });
});

describe('the live event stream, as the screen wires it', () => {
  const PROMPT = 'GET /v1/ferrets/:ferretId/prompt';
  const EVENTS = 'GET /v1/events';

  interface OpenedStream {
    readonly key: string;
    readonly params: Readonly<Record<string, string>>;
    readonly query: Readonly<Record<string, string>> | undefined;
    readonly listeners: { onFrame: (frame: string) => void; onClose: (reason: string, code?: number) => void };
    closed: boolean;
  }

  /** Gives the client a socket the suite drives by hand: the journal streams opened, and the frames and closes it delivers (the composer's own draft stream is opened too, and is not listed). */
  const withSocket = (client: FakeClient): OpenedStream[] => {
    const opened: OpenedStream[] = [];
    Object.assign(client, {
      socket: (
        key: string,
        params: Readonly<Record<string, string>>,
        listeners: OpenedStream['listeners'],
        query?: Readonly<Record<string, string>>,
      ) => {
        const stream: OpenedStream = { key, params, query, listeners, closed: false };
        if (key === EVENTS) opened.push(stream);
        return {
          send: () => undefined,
          close: () => {
            stream.closed = true;
          },
        };
      },
    });
    return opened;
  };

  const liveFrame = (live: Record<string, unknown>, ferret = 'shared') =>
    JSON.stringify({ kind: 'live', live: { sessionId: ferret, at: '2026-11-16T10:00:00.000Z', ...live } });
  const RUNNING = {
    compaction: { phase: 'running', startedAt: '2026-11-16T09:59:50.000Z', expectedMs: 60_000, basis: 'typical' },
  };

  const openWithToolbar = async (client: FakeClient) => {
    const view = await mount(
      <ConversationClientProvider client={client}>
        <WithSlotPanels
          slots={{
            'ferret.toolbar': [
              {
                plugin: 'probe',
                id: 'turn',
                view: props => <TurnPanel subject={props['subject'] as string | undefined} />,
              },
            ],
          }}
        >
          <SyncedChatScreen client={client} params={{ ferret: 'shared' }} />
        </WithSlotPanels>
      </ConversationClientProvider>,
    );
    views.push(view);
    return view;
  };

  /** The page after more than a minute in which nothing moved and its stream was heard: the ferret is asked seldom. */
  const openAtRest = async (answers: { question?: () => unknown; prompt?: () => unknown }) => {
    const client = daemon(() => '');
    client.on(VIEW, call => ferretSummary(call.params['ferretId'] ?? '', { state: 'idle' }));
    client.on(PROMPT, () => answers.prompt?.() ?? { turnState: 'your-turn' });
    client.on(QUESTION, () => answers.question?.() ?? { question: null });
    const emit = withEvents(client);
    const opened = withSocket(client);
    const view = await open(client, 'shared');
    await waitFor(() => opened.length > 0 && client.callsTo(VIEW).length > 0, 'the stream and the first read');
    const pass = async (ms: number) => {
      for (let gone = 0; gone < ms; gone += 5_000) {
        opened.at(-1)?.listeners.onFrame(liveFrame({}));
        await clock.wait(5_000);
      }
    };
    await pass(45_000);
    const before = client.callsTo(VIEW).length;
    await pass(30_000);
    console.log('TRIAL reads in 30 s ' + String(client.callsTo(VIEW).length - before));
    return { client, emit, opened, view };
  };

  test('a question told while the chat is at rest is read and stands there at once, before any beat', async () => {
    let open = false;
    const ASKED = {
      format: 1,
      toolUseId: 'ask-at-rest',
      text: 'Shall I go on after the rest?',
      options: [{ label: 'Yes' }],
      multiple: false,
      askedAt: '2026-11-13T18:48:06.695Z',
    };
    const { client, emit, view } = await openAtRest({ question: () => ({ question: open ? ASKED : null }) });
    const reads = client.callsTo(QUESTION).length;
    open = true;
    await runAsync(async () => emit(QuestionAsked.name, { ferret: 'shared', toolUseId: 'ask-at-rest' }));
    await clock.wait(200);
    expect(client.callsTo(QUESTION).length).toBeGreaterThan(reads);
    expect(view.container.textContent).toContain('Shall I go on after the rest?');
  });

  test('TRIAL lost word', async () => {
    let stands = false;
    const ASKED = { format: 1, toolUseId: 'ask-lost', text: 'Lost word question?', options: [{ label: 'Yes' }], multiple: false, askedAt: '2026-11-13T18:48:06.695Z' };
    const { client, opened, view } = await openAtRest({ question: () => ({ question: stands ? ASKED : null }), prompt: () => (stands ? { turnState: 'needs-input', prompt: 'Lost?' } : { turnState: 'your-turn' }) });
    const q = client.callsTo(QUESTION).length; const p = client.callsTo(PROMPT).length;
    stands = true;
    if (process.env['FY_TRIAL_LINE'] === '1') await runAsync(async () => opened.at(-1)?.listeners.onFrame(JSON.stringify({ kind: 'event', event: { sessionId: 'shared', type: 'turn.state' } })));
    let prompt = -1; let question = -1;
    for (let ms = 0; ms < 60_000; ms += 500) {
      if (ms % 5_000 === 0) opened.at(-1)?.listeners.onFrame(liveFrame({}));
      await clock.wait(500);
      if (prompt < 0 && client.callsTo(PROMPT).length > p) prompt = ms + 500;
      if (question < 0 && client.callsTo(QUESTION).length > q) question = ms + 500;
    }
    console.log('TRIAL line ' + String(process.env['FY_TRIAL_LINE']) + ' prompt read after ' + prompt + ' ms, question read after ' + question + ' ms, card ' + String(view.container.textContent?.includes('Lost word question?')));
  });

  test('a permission prompt has no wake-up of its own: the journal’s line alone brings it at once to a chat at rest', async () => {
    let stands = false;
    const PERMISSION = {
      id: '0123456789abcdef',
      harness: 'claude',
      tool: 'Bash',
      action: 'run',
      what: 'bun test',
      question: 'Do you want to proceed?',
      options: [
        { number: 1, label: 'Yes', kind: 'allow' },
        { number: 2, label: 'No', kind: 'deny' },
      ],
      selected: 1,
    };
    const { client, opened } = await openAtRest({
      prompt: () =>
        stands ? { turnState: 'needs-input', permissionRequest: PERMISSION } : { turnState: 'your-turn' },
    });
    const reads = client.callsTo(PROMPT).length;
    stands = true;
    await runAsync(async () =>
      opened.at(-1)?.listeners.onFrame(JSON.stringify({ kind: 'event', event: { sessionId: 'shared', type: 'turn.state' } })),
    );
    await clock.wait(200);
    expect(client.callsTo(PROMPT).length).toBe(reads + 1);
  });

  test('opens the journal socket for the ferret on screen, asking for the live readout and the transcript signal', async () => {
    const client = daemon(() => '');
    const opened = withSocket(client);
    const view = await open(client, 'shared');
    await waitFor(() => opened.length > 0, 'the stream to open');

    expect(opened).toHaveLength(1);
    expect(opened[0]?.key).toBe(EVENTS);
    expect(opened[0]?.query).toEqual({
      sessionId: 'shared',
      from: 'now',
      live: '1',
      transcript: '1',
      draft: '1',
    });

    await view.unmount();
    views.splice(views.indexOf(view), 1);
    expect(opened[0]?.closed).toBe(true);
  });

  test('a chat open asks for only new frames: from now, never the journal from the start and no cursor to scan to', async () => {
    const client = daemon(() => '');
    const opened = withSocket(client);
    await open(client, 'shared');
    await waitFor(() => opened.length > 0, 'the stream to open');

    const query = opened[0]?.query ?? {};
    // `from=now` starts at the end of the journal without reading it; any `after` makes the daemon scan to find the place.
    expect(query['from']).toBe('now');
    expect(query).not.toHaveProperty('after');
    // `tail` is the fleet stream's: with a session id the daemon refuses it.
    expect(query).not.toHaveProperty('tail');
  });

  test('journal events and idle proofs on the stream change nothing, and a reconnect asks from now again', async () => {
    const realSetTimeout = globalThis.setTimeout;
    const pauses: (() => void)[] = [];
    globalThis.setTimeout = ((callback: () => void, ms?: number, ...rest: unknown[]) =>
      ms === 5_000 ? (pauses.push(callback), 0) : realSetTimeout(callback, ms, ...rest)) as typeof setTimeout;
    try {
      const client = daemon(() => '[10:11:12] assistant/message: Quiet.');
      const opened = withSocket(client);
      const view = await open(client, 'shared');
      await waitFor(() => opened.length === 1 && view.container.textContent?.includes('Quiet.') === true, 'the page');
      const reads = client.callsTo(LOG_PAGE).length;

      await runAsync(async () => {
        opened[0]?.listeners.onFrame(
          JSON.stringify({
            kind: 'event',
            event: {
              sequence: 3,
              time: '2026-11-16T10:00:00.000Z',
              sessionId: 'shared',
              type: 'turn',
              source: 'x',
              data: {},
            },
          }),
        );
        opened[0]?.listeners.onFrame(
          JSON.stringify({ kind: 'idle', idleSeconds: 30, scope: { kind: 'session', sessionId: 'shared', after: 3 } }),
        );
      });
      await clock.wait(60);
      expect(client.callsTo(LOG_PAGE).length).toBe(reads);
      expect(view.container.querySelector('[data-compaction]')).toBeNull();

      await runAsync(async () => opened[0]?.listeners.onClose('gone', 1006));
      await runAsync(async () => pauses.shift()?.());
      expect(opened).toHaveLength(2);
      expect(opened[1]?.query).toEqual(opened[0]?.query);
    } finally {
      globalThis.setTimeout = realSetTimeout;
    }
  });

  test('a live frame reaches the page: the compaction chip shows, the toolbar says Compacting, and both clear with the sample', async () => {
    const client = daemon(() => '');
    client.on(VIEW, call => ferretSummary(call.params['ferretId'] ?? '', { state: 'working' }));
    client.on(PROMPT, () => ({ turnState: 'working' }));
    const opened = withSocket(client);
    const view = await openWithToolbar(client);
    await waitFor(() => opened.length > 0 && view.container.querySelector('[data-ferret-turn]') !== null, 'the page');
    expect(view.container.querySelector('[data-compaction]')).toBeNull();

    await runAsync(async () => opened[0]?.listeners.onFrame(liveFrame(RUNNING)));
    await waitFor(
      () => view.container.querySelector('[data-compaction="running"]') !== null,
      'the compaction chip',
      () => view.container.textContent ?? '',
    );
    expect(view.container.querySelector('[data-ferret-turn]')?.textContent).toBe('Compacting');

    // A sample for another ferret is never this page's; one without the compaction takes it away.
    await runAsync(async () => opened[0]?.listeners.onFrame(liveFrame(RUNNING, 'other')));
    expect(view.container.querySelector('[data-ferret-turn]')?.textContent).toBe('Compacting');
    await runAsync(async () => opened[0]?.listeners.onFrame(liveFrame({})));
    await waitFor(
      () => view.container.querySelector('[data-compaction="running"]') === null,
      'the chip to clear',
      () => view.container.textContent ?? '',
    );
    expect(view.container.querySelector('[data-ferret-turn]')?.textContent).toBe('Working');
  });

  test('a transcript frame for this ferret reads again at once; another ferret’s, and a frame it cannot read, do not', async () => {
    let text = '[10:11:12] assistant/message: first';
    const client = daemon(() => text);
    const opened = withSocket(client);
    const view = await open(client, 'shared');
    await waitFor(() => view.container.textContent?.includes('first') === true, 'the first read');
    await waitFor(() => client.callsTo(VIEW).length > 0, 'the initial companion read');
    const before = client.callsTo(VIEW).length;
    const moved = (ferret: string) =>
      JSON.stringify({ kind: 'transcript', transcript: { sessionId: ferret, at: '2026-11-16T10:00:00.000Z' } });

    text = '[10:11:13] assistant/message: second';
    await runAsync(async () => {
      opened[0]?.listeners.onFrame(moved('other'));
      opened[0]?.listeners.onFrame('not json');
      opened[0]?.listeners.onFrame(JSON.stringify({ kind: 'transcript', transcript: { nope: true } }));
    });
    await clock.wait(60);
    expect(client.callsTo(VIEW).length).toBe(before);

    await runAsync(async () => opened[0]?.listeners.onFrame(moved('shared')));
    await runAsync(async () => synced.get(client)!.publish());
    await waitFor(() => view.container.textContent?.includes('second') === true, 'the nudged read');
    await waitFor(() => client.callsTo(VIEW).length > before, 'the companion refresh');
    expect(client.callsTo(LOG_PAGE)).toHaveLength(0);
  });

  describe('the reply the ferret is writing right now (draft frames)', () => {
    const draftFrame = (draft: Record<string, unknown>, ferret = 'shared') =>
      JSON.stringify({
        kind: 'draft',
        draft: { sessionId: ferret, id: 'd1', at: '2026-12-17T10:00:00.000Z', ...draft },
      });
    const asked = '[10:11:10] user/message: Check the build';
    const occurrences = (text: string | null | undefined, word: string) => (text ?? '').split(word).length - 1;

    test('draws the growing draft as the last assistant message, then the covering message takes its place in the same render', async () => {
      let text = asked;
      const client = daemon(() => text);
      const opened = withSocket(client);
      const view = await open(client, 'shared');
      await waitFor(() => view.container.textContent?.includes('Check the build') === true, 'the first read');

      await runAsync(async () => opened[0]?.listeners.onFrame(draftFrame({ from: 0, text: 'The build is gre' })));
      expect(view.container.textContent).toContain('The build is gre');
      await runAsync(async () => opened[0]?.listeners.onFrame(draftFrame({ from: 16, text: 'en today.' })));
      expect(view.container.textContent).toContain('The build is green today.');
      // Another ferret's draft is never drawn here.
      await runAsync(async () => opened[0]?.listeners.onFrame(draftFrame({ from: 0, text: 'Elsewhere' }, 'other')));
      expect(view.container.textContent).not.toContain('Elsewhere');

      // The transcript catches up: the message that covers the draft appears and the draft is gone, with nothing doubled.
      text = `${asked}\n[10:11:20] assistant/message: The build is green today. Merged.`;
      await runAsync(async () => synced.get(client)!.publish());
      await runAsync(async () =>
        opened[0]?.listeners.onFrame(
          JSON.stringify({ kind: 'transcript', transcript: { sessionId: 'shared', at: '2026-12-17T10:00:01.000Z' } }),
        ),
      );
      await waitFor(() => view.container.textContent?.includes('Merged.') === true, 'the covering message');
      expect(occurrences(view.container.textContent, 'The build is green today.')).toBe(1);

      // The draft's end afterwards changes nothing on screen.
      await runAsync(async () => opened[0]?.listeners.onFrame(draftFrame({ end: true })));
      expect(occurrences(view.container.textContent, 'The build is green today.')).toBe(1);
    });

    test('an ended draft that nothing covers goes once the machine was heard for ten seconds more, never while the line is dead', async () => {
      const realSetTimeout = globalThis.setTimeout;
      const pauses: (() => void)[] = [];
      const realNow = Date.now;
      let skew = 0;
      Date.now = () => realNow() + skew;
      // Only the stream's own five-second pause is held; every other timer runs as it would.
      globalThis.setTimeout = ((callback: () => void, ms?: number, ...rest: unknown[]) =>
        ms === 5_000 ? (pauses.push(callback), 0) : realSetTimeout(callback, ms, ...rest)) as typeof setTimeout;
      try {
        let text = asked;
        const client = daemon(() => text);
        const opened = withSocket(client);
        const view = await open(client, 'shared');
        const frame = async (stream: number, data: string) =>
          await runAsync(async () => opened[stream]?.listeners.onFrame(data));
        const idle = JSON.stringify({ kind: 'idle' });
        await waitFor(() => view.container.textContent?.includes('Check the build') === true, 'the first read');
        await frame(0, draftFrame({ from: 0, text: 'Half a thought' }));
        await frame(0, draftFrame({ end: true }));

        // The line is dead for a long time before anybody notices; the page draws again (its transcript is read anew).
        skew += 60_000;
        text = asked.replace('Check the build', 'Check the build again');
        await runAsync(async () => synced.get(client)!.publish());
        expect(view.container.textContent).toContain('Half a thought');
        await runAsync(async () => opened[0]?.listeners.onClose('gone', 1006));
        await runAsync(async () => pauses.shift()?.());
        await frame(1, idle);
        // A long silence on a stream that then goes on proves no more than a short one.
        skew += 60_000;
        await frame(1, idle);
        skew += 4_000;
        await frame(1, idle);
        expect(view.container.textContent).toContain('Half a thought');

        skew += 1_000;
        await frame(1, idle);
        expect(view.container.textContent).not.toContain('Half a thought');
      } finally {
        globalThis.setTimeout = realSetTimeout;
        Date.now = realNow;
      }
    });
  });

  test('a dropped stream is opened again after a pause; a refusal is not', async () => {
    const realSetTimeout = globalThis.setTimeout;
    const pauses: (() => void)[] = [];
    // Only the stream's own five-second pause is held; every other timer runs as it would.
    globalThis.setTimeout = ((callback: () => void, ms?: number, ...rest: unknown[]) =>
      ms === 5_000 ? (pauses.push(callback), 0) : realSetTimeout(callback, ms, ...rest)) as typeof setTimeout;
    try {
      const client = daemon(() => '');
      const opened = withSocket(client);
      await open(client, 'shared');
      await waitFor(() => opened.length === 1, 'the first stream');

      await runAsync(async () => opened[0]?.listeners.onClose('gone', 1006));
      expect(pauses).toHaveLength(1);
      await runAsync(async () => pauses.shift()?.());
      expect(opened).toHaveLength(2);

      await runAsync(async () => opened[1]?.listeners.onClose('refused', 1008));
      expect(pauses).toHaveLength(0);
      expect(opened).toHaveLength(2);
    } finally {
      globalThis.setTimeout = realSetTimeout;
    }
  });

  test('a lost carrier keeps the last good view and says nothing; a refusal still says what failed', async () => {
    let failing: Error | null = null;
    const client = daemon(() => '[10:11:12] assistant/message: Still on screen.');
    client.on(VIEW, call => {
      if (failing !== null) throw failing;
      return ferretSummary(call.params['ferretId'] ?? '', { state: 'idle' });
    });
    const emit = withEvents(client);
    const view = await open(client, 'shared');
    await waitFor(() => view.container.textContent?.includes('Still on screen.') === true, 'the first read');
    const issue = () => view.container.querySelector('[data-session-error]')?.textContent;
    const state = () => view.container.querySelector('[data-session-state]')?.getAttribute('data-session-state');

    // The carrier dies: the call never got an answer.
    failing = new DaemonCallError(0, 'carrier_lost', 'the carrier closed', undefined, true);
    const reads = client.callsTo(VIEW).length;
    emit(FerretsChanged.name, { ferret: 'shared', change: 'state' });
    await waitFor(() => client.callsTo(VIEW).length > reads, 'the read that fails');
    await clock.wait(60);
    expect(issue()).toBe('');
    expect(state()).toBe('connected');
    expect(view.container.textContent).toContain('Still on screen.');

    // The daemon answers and refuses: that is news, and the view still stays.
    failing = new DaemonCallError(500, 'broken', 'the daemon broke');
    const again = client.callsTo(VIEW).length;
    emit(FerretsChanged.name, { ferret: 'shared', change: 'state' });
    await waitFor(() => client.callsTo(VIEW).length > again, 'the refused read');
    await waitFor(
      () => (issue() ?? '') !== '',
      'the issue line',
      () => view.container.textContent ?? '',
    );
    expect(issue()).toContain('the daemon broke');
    expect(view.container.textContent).toContain('Still on screen.');
  });

  test('an answer on an agenda item, by the REAL Agenda outbox: one row under one id in every draw, from the press to the transcript', async () => {
    const SAID = 'The owner answered ^A5 (Which bed first): done';
    const id = answerSendId(agendaAnswerId('A5', 0));
    // The clock of this suite's transcript.
    const at = '2026-12-20T10:11:50.000Z';
    let log = '[10:11:12] assistant/message: Which bed first?';
    let sends: readonly object[] = [];
    let messages: readonly object[] = [];
    const client = daemon(() => log);
    client.on(SENDS, () => ({ sends }));
    client.on(QUEUE, () => ({ messages }));
    const emit = withEvents(client);
    let answered: ((value: unknown) => void) | undefined;
    const machine = {
      call: () =>
        new Promise<unknown>(resolve => {
          answered = resolve;
        }),
    };
    const answers = new AgendaAnswers(
      new AskStore(),
      () => machine as never,
      () => undefined,
      {
        backend: new MemoryAgendaOutboxBackend(),
        locks: null,
      },
    );
    const here = daemonId('alpha');
    const hook = answers.replies.hookFor(here);
    const view = await mount(
      <WithAppHooks provided={{ [CONVERSATION_DEVICE_REPLIES_HOOK]: hook }} sync={() => synced.get(client)?.sync}>
        <ConversationClientProvider client={client}>
          <SyncedChatScreen client={client} params={{ ferret: 'shared' }} />
        </ConversationClientProvider>
      </WithAppHooks>,
    );
    views.push(view);
    const shown = () => view.container.textContent ?? '';
    await waitFor(() => shown().includes('Which bed first?'), 'the chat', shown);

    /** The rows of the answer after each draw: how many, and under which ids. */
    const rows = () =>
      [...view.container.querySelectorAll('article')].filter(row =>
        /Which bed first(?!\?)/u.test(row.textContent ?? ''),
      );
    const draws: string[] = [];
    const see = () =>
      void draws.push(
        rows()
          .map(row => row.getAttribute('data-send-id') ?? 'none')
          .join(' '),
      );
    const observer = new MutationObserver(see);
    observer.observe(view.container, { childList: true, subtree: true, characterData: true, attributes: true });
    try {
      const round = { etag: 'A5.v1', agenda: { rounds: [{ action: { type: 'got-it' } }] } };
      const item = {
        id: 'A5',
        title: 'Which bed first',
        type: 'agenda',
        raisedBy: 'agent',
        from: 'shared',
        about: { kind: 'ferret', ref: 'shared' },
      };
      await runAsync(async () => {
        const posted = await answers.reply(here, item as never, round as never, { type: 'got-it' });
        posted.outcome.catch(() => undefined);
      });
      expect(rows().map(row => row.getAttribute('data-send-id'))).toEqual([id]);
      expect(view.container.querySelector('[data-send-receipt="sending"]')).not.toBeNull();
      // No card is here to draw it (this chat runs without Agenda's panel): the item and what was said, never the text the ferret gets.
      expect(view.container.querySelector('[data-quiet-reply]')?.textContent).toBe('Which bed firstAnswered');
      expect(shown()).not.toContain('The owner answered');

      // The machine's own row is there before the answer to the POST; then the answer comes.
      const record = {
        v: 1,
        sendId: id,
        acceptedAt: at,
        acceptedTurn: 1,
        path: 'direct',
        message: SAID,
        attachmentIds: [],
        senderKind: 'human',
        fate: 'accepted',
      };
      const queued = {
        v: 1,
        id,
        sender: 'human',
        by: { kind: 'owner' },
        text: SAID,
        attachmentIds: [],
        enqueuedAt: at,
        state: 'queued',
        stateAt: at,
        revision: 1,
      };
      sends = [record];
      messages = [queued];
      const asked = client.callsTo(SENDS).length;
      emit(QueueChanged.name, { ferret: 'shared', message: id, change: 'added' });
      await waitFor(() => client.callsTo(SENDS).length > asked, 'the machine’s row to be read', shown);
      await runAsync(async () => await clock.wait(30));
      await runAsync(async () => void answered?.({ answered: true, told: 'shared' }));
      expect(rows()).toHaveLength(1);

      // It is typed: the transcript has it, and this device lets go.
      const typedAt = '2026-12-20T10:12:01.000Z';
      sends = [{ ...record, fate: 'delivered', fateAt: typedAt }];
      messages = [{ ...queued, state: 'delivered', stateAt: typedAt, revision: 2 }];
      log = `${log}\n[10:12:00] user/message: ${SAID}`;
      await runAsync(async () => synced.get(client)?.publish());
      emit(QueueChanged.name, { ferret: 'shared', message: id, change: 'moved' });
      await waitFor(() => hook.entries('shared').length === 0, 'this device to let go of it', shown);
      await runAsync(async () => await clock.wait(30));
      expect(rows()).toHaveLength(1);
      const from = draws.findIndex(draw => draw !== '');
      expect(from).toBeGreaterThanOrEqual(0);
      expect(draws.slice(from).filter(draw => draw.split(' ').length !== 1 || draw === '')).toEqual([]);
    } finally {
      observer.disconnect();
    }
  });
});
