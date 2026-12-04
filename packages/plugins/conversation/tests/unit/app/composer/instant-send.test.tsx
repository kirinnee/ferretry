import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { DaemonCallError, writeMdComposePref } from '@ferretry/app';
import { ensureDom, render, run, runAsync } from '@ferretry/app/testing';
import type { ReactElement } from 'react';
import { sendReceipt } from '../../../../app/chat/send-receipt-model.ts';
import { Composer } from '../../../../app/composer/composer.tsx';
import { DaemonDraftStore, type DraftStorage } from '../../../../app/composer/drafts.ts';
import { daemonConnection } from '../../../../app/composer/seam.ts';
import { MemoryOutboxBackend, type OutboxSender, SendOutbox } from '../../../../app/composer/send-outbox.ts';
import {
  createDaemonOutbox,
  documentOutbox,
  forgetOutbox,
  SendOutboxProvider,
} from '../../../../app/composer/send-outbox-wiring.ts';
import { joinOutbox, landedIdsShown } from '../../../../app/queue/send-queue.ts';
import type { LedgerSendRecord } from '../../../../app/chat/send-ledger.ts';

ensureDom();
beforeEach(() => writeMdComposePref('off'));
afterEach(() => writeMdComposePref('on'));

const noCarrier = (): Error => Object.assign(new Error('no carrier'), { name: 'RelayRequestNotSentError' });
const tick = async (): Promise<void> => await new Promise(resolve => setTimeout(resolve, 0));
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
      const [row] = joinOutbox([], [await entryOf(phase, disposition)]);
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
    expect(joinOutbox([], [sent])).toHaveLength(1);
    const ledger = {
      sendId: sent.id,
      acceptedAt: sent.createdAt,
      message: 'hello',
      attachmentIds: [],
      fate: 'queued',
      senderKind: 'human',
    } as LedgerSendRecord;
    expect(joinOutbox([ledger], [sent])).toHaveLength(1);
    expect(landedIdsShown([], [sent])).toEqual([]);
    expect(landedIdsShown([ledger], [sent])).toEqual([sent.id]);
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

const mount = async (send: (...args: unknown[]) => Promise<unknown>, backend = new MemoryOutboxBackend()) => {
  const daemonOutbox = createDaemonOutbox({ daemonId: daemon.daemonId, backend, environment: quiet });
  await daemonOutbox.outbox.drainAll();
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
        api={{ send: async (...args: unknown[]) => (await send(...args)) as never }}
        daemon={daemon}
        draftStore={new DaemonDraftStore(new Memory())}
        ferretId="s1"
      />
    </SendOutboxProvider>
  );
  const tree = render(element);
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
  return { outbox: daemonOutbox.outbox, tree, type, box, press };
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
