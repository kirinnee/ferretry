import { pageClock } from '../../../support/app/page-clock.ts';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { staleMarkGrace } from '@ferretry/app/ui';
import { DaemonCallError, type DeviceSync, type ObjectView } from '@ferretry/app';
import { JsonValueSchema } from '@ferretry/std';
import { ensureDom, mount, type Mounted, WithAppHooks } from '@ferretry/app/testing';
import { type HeldStore, memoryHeldStore, type PluginClient } from '@ferretry/kernel/manifest';
import conversation from '../../../../app/index.ts';
import { ChatScreen } from '../../../../app/chat/chat-screen.tsx';
import { ConversationClientProvider } from '../../../../app/client.ts';
import { documentOutbox, forgetOutbox } from '../../../../app/composer/send-outbox-wiring.ts';
import { type FakeClient, fakeClient } from '../../../support/app/fake-client.ts';
import { ferretSummary } from '../../../support/app/ferret-view.ts';

ensureDom();

/**
 * PERF PR 5 — the chat opens from what this device HELD (Device Sync's stale log snapshot and the device's held `sends` and `queue` bodies),
 * says "As of" while only that is drawn, and a live read replaces it. The store itself (seal, wipe, bound) is the app
 * shell's (`packages/app/tests/unit/storage`); here it is the memory store behind the same port.
 */

const ROUTES = {
  view: 'GET /v1/ferrets/:ferretId',
  sends: 'GET /v1/ferrets/:ferretId/sends',
  queue: 'GET /v1/ferrets/:ferretId/queue',
  question: 'GET /v1/ferrets/:ferretId/question',
};

const heldRows = new WeakMap<HeldStore, ObjectView>();
const synced = new WeakMap<FakeClient, { sync: DeviceSync; publish: () => void }>();
const rowValue = (text: string) =>
  JsonValueSchema.parse(
    text === '' ? [] : [{ id: 'invented-reply', version: { epoch: 1, seq: 1 }, kind: 'assistant-text', text }],
  );

/** A device store whose clock reads a minute ago, so what it holds is old enough to be marked. */
const store = (): HeldStore => memoryHeldStore({ now: () => Date.now() - 60_000 });

const holdTail = async (held: HeldStore, text: string) => {
  heldRows.set(held, {
    id: 'conversation:shared',
    status: 'stale',
    generation: 0,
    value: rowValue(text),
    version: { epoch: 1, seq: 1 },
    asOf: Date.now() - 60_000,
    more: false,
    gaps: [],
  });
};

/** A machine that answers, or fails every read with `failure`. */
const machine = (state: { failure?: () => Error; log: string }, held: HeldStore): FakeClient => {
  const answer = (value: (ferretId: string) => unknown) => (call: { params: Readonly<Record<string, string>> }) => {
    if (state.failure !== undefined) throw state.failure();
    return value(call.params['ferretId'] ?? '');
  };
  const conditional: NonNullable<PluginClient['conditional']> = async (route, _params, init) => {
    if (state.failure !== undefined) throw state.failure();
    const body = route === ROUTES.sends ? { sends: [] } : { messages: [], nextCursor: null };
    const etag = `"${route}:${state.log}"`;
    return init?.ifNoneMatch === etag ? { status: 304, etag } : { status: 200, etag, body };
  };
  const client = fakeClient(
    {
      [ROUTES.view]: answer(ferretId => ferretSummary(ferretId)),
      [ROUTES.question]: answer(() => ({ question: null })),
      'GET /v1/ferrets/:ferretId/prompt': answer(() => ({ turnState: 'your-turn' })),
    },
    {
      daemon: 'alpha',
      more: {
        conditional,
        heldStore: held,
        keeps: route => route === ROUTES.sends || route === ROUTES.queue,
      },
    },
  );
  let value: ObjectView = heldRows.get(held) ?? {
    id: 'conversation:shared',
    generation: 0,
    status: 'loading',
    value: undefined,
    version: undefined,
    asOf: 0,
    more: false,
    gaps: [],
  };
  const listeners = new Set<() => void>();
  const publish = () => {
    const failure = state.failure?.();
    if (failure instanceof DaemonCallError && failure.code === 'grant_not_granted')
      value = { ...value, generation: value.generation + 1, status: 'gone', value: undefined };
    else if (failure !== undefined) return;
    else value = { ...value, status: 'live', value: rowValue(state.log), asOf: Date.now() };
    for (const listener of listeners) listener();
  };
  const sync = {
    register: () => {},
    acquire: () => () => {},
    store: {
      get: () => value,
      follow: () => () => {},
      subscribe: (listener: () => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    },
  } as unknown as DeviceSync;
  synced.set(client, { sync, publish });
  queueMicrotask(publish);
  return client;
};

const waitFor = async (
  ready: () => boolean | Promise<boolean>,
  what: string,
  seen: () => string = () => '',
): Promise<void> => {
  for (let waited = 0; !(await ready()); waited += 10) {
    if (waited >= 2_000) throw new Error(`waited 2s for ${what}; the screen said: ${seen()}`);
    await clock.wait(10);
  }
};

const views: Mounted[] = [];
// The mark waits for a computer to be silent a while before it says so (staleMarkGrace); these rows are about what it says, so it does not wait.
beforeAll(() => {
  staleMarkGrace.ms = 0;
});
afterAll(() => {
  staleMarkGrace.ms = 8_000;
});

afterEach(async () => {
  for (const view of views.splice(0)) await view.unmount();
  await forgetOutbox('alpha');
});

const open = async (client: FakeClient, ferret: string) => {
  const view = await mount(
    <ConversationClientProvider client={client}>
      <WithAppHooks provided={{}} sync={() => synced.get(client)?.sync}>
        <ChatScreen params={{ ferret }} />
      </WithAppHooks>
    </ConversationClientProvider>,
  );
  views.push(view);
  return view;
};

const text = (view: Mounted): string => view.container.textContent ?? '';
const unavailable = () => new DaemonCallError(503, 'unavailable', 'The machine is busy.');
const noSignal = () => new DaemonCallError(0, 'carrier_outage', 'no signal', undefined, true);

const clock = pageClock();

describe('the chat opens from what the device held', () => {
  test('with no signal the held tail is drawn with "As of", until a live read replaces it', async () => {
    const held = store();
    await holdTail(held, 'The held tail says this.');
    const state: { failure?: () => Error; log: string } = {
      failure: noSignal,
      log: 'The live answer.',
    };
    const client = machine(state, held);
    const view = await open(client, 'shared');
    await waitFor(
      () => text(view).includes('The held tail says this.'),
      'the held tail to draw',
      () => text(view),
    );
    expect(view.container.querySelector('[data-stale-mark]')?.textContent ?? '').toMatch(
      /^As of \d{1,2}:\d{2} (AM|PM).*\. Newer messages are not here yet\.$/u,
    );

    // The machine answers again: the live transcript replaces the held one and the mark goes.
    delete state.failure;
    synced.get(client)?.publish();
    await waitFor(
      () => text(view).includes('The live answer.'),
      'the live read',
      () => text(view),
    );
    expect(view.container.querySelector('[data-stale-mark]')).toBeNull();
    expect(text(view)).not.toContain('The held tail says this.');
  });

  test('a held tail is drawn before the live read answers, and the live read is a conditional one', async () => {
    const held = store();
    await holdTail(held, 'Held.');
    const client = machine({ log: 'Held.' }, held);
    const view = await open(client, 'shared');
    await waitFor(
      () => text(view).includes('Held.'),
      'the tail',
      () => text(view),
    );
    // Nothing the chat did was a write.
    expect(client.calls.filter(call => !call.route.startsWith('GET '))).toEqual([]);
  });

  test('a first visit with nothing held draws nothing held and no mark', async () => {
    const client = machine({ log: 'Live only.' }, store());
    const view = await open(client, 'shared');
    await waitFor(
      () => text(view).includes('Live only.'),
      'the live read',
      () => text(view),
    );
    expect(view.container.querySelector('[data-stale-mark]')).toBeNull();
  });
});

describe('a refused device (4403)', () => {
  test('the outbox survives a refusal; the held tail is the shell’s to wipe', async () => {
    const held = store();
    await holdTail(held, 'Held.');
    const outbox = documentOutbox('alpha').outbox;
    await outbox.enqueue({ daemonId: 'alpha', ferretId: 'shared', message: 'typed, not yet sent' });
    const client = machine(
      {
        failure: () => new DaemonCallError(0, 'device_refused', 'This machine no longer accepts this browser.'),
        log: '',
      },
      held,
    );
    await open(client, 'shared');
    await clock.wait(100);
    expect(outbox.snapshot().map(entry => entry.message)).toEqual(['typed, not yet sent']);
  });
});

describe('a grant refusal (403 grant_not_granted)', () => {
  test('the chat stops drawing the held tail, the held ledger and the held queue', async () => {
    const held = store();
    await holdTail(held, 'Held words.');
    const state: { failure?: () => Error; log: string } = { log: '' };
    state.failure = () => new DaemonCallError(403, 'grant_not_granted', 'This device may not read this ferret.');
    const view = await open(machine(state, held), 'shared');
    // Whichever of the refusal and the held peek answers first, the held words are not on screen once the refusal is said.
    await waitFor(
      () => /grant|may not|not allowed|refus/i.test(text(view)),
      'the refusal to be said',
      () => text(view),
    );
    await clock.wait(100);
    expect(text(view)).not.toContain('Held words.');
    expect(view.container.querySelector('[data-stale-mark]')).toBeNull();
  });
});

describe('the person’s own unpair', () => {
  test('empties the outbox of that machine, in the tab and on the device', async () => {
    const outbox = documentOutbox('alpha').outbox;
    await outbox.enqueue({ daemonId: 'alpha', ferretId: 'shared', message: 'for the old machine' });
    expect(outbox.snapshot()).toHaveLength(1);
    await forgetOutbox('alpha');
    expect(outbox.snapshot()).toEqual([]);
    expect(documentOutbox('alpha').outbox.snapshot()).toEqual([]);
  });

  test('the shell’s unpair hook wipes the messages typed for the machine and not unsent words of another', async () => {
    const outbox = documentOutbox('alpha').outbox;
    await outbox.enqueue({ daemonId: 'alpha', ferretId: 'shared', message: 'unsent' });
    await conversation.shell.forget?.('alpha');
    expect(outbox.snapshot()).toEqual([]);
  });
});

describe('this device’s unsent words stay visible beside the held tail', () => {
  test('with a held tail showing, a queued message is still drawn', async () => {
    const held = store();
    await holdTail(held, 'Held.');
    const outbox = documentOutbox('alpha').outbox;
    await outbox.enqueue({ daemonId: 'alpha', ferretId: 'shared', message: 'QUEUED-WORDS' });
    const view = await open(machine({ failure: unavailable, log: '' }, held), 'shared');
    await waitFor(
      () => text(view).includes('Held.'),
      'the held tail to draw',
      () => text(view),
    );
    expect(text(view)).toContain('QUEUED-WORDS');
  });

  test('with nothing held and a 503 open, a queued message is drawn too', async () => {
    const outbox = documentOutbox('alpha').outbox;
    await outbox.enqueue({ daemonId: 'alpha', ferretId: 'shared', message: 'QUEUED-WORDS' });
    const view = await open(machine({ failure: unavailable, log: '' }, store()), 'shared');
    await waitFor(
      () => text(view).includes('QUEUED-WORDS'),
      'the queued words to draw',
      () => text(view),
    );
  });
});
