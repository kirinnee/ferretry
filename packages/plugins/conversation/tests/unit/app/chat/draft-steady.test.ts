import { describe, expect, test } from 'bun:test';
import { InstantSchema } from '@ferretry/std';
import { drawConversation, emptyDrawMemory } from '../../../../app/chat/conversation-draw.ts';
import { type ChatLogRow, conversationEntries } from '../../../../app/chat/conversation-rows.ts';
import { DRAFT_LINGER_MS, type HeldDraft } from '../../../../app/chat/reply-draft.ts';
import type { LedgerSendRecord } from '../../../../app/chat/send-ledger.ts';

/**
 * TEXT ONCE SHOWN STAYS UNTIL ITS FINAL FORM REPLACES IT, in the same place (the owner's flicker, 2026-12-22). Each test
 * draws one turn step by step, as the draft stream and the transcript bring it, and counts what a reader would see leave.
 */
const at = InstantSchema.parse('2026-12-22T18:00:00.000Z');
const T0 = Date.parse(at);
const v = (seq: number) => ({ epoch: 1, seq });
const question: ChatLogRow = { id: 'u1', version: v(1), kind: 'user', text: 'Look at the workspace', at };
const said = (seq: number, text: string): ChatLogRow => ({
  id: `a${seq}`,
  version: v(seq),
  kind: 'assistant-text',
  text,
  at,
});
const first = 'I will read the turn file first.';
const second = 'The folder holds nine repos.';

const reader = () => {
  let memory = emptyDrawMemory();
  return (rows: readonly ChatLogRow[], draft: HeldDraft | null, now = T0, sends: readonly LedgerSendRecord[] = []) => {
    const drawn = drawConversation(conversationEntries(rows), sends, draft, memory, now);
    memory = drawn.memory;
    return drawn.entries.map(entry => `${entry.kind === 'ledger' ? 'user' : entry.kind}: ${entry.text}`);
  };
};

describe('a reply block whose own message is late', () => {
  const blockA: HeldDraft = { id: 't:0', turn: 't', text: first, after: v(1) };
  const blockB: HeldDraft = { id: 't:1', turn: 't', text: 'The folder', after: v(1) };

  test('stays above the next block until its message takes its place', () => {
    const draw = reader();
    expect(draw([question], blockA)).toEqual(['user: Look at the workspace', `assistant: ${first}`]);
    const both = ['user: Look at the workspace', `assistant: ${first}`, 'assistant: The folder'];
    expect(draw([question], blockB, T0 + 200)).toEqual(both);
    expect(draw([question, said(2, first)], blockB, T0 + 400)).toEqual(both);
    expect(draw([question, said(2, first), said(3, second)], blockB, T0 + 600)).toEqual([
      ...both.slice(0, 2),
      `assistant: ${second}`,
    ]);
  });

  test('goes after the linger when no message ever comes, or when a newer reply could not be matched to it', () => {
    const late = reader();
    late([question], blockA);
    late([question], blockB, T0 + 200);
    expect(late([question], blockB, T0 + 200 + DRAFT_LINGER_MS)).toEqual([
      'user: Look at the workspace',
      'assistant: The folder',
    ]);
    const reworded = reader();
    reworded([question], blockA);
    reworded([question], blockB, T0 + 200);
    expect(reworded([question, said(2, 'Something else entirely.')], blockB, T0 + 400)).toEqual([
      'user: Look at the workspace',
      'assistant: Something else entirely.',
      'assistant: The folder',
    ]);
  });

  test('is not carried into another turn', () => {
    const draw = reader();
    draw([question], blockA);
    const next: HeldDraft = { id: 'n:0', turn: 'n', text: 'New turn', after: v(1) };
    expect(draw([question], next, T0 + 200)).toEqual(['user: Look at the workspace', 'assistant: New turn']);
  });
});

test("an ended draft stays while the only newer reply is an earlier block's", () => {
  const draw = reader();
  const earlier = said(2, first);
  // The earlier block landed after the boundary this draft was sampled at, and the chat already shows it.
  const growing: HeldDraft = { id: 't:1', turn: 't', text: second, after: v(1) };
  const shown = ['user: Look at the workspace', `assistant: ${first}`, `assistant: ${second}`];
  expect(draw([question, earlier], growing)).toEqual(shown);
  expect(draw([question, earlier], { ...growing, ended: true, endedAt: T0 + 100 }, T0 + 100)).toEqual(shown);
  expect(draw([question, earlier, said(3, second)], { ...growing, ended: true, endedAt: T0 + 100 }, T0 + 170)).toEqual(
    shown,
  );
});

test("the first live line of a turn is drawn under the person's own message, before the transcript holds it", () => {
  const draw = reader();
  const sent: LedgerSendRecord = {
    sendId: 's1',
    acceptedAt: at,
    message: 'Look at the workspace',
    attachmentIds: [],
    fate: 'accepted',
    path: 'direct',
  };
  const proved: LedgerSendRecord = { ...sent, fate: 'delivered', fateAt: at, evidence: { key: 'k', observedAt: at } };
  const line: HeldDraft = { id: 't:0', turn: 't', text: 'I will read' };
  expect(draw([], null, T0, [sent])).toEqual(['user: Look at the workspace']);
  expect(draw([], null, T0 + 300, [proved])).toEqual(['user: Look at the workspace']);
  expect(draw([], line, T0 + 1_000, [proved])).toEqual(['user: Look at the workspace', 'assistant: I will read']);
  expect(draw([question, said(2, first)], line, T0 + 5_000, [proved])).toEqual([
    'user: Look at the workspace',
    `assistant: ${first}`,
  ]);
});

test('a message whose Markdown the terminal draws away still takes its draft in the same draw', () => {
  const draw = reader();
  const cases = [
    ['See the reply guide for the list.', 'See [the reply guide](https://example.com/a/long/path) for the list.'],
    ['ls -la\n\nThat lists it.', '```sh\nls -la\n```\n\nThat lists it.'],
  ] as const;
  for (const [index, [drawnText, written]] of cases.entries()) {
    const draft: HeldDraft = { id: `m:${index}`, turn: `m${index}`, text: drawnText, after: v(1) };
    draw([question], draft);
    expect(draw([question, said(index + 2, written)], draft)).toEqual([
      'user: Look at the workspace',
      `assistant: ${written}`,
    ]);
  }
});
