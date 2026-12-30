import { afterEach, describe, expect, test } from 'bun:test';
import { DaemonCallError } from '@ferretry/app';
import { ensureDom, RouterProvider, render, runAsync, settleUntil } from '@ferretry/app/testing';
import type { ReactTestInstance, ReactTestRenderer } from 'react-test-renderer';
import { showBox } from '../../../../app/composer/instant-send.ts';
import { late } from '../../../../app/composer/late-words.ts';
import { LEFT_WHY } from '../../../../app/queue/queue-view.ts';
import { daemonConnection, daemonFerretScope } from '../../../../app/composer/seam.ts';
import { MemoryOutboxBackend } from '../../../../app/composer/send-outbox.ts';
import {
  createDaemonOutbox,
  type DaemonOutbox,
  SendOutboxProvider,
} from '../../../../app/composer/send-outbox-wiring.ts';
import { QueuePanel } from '../../../../app/queue/queue-page.tsx';
import { type FakeClient, fakeClient, type RecordedCall } from '../../../support/app/fake-client.ts';
import { ferretSummary } from '@ferretry/core-ferrets/contract/testing';
import { withClient } from '../../../support/app/client.tsx';

ensureDom();

const QUEUE = 'GET /v1/ferrets/:ferretId/queue';
const FERRET = 'GET /v1/ferrets/:ferretId';
const EDIT = 'PATCH /v1/ferrets/:ferretId/queue/:messageId';
const CANCEL = 'DELETE /v1/ferrets/:ferretId/queue/:messageId';

let mounted: ReactTestRenderer | undefined;
let outboxes: DaemonOutbox[] = [];
afterEach(() => {
  mounted?.unmount();
  mounted = undefined;
  for (const each of outboxes) each.stop();
  outboxes = [];
  late.clear();
});

const text = (node: ReactTestInstance): string =>
  node.children.map(child => (typeof child === 'string' ? child : text(child))).join('');
const page = (): string => JSON.stringify(mounted?.toJSON());

/** The daemon's answers by "path?query": a value, an Error to throw, or a promise the case resolves by hand. */
type Answers = Record<string, unknown>;

/** Where a call reads, spelled as today's suite spelled it: the queue path and its `before` cursor. */
const where = (call: RecordedCall): string => {
  const before = call.query.before;
  return `/v1/ferrets/${call.params.ferretId}/queue${before === undefined ? '' : `?before=${before}`}`;
};

const daemon = (answers: Answers, down = false): FakeClient =>
  fakeClient(
    {
      [FERRET]: call => ferretSummary({ id: call.params.ferretId ?? '', name: 'Casen', label: 'Queue clean-up' }),
      [QUEUE]: async call => {
        if (down) throw new DaemonCallError(503, 'unreachable', 'The daemon cannot be reached.');
        const answer = answers[where(call)];
        if (answer instanceof Error) throw answer;
        return (await answer) ?? { messages: [] };
      },
      [EDIT]: () => ({}),
      [CANCEL]: () => ({}),
    },
    'd1',
  );

/** This device's outbox for `d1`: its machine cannot take a message, so what is in it waits. */
const deviceOutbox = (): DaemonOutbox => {
  const made = createDaemonOutbox({
    daemonId: 'd1',
    backend: new MemoryOutboxBackend(),
    environment: { onRecovered: () => () => undefined, onOnline: () => () => undefined },
  });
  outboxes.push(made);
  return made;
};

const unreachable = {
  send: async () => {
    throw new DaemonCallError(503, 'unreachable', 'The daemon cannot be reached.');
  },
  upload: async () => {
    throw new DaemonCallError(503, 'unreachable', 'The daemon cannot be reached.');
  },
};

const open = (client: FakeClient, outbox: DaemonOutbox = deviceOutbox()): void => {
  mounted = render(
    <RouterProvider>
      <SendOutboxProvider daemonId="d1" outbox={outbox} sender={unreachable}>
        {withClient(client, <QueuePanel subject="s1" />)}
      </SendOutboxProvider>
    </RouterProvider>,
  );
};

const rowIds = (): string[] =>
  (
    mounted?.root.findAll(node => typeof node.type === 'string' && node.props['data-queue-row'] !== undefined) ?? []
  ).map(node => String(node.props['data-queue-row']));

const queued = (id: string, words: string) => ({
  v: 1,
  id,
  sender: 'human',
  text: words,
  attachmentIds: [],
  state: 'queued',
  stateAt: '2026-10-30T10:00:00.000Z',
  revision: 1,
  enqueuedAt: '2026-10-30T10:00:00.000Z',
});

const delivered = (id: string, minute: number) => ({
  ...queued(id, `typed words of ${id}`),
  state: 'delivered',
  enqueuedAt: at(minute),
});
const at = (minute: number) => `2026-10-30T10:0${String(minute)}:00.000Z`;
const finished = (id: string, minute: number, words = `words of ${id}`) => ({
  ...queued(id, words),
  state: 'read',
  enqueuedAt: at(minute),
});

describe('QueuePanel', () => {
  test('draws nothing without a ferret to read', () => {
    mounted = render(withClient(daemon({}), <QueuePanel />));
    expect(mounted.toJSON()).toBeNull();
  });

  test('the tab is exactly two sections, Outbox and Inbox, and nothing else', async () => {
    const client = daemon({
      '/v1/ferrets/s1/queue': {
        messages: [queued('q1', 'waiting on the machine'), finished('q2', 2, 'already read'), delivered('q3', 3)],
      },
    });
    const outbox = deviceOutbox();
    await outbox.outbox.submit({ daemonId: 'd1', ferretId: 's1', message: 'still on this browser' });
    open(client, outbox);
    await settleUntil(() => page().includes('waiting on the machine'), 'queue shown', runAsync);
    const sections = mounted!.root.findAll(node => typeof node.type === 'string' && node.props['data-queue-section']);
    expect(sections.map(node => node.props['data-queue-section'])).toEqual(['outbox', 'inbox']);
    expect(sections.map(node => text(node.findByType('h2')).replace(/\d+ waiting$/u, ''))).toEqual(['Outbox', 'Inbox']);
    const rowsIn = (id: string) =>
      sections
        .find(node => node.props['data-queue-section'] === id)!
        .findAll(node => typeof node.type === 'string' && node.props['data-queue-row'] !== undefined)
        .map(node => text(node.findByProps({ 'data-queue-body': '' })));
    expect(rowsIn('outbox')).toEqual(['still on this browser']);
    expect(rowsIn('inbox')).toEqual(['waiting on the machine']);
    // What was delivered or read is the chat's: no row, no heading, no search, no history button.
    expect(page()).not.toContain('already read');
    expect(page()).not.toContain('typed into the ferret');
    expect(mounted!.root.findAllByType('h1')).toHaveLength(0);
    expect(mounted!.root.findAllByProps({ 'data-queue-older': '' })).toHaveLength(0);
    expect(client.callsTo(FERRET)).toHaveLength(0);
  });

  test('a section with nothing in it says so in one line', async () => {
    open(daemon({ '/v1/ferrets/s1/queue': { messages: [finished('q2', 2, 'already read')] } }));
    await settleUntil(() => !page().includes('data-loading'), 'queue read', runAsync);
    const empties = mounted!.root.findAll(node => typeof node.type === 'string' && node.props['data-queue-empty']);
    expect(empties.map(node => [node.props['data-queue-empty'], text(node)])).toEqual([
      ['outbox', 'Nothing is waiting on this browser.'],
      ['inbox', 'Nothing is waiting for this ferret.'],
    ]);
  });

  test('a machine whose queue cannot be read is said so in the Inbox, not called empty', async () => {
    open(daemon({}, true));
    await settleUntil(() => !page().includes('data-loading'), 'queue read', runAsync);
    expect(text(mounted!.root.findByProps({ 'data-queue-empty': 'inbox' }))).toBe(
      'Couldn’t read this ferret’s inbox from the machine.',
    );
  });

  test('edit and cancel reach the machine for a message still in the Inbox', async () => {
    const client = daemon({ '/v1/ferrets/s1/queue': { messages: [queued('q1', 'from the machine')] } });
    open(client);
    await settleUntil(() => page().includes('from the machine'), 'queue shown', runAsync);
    const row = mounted!.root.findByProps({ 'data-queue-row': 'q1' });
    const press = async (label: string) =>
      await runAsync(async () =>
        row.findAll(node => node.type === 'button' && text(node) === label)[0]?.props.onClick(),
      );
    await press('Edit');
    await runAsync(async () => row.findByType('textarea').props.onChange({ target: { value: 'better words' } }));
    await press('Save');
    const [edit] = client.callsTo(EDIT);
    expect(edit?.params).toEqual({ ferretId: 's1', messageId: 'q1' });
    expect(edit?.body).toEqual({ text: 'better words' });
    await press('Cancel message');
    expect(client.callsTo(CANCEL)[0]?.params).toEqual({ ferretId: 's1', messageId: 'q1' });
  });

  test('an edit that comes too late puts the new words into the ferret’s message box and closes the editor', async () => {
    let shown = '';
    const gone = showBox(daemonFerretScope(daemonConnection('d1'), 's1'), {
      read: () => shown,
      write: words => {
        shown = words;
      },
    });
    const client = daemon({ '/v1/ferrets/s1/queue': { messages: [queued('q1', 'the first words')] } });
    client.on(EDIT, () => {
      throw new DaemonCallError(409, 'send_refused', 'typed');
    });
    open(client);
    await settleUntil(() => rowIds().includes('q1'), 'queue shown', runAsync);
    const button = (label: string): ReactTestInstance =>
      (mounted as ReactTestRenderer).root.find(node => node.type === 'button' && text(node) === label);
    await runAsync(async () => button('Edit').props.onClick());
    const area = (): ReactTestInstance[] =>
      (mounted as ReactTestRenderer).root.findAll(
        node => node.type === 'textarea' && node.props['aria-label'] === 'Message text',
      );
    await runAsync(async () => area()[0]?.props.onChange({ target: { value: 'the new words' } }));
    await runAsync(async () => button('Save').props.onClick());
    await settleUntil(() => area().length === 0, 'editor closed', runAsync);
    gone();
    expect(shown).toBe('the new words');
    expect(page()).toContain('Your new words are in the message box.');
  });

  test('a message the ferret takes while its editor stands open keeps its place, its editor and the words in it', async () => {
    let shown = '';
    const gone = showBox(daemonFerretScope(daemonConnection('d1'), 's1'), {
      read: () => shown,
      write: words => {
        shown = words;
      },
    });
    let listed: readonly unknown[] = [queued('q0', 'before it'), queued('q1', 'the first words')];
    const client = daemon({});
    client.on(QUEUE, () => ({ messages: listed }));
    client.on(EDIT, () => {
      throw new DaemonCallError(409, 'send_refused', 'typed');
    });
    open(client);
    await settleUntil(() => rowIds().includes('q1'), 'queue shown', runAsync);
    const row = (): ReactTestInstance => (mounted as ReactTestRenderer).root.findByProps({ 'data-queue-row': 'q1' });
    const press = async (label: string): Promise<void> =>
      await runAsync(async () =>
        row()
          .find(node => node.type === 'button' && text(node) === label)
          .props.onClick(),
      );
    await press('Edit');
    const area = row().findByType('textarea');
    await runAsync(async () => area.props.onChange({ target: { value: 'the new words' } }));

    // The next read of the queue lists it no more.
    listed = [queued('q0', 'before it')];
    await runAsync(async () =>
      (mounted as ReactTestRenderer).root
        .findByProps({ 'data-queue-row': 'q0' })
        .find(node => node.type === 'button' && text(node) === 'Cancel message')
        .props.onClick(),
    );
    await settleUntil(() => text(row()).includes(LEFT_WHY), 'the row says that it left', runAsync);
    expect(row().findByType('textarea').props.value).toBe('the new words');
    expect(rowIds()).toEqual(['q0', 'q1']);
    // It is not counted as waiting.
    expect(text((mounted as ReactTestRenderer).root.findAllByProps({ 'data-queue-section-count': '' })[1]!)).toBe('1');

    await press('Save');
    gone();
    expect(shown).toBe('the new words');
    expect(text(row())).toContain('Your new words are in the message box.');
    await press('OK');
    expect(rowIds()).toEqual(['q0']);
  });

  test('a slower, older answer to the window poll never replaces a newer one that landed first', async () => {
    const waitingAt = (id: string, minute: number, state = 'queued') => ({
      ...queued(id, `words of ${id}`),
      state,
      enqueuedAt: at(minute),
    });
    const answers: Answers = {
      '/v1/ferrets/s1/queue': { messages: [waitingAt('q0', 0), waitingAt('q1', 1)], nextCursor: null },
    };
    // The page's own five-second poll, driven by hand so two reads can be in the air together.
    const beats: Array<() => void> = [];
    const realSetInterval = globalThis.setInterval;
    globalThis.setInterval = ((callback: () => void) => {
      beats.push(callback);
      return 0;
    }) as unknown as typeof setInterval;
    try {
      open(daemon(answers));
      await settleUntil(() => rowIds().length === 2, 'window shown', runAsync);

      // Act — two polls start; the machine answers the second first, then the first.
      const resolvers: Array<(value: unknown) => void> = [];
      const hold = () => {
        answers['/v1/ferrets/s1/queue'] = new Promise(resolve => resolvers.push(resolve));
      };
      const beat = beats.at(-1);
      hold();
      await runAsync(async () => beat?.());
      hold();
      await runAsync(async () => beat?.());
      const cancelledBoth = {
        messages: [waitingAt('q0', 0, 'cancelled'), waitingAt('q1', 1, 'cancelled')],
        nextCursor: null,
      };
      await runAsync(async () => resolvers[1]?.(cancelledBoth));
      await runAsync(async () =>
        resolvers[0]?.({ messages: [waitingAt('q0', 0, 'cancelled'), waitingAt('q1', 1)], nextCursor: null }),
      );
      await runAsync(async () => await new Promise(resolve => setTimeout(resolve, 20)));

      // Assert — the newer answer stands: nothing waits any more.
      expect(resolvers).toHaveLength(2);
      expect(rowIds()).toEqual([]);
    } finally {
      globalThis.setInterval = realSetInterval;
    }
  });

  test('when reads outlast the poll, each answer newer than the last applied one is applied: the queue does not freeze', async () => {
    const waitingAt = (id: string, minute: number, state = 'queued') => ({
      ...queued(id, `words of ${id}`),
      state,
      enqueuedAt: at(minute),
    });
    const answers: Answers = {
      '/v1/ferrets/s1/queue': { messages: [waitingAt('q0', 0), waitingAt('q1', 1)], nextCursor: null },
    };
    const beats: Array<() => void> = [];
    const realSetInterval = globalThis.setInterval;
    globalThis.setInterval = ((callback: () => void) => {
      beats.push(callback);
      return 0;
    }) as unknown as typeof setInterval;
    try {
      open(daemon(answers));
      await settleUntil(() => rowIds().length === 2, 'window shown', runAsync);

      // Act — poll 2 starts, then poll 3 starts BEFORE poll 2 has answered (a read slower than the five-second poll).
      const resolvers: Array<(value: unknown) => void> = [];
      const hold = () => {
        answers['/v1/ferrets/s1/queue'] = new Promise(resolve => resolvers.push(resolve));
      };
      const beat = beats.at(-1);
      hold();
      await runAsync(async () => beat?.());
      hold();
      await runAsync(async () => beat?.());
      // Poll 2 answers while poll 3 is still in the air: q0 is cancelled, q1 still waits.
      await runAsync(async () =>
        resolvers[0]?.({ messages: [waitingAt('q0', 0, 'cancelled'), waitingAt('q1', 1)], nextCursor: null }),
      );
      await runAsync(async () => await new Promise(resolve => setTimeout(resolve, 20)));
      expect(rowIds()).toEqual(['q1']);

      // Poll 3 answers later: q1 is cancelled too, and that is applied as well.
      await runAsync(async () =>
        resolvers[1]?.({
          messages: [waitingAt('q0', 0, 'cancelled'), waitingAt('q1', 1, 'cancelled')],
          nextCursor: null,
        }),
      );
      await runAsync(async () => await new Promise(resolve => setTimeout(resolve, 20)));
      expect(rowIds()).toEqual([]);
    } finally {
      globalThis.setInterval = realSetInterval;
    }
  });

  test('a first load slower than the poll still settles on the answer that lands, and lets the bar go', async () => {
    const message = { ...queued('q0', 'words of q0'), enqueuedAt: at(0) };
    const resolvers: Array<(value: unknown) => void> = [];
    const answers: Answers = {
      '/v1/ferrets/s1/queue': new Promise(resolve => resolvers.push(resolve)),
    };
    const beats: Array<() => void> = [];
    const realSetInterval = globalThis.setInterval;
    globalThis.setInterval = ((callback: () => void) => {
      beats.push(callback);
      return 0;
    }) as unknown as typeof setInterval;
    try {
      open(daemon(answers));
      await runAsync(async () => await new Promise(resolve => setTimeout(resolve, 20)));
      expect(page()).toContain('data-loading');

      // Act — the poll starts again before the first read answered; then the FIRST read answers (the newer one is still out).
      answers['/v1/ferrets/s1/queue'] = new Promise(resolve => resolvers.push(resolve));
      await runAsync(async () => beats.at(-1)?.());
      await runAsync(async () => resolvers[0]?.({ messages: [message], nextCursor: null }));
      await runAsync(async () => await new Promise(resolve => setTimeout(resolve, 20)));

      // Assert — the answer is shown and no first-load bar is held, though a newer read is still in the air.
      expect(resolvers).toHaveLength(2);
      expect(rowIds()).toEqual(['q0']);
      expect(page()).not.toContain('"data-loading":"background"');
      expect(page()).not.toContain('"data-loading":"panel"');
    } finally {
      globalThis.setInterval = realSetInterval;
    }
  });

  test('a machine that cannot be reached shows only what this device holds for it', async () => {
    const outbox = deviceOutbox();
    await outbox.outbox.submit({ daemonId: 'd1', ferretId: 's1', message: 'still here' });
    await outbox.outbox.submit({ daemonId: 'd1', ferretId: 's2', message: 'for another ferret' });
    open(daemon({}, true), outbox);
    await settleUntil(() => !page().includes('data-loading'), 'queues read', runAsync);
    expect(page()).toContain('still here');
    expect(page()).toContain('waiting for connection');
    expect(page()).not.toContain('for another ferret');
  });
});
