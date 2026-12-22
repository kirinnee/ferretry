import { expect, test } from 'bun:test';
import { fixedClock } from '@ferretry/kernel/testing';
import { instantFromEpochMs } from '@ferretry/std';
import { SessionQueueService } from '../../../daemon/lib/queue/service.ts';
import {
  defaultQueueCoalesceSettings,
  foldQueue,
  KeyedSerialExecutor,
  parseSessionId,
  planDelivery,
  SendRequestSchema,
  type QueueEvent,
  type QueueRequest,
  type QueuedMessage,
  type SendTarget,
} from '../../../contract/index.ts';

const id = parseSessionId('invented-recipient');
const at = instantFromEpochMs(Date.parse('2026-12-20T00:00:00.000Z'));
const queued = (key: string, retry = false): QueuedMessage & { readonly retryOf?: string } => ({
  v: 1,
  id: key,
  sender: 'agent',
  from: 'invented-sender',
  text: 'Invented rendered words.',
  attachmentIds: [],
  label: 'action',
  lane: 'action',
  enqueuedAt: at,
  state: 'queued',
  stateAt: at,
  revision: 1,
  ...(retry ? { retryOf: 'invented-original' } : {}),
});
const view = { target: { id, mode: 'auto', status: 'running', harness: 'claude', turn: 0 } as SendTarget };

test('retry lineage is in the one durable enqueue and survives a new queue owner before Main accepts it', async () => {
  const events: QueueEvent[] = [];
  const store = {
    messages: async () => foldQueue(events),
    append: async (_id: string, event: QueueEvent) => {
      events.push(event);
    },
  };
  const make = () => new SessionQueueService({ store, clock: fixedClock(), serial: new KeyedSerialExecutor() });
  const request: QueueRequest & { readonly retryOf: string } = {
    id: 'invented-child',
    retryOf: 'invented-original',
    sender: 'agent',
    from: 'invented-sender',
    text: 'Invented rendered words.',
    attachmentIds: ['invented-file'],
  };
  await make().enqueue(id, request);
  const restarted = make();
  expect(await restarted.list(id)).toMatchObject([{ id: 'invented-child', retryOf: 'invented-original' }]);
  expect((await restarted.enqueue(id, request)).created).toBe(false);
  expect(events).toHaveLength(1);
  expect((await restarted.list(id))[0]?.holdUntil).toBeUndefined();
});

test('a retry at the front travels alone rather than being renamed into a combined delivery', () => {
  expect(
    planDelivery([queued('invented-retry', true), queued('invented-other')], view, at, defaultQueueCoalesceSettings),
  ).toEqual({ kind: 'single', message: queued('invented-retry', true) });
});

test('a retry in the middle is a coalescing boundary and cannot be carried by an older batch', () => {
  expect(
    planDelivery(
      [queued('invented-older'), queued('invented-retry', true), queued('invented-younger')],
      view,
      at,
      defaultQueueCoalesceSettings,
    ),
  ).toEqual({ kind: 'single', message: queued('invented-older') });
});

test('retry lineage is never accepted from the public SendRequest body', () => {
  expect(SendRequestSchema.safeParse({ message: 'Invented words.', retryOf: 'invented-original' }).success).toBe(false);
});
