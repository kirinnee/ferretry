import { expect, test } from 'bun:test';
import type { FerretsApi } from '@ferretry/core-ferrets/contract';
import { instantFromEpochMs } from '@ferretry/std';
import {
  parseSessionId,
  type ClaudeChannel,
  type LedgerRecord,
  type SendLedger,
  type SendSettlement,
} from '../../../contract/index.ts';
import { nativePublication } from '../../../daemon/lib/attempts/native-publication.ts';
import type { SendEntry } from '../../../daemon/lib/attempts/rules.ts';

function world(harness = 'claude-code', available = true) {
  const ferret = parseSessionId('invented-recipient');
  const at = instantFromEpochMs(1_800_000_000_000);
  let row: LedgerRecord = {
    sendId: 'invented-batch',
    owner: 'tail',
    message: 'Invented rendered words.',
    acceptedAt: at,
    acceptedTurn: 0,
    path: 'channel',
    fate: 'accepted',
    senderKind: 'agent',
    from: 'invented-sender',
    batch: [
      { queueId: 'invented-first', from: 'invented-sender' },
      { queueId: 'invented-second', from: 'invented-other' },
    ],
  };
  const trace: string[] = [];
  const notices: Array<{ readonly sender: string; readonly sendId: string; readonly dedupeId?: string }> = [];
  const corrections: typeof notices = [];
  const patches: SendSettlement[] = [];
  const ledger = {
    list: async () => [row],
    settle: async (_id: string, _send: string, patch: SendSettlement) => {
      patches.push(patch);
      trace.push(`write ${patch.fate ?? 'metadata'}`);
      row = { ...row, ...patch };
      return row;
    },
  } as unknown as SendLedger;
  const publisher = nativePublication({
    ledger,
    ferrets: { get: async () => (available ? { harness } : undefined) } as unknown as Pick<FerretsApi, 'get'>,
    claude: {
      received: () => {
        trace.push('received');
      },
      markBroken: () => {
        trace.push('broken');
      },
    } as unknown as ClaudeChannel,
    notify: async (sender, _recipient, record, dedupeId) => {
      trace.push(`notice ${sender} ${record.sendId}`);
      notices.push({ sender, sendId: record.sendId, ...(dedupeId === undefined ? {} : { dedupeId }) });
    },
    arrived: async (sender, _recipient, record, dedupeId) => {
      corrections.push({ sender, sendId: record.sendId, ...(dedupeId === undefined ? {} : { dedupeId }) });
    },
  });
  const entry = (
    phase: 'proven' | 'unconfirmed',
    channel: 'mcp-channel' | 'app-server' = 'mcp-channel',
  ): SendEntry => ({
    sendId: row.sendId,
    order: [channel],
    attempts: [
      {
        n: 1,
        at,
        phase,
        channel,
        ...(phase === 'proven' ? { key: 'invented-native-key', recordId: 'invented-canonical' } : {}),
      },
    ],
  });
  const context = { aliases: () => ['invented-native-key'], returnRefused: async () => false };
  return {
    ferret,
    publisher,
    entry,
    context,
    trace,
    patches,
    notices,
    corrections,
    row: () => row,
    change: (patch: Partial<LedgerRecord>) => {
      row = { ...row, ...patch };
    },
  };
}

test('native publication uses only the committed canonical id and clears the MCP outbox after the public write', async () => {
  const w = world();
  expect(await w.publisher.project(w.ferret, w.entry('proven'), w.context)).toBe(true);
  expect(w.row()).toMatchObject({
    fate: 'delivered',
    evidence: { key: 'invented-canonical', tier: 'queue-file-id' },
    evidenceAliases: ['invented-native-key'],
  });
  expect(w.trace).toEqual(['write delivered', 'received']);
  await w.publisher.alias(w.ferret, { recordId: 'invented-canonical', key: 'invented-late-key', via: 'transcript' });
  const writes = w.patches.length;
  await w.publisher.alias(w.ferret, { recordId: 'invented-canonical', key: 'invented-late-key', via: 'transcript' });
  expect(w.patches).toHaveLength(writes);
});

test('a disappeared receipt owner grants no delivered fate and does not clear the channel', async () => {
  const w = world('claude-code', false);
  await expect(w.publisher.project(w.ferret, w.entry('proven'), w.context)).rejects.toThrow('canonical receipt owner');
  expect(w.row().fate).toBe('accepted');
  expect(w.trace).toEqual([]);
});

test('the actual Claude plugin key publishes evidence with its recorded family', async () => {
  const w = world('claude-code');
  await w.publisher.project(w.ferret, w.entry('proven'), w.context);
  expect(w.row().evidence?.harness).toBe('claude');
});

test('each sender failure retains its original batch-member id in the existing deduplicated notifier', async () => {
  const w = world();
  await w.publisher.project(w.ferret, w.entry('unconfirmed'), w.context);
  expect(w.trace.filter(value => value.startsWith('notice'))).toEqual([
    'notice invented-sender invented-first',
    'notice invented-other invented-second',
  ]);
  expect(w.row().noticesOwed).toBeUndefined();
  const notices = w.trace.filter(value => value.startsWith('notice')).length;
  await w.publisher.project(w.ferret, w.entry('unconfirmed'), w.context);
  expect(w.trace.filter(value => value.startsWith('notice'))).toHaveLength(notices);
});

test('an app-server proof never clears or marks the unrelated MCP channel', async () => {
  const w = world('codex');
  await w.publisher.project(w.ferret, w.entry('proven', 'app-server'), w.context);
  expect(w.row().evidence?.kind).toBe('response_item');
  expect(w.trace).toEqual(['write delivered']);
});

test('a retried batch keeps its attribution but each notice names the new child and has a new stable dedupe id', async () => {
  const w = world();
  w.change({ retryOf: 'invented-parent' });
  await w.publisher.project(w.ferret, w.entry('unconfirmed'), w.context);
  expect(w.notices).toEqual([
    {
      sender: 'invented-sender',
      sendId: 'invented-batch',
      dedupeId: JSON.stringify(['invented-batch', 'invented-first']),
    },
    {
      sender: 'invented-other',
      sendId: 'invented-batch',
      dedupeId: JSON.stringify(['invented-batch', 'invented-second']),
    },
  ]);
  expect(w.row().batch).toEqual([
    { queueId: 'invented-first', from: 'invented-sender' },
    { queueId: 'invented-second', from: 'invented-other' },
  ]);
  await w.publisher.project(w.ferret, w.entry('unconfirmed'), w.context);
  expect(w.notices).toHaveLength(2);
  // It arrived after all: each is corrected under the very names its failure notice had.
  await w.publisher.project(w.ferret, w.entry('proven'), w.context);
  expect(w.corrections).toEqual(w.notices);
});

test('a batch that arrived after all corrects each sender under its own message id', async () => {
  const w = world();
  await w.publisher.project(w.ferret, w.entry('unconfirmed'), w.context);
  await w.publisher.project(w.ferret, w.entry('proven'), w.context);
  expect(w.corrections).toEqual([
    { sender: 'invented-sender', sendId: 'invented-first' },
    { sender: 'invented-other', sendId: 'invented-second' },
  ]);
});
