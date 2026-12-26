import { expect, test } from 'bun:test';
import { drawConversation, emptyDrawMemory } from '../../../../app/chat/conversation-draw.ts';
import { joinQueue } from '../../../../app/queue/send-queue.ts';
import type { LedgerSendRecord } from '../../../../app/chat/send-ledger.ts';
import { hideWaiting } from '../../../../app/chat/waiting-fold.ts';
import type { TranscriptEntry } from '../../../../app/chat/transcript-entries.ts';

const T0 = Date.parse('2026-12-17T10:00:00.000Z');
const iso = (o: number): string => new Date(T0 + o).toISOString();
const old: TranscriptEntry = { id: 'old', kind: 'user', text: 'old', at: T0 - 60_000 };
const reply: TranscriptEntry = { id: 'busy-work', kind: 'tool', text: 'work', at: T0 - 1_000 };
const base: LedgerSendRecord = {
  sendId: 'stream-1:3',
  acceptedAt: iso(0),
  message: '(voice) check the logs',
  attachmentIds: [],
  fate: 'accepted',
  path: 'direct',
};
const qmsg = (over: Record<string, unknown> = {}) =>
  ({
    v: 1,
    id: 'stream-1:3',
    sender: 'human',
    by: { kind: 'owner' },
    text: '(voice) check the logs',
    attachmentIds: [],
    enqueuedAt: iso(0),
    state: 'queued',
    stateAt: iso(0),
    revision: 1,
    waitReason: 'busy',
    ...over,
  }) as never;
const show = (label: string, ledger: LedgerSendRecord[], queue: unknown[]) => {
  const records = joinQueue(ledger, queue as never);
  const drawn = drawConversation([old, reply], records, null, emptyDrawMemory(), T0 + 5_000).entries;
  const shown = hideWaiting(drawn);
  console.log(`PROBE ${label}: drawn=${drawn.map(e => e.id).join(',')} | shown=${shown.map(e => e.id).join(',')}`);
};
test('probe', () => {
  show('1 first moment (direct accepted)', [base], []);
  show('2 queued ledger + queue busy', [{ ...base, fate: 'queued', path: 'native-inline', held: true }], [qmsg()]);
  show('3 accepted ledger + queue busy', [base], [qmsg()]);
  show('4 queue only (no ledger)', [], [qmsg()]);
  show('5 harness own queue (ledger queued, queue delivered-ish typing)', [{ ...base, fate: 'queued', path: 'native-inline', held: true }], [qmsg({ state: 'typing', waitReason: undefined })]);
  show('6 queue only, sender daemon', [], [qmsg({ sender: 'daemon', by: { kind: 'ferretry' } })]);
  show('7 queue only, by owner feature voice', [], [qmsg({ by: { kind: 'owner', feature: 'Voice' } })]);
  show('8 delivered', [{ ...base, fate: 'delivered', fateAt: iso(3_000), evidence: { key: 'echoB', observedAt: iso(3_000) } }], [qmsg({ state: 'delivered' })]);
  expect(true).toBe(true);
});
