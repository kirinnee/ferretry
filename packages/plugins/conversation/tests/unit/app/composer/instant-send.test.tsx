import { nextTurn, pageClock } from '../../../support/app/page-clock.ts';
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { DaemonCallError, writeMdComposePref } from '@ferretry/app';
import { ensureDom, render, run, runAsync } from '@ferretry/app/testing';
import { aboutItemText } from '@ferretry/core-asks/contract/v2';
import type { ReactElement } from 'react';
import { sendReceipt } from '../../../../app/chat/send-receipt-model.ts';
import { Composer } from '../../../../app/composer/composer.tsx';
import { DaemonDraftStore, type DraftStorage } from '../../../../app/composer/drafts.ts';
import { startSend, tabClosed } from '../../../../app/composer/instant-send.ts';
import { aboutOf, clientAbout, daemonConnection, referencesOf } from '../../../../app/composer/seam.ts';
import type { ComposerApi } from '../../../../app/composer/composer-api.ts';
import { MemoryOutboxBackend, type OutboxSender, SendOutbox } from '../../../../app/composer/send-outbox.ts';
import {
  createDaemonOutbox,
  documentOutbox,
  forgetOutbox,
  SendOutboxProvider,
} from '../../../../app/composer/send-outbox-wiring.ts';
import { joinOutbox } from '../../../../app/queue/send-queue.ts';
import { landedIdsShown } from '../../../../app/chat/waiting-fold.ts';
import type { LedgerSendRecord } from '../../../../app/chat/send-ledger.ts';

ensureDom();
beforeEach(() => writeMdComposePref('off'));
afterEach(() => writeMdComposePref('on'));

const noCarrier = (): Error => Object.assign(new Error('no carrier'), { name: 'RelayRequestNotSentError' });
const tick = async (): Promise<void> => await nextTurn();
const input = (message: string) => ({ daemonId: 'd1', ferretId: 's1', message });

/** A machine whose answer to a send is held until the test lets it go. */
const heldMachine = () => {
  const requests: {
    readonly requestId: string;
    readonly body: unknown;
    readonly answer: (r: unknown) => void;
    readonly fail: (e: unknown) => void;
  }[] = [];
  const sender: OutboxSender = {
    send: (_ferret, body, requestId) =>
      new Promise((answer, fail) => {
        requests.push({ requestId, body, answer, fail });
      }),
    upload: async () => 'att',
  };
  return { requests, sender };
};

const outboxWith = (sender: OutboxSender | null, extra: { now?: () => number } = {}) => {
  let n = 0;
  return new SendOutbox({
    backend: new MemoryOutboxBackend(),
    mintId: () => `m${++n}`,
    resolve: async () => sender,
    setTimer: () => 0,
    clearTimer: () => undefined,
    ...extra,
  });
};

const clock = pageClock();

describe('the outbox shows a message the moment it is sent', () => {
  test('the row is in the snapshot before anything is awaited, while the shared-draft clear is still pending', () => {
    const outbox = outboxWith(heldMachine().sender);
    const pendingClear = new Promise<undefined>(() => undefined);
    void outbox.submit({ ...input('hello'), sharedDraft: pendingClear });
    expect(outbox.snapshot().map(entry => entry.message)).toEqual(['hello']);
    expect(outbox.snapshot()[0]?.phase).toBe('sending');
  });

  test('the send waits for the clear it carries, then goes with it', async () => {
    const machine = heldMachine();
    const outbox = outboxWith(machine.sender);
    let release: (clear: { generation: number; epoch: number; base: number; text: never }) => void = () => undefined;
    const clear = new Promise<never>(resolve => {
      release = resolve as never;
    });
    void outbox.submit({ ...input('hello'), sharedDraft: clear });
    await tick();
    expect(machine.requests).toHaveLength(0);
    release({ generation: 1, epoch: 1, base: 3 } as never);
    await tick();
    await tick();
    expect(machine.requests).toHaveLength(1);
    expect(machine.requests[0]?.body).toMatchObject({ sharedDraft: { base: 3 } });
  });

  test('after a 2xx the row stays, as sent, until the machine’s own record confirms it', async () => {
    const machine = heldMachine();
    const outbox = outboxWith(machine.sender);
    const done = outbox.submit(input('hello'));
    await tick();
    await tick();
    machine.requests[0]?.answer({ disposition: 'queued' });
    const { entry } = await done;
    // Nothing is left to SEND, but the row is still drawn.
    expect(outbox.snapshot()).toEqual([]);
    expect(outbox.shown().map(row => [row.id, row.phase, row.disposition])).toEqual([[entry.id, 'sent', 'queued']]);
    outbox.confirm([entry.id]);
    expect(outbox.shown()).toEqual([]);
  });

  test('says Sending while the request is out, and waiting once nothing could be sent', async () => {
    const machine = heldMachine();
    const outbox = outboxWith(machine.sender);
    const done = outbox.submit(input('hello'));
    await tick();
    await tick();
    expect(outbox.shown()[0]?.phase).toBe('sending');
    machine.requests[0]?.fail(noCarrier());
    await done;
    expect(outbox.shown()[0]?.phase).toBe('waiting');
  });

  test('a landed row is never sent again, and old or surplus ones are let go', async () => {
    const machine = heldMachine();
    let clock = Date.parse('2026-12-04T10:00:00.000Z');
    const outbox = outboxWith(machine.sender, { now: () => clock });
    const first = outbox.submit(input('one'));
    await tick();
    await tick();
    machine.requests[0]?.answer({ disposition: 'delivered' });
    await first;
    await outbox.drainAll();
    expect(machine.requests).toHaveLength(1);
    clock += 11 * 60_000;
    const second = outbox.submit(input('two'));
    await tick();
    await tick();
    machine.requests[1]?.answer({ disposition: 'queued' });
    await second;
    expect(outbox.shown().map(row => row.message)).toEqual(['two']);
  });

  test('the person’s unpair drops landed rows too: no ghost “Sent” after pairing again', async () => {
    const machine = heldMachine();
    const mine = documentOutbox('ghost-daemon');
    const stopOffer = mine.offer(machine.sender);
    const done = mine.outbox.submit({ daemonId: 'ghost-daemon', ferretId: 's1', message: 'hello' });
    await tick();
    await tick();
    machine.requests[0]?.answer({ disposition: 'queued' });
    await done;
    expect(mine.outbox.shown()).toHaveLength(1);
    await forgetOutbox('ghost-daemon');
    stopOffer();
    expect(mine.outbox.shown()).toEqual([]);
    expect(documentOutbox('ghost-daemon').outbox.shown()).toEqual([]);
    await forgetOutbox('ghost-daemon');
  });
});

describe('the rows a chat draws for them', () => {
  const entryOf = async (phase: 'sending' | 'waiting' | 'sent', disposition?: string) => {
    const outbox = outboxWith(null);
    const { entry } = outbox.start(input('hello'));
    void entry;
    const row = outbox.shown()[0];
    if (row === undefined) throw new Error('no row');
    return { ...row, phase, ...(disposition === undefined ? {} : { disposition }) };
  };

  test('the labels: Sending, Queued on this phone, Sent', async () => {
    const name = async (phase: 'sending' | 'waiting' | 'sent', disposition?: string) => {
      const [row] = joinOutbox([], [await entryOf(phase, disposition)], new Set());
      if (row === undefined) throw new Error('no row');
      return sendReceipt(row).name;
    };
    expect(await name('sending')).toBe('Sending');
    expect(await name('waiting')).toBe('Queued on this phone');
    expect(await name('sent', 'queued')).toBe('Sent');
    expect(await name('sent', 'delivered')).toBe('Sent');
  });

  test('one row only once the machine’s record has the id, and that is the moment to let go', async () => {
    const sent = await entryOf('sent', 'queued');
    expect(joinOutbox([], [sent], new Set())).toHaveLength(1);
    const ledger = {
      sendId: sent.id,
      acceptedAt: sent.createdAt,
      message: 'hello',
      attachmentIds: [],
      fate: 'queued',
      senderKind: 'human',
    } as LedgerSendRecord;
    expect(joinOutbox([ledger], [sent], new Set())).toHaveLength(1);
    expect(landedIdsShown(new Set(), [sent])).toEqual([]);
    // A row the machine holds as WAITING is hidden by the chat, so it is not yet the moment to let go.
    expect(landedIdsShown(new Set(), [sent])).toEqual([]);
    expect(landedIdsShown(new Set([sent.id]), [sent])).toEqual([sent.id]);
    // Once the machine's row is itself on screen, it alone is drawn.
    expect(joinOutbox([ledger], [sent], new Set([sent.id]))).toEqual([ledger]);
  });
});

class Memory implements DraftStorage {
  readonly values = new Map<string, string>();
  getItem(key: string): string | null {
    return this.values.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.values.set(key, value);
  }
}

const daemon = daemonConnection('is');
const quiet = { onRecovered: () => () => undefined, onOnline: () => () => undefined };

const mount = async (
  send: (...args: unknown[]) => Promise<unknown>,
  backend = new MemoryOutboxBackend(),
  store = new DaemonDraftStore(new Memory()),
  outboxRead = true,
  keptNotSent?: (ferretId: string, sendId: string) => Promise<boolean>,
  onInChat?: () => void,
) => {
  const daemonOutbox = createDaemonOutbox({
    daemonId: daemon.daemonId,
    backend,
    environment: quiet,
    // A message that still waits when its row ends would arm a real retry timer for ever, in later files too.
    setTimer: () => undefined,
    clearTimer: () => undefined,
  });
  if (outboxRead) await daemonOutbox.outbox.drainAll();
  await tick();
  const sender: OutboxSender = {
    send: async (ferretId, body, requestId) => await send(ferretId, body, requestId),
    upload: async () => {
      throw noCarrier();
    },
  };
  const element: ReactElement = (
    <SendOutboxProvider daemonId={daemon.daemonId} outbox={daemonOutbox} sender={sender}>
      <Composer
        api={{
          send: async (...args: unknown[]) => (await send(...args)) as never,
          ...(keptNotSent === undefined ? {} : { keptNotSent }),
        }}
        daemon={daemon}
        draftStore={store}
        ferretId="s1"
        {...(onInChat === undefined ? {} : { onInChat })}
      />
    </SendOutboxProvider>
  );
  const tree = render(element);
  // Words a closed page left are given back once this device's own outbox has been read.
  await runAsync(async () => await tick());
  const type = (value: string) =>
    run(() =>
      tree.root
        .findByType('textarea')
        .props.onChange({ currentTarget: { value, selectionStart: value.length, selectionEnd: value.length } }),
    );
  const box = (): unknown => tree.root.findByType('textarea').props.value;
  const press = async (times = 1) =>
    await runAsync(async () => {
      const form = tree.root.findByType('form');
      for (let i = 0; i < times; i += 1) form.props.onSubmit({ preventDefault() {} });
    });
  return { outbox: daemonOutbox.outbox, tree, type, box, press, store };
};

describe('the composer on a tap', () => {
  test('the box is empty and the row is there while the machine has not answered', async () => {
    let answer: (value: unknown) => void = () => undefined;
    const { outbox, type, box, press } = await mount(() => new Promise(resolve => (answer = resolve)));
    type('thank you');
    await press();
    expect(box()).toBe('');
    expect(outbox.shown().map(row => [row.message, row.phase])).toEqual([['thank you', 'sending']]);
    answer({ disposition: 'queued' });
    await runAsync(async () => await tick());
    expect(outbox.shown().map(row => row.phase)).toEqual(['sent']);
  });

  test('the page around it hears once, at the press, that the words stand in the chat', async () => {
    let told = 0;
    let answer: (value: unknown) => void = () => undefined;
    const { type, press } = await mount(
      () => new Promise(resolve => (answer = resolve)),
      undefined,
      undefined,
      true,
      undefined,
      () => (told += 1),
    );
    type('why at night?');
    await press();
    expect(told).toBe(1);
    answer({ disposition: 'queued' });
    await runAsync(async () => await tick());
    expect(told).toBe(1);
  });

  test('a double tap on the same words is one message', async () => {
    const sentWords: string[] = [];
    const { outbox, type, press } = await mount(async (...args: unknown[]) => {
      sentWords.push((args[1] as { message: string }).message);
      return { disposition: 'queued' };
    });
    type('only once');
    await press(2);
    await runAsync(async () => await tick());
    expect(sentWords).toEqual(['only once']);
    expect(outbox.shown()).toHaveLength(1);
  });

  test('new words typed after a tap are a new message', async () => {
    const sentWords: string[] = [];
    const { type, press } = await mount(async (...args: unknown[]) => {
      sentWords.push((args[1] as { message: string }).message);
      return { disposition: 'queued' };
    });
    type('one');
    await press();
    type('two');
    await press();
    await runAsync(async () => await tick());
    expect(sentWords).toEqual(['one', 'two']);
  });

  test('words a machine refuses come back into the box, with the reason', async () => {
    const { outbox, type, box, press, tree } = await mount(async () => {
      throw new DaemonCallError(404, 'not_found', 'Session not found');
    });
    type('please');
    await press();
    await runAsync(async () => await tick());
    expect(box()).toBe('please');
    expect(outbox.shown()).toEqual([]);
    expect(JSON.stringify(tree.toJSON())).toContain('Session not found');
  });

  test('refused words that the chat keeps as a message that was not sent are not in the box too; a doubt gives them back', async () => {
    for (const [answer, words] of [
      [async () => true, ''],
      [async () => false, 'please'],
      [async () => await Promise.reject(new Error('unreadable')), 'please'],
    ] as const) {
      const asked: unknown[] = [];
      const { type, box, press, tree } = await mount(
        async (...args: unknown[]) => {
          asked.push(args[2]);
          throw new DaemonCallError(409, 'send_refused', 'the ferret is stopped');
        },
        undefined,
        undefined,
        true,
        async (ferretId, sendId) => {
          expect([ferretId, sendId]).toEqual(['s1', asked[0] as string]);
          return await answer();
        },
      );
      type('please');
      await press();
      await runAsync(async () => await tick());
      expect(box()).toBe(words);
      expect(JSON.stringify(tree.toJSON())).toContain('the ferret is stopped');
    }
  });

  test('a ferret that ended with its login: the words come back with what to do, and go once after the sign-in', async () => {
    const sentence = 'the ferret could not be revived: the login codex-work has ended; sign it in again';
    let signedIn = false;
    const arrived: string[] = [];
    const { outbox, type, box, press, tree } = await mount(async (...args: unknown[]) => {
      if (!signedIn) throw new DaemonCallError(409, 'send_refused', sentence);
      arrived.push((args[1] as { message: string }).message);
      return { disposition: 'revived' };
    });
    type('carry on');
    await press();
    await runAsync(async () => await tick());
    expect(box()).toBe('carry on');
    expect(outbox.shown()).toEqual([]);
    expect(JSON.stringify(tree.toJSON())).toContain('sign it in again');

    signedIn = true;
    await press();
    await runAsync(async () => await tick());
    expect(arrived).toEqual(['carry on']);
    expect(box()).toBe('');
  });

  test('words this device could not keep come back when there is no connection either', async () => {
    const refusing = new MemoryOutboxBackend();
    refusing.put = async () => {
      throw new Error('quota exceeded');
    };
    const { outbox, type, box, press, tree } = await mount(async () => {
      throw noCarrier();
    }, refusing);
    type('keep me');
    await press();
    await runAsync(async () => await tick());
    expect(box()).toBe('keep me');
    expect(outbox.shown()).toEqual([]);
    expect(JSON.stringify(tree.toJSON())).toContain('could not keep the message');
  });
});

describe('closing right after Send does not lose the words', () => {
  /** Writes what `keeps` says to `disk`; the page never hears that a write is done. */
  const unheard = (disk: MemoryOutboxBackend, keeps: (message: string) => boolean): MemoryOutboxBackend => {
    const backend = new MemoryOutboxBackend();
    backend.put = async entry => {
      if (keeps(entry.message)) await disk.put(entry);
      return new Promise(() => undefined);
    };
    return backend;
  };
  const held = (): MemoryOutboxBackend => {
    const backend = new MemoryOutboxBackend();
    backend.put = () => new Promise(() => undefined);
    return backend;
  };

  test('the first write to this device is still pending: the words are recoverable after the tab closes', async () => {
    const first = await mount(() => new Promise(() => undefined), held());
    first.type('please keep these words');
    await first.press();
    expect(first.box()).toBe('');
    run(() => first.tree.unmount());
    tabClosed();
    const again = await mount(() => new Promise(() => undefined), new MemoryOutboxBackend(), first.store);
    expect(again.box()).toBe('please keep these words');
  });

  test('the message is safe on this device, the page went before it could let the held copy go: the words are not in the box too', async () => {
    const disk = new MemoryOutboxBackend();
    const backend = unheard(disk, () => true);
    const first = await mount(() => new Promise(() => undefined), backend);
    first.type('once is enough');
    await first.press();
    run(() => first.tree.unmount());
    tabClosed();
    const again = await mount(() => new Promise(() => undefined), disk, first.store);
    expect(again.outbox.shown().map(entry => entry.message)).toEqual(['once is enough']);
    expect(again.box()).toBe('');
    // Nor on the page after that, when the message has gone.
    run(() => again.tree.unmount());
    tabClosed();
    const later = await mount(() => new Promise(() => undefined), new MemoryOutboxBackend(), first.store);
    expect(later.box()).toBe('');
  });

  test('two messages, one safe and one not: any doubt gives the words back', async () => {
    const disk = new MemoryOutboxBackend();
    const backend = unheard(disk, message => message === 'safe');
    const first = await mount(() => new Promise(() => undefined), backend);
    first.type('safe');
    await first.press();
    first.type('not safe');
    await first.press();
    run(() => first.tree.unmount());
    tabClosed();
    const again = await mount(() => new Promise(() => undefined), disk, first.store);
    expect(again.box()).toBe('safe\n\nnot safe');
  });

  test('a new message sent before this device’s outbox has been read: the words of the closed page still come back', async () => {
    const first = await mount(() => new Promise(() => undefined), held());
    first.type('of the closed page');
    await first.press();
    run(() => first.tree.unmount());
    tabClosed();
    // Reading takes a moment, and the person is quicker.
    const slow = new MemoryOutboxBackend();
    let read: () => void = () => undefined;
    slow.all = () => new Promise(resolve => (read = () => resolve([])));
    const again = await mount(() => new Promise(() => undefined), slow, first.store, false);
    expect(again.box()).toBe('');
    again.type('quick');
    await again.press();
    expect(again.box()).toBe('');
    read();
    await runAsync(async () => await tick());
    expect(again.box()).toBe('of the closed page');
    // Closed right after that, only the message still in flight is held: the words given back are the box's own now.
    run(() => again.tree.unmount());
    tabClosed();
    const last = await mount(() => new Promise(() => undefined), new MemoryOutboxBackend(), first.store);
    expect(last.box()).toBe('quick\nof the closed page');
  });

  test('this device could not keep a copy (IndexedDB fell back to memory): the words stay until the machine accepts', async () => {
    const refusing = new MemoryOutboxBackend();
    refusing.put = async () => {
      throw new Error('quota exceeded');
    };
    let answer: (value: unknown) => void = () => undefined;
    const first = await mount(() => new Promise(resolve => (answer = resolve)), refusing);
    first.type('only in memory');
    await first.press();
    await runAsync(async () => await tick());
    expect(first.box()).toBe('');
    run(() => first.tree.unmount());
    tabClosed();
    const later = await mount(() => new Promise(() => undefined), new MemoryOutboxBackend(), first.store);
    expect(later.box()).toBe('only in memory');
    run(() => later.tree.unmount());
    // The machine's acceptance is what lets the held copy go.
    const accepted = await mount(() => new Promise(resolve => (answer = resolve)), refusing);
    accepted.type('accepted words');
    await accepted.press();
    answer({ disposition: 'queued' });
    await runAsync(async () => await tick());
    run(() => accepted.tree.unmount());
    const fresh = await mount(() => new Promise(() => undefined), new MemoryOutboxBackend(), accepted.store);
    expect(fresh.box()).toBe('');
  });

  test('the REAL memory fallback is no copy that survives the tab: the words stay until the machine answers', async () => {
    // `put` resolves, but a Map dies with the tab, so the hold is not let go on that.
    const first = await mount(() => new Promise(() => undefined), new MemoryOutboxBackend());
    first.type('only in a Map');
    await first.press();
    await runAsync(async () => await tick());
    expect(first.box()).toBe('');
    run(() => first.tree.unmount());
    tabClosed();
    const again = await mount(() => new Promise(() => undefined), new MemoryOutboxBackend(), first.store);
    expect(again.box()).toBe('only in a Map');
  });

  test('a refusal that comes after the composer has gone leaves the words in the saved draft', async () => {
    let refuse: (cause: unknown) => void = () => undefined;
    const first = await mount(() => new Promise((_resolve, reject) => (refuse = reject)));
    first.type('refused later');
    await first.press();
    run(() => first.tree.unmount());
    refuse(new DaemonCallError(404, 'not_found', 'Session not found'));
    await runAsync(async () => await tick());
    tabClosed();
    const again = await mount(() => new Promise(() => undefined), new MemoryOutboxBackend(), first.store);
    expect(again.box()).toBe('refused later');
  });

  test('a refusal after the person came back to the same session keeps BOTH the old words and the new draft', async () => {
    let refuse: (cause: unknown) => void = () => undefined;
    const first = await mount(() => new Promise((_resolve, reject) => (refuse = reject)));
    first.type('refused words');
    await first.press();
    run(() => first.tree.unmount());
    // The same session again, before the first send is answered: its box already loaded the (empty) draft.
    const again = await mount(() => new Promise(() => undefined), new MemoryOutboxBackend(), first.store);
    again.type('a new draft');
    refuse(new DaemonCallError(404, 'not_found', 'Session not found'));
    await runAsync(async () => await tick());
    expect(again.box()).toBe('refused words\na new draft');
    // Past the box's own 400 ms save, and in a later page too.
    await clock.wait(450);
    run(() => again.tree.unmount());
    tabClosed();
    const later = await mount(() => new Promise(() => undefined), new MemoryOutboxBackend(), first.store);
    expect(later.box()).toBe('refused words\na new draft');
  });

  test('recovered words are saved as the draft before the held copy goes: a tab closed again at once keeps them', async () => {
    const first = await mount(() => new Promise(() => undefined), held());
    first.type('twice closed');
    await first.press();
    run(() => first.tree.unmount());
    tabClosed();
    const second = await mount(() => new Promise(() => undefined), new MemoryOutboxBackend(), first.store);
    expect(second.box()).toBe('twice closed');
    // Gone again before the box's own 400 ms save could run.
    run(() => second.tree.unmount());
    tabClosed();
    const third = await mount(() => new Promise(() => undefined), new MemoryOutboxBackend(), first.store);
    expect(third.box()).toBe('twice closed');
  });

  test('once the copy on this device is durable, nothing comes back', async () => {
    const first = await mount(async () => ({ disposition: 'queued' }));
    first.type('safe and sound');
    await first.press();
    await runAsync(async () => await tick());
    run(() => first.tree.unmount());
    const again = await mount(() => new Promise(() => undefined), new MemoryOutboxBackend(), first.store);
    expect(again.box()).toBe('');
  });
});

describe('a message about an item', () => {
  const about = { item: { id: 'A5', title: 'Open the gate', questions: [] }, needsPress: true };

  test('says what it is about once, whoever carries it: this device’s outbox or a plain request', async () => {
    const text = aboutItemText(about.item, 'why at night?', { needsPress: true });
    for (const outbox of [null, outboxWith(null)]) {
      const sent: string[] = [];
      const client = {
        send: async (_ferret: string, body: { readonly message: string }) => {
          sent.push(body.message);
          return { sendId: 's1', disposition: 'delivered' };
        },
      };
      const api = clientAbout(
        client,
        () => ['A5'],
        () => about,
      );
      const { end } = startSend(
        { outbox, api: api as unknown as ComposerApi, daemonId: 'd1', ferretId: 's1' },
        {
          message: 'why at night?',
          attachmentIds: [],
          files: [],
          interrupt: false,
          references: referencesOf(api),
          about: aboutOf(api),
          clear: undefined,
        },
      );
      expect(await end).toMatchObject({ ok: true });
      expect(sent).toEqual([text]);
      outbox?.stop();
    }
  });
});
