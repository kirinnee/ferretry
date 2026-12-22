import { expect, test } from 'bun:test';
import { link } from '@ferretry/kernel/host';
import type { BusClosed } from '@ferretry/kernel/contract/bus';
import type { AttemptResult, TailDeliveryRequest } from '@ferretry/core-ferrets/contract';
import { ferretId } from '@ferretry/core-ferrets/contract/testing';
import { createClaudeTranslator } from '../../../../../plugins/claude-code/tail/index.ts';
import { createTailDelivery } from '../../../daemon/tail-delivery.ts';

class Port implements link.ForwardTransport {
  readonly sent: unknown[] = [];
  private readonly listeners = new Set<(frame: unknown) => void>();
  send(frame: unknown): 'sent' {
    this.sent.push(frame);
    return 'sent';
  }
  onFrame(listener: (frame: unknown) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
  onDrain(_listener: () => void): () => void {
    return () => {};
  }
  onClosed(_listener: (closed: BusClosed) => void): () => void {
    return () => {};
  }
  close(): void {}
  hear(frame: unknown): void {
    for (const listener of this.listeners) listener(frame);
  }
}

for (const claim of ['poll', 'last-look', 'withdraw-race'] as const)
  test(`the ${claim} acknowledgement keeps Claude's exact native key through the real link forwarder`, async () => {
    const inner = new Port();
    const outer = new Port();
    const forwarder = new link.Forwarder('invented-host', inner, outer, { incarnation: 'boot', connection: 1 });
    const original: TailDeliveryRequest = {
      ferretId: ferretId('invented-ferret'),
      sendId: 'invented-origin/send-42',
      n: 1,
      channel: 'mcp-channel',
      text: 'Invented linked words.',
    };
    inner.hear({
      t: 'req',
      id: 'invented-exchange',
      caller: 'ferrets',
      method: 'tails.send',
      body: original,
      deadlineMs: 2000,
    });
    const forwarded = outer.sent[0] as { readonly id: string; readonly body: TailDeliveryRequest };
    expect(forwarded.id).toBe('invented-host.boot/invented-exchange');
    expect(forwarded.body.sendId).toBe(original.sendId);
    let pushed: { sendId: string; text: string } | undefined;
    let looks = 0;
    const delivery = createTailDelivery({
      ferrets: {},
      sleep: async () => {},
      claimWaitMs: 200,
      claude: {
        connected: () => true,
        push: (_ferret, message) => {
          pushed = message;
        },
        claimedAt: () => (++looks >= (claim === 'poll' ? 1 : claim === 'last-look' ? 3 : 99) ? 1 : undefined),
        withdraw: () => 'claimed',
      },
    });
    const answer = await delivery.deliver(forwarded.body);
    expect(answer).toEqual({ result: 'acked', key: original.sendId });
    const emitted = pushed!;
    const bytes = new TextEncoder().encode(
      `${JSON.stringify({
        type: 'user',
        uuid: 'invented-claude-record',
        timestamp: '2026-12-20T00:00:00.000Z',
        origin: { kind: 'channel', server: 'ferretry' },
        isMeta: true,
        message: {
          role: 'user',
          content: `<channel source="ferretry" send_id="${emitted.sendId}">\n${emitted.text}\n</channel>`,
        },
      })}\n`,
    );
    const translated = await createClaudeTranslator().translate({
      input: { source: 'transcript', bytes, from: 0, file: '/invented/claude.jsonl' },
    });
    // The runtime stores this SAME-BATCH proof as record.sent; its producer tests prove that assignment and masking.
    expect(translated.proofs).toEqual([
      { key: original.sendId, recordId: 'invented-claude-record', via: 'transcript' },
    ]);
    expect(answer.result === 'acked' && answer.key).toBe(translated.proofs[0]?.key);
    outer.hear({ t: 'res', id: forwarded.id, caller: 'ferrets', result: { ok: true, value: answer }, replayed: false });
    const returned = inner.sent[0] as { readonly id: string; readonly result: { readonly value: AttemptResult } };
    expect(returned.id).toBe('invented-exchange');
    expect(returned.result.value).toEqual(answer);
    expect(forwarder.crossing).toBe('invented-host.boot');
  });
