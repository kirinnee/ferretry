import { describe, expect, test } from 'bun:test';
import { InstantSchema } from '@ferretry/std';
import { conversationEntries, type ChatLogRow } from '../../../../app/chat/conversation-rows.ts';
import { drawConversation, emptyDrawMemory } from '../../../../app/chat/conversation-draw.ts';
import type { HeldDraft } from '../../../../app/chat/reply-draft.ts';
import type { LedgerSendRecord } from '../../../../app/chat/send-ledger.ts';

const at = InstantSchema.parse('2026-12-20T18:00:00.000Z');
const now = Date.parse(at);
const user: ChatLogRow = { id: 'u1', version: { epoch: 1, seq: 1 }, kind: 'user', text: 'Invented question', at };
const final: ChatLogRow = {
  id: 'a1',
  version: { epoch: 1, seq: 2 },
  kind: 'assistant-text',
  text: 'Invented answer with more words.',
  at,
};
const draft = { id: 'd1', text: 'Invented answer', after: { epoch: 1, seq: 1 } };
const send: LedgerSendRecord = {
  sendId: 's1',
  acceptedAt: at,
  message: 'Invented question',
  attachmentIds: [],
  fate: 'accepted',
  path: 'direct',
};

describe('the log, draft and send ledger meet in one draw', () => {
  test('a final row arriving before the first draft frame covers it immediately', () => {
    const entries = conversationEntries([user, final]);
    const drawn = drawConversation(entries, [], draft, emptyDrawMemory(), now);
    expect(drawn.entries.map(row => row.id)).toEqual(['u1', 'a1']);
    expect(drawn.entries[1]?.speechId).toBe('draft:d1');
  });

  test('500 seeded channel interleavings never draw the same question or reply twice', () => {
    let seed = 0x5177;
    const random = (): number => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed;
    };
    for (let run = 0; run < 500; run++) {
      let rows: readonly ChatLogRow[] = [];
      let held: HeldDraft | null = null;
      let sends: readonly LedgerSendRecord[] = [];
      let memory = emptyDrawMemory();
      const channels = [
        [
          () => {
            rows = [user];
          },
          () => {
            rows = [user, final];
          },
        ],
        [
          () => {
            held = draft;
          },
          () => {
            held = { ...draft, ended: true, endedAt: now };
          },
        ],
        [
          () => {
            sends = [send];
          },
          () => {
            sends = [{ ...send, fate: 'delivered', evidence: { key: 'proof', observedAt: at } }];
          },
        ],
      ];
      while (channels.some(channel => channel.length > 0)) {
        const available = channels.filter(channel => channel.length > 0);
        available[random() % available.length]!.shift()!();
        const drawn = drawConversation(conversationEntries(rows), sends, held, memory, now);
        memory = drawn.memory;
        expect(drawn.entries.filter(row => row.text === 'Invented question')).toHaveLength(
          rows.length > 0 || sends.length > 0 ? 1 : 0,
        );
        expect(drawn.entries.filter(row => row.kind === 'assistant').length).toBeLessThanOrEqual(1);
        if (rows.includes(final) && held !== null)
          expect(drawn.entries.find(row => row.id === 'a1')?.speechId).toBe('draft:d1');
      }
    }
  });

  test('an older block arriving late cannot cover the next block with the same first words', () => {
    const next = { id: 'd2', text: 'Invented answer', after: { epoch: 1, seq: 2 } };
    const started = drawConversation(conversationEntries([user]), [], next, emptyDrawMemory(), now);
    const olderArrived = drawConversation(conversationEntries([user, final]), [], next, started.memory, now);
    expect(olderArrived.entries.map(row => row.id)).toEqual(['u1', 'a1', 'draft:d2']);
    expect(olderArrived.entries.find(row => row.id === 'a1')?.speechId).toBeUndefined();
  });

  test('a host epoch after the sampled boundary can finish a draft', () => {
    const newEpoch = { ...final, version: { epoch: 2, seq: 1 } };
    const drawn = drawConversation(conversationEntries([user, newEpoch]), [], draft, emptyDrawMemory(), now);
    expect(drawn.entries.map(row => row.id)).toEqual(['u1', 'a1']);
    expect(drawn.entries[1]?.speechId).toBe('draft:d1');
  });
});
