import { expect, test } from 'bun:test';
import { fixedClock, MemoryStateFolder } from '@ferretry/kernel/testing';
import { ok, err } from '@ferretry/std';
import { AGENT_ORIGIN, type TailRecord, type TailEvent } from '@ferretry/core-ferrets/contract';
import {
  foldQueue,
  KeyedSerialExecutor,
  parseSessionId,
  type LedgerRecord,
  type QueueEvent,
  type SendSettlement,
} from '../../../contract/index.ts';
import { SessionQueueService } from '../../../daemon/lib/queue/service.ts';
import { buildSendHalf, type SendHalfDeps } from '../../../daemon/send-half.ts';
import type { TailRouting } from '../../../daemon/lib/attempts/routing.ts';
import { buildNativeSendHalf } from '../../../daemon/native-wiring.ts';
import { AttemptStores } from '../../../daemon/adapters/attempt-stores.ts';
import { AttemptsFile } from '../../../contract/attempts.state.ts';
import { ledgerDelivery } from '../../../daemon/lib/attempts/executor.ts';
import { createTailDelivery } from '../../../daemon/tail-delivery.ts';
import { rig, flush } from '../attempts/support.ts';

const id = parseSessionId('invented-recipient');
/** The line in front of every notice of Ferretry's own. */
const LINE = '[automatic message · from Ferretry (Delivery) · not typed by the owner]';
function world(mode: 'take' | 'defer' | 'pass' | 'absent' | 'live', typedMode = false) {
  const clock = fixedClock();
  const rows: LedgerRecord[] = [];
  const documents: string[] = [];
  const typed: string[] = [];
  const offered: LedgerRecord[] = [];
  const physical: string[] = [];
  const queuedWords: string[] = [];
  const landed: string[] = [];
  let busy = false;
  let busyAtHand = false;
  const upstream = rig();
  upstream.ledger.dispose();
  const tailRows: TailRecord[] = [];
  const listeners = new Set<(event: TailEvent) => void>();
  const view = {
    all: () => tailRows,
    subscribe: (listener: (event: TailEvent) => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
  const events: QueueEvent[] = [];
  const queueStore = {
    messages: async () => foldQueue(events),
    append: async (_id: string, event: QueueEvent) => {
      events.push(event);
    },
  };
  const queue = new SessionQueueService({ store: queueStore, clock, serial: new KeyedSerialExecutor() });
  const mutation = new KeyedSerialExecutor();
  const ledger = {
    list: async () => [...rows],
    accept: async (_id: string, row: LedgerRecord) => {
      const prior = rows.find(value => value.sendId === row.sendId);
      if (prior !== undefined) return { record: prior, created: false };
      rows.push(row);
      return { record: row, created: true };
    },
    settle: async (_id: string, sendId: string, patch: SendSettlement) => {
      const at = rows.findIndex(row => row.sendId === sendId);
      if (at < 0) return undefined;
      rows[at] = { ...rows[at]!, ...patch };
      return rows[at];
    },
    revise: async (_id: string, sendId: string, patch: Partial<LedgerRecord>) => {
      const at = rows.findIndex(row => row.sendId === sendId);
      if (at < 0) return undefined;
      rows[at] = { ...rows[at]!, ...patch };
      return rows[at];
    },
    withdraw: async () => undefined,
  };
  const tail: TailRouting = {
    offer: async (ferret, row) => {
      offered.push(row);
      if (mode !== 'take') return undefined;
      await ledger.accept(ferret, { ...row, owner: 'tail' });
      return { ferret, sendId: row.sendId, disposition: 'sent', fate: 'accepted' };
    },
    acceptMailbox: async (ferret, row) =>
      await ledger.accept(ferret, mode === 'defer' ? { ...row, owner: 'mailbox', untyped: true } : row),
    afterMailboxAccept: async (ferret, row) =>
      mode !== 'defer'
        ? undefined
        : { ferret, sendId: row.sendId, disposition: 'queued', fate: 'accepted', waitReason: 'busy' },
    trackerRows: async (_ferret, rows) => rows,
    proofs: async () => undefined,
  };
  let wired: ReturnType<typeof buildNativeSendHalf> | undefined;
  const folder = new MemoryStateFolder();
  const attempts = new AttemptStores({
    state: folder.port([AttemptsFile]),
    purgeDone: async () => false,
    yieldToLoop: async () => {},
    projectionChanged: () => wired?.coordinator.changed(id),
    warn: () => {},
  });
  let minted = 0;
  const deps = {
    kernel: {
      clock,
      ids: { mint: () => `invented-child-${++minted}` },
      log: { info: () => {}, warn: () => {}, error: () => {} },
      redaction: {
        read: async (read: (scope: { text: (text: string) => string }) => unknown) =>
          await read({ text: text => text }),
      },
    },
    ferrets: {
      get: async () => ({ id, state: 'working', mode: 'interactive', harness: 'codex' }),
      list: async () => [],
      tailView: () => view,
      tailSend: () => ({
        deliver: upstream.port.deliver.bind(upstream.port),
        onSettled: upstream.port.onSettled.bind(upstream.port),
        onProof: upstream.port.onProof.bind(upstream.port),
        up: () => true,
        onDrained: () => () => {},
      }),
      exclusive: async (_id: string, work: () => Promise<unknown>) => await mutation.run(id, work),
      turns: async () => ({
        write: async ({ document }: { document: string }) => {
          documents.push(document);
          return { turn: 1, file: '/invented/turn-001.md' };
        },
      }),
      harness: async () => ({
        deliveryChannel: async () => (typedMode ? 'typed' : 'app-server'),
        processIdentity: async () => 'invented-process',
        sendProtocol: async (text: string) => {
          physical.push(text);
          return { outcome: 'handed', key: 'invented-native-key' };
        },
        observe: async () =>
          ok({ alive: true, dead: false, promptReady: !busy, activeWork: busy, queueEmpty: queuedWords.length === 0 }),
        deliver: async ({
          text,
          typedOnly,
          beforeWrite,
        }: {
          text: string;
          typedOnly?: true;
          beforeWrite?: () => Promise<void>;
        }) => {
          if (typedOnly && busy) return err({ refused: 'not_ready', why: 'busy' });
          await beforeWrite?.();
          landed.push(text);
          if (busy) queuedWords.push(text);
          else typed.push(text);
          return ok({});
        },
        queue: async (text: string) => {
          queuedWords.push(text);
          return ok('held');
        },
      }),
    },
    gate: { send: true, interrupt: true },
    transformMessage: async ({ text }: { text: string }) => ok({ text }),
    boundaries: { markInterrupted: () => {} },
    evidence: { read: async () => ({ readable: true, inputs: [] }) },
    keepFrame: async () => '/invented/frame',
    stamp: async () => 'absent',
    clock,
    queue,
    queueStore,
    ledger,
    channel: {},
    askedQuestion: async () => undefined,
    ...(mode === 'absent' || mode === 'live' ? {} : { tail }),
  } as unknown as SendHalfDeps;
  if (mode === 'live') wired = buildNativeSendHalf(deps, attempts);
  const send = wired?.send ?? buildSendHalf(deps);
  const bridge = ledgerDelivery({
    open: async ferret => await attempts.open(ferret),
    owns: async request =>
      rows.some(row => row.sendId === request.sendId && row.owner === 'tail' && row.fate === 'accepted'),
    delivery: beforePhysical =>
      createTailDelivery({
        ferrets: deps.ferrets,
        beforePhysical,
        expectedProcess: async request =>
          (await (await attempts.open(request.ferretId)).get(request.sendId))?.attempts.find(a => a.n === request.n)
            ?.processIdentity,
        sleep: async () => {},
      }),
  });
  upstream.port.onRequest = request => {
    if (busyAtHand) busy = true;
    // The real host answers its queue hand before dispatch; bytes take the ferret mutation lane independently.
    void bridge
      .deliver({
        ferretId: id as never,
        sendId: request.sendId,
        n: request.attempt.n,
        channel: request.attempt.channel,
        text: request.text,
      })
      .then(result => upstream.port.settle(request, result));
  };
  return {
    send,
    clock,
    rows,
    documents,
    typed,
    offered,
    physical,
    attempts,
    upstream,
    wired,
    tailRows,
    listeners,
    queuedWords,
    landed,
    busy: (value: boolean) => {
      busy = value;
    },
    busyAtHand: (value = true) => {
      busyAtHand = value;
    },
    stop: async () => {
      wired?.coordinator.dispose();
      await send.stop();
    },
  };
}

test('the production composition hands once through M7 and publishes only its exact canonical native receipt', async () => {
  const w = world('live');
  try {
    const request = {
      sendId: 'invented-send',
      message: 'Invented native words.',
      origin: AGENT_ORIGIN,
      notice: true,
    } as const;
    await w.send.submit(id, request);
    await flush();
    await w.send.submit(id, request);
    expect(w.physical).toEqual([`${LINE} Invented native words.`]);
    expect(w.typed).toEqual([]);
    expect(w.rows[0]).toMatchObject({ owner: 'tail', fate: 'accepted' });
    expect((await (await w.attempts.open(id)).get('invented-send'))?.attempts[0]).toMatchObject({
      phase: 'acked',
      execution: { started: true },
    });
    const record: TailRecord = {
      recordId: 'invented-canonical',
      version: { epoch: 1, seq: 1 },
      kind: 'user',
      at: w.clock.now(),
      sent: { key: 'invented-native-key', via: 'transcript' },
    };
    w.tailRows.push(record);
    for (const listener of w.listeners) listener({ type: 'record', record } as TailEvent);
    await flush();
    expect(w.rows[0]).toMatchObject({ fate: 'delivered', evidence: { key: 'invented-canonical' } });
    expect(await (await w.attempts.open(id)).pendingProjections()).toEqual([]);
    expect(w.documents).toEqual([]);
  } finally {
    await w.stop();
  }
});

test('the live owned acts never clear an uncertain native message or press Enter for it', async () => {
  const w = world('live');
  try {
    await w.send.submit(id, {
      sendId: 'invented-send',
      message: 'Invented native words.',
      origin: AGENT_ORIGIN,
      notice: true,
    });
    await flush();
    await expect(w.send.sendActs.submit(id, 'invented-send')).rejects.toThrow('cannot be pressed through the pane');
    const cancelled = await w.send.sendActs.cancel(id, 'invented-send');
    expect(cancelled).toMatchObject({ fate: 'cancelled' });
    expect(cancelled.cancelEffect).toBeUndefined();
    expect(w.typed).toEqual([]);
    expect(w.physical).toHaveLength(1);
  } finally {
    await w.stop();
  }
});

test('the live person Retry enters the normal door once with a new id and leaves the uncertain parent unchanged', async () => {
  const w = world('live');
  try {
    await w.send.submit(id, {
      sendId: 'invented-parent',
      message: 'Invented original words.',
      origin: AGENT_ORIGIN,
      notice: true,
    });
    await flush();
    await w.clock.advance(10_001);
    await flush();
    expect(w.rows[0]).toMatchObject({ fate: 'unaccounted', owner: 'tail' });
    const retry = w.send.retryOwned!;
    const child = await retry(id, 'invented-parent', true);
    await flush();
    expect(child?.sendId).toBe('invented-child-1');
    expect((await retry(id, 'invented-parent', true))?.sendId).toBe(child?.sendId);
    expect(w.rows[0]).toMatchObject({ sendId: 'invented-parent', fate: 'unaccounted' });
    expect(w.rows.find(row => row.sendId === child?.sendId)).toMatchObject({
      retryOf: 'invented-parent',
      senderKind: 'daemon',
      message: `${LINE} Invented original words.`,
    });
    // The line stands there once, in the second try too.
    expect(w.physical).toEqual([`${LINE} Invented original words.`, `${LINE} Invented original words.`]);
    expect(w.typed).toEqual([]);
  } finally {
    await w.stop();
  }
});

test('a native offer receives the complete prose and immutable metadata before any unused turn document is written', async () => {
  const w = world('take');
  const message = 'Invented long native words.\n'.repeat(1000).trim();
  try {
    await w.send.submit(id, {
      sendId: 'invented-send',
      message,
      origin: AGENT_ORIGIN,
      notice: true,
      attachmentIds: ['invented-file'],
    });
    expect(w.offered).toHaveLength(1);
    expect(w.offered[0]).toMatchObject({
      message: `${LINE}\n${message}`,
      matchText: `${LINE}\n${message}`,
      path: 'native-inline',
      senderKind: 'daemon',
      attachmentIds: ['invented-file'],
    });
    expect(w.documents).toEqual([]);
    expect(w.typed).toEqual([]);
    expect(w.rows[0]?.owner).toBe('tail');
  } finally {
    await w.send.stop();
  }
});

test('a declined native offer keeps the ordinary turn document, pointer and physical path', async () => {
  for (const mode of ['pass', 'absent'] as const) {
    const w = world(mode);
    const message = 'Invented long normal words.\n'.repeat(1000).trim();
    try {
      await w.send.submit(id, { sendId: 'invented-send', message, origin: AGENT_ORIGIN, notice: true });
      expect(w.documents).toEqual([`${LINE}\n${message}\n`]);
      expect(w.typed).toHaveLength(1);
      expect(w.typed[0]).toContain('/invented/turn-001.md');
      expect(w.rows[0]?.owner).toBeUndefined();
    } finally {
      await w.send.stop();
    }
  }
});

test('a serialized Mailbox acceptance can defer before bytes and retains its exact untouched row', async () => {
  const w = world('defer');
  try {
    const answer = await w.send.submit(id, {
      sendId: 'invented-send',
      message: 'Invented words.',
      origin: AGENT_ORIGIN,
      notice: true,
    });
    expect(answer).toMatchObject({ disposition: 'queued', waitReason: 'busy' });
    expect(w.typed).toEqual([]);
    expect(w.rows[0]).toMatchObject({
      owner: 'mailbox',
      untyped: true,
      sendId: 'invented-send',
      message: `${LINE} Invented words.`,
    });
  } finally {
    await w.send.stop();
  }
});

test('a queued retry reaches native admission with its original rendered body and provenance, without another banner', async () => {
  const w = world('take');
  const message = 'Invented original sender banner\nInvented original words.\n';
  w.rows.push({
    sendId: 'invented-original',
    owner: 'tail',
    acceptedAt: '2026-12-20T00:00:00.000Z',
    acceptedTurn: 0,
    path: 'channel',
    fate: 'unaccounted',
    message,
    senderKind: 'agent',
    from: 'invented-sender',
    fromName: 'Original Name',
    by: { kind: 'ferret', name: 'Original Name' },
    attachmentIds: ['invented-file'],
    replyExpected: true,
  });
  try {
    await w.send.submit(id, {
      sendId: 'invented-child',
      retryOf: 'invented-original',
      message,
      origin: AGENT_ORIGIN,
      senderSessionId: 'invented-sender',
      attachmentIds: ['invented-file'],
      replyExpected: true,
    });
    expect(w.offered[0]).toMatchObject({
      sendId: 'invented-child',
      retryOf: 'invented-original',
      message,
      senderKind: 'agent',
      from: 'invented-sender',
      fromName: 'Original Name',
      attachmentIds: ['invented-file'],
    });
    expect(w.documents).toEqual([]);
    expect(w.typed).toEqual([]);
  } finally {
    await w.send.stop();
  }
});

test('the production typed route reserves the real pointer before M7 and publishes only its complete sourced USER record', async () => {
  const w = world('live', true);
  try {
    await w.send.submit(id, {
      sendId: 'invented-typed',
      message: 'Invented long paragraph.\n'.repeat(700),
      origin: AGENT_ORIGIN,
      notice: true,
    });
    await flush();
    expect(w.rows[0]?.owner).toBe('tail');
    expect(w.documents).toHaveLength(1);
    expect(w.typed).toHaveLength(1);
    expect(w.typed[0]).toContain('/invented/turn-001.md');
    expect(w.physical).toEqual([]);
    const entry = await (await w.attempts.open(id)).get('invented-typed');
    expect(entry?.attempts[0]?.execution).toEqual({ started: true });
    expect(entry?.attempts[0]?.typedText).toBe(w.typed[0]);
    const push = (record: TailRecord) => {
      w.tailRows.push(record);
      for (const listener of w.listeners) listener({ type: 'record', record });
    };
    push({
      recordId: 'invented-incomplete',
      kind: 'user',
      version: { epoch: 1, seq: 1 },
      text: w.typed[0],
      at: w.clock.now(),
    });
    await flush();
    expect(w.rows[0]?.fate).toBe('accepted');
    push({
      recordId: 'invented-canonical',
      kind: 'user',
      version: { epoch: 1, seq: 2 },
      text: w.typed[0],
      at: w.clock.now(),
      source: { via: 'transcript', identity: '0123456789abcdef', offset: 100, length: 500 },
    });
    await w.clock.advance(0);
    await flush();
    expect(w.rows[0]?.fate).toBe('delivered');
    expect(w.rows[0]?.evidence).toMatchObject({ key: 'invented-canonical', harness: 'codex', kind: 'response_item' });
    expect(w.rows[0]?.evidenceAliases).toBeUndefined();
    expect(w.typed).toHaveLength(1);
  } finally {
    await w.stop();
  }
});

test('ready at acceptance then busy at the physical hand returns the same row to the existing queue without typing', async () => {
  const w = world('live', true);
  w.busyAtHand();
  try {
    await w.send.submit(id, {
      sendId: 'invented-flip',
      message: 'Invented steering words.',
      origin: AGENT_ORIGIN,
      notice: true,
    });
    await flush();
    await w.clock.advance(0);
    await flush();
    expect(w.upstream.port.requests).toHaveLength(1);
    expect(w.typed).toEqual([]);
    expect(w.queuedWords).toEqual([`${LINE} Invented steering words.`]);
    expect(w.rows).toHaveLength(1);
    expect(w.rows[0]).toMatchObject({ sendId: 'invented-flip', owner: 'mailbox' });
    expect((await (await w.attempts.open(id)).get('invented-flip'))?.attempts[0]?.execution).toBeUndefined();
  } finally {
    await w.stop();
  }
});

test('twenty ready-to-busy flips preserve one physical order across Tail and Mailbox without waiting for turn end', async () => {
  const w = world('live', true);
  const expected: string[] = [];
  try {
    for (let index = 0; index < 20; index += 1) {
      w.busy(false);
      w.busyAtHand(index % 2 === 1);
      const text = `Invented flip ${index}.`;
      const sendId = `invented-flip-${index}`;
      const landed = `${LINE} ${text}`;
      expected.push(landed);
      await w.send.submit(id, { sendId, message: text, origin: AGENT_ORIGIN, notice: true });
      await flush();
      await w.clock.advance(0);
      await flush();
      expect(w.landed).toEqual(expected);
      const record: TailRecord = {
        recordId: sendId + '-record',
        kind: 'user',
        version: { epoch: 1, seq: index + 1 },
        text: landed,
        at: w.clock.now(),
        source: { via: 'transcript', identity: '0123456789abcdef', offset: (index + 1) * 100, length: 100 },
      };
      w.tailRows.push(record);
      for (const listener of w.listeners) listener({ type: 'record', record });
      await flush();
      await w.clock.advance(0);
      await flush();
      w.send.turnLooked(id, 'idle');
      await flush();
      await w.clock.advance(0);
      await flush();
      expect(w.rows.find(row => row.sendId === sendId)?.fate).toBe('delivered');
      await w.clock.advance(1);
    }
    expect(w.upstream.port.requests).toHaveLength(20);
    expect(w.typed).toHaveLength(10);
    expect(w.queuedWords).toHaveLength(10);
    expect(w.landed).toEqual(expected);
  } finally {
    await w.stop();
  }
});
