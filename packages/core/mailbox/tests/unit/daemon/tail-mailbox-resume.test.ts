import { expect, test } from 'bun:test';
import { fixedClock } from '@ferretry/kernel/testing';
import { err, ok } from '@ferretry/std';
import {
  foldQueue,
  KeyedSerialExecutor,
  parseSessionId,
  queuedPayloadInstruction,
  type LedgerRecord,
  type QueueEvent,
  type SendSettlement,
} from '../../../contract/index.ts';
import { SessionQueueService } from '../../../daemon/lib/queue/service.ts';
import { buildSendHalf, type SendHalfDeps } from '../../../daemon/send-half.ts';

const id = parseSessionId('invented-ferret');
function world(message = 'Invented queued words.') {
  const clock = fixedClock();
  let current: LedgerRecord | undefined = {
    sendId: 'invented-send',
    owner: 'mailbox',
    untyped: true,
    acceptedAt: clock.now(),
    attemptAt: clock.now(),
    acceptedTurn: 0,
    attempt: 1,
    path: 'direct',
    message,
    matchText: message,
    fate: 'accepted',
    senderKind: 'human',
  };
  let busy = false;
  let stopped = false;
  let crash = false;
  const typed: string[] = [];
  const queued: string[] = [];
  const files: string[] = [];
  const revives: unknown[] = [];
  const ledger = {
    list: async () => (current === undefined ? [] : [current]),
    accept: async () => {
      throw new Error('resume must not accept a second logical send');
    },
    settle: async (_id: string, _sendId: string, patch: SendSettlement) => {
      if (current !== undefined) current = { ...current, ...patch };
      return current;
    },
    revise: async (_id: string, _sendId: string, patch: Partial<LedgerRecord>) => {
      if (current !== undefined) current = { ...current, ...patch };
      return current;
    },
    withdraw: async () => {
      if (current !== undefined) current = { ...current, fate: 'withdrawn' };
      return current;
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
      get: async () => ({ id, state: stopped ? 'stopped' : 'working', mode: 'interactive', harness: 'claude-code' }),
      list: async () => [],
      exclusive: async (_id: string, work: () => Promise<unknown>) => await mutation.run(id, work),
      resume: async () => {
        revives.push(true);
        return err({ reason: 'must not revive' });
      },
      turns: async () => ({
        writeQueued: async (sendId: string, text: string) => {
          files.push(text);
          return `/invented/queued-${sendId}.md`;
        },
      }),
      harness: async () => ({
        observe: async () => ok({ alive: !stopped, dead: stopped, promptReady: !busy, activeWork: busy }),
        deliver: async ({ text, beforeWrite }: { text: string; beforeWrite?: () => Promise<void> }) => {
          if (busy) return err({ refused: 'not_ready', why: 'busy' });
          await beforeWrite?.();
          expect(current?.untyped).not.toBe(true);
          typed.push(text);
          if (crash) throw new Error('invented crash after bytes');
          return ok({});
        },
        queue: async (text: string) => {
          expect(current?.untyped).not.toBe(true);
          expect(current?.matchText).toBe(text);
          queued.push(text);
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
  } as unknown as SendHalfDeps);
  return {
    send,
    typed,
    queued,
    files,
    revives,
    current: () => current,
    change: (patch: Partial<LedgerRecord>) => {
      current = { ...current!, ...patch };
    },
    busy: () => {
      busy = true;
    },
    stopped: () => {
      stopped = true;
    },
    crash: () => {
      crash = true;
    },
  };
}

test('a refused Tail row resumes the original never-typed Mailbox id and marks it before bytes', async () => {
  const w = world();
  await w.send.resumeMailbox(id, 'invented-send');
  expect(w.typed).toEqual(['Invented queued words.']);
  expect(w.current()?.sendId).toBe('invented-send');
  expect(w.current()?.owner).toBe('mailbox');
  expect(w.current()?.untyped).not.toBe(true);
  await w.send.stop();
});

test('a ready-to-busy refusal queues a long message now, with its actual pointer reserved before bytes', async () => {
  const message = 'Invented long queued words.\n'.repeat(2000);
  const w = world(message);
  w.busy();
  await w.send.resumeMailbox(id, 'invented-send');
  const pointer = queuedPayloadInstruction('/invented/queued-invented-send.md');
  expect(w.typed).toEqual([]);
  expect(w.queued).toEqual([pointer]);
  expect(w.files).toEqual([message]);
  expect(w.current()?.matchText).toBe(pointer);
  expect(w.current()?.path).toBe('native-file');
  await w.send.stop();
});

test('two racing resumes of the same row type it once', async () => {
  const w = world();
  await Promise.all([w.send.resumeMailbox(id, 'invented-send'), w.send.resumeMailbox(id, 'invented-send')]);
  expect(w.typed).toHaveLength(1);
  await w.send.stop();
});

test('a crash after bytes leaves no permission for a second resume', async () => {
  const w = world();
  w.crash();
  await w.send.resumeMailbox(id, 'invented-send').catch(() => undefined);
  await w.send.resumeMailbox(id, 'invented-send').catch(() => undefined);
  expect(w.typed).toHaveLength(1);
  expect(w.current()?.untyped).not.toBe(true);
  await w.send.stop();
});

test('resuming preserves an already rendered sender banner instead of rendering it twice', async () => {
  const message = 'Invented Sender says: Invented words.';
  const w = world(message);
  w.change({ senderKind: 'agent', from: 'invented-sender', fromName: 'Invented Sender' });
  await w.send.resumeMailbox(id, 'invented-send');
  expect(w.typed).toEqual([message]);
  await w.send.stop();
});

for (const patch of [{ owner: 'tail' as const }, { fate: 'delivered' as const }, { untyped: undefined }])
  test(`an ineligible row grants no physical resume: ${JSON.stringify(patch)}`, async () => {
    const w = world();
    w.change(patch);
    await w.send.resumeMailbox(id, 'invented-send');
    expect(w.typed).toEqual([]);
    expect(w.queued).toEqual([]);
    await w.send.stop();
  });

test('a stopped ferret is never revived by an internal resume of an earlier human message', async () => {
  const w = world();
  w.stopped();
  await w.send.resumeMailbox(id, 'invented-send');
  expect(w.revives).toEqual([]);
  expect(w.typed).toEqual([]);
  await w.send.stop();
});
