import { expect, test } from 'bun:test';
import { fixedClock } from '@ferretry/kernel/testing';
import { ok } from '@ferretry/std';
import { AGENT_ORIGIN } from '@ferretry/core-ferrets/contract';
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

const id = parseSessionId('invented-recipient');
function world(mode: 'take' | 'defer' | 'pass' | 'absent') {
  const clock = fixedClock();
  const rows: LedgerRecord[] = [];
  const documents: string[] = [];
  const typed: string[] = [];
  const offered: LedgerRecord[] = [];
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
    revise: async () => undefined,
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
  const send = buildSendHalf({
    kernel: {
      clock,
      log: { info: () => {}, warn: () => {}, error: () => {} },
      redaction: {
        read: async (read: (scope: { text: (text: string) => string }) => unknown) =>
          await read({ text: text => text }),
      },
    },
    ferrets: {
      get: async () => ({ id, state: 'working', mode: 'interactive', harness: 'codex' }),
      list: async () => [],
      exclusive: async (_id: string, work: () => Promise<unknown>) => await mutation.run(id, work),
      turns: async () => ({
        write: async ({ document }: { document: string }) => {
          documents.push(document);
          return { turn: 1, file: '/invented/turn-001.md' };
        },
      }),
      harness: async () => ({
        observe: async () => ok({ alive: true, dead: false, promptReady: true, activeWork: false }),
        deliver: async ({ text }: { text: string }) => {
          typed.push(text);
          return ok({});
        },
        queue: async () => ok('held'),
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
    ...(mode === 'absent' ? {} : { tail }),
  } as unknown as SendHalfDeps);
  return { send, rows, documents, typed, offered };
}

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
      message,
      matchText: message,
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
      expect(w.documents).toEqual([`${message}\n`]);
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
      message: 'Invented words.',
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
