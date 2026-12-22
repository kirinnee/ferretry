/**
 * THE WHOLE CHAIN OF ONE CODEX PROTOCOL SEND WHOSE ANSWER IS LOST: Codex's real send part, the real Mailbox (admission, attempt ledger,
 * projection, restart), Codex's real transcript reader, and the words the chat shows. Only the Codex server and the Tail's transport are
 * invented; that the pinned server writes our client id into its rollout is measured by the Codex SIT (M15).
 */
import { expect, test } from 'bun:test';
import type { TailRecord } from '@ferretry/core-ferrets/contract';
import { ferretId } from '@ferretry/core-ferrets/contract/testing';
import { sendRecordView } from '@ferretry/core-mailbox/contract';
import type { CodexRequestResult } from '../../../../codex/contract/link.ts';
import { injectPart } from '../../../../codex/daemon/harness/parts/inject.ts';
import { emptyView, reduce } from '../../../../codex/daemon/lib/app-server/view.ts';
import { createCodexTranslator } from '../../../../codex/tail/lib/translator.ts';
import { parseLedgerSendRecord } from '../../../app/chat/send-ledger.ts';
import { sendReceipt } from '../../../app/chat/send-receipt-model.ts';
import { tailDeliveryWorld } from '../../support/tail-delivery-world.ts';

const WORDS = 'Invented words whose answer is lost.';

/** A Codex server that takes the message and whose answer to `lost` never arrives. */
function codexServer(lost: 'thread/queue/add' | 'thread/queue/start') {
  const taken: { key: string; text: string }[] = [];
  const calls: string[] = [];
  const view = reduce(emptyView, { type: 'thread-status', threadId: 'thread-demo', status: 'idle', flags: [] });
  const answer = (method: string, params: unknown): CodexRequestResult => {
    calls.push(method);
    if (method === 'thread/queue/add') {
      const { clientUserMessageId: key, input } = params as {
        clientUserMessageId: string;
        input: readonly { text: string }[];
      };
      taken.push({ key, text: input[0]!.text });
      if (method === lost) return { ok: false, reason: 'timeout', method };
      return { ok: true, result: { queuedSubmission: { id: 'queue-demo', clientUserMessageId: key } } };
    }
    if (method === lost) return { ok: false, reason: 'timeout', method };
    // The item left the queue, and its turn is not in the history yet: neither proves anything.
    if (method === 'thread/queue/list') return { ok: true, result: { data: [], nextCursor: null } };
    if (method === 'thread/read') return { ok: true, result: { thread: { id: 'thread-demo', turns: [] } } };
    throw new Error(`unexpected ${method}`);
  };
  const part = injectPart({
    options: {
      protocol: {
        threads: {
          thread: async () => ({
            threadId: 'thread-demo',
            view: () => view,
            link: {
              state: 'ready',
              events: async function* () {},
              stop: async () => {},
              request: async (method: string, params: unknown) => answer(method, params),
            },
          }),
        },
      },
    },
    kernel: {
      state: { read: async () => ({ ok: true, value: { channel: 'protocol' } }) },
      clock: { after: () => () => {}, sleep: async () => {} },
      log: { warn: () => {} },
    },
  } as unknown as Parameters<typeof injectPart>[0]);
  return {
    taken,
    calls,
    send: async (text: string) => await part.sendProtocol!(ferretId('tail-demo'), text),
    /** The line Codex writes when the turn records the message, read by the real transcript reader. */
    shown: (at: string): TailRecord => {
      const { key, text } = taken[0]!;
      const line = `${JSON.stringify({
        timestamp: at,
        type: 'event_msg',
        payload: {
          type: 'item_completed',
          turn_id: 'turn-demo',
          item: { type: 'UserMessage', id: 'user-demo', client_id: key, content: [{ type: 'text', text }] },
        },
      })}\n`;
      const bytes = new TextEncoder().encode(line);
      const read = createCodexTranslator().translate({
        input: { source: 'transcript', file: 'invented-rollout', from: 0, bytes },
      });
      const record = read.records.find(candidate => candidate.kind === 'user')!;
      const proof = read.proofs.find(candidate => candidate.recordId === record.recordId)!;
      return {
        ...record,
        version: { epoch: 1, seq: 1 },
        source: { via: 'transcript', identity: '0123456789abcdef', offset: 0, length: bytes.length },
        sent: { key: proof.key, via: proof.via },
      } as TailRecord;
    },
  };
}

// The Tail host's window is there empty for a moment, then filled: the message may be in it at the first look, or come right after it.
for (const window of ['filled', 'still empty'] as const)
  test(`a message shown while the daemon was down is delivered by itself, the Tail window ${window} at the first look`, async () => {
    const codex = codexServer('thread/queue/add');
    const w = tailDeliveryWorld({ protocol: codex.send });
    const name = async () =>
      sendReceipt(parseLedgerSendRecord(JSON.parse(JSON.stringify(sendRecordView((await w.rows())[0]!))))!).name;
    try {
      await w.submit('invented-lost', WORDS);
      await w.drain();
      w.follow(false);
      await w.restart();
      const shown = codex.shown(String(w.clock.now()));
      if (window === 'filled') await w.publish(shown);
      expect(await name()).toBe('Not sure it arrived');
      w.follow(true);
      await w.clock.advance(5_000);
      await w.drain();
      if (window === 'still empty') await w.publish(shown);
      expect(await name()).toBe('Delivered');
      expect(codex.taken).toHaveLength(1);
    } finally {
      await w.stop();
    }
  });

for (const lost of ['thread/queue/add', 'thread/queue/start'] as const)
  test(`a lost ${lost} answer: not sure it arrived, then delivered by itself, never sent twice`, async () => {
    const codex = codexServer(lost);
    const w = tailDeliveryWorld({ protocol: codex.send });
    const chat = async () => {
      const rows = await w.rows();
      expect(rows).toHaveLength(1);
      return sendReceipt(parseLedgerSendRecord(JSON.parse(JSON.stringify(sendRecordView(rows[0]!))))!);
    };
    try {
      await w.submit('invented-lost', WORDS);
      await w.drain();
      const unsure = await chat();
      expect(unsure).toMatchObject({
        kind: 'unconfirmed',
        name: 'Not sure it arrived',
        chip: 'not sure it arrived',
        detail: 'not sure it arrived — the agent has not shown it; it may still have landed',
      });

      // Time, a restart of the daemon and the same request handed over again: nothing sends it a second time.
      await w.clock.advance(600_000);
      await w.restart();
      await w.repeatPhysical(w.requests[0]!);
      await w.drain();
      expect((await chat()).name).toBe('Not sure it arrived');
      expect(codex.taken).toHaveLength(1);

      await w.publish(codex.shown(String(w.clock.now())));
      expect(await chat()).toMatchObject({ kind: 'delivered', name: 'Delivered' });

      await w.clock.advance(600_000);
      await w.restart();
      expect((await chat()).name).toBe('Delivered');
      expect(codex.taken.map(item => item.text)).toEqual([expect.stringContaining(WORDS)]);
      expect(codex.calls.filter(method => method === 'thread/queue/add')).toHaveLength(1);
      expect(w.physicalEvents).toEqual([]);
    } finally {
      await w.stop();
    }
  });
