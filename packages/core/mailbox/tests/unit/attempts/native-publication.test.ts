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

function world() {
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
    ferrets: { get: async () => ({ harness: 'claude' }) } as unknown as Pick<FerretsApi, 'get'>,
    claude: {
      received: () => {
        trace.push('received');
      },
      markBroken: () => {
        trace.push('broken');
      },
    } as unknown as ClaudeChannel,
    notify: async (sender, _recipient, record) => {
      trace.push(`notice ${sender} ${record.sendId}`);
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
  return { ferret, publisher, entry, context, trace, patches, row: () => row };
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
  const w = world();
  await w.publisher.project(w.ferret, w.entry('proven', 'app-server'), w.context);
  expect(w.row().evidence?.kind).toBe('response_item');
  expect(w.trace).toEqual(['write delivered']);
});
