import { afterEach, describe, expect, test } from 'bun:test';
import { DaemonCallError } from '@ferretry/app';
import { ensureDom, mount, type Mounted, runAsync } from '@ferretry/app/testing';
import conversation from '../../../../app/index.ts';
import { ChatScreen } from '../../../../app/chat/chat-screen.tsx';
import { ConversationClientProvider } from '../../../../app/client.ts';
import { documentOutbox, forgetOutbox } from '../../../../app/composer/send-outbox-wiring.ts';
import { offlineCopy } from '../../../../app/features/offline-copy/offline-copy.ts';
import { offlineCopyLine } from '../../../../app/features/offline-copy/pst-clock.ts';
import { type FakeClient, fakeClient } from '../../../support/app/fake-client.ts';
import { ferretSummary } from '../../../support/app/ferret-view.ts';
import { QueueChanged } from '@ferretry/core-mailbox/contract';

ensureDom();

const ROUTES = {
  view: 'GET /v1/ferrets/:ferretId',
  log: 'GET /v1/ferrets/:ferretId/log-page',
  sends: 'GET /v1/ferrets/:ferretId/sends',
  queue: 'GET /v1/ferrets/:ferretId/queue',
  question: 'GET /v1/ferrets/:ferretId/question',
};

/** A machine that answers, or fails every read with `failure`. */
const machine = (state: { failure?: () => Error; log: string }): FakeClient => {
  const answer = (value: (ferretId: string) => unknown) => (call: { params: Readonly<Record<string, string>> }) => {
    if (state.failure !== undefined) throw state.failure();
    return value(call.params['ferretId'] ?? '');
  };
  return fakeClient(
    {
      [ROUTES.view]: answer(ferretId => ferretSummary(ferretId)),
      [ROUTES.log]: answer(ferretId => ({
        v: 2,
        ferret: ferretId,
        log: state.log,
        start: 0,
        end: state.log.length,
        file: 'f1',
      })),
      [ROUTES.sends]: answer(() => ({ sends: [] })),
      [ROUTES.queue]: answer(() => ({ messages: [] })),
      [ROUTES.question]: answer(() => ({ question: null })),
    },
    'alpha',
  );
};

const waitFor = async (
  ready: () => boolean | Promise<boolean>,
  what: string,
  seen: () => string = () => '',
): Promise<void> => {
  for (let waited = 0; !(await ready()); waited += 10) {
    if (waited >= 2_000) throw new Error(`waited 2s for ${what}; the screen said: ${seen()}`);
    await runAsync(async () => await new Promise(resolve => setTimeout(resolve, 10)));
  }
};

const views: Mounted[] = [];
afterEach(async () => {
  for (const view of views.splice(0)) await view.unmount();
  await offlineCopy().wipe('alpha');
  await forgetOutbox('alpha');
});

const open = async (client: FakeClient, ferret: string) => {
  const view = await mount(
    <ConversationClientProvider client={client}>
      <ChatScreen params={{ ferret }} />
    </ConversationClientProvider>,
  );
  views.push(view);
  return view;
};

const text = (view: Mounted): string => view.container.textContent ?? '';
const SAVED_AT = Date.UTC(2026, 11, 4, 23, 42);

const seed = async () =>
  await offlineCopy().save('alpha', 'shared', [
    { id: 'a1', role: 'assistant', text: 'The copy remembers this.' },
    { id: 'u1', role: 'user', text: 'And this from me.' },
  ]);

describe('the chat opens from the offline copy', () => {
  test('offline, the copy is drawn with the Pacific "as of" line until a live read lands', async () => {
    await seed();
    const state: { failure?: () => Error; log: string } = {
      failure: () => new DaemonCallError(0, 'carrier_outage', 'no signal', undefined, true),
      log: '[10:11:12] assistant/message: The live answer.',
    };
    const client = machine(state);
    const view = await open(client, 'shared');
    await waitFor(
      () => text(view).includes('The copy remembers this.'),
      'the copy to draw',
      () => text(view),
    );
    const line = view.container.querySelector('[data-offline-copy]')?.textContent ?? '';
    expect(line).toMatch(/^Offline copy, as of \d{1,2}:\d{2} (AM|PM)$/u);
    expect(text(view)).toContain('And this from me.');
    // The line is the copy's own instant in Pacific time.
    expect(offlineCopyLine(SAVED_AT)).toBe('Offline copy, as of 3:42 PM');

    // The machine answers again: the live transcript replaces the copy and the line goes.
    delete state.failure;
    client.emit(QueueChanged.name, { ferret: 'shared', message: 'm1', change: 'moved' });
    await waitFor(
      () => text(view).includes('The live answer.'),
      'the live read',
      () => text(view),
    );
    expect(view.container.querySelector('[data-offline-copy]')).toBeNull();
    expect(text(view)).not.toContain('The copy remembers this.');
  });

  test('a live read is saved as the next copy: text only, without a tool row', async () => {
    const client = machine({
      log: '[10:11:12] assistant/message: Saved for later.',
    });
    const view = await open(client, 'shared');
    await waitFor(
      () => text(view).includes('Saved for later.'),
      'the live read',
      () => text(view),
    );
    await waitFor(async () => (await offlineCopy().read('alpha', 'shared')) !== null, 'the copy to be written');
    const read = await offlineCopy().read('alpha', 'shared');
    expect(read?.messages.map(message => message.text)).toEqual(['Saved for later.']);
  });
});

describe('a refused device (4403)', () => {
  test('wipes the offline copy through the real refresh path, and the outbox survives', async () => {
    await seed();
    const outbox = documentOutbox('alpha').outbox;
    await outbox.enqueue({ daemonId: 'alpha', ferretId: 'shared', message: 'typed, not yet sent' });
    const state = {
      failure: () => new DaemonCallError(0, 'device_refused', 'This machine no longer accepts this browser.'),
      log: '',
    };
    const client = machine(state);
    await open(client, 'shared');
    await waitFor(async () => (await offlineCopy().read('alpha', 'shared')) === null, 'the copy to be wiped');
    expect(outbox.snapshot().map(entry => entry.message)).toEqual(['typed, not yet sent']);
  });

  test('a carrier outage is not a refusal: the copy stays', async () => {
    await seed();
    const client = machine({
      failure: () => new DaemonCallError(0, 'carrier_outage', 'no signal', undefined, true),
      log: '',
    });
    const view = await open(client, 'shared');
    await waitFor(
      () => text(view).includes('The copy remembers this.'),
      'the copy',
      () => text(view),
    );
    expect(await offlineCopy().read('alpha', 'shared')).not.toBeNull();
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
});

describe('the shell’s unpair hook', () => {
  test('wipes both the offline copy and the unsent messages of the machine, and not another machine’s copy', async () => {
    await seed();
    await offlineCopy().save('beta', 'shared', [{ id: 'b', role: 'user', text: 'other machine' }]);
    const outbox = documentOutbox('alpha').outbox;
    await outbox.enqueue({ daemonId: 'alpha', ferretId: 'shared', message: 'unsent' });
    await conversation.shell.forget?.('alpha');
    expect(await offlineCopy().read('alpha', 'shared')).toBeNull();
    expect(outbox.snapshot()).toEqual([]);
    expect(await offlineCopy().read('beta', 'shared')).not.toBeNull();
    await offlineCopy().wipe('beta');
  });
});

describe('this device’s unsent words stay visible beside the copy', () => {
  const unavailable = () => new DaemonCallError(503, 'unavailable', 'The machine is busy.');

  test('with an offline copy showing, a queued message is still drawn', async () => {
    await seed();
    const outbox = documentOutbox('alpha').outbox;
    await outbox.enqueue({ daemonId: 'alpha', ferretId: 'shared', message: 'QUEUED-WORDS' });
    const view = await open(machine({ failure: unavailable, log: '' }), 'shared');
    await waitFor(
      () => text(view).includes('The copy remembers this.'),
      'the copy to draw',
      () => text(view),
    );
    expect(text(view)).toContain('QUEUED-WORDS');
  });

  test('with no copy and a 503 open, a queued message is drawn too', async () => {
    const outbox = documentOutbox('alpha').outbox;
    await outbox.enqueue({ daemonId: 'alpha', ferretId: 'shared', message: 'QUEUED-WORDS' });
    const view = await open(machine({ failure: unavailable, log: '' }), 'shared');
    await waitFor(
      () => text(view).includes('QUEUED-WORDS'),
      'the queued words to draw',
      () => text(view),
    );
  });
});

describe('the shell’s refusal hook (a machine that draws the stop page, so no chat ever mounts)', () => {
  test('wipes that machine’s offline copy and keeps the unsent messages and another machine’s copy', async () => {
    await seed();
    await offlineCopy().save('beta', 'shared', [{ id: 'b', role: 'user', text: 'other machine' }]);
    const outbox = documentOutbox('alpha').outbox;
    await outbox.enqueue({ daemonId: 'alpha', ferretId: 'shared', message: 'unsent' });
    await conversation.shell.refused?.('alpha');
    expect(await offlineCopy().read('alpha', 'shared')).toBeNull();
    expect(outbox.snapshot().map(entry => entry.message)).toEqual(['unsent']);
    expect(await offlineCopy().read('beta', 'shared')).not.toBeNull();
    await offlineCopy().wipe('beta');
  });

  test('a later offline open of the refused machine shows no copy', async () => {
    await seed();
    await conversation.shell.refused?.('alpha');
    const client = machine({
      failure: () => new DaemonCallError(0, 'carrier_outage', 'no signal', undefined, true),
      log: '',
    });
    const view = await open(client, 'shared');
    await runAsync(async () => await new Promise(resolve => setTimeout(resolve, 100)));
    expect(text(view)).not.toContain('The copy remembers this.');
    expect(view.container.querySelector('[data-offline-copy]')).toBeNull();
  });
});
