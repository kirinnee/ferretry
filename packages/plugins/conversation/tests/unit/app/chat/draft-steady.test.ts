import { describe, expect, test } from 'bun:test';
import { InstantSchema } from '@ferretry/std';
import { createReader } from '../../../../../voice/contract/index.ts';
import { splitVoice } from '../../../../contract/index.ts';
import { drawConversation, emptyDrawMemory } from '../../../../app/chat/conversation-draw.ts';
import { type ChatLogRow, conversationEntries } from '../../../../app/chat/conversation-rows.ts';
import { DRAFT_LINGER_MS, type HeldDraft } from '../../../../app/chat/reply-draft.ts';
import { rowSlotEntry } from '../../../../app/chat/row-slots.tsx';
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

test('an earlier block that already left does not come back when the next block starts', () => {
  const draw = reader();
  const blockA: HeldDraft = { id: 't:0', turn: 't', text: first, after: v(1) };
  draw([question], blockA);
  const over: HeldDraft = { ...blockA, ended: true, endedAt: T0 + 100 };
  draw([question], over, T0 + 100);
  const later = T0 + 100 + DRAFT_LINGER_MS;
  expect(draw([question], over, later)).toEqual(['user: Look at the workspace']);
  expect(draw([question], { id: 't:1', turn: 't', text: 'The folder', after: v(1) }, later + 500)).toEqual([
    'user: Look at the workspace',
    'assistant: The folder',
  ]);
});

test('words kept through a dropped stream leave when the transcript brings the next message, not when one is only sent', () => {
  const draw = reader();
  const cut: HeldDraft = { id: 't:0', turn: 't', text: 'The folder', after: v(1), dropped: true };
  draw([question], { id: 't:0', turn: 't', text: 'The folder', after: v(1) });
  expect(draw([question], cut, T0 + 100)).toEqual(['user: Look at the workspace', 'assistant: The folder']);
  const next = typed('s9', { message: 'Stop there' });
  expect(draw([question], cut, T0 + 200, [next])).toEqual([
    'user: Look at the workspace',
    'assistant: The folder',
    'user: Stop there',
  ]);
  const landed: ChatLogRow = { id: 'u5', version: v(5), kind: 'user', text: 'Stop there', at };
  expect(draw([question, landed], cut, T0 + 300, [])).toEqual(['user: Look at the workspace', 'user: Stop there']);
});

describe('a voice line in a block whose own message is late', () => {
  const whole = '<voice>I will check the logs of the daemon now, then report back.</voice>';
  /** What the daemon can show of it: a draft never carries its last characters. */
  const partial = whole.slice(0, -11);

  /** One chat with Voice listening: what it speaks as the chat is drawn. */
  const listener = () => {
    let memory = emptyDrawMemory();
    const voice = createReader((text, final) =>
      splitVoice(text, { final }).flatMap(part => (part.kind === 'voice' && part.open !== true ? [part.text] : [])),
    );
    const spoken: string[] = [];
    const look = (rows: readonly ChatLogRow[], draft: HeldDraft | null, ended = false): void => {
      const drawn = drawConversation(conversationEntries(rows), [], draft, memory, T0);
      memory = drawn.memory;
      const offered = drawn.entries.flatMap(entry => {
        const row = rowSlotEntry(entry);
        return row === null ? [] : [row.id.startsWith('draft:') ? row : { ...row, landed: true as const }];
      });
      for (const line of voice.observe(offered, { live: true, visible: true, ended }).lines) {
        spoken.push(line.text);
        voice.accepted(line.id)('played');
      }
    };
    return { look, spoken };
  };
  const spokenWhole = ['I will check the logs of the daemon now, then report back.'];

  test('and whose stream dropped is spoken whole when the message lands, even when the ferret reads as ended first', () => {
    const { look, spoken } = listener();
    const cut: HeldDraft = { id: 't:0', turn: 't', text: partial, after: v(1) };
    look([question], null);
    look([question], cut);
    look([question], { ...cut, dropped: true });
    look([question], { ...cut, dropped: true }, true);
    look([question], { ...cut, dropped: true, ended: true, endedAt: T0 }, true);
    expect(spoken).toEqual([]);
    look([question, said(2, whole)], { ...cut, dropped: true, ended: true, endedAt: T0 }, true);
    expect(spoken).toEqual(spokenWhole);
  });

  test('is spoken once and whole, never cut off where the draft stopped', () => {
    const { look, spoken } = listener();
    const blockB: HeldDraft = { id: 't:1', turn: 't', text: 'The logs', after: v(1) };
    look([question], null);
    look([question], { id: 't:0', turn: 't', text: partial, after: v(1) });
    look([question], blockB);
    expect(spoken).toEqual([]);
    look([question, said(2, whole)], blockB);
    expect(spoken).toEqual(spokenWhole);
  });
});

/** A send of the person's own, typed and handed straight to an idle ferret. */
const typed = (sendId: string, overrides: Partial<LedgerSendRecord> = {}): LedgerSendRecord => ({
  sendId,
  acceptedAt: at,
  message: 'Look at the workspace',
  attachmentIds: [],
  fate: 'accepted',
  path: 'direct',
  ...overrides,
});
const proven = (record: LedgerSendRecord): LedgerSendRecord => ({
  ...record,
  fate: 'delivered',
  fateAt: at,
  evidence: { key: record.sendId, observedAt: at },
});

test('a second block that starts before the message row stays under the message too, with the first', () => {
  const draw = reader();
  const s1 = typed('s1');
  draw([], null, T0, [s1]);
  draw([], null, T0 + 300, [proven(s1)]);
  draw([], { id: 't:0', turn: 't', text: first, after: v(0) }, T0 + 1_000, [proven(s1)]);
  const both = ['user: Look at the workspace', `assistant: ${first}`, 'assistant: The folder'];
  const blockB: HeldDraft = { id: 't:1', turn: 't', text: 'The folder', after: v(0) };
  expect(draw([], blockB, T0 + 3_000, [proven(s1)])).toEqual(both);
  expect(draw([question, said(2, first)], blockB, T0 + 5_000, [proven(s1)])).toEqual(both);
});

test('two messages proved before either row came keep their order, and the reply is under both', () => {
  const draw = reader();
  const s1 = typed('s1');
  const s2 = typed('s2', { message: 'And the logs', acceptedAt: InstantSchema.parse('2026-12-22T18:00:01.000Z') });
  draw([], null, T0, [s1]);
  draw([], null, T0 + 1_000, [s2, s1]);
  const line: HeldDraft = { id: 't:0', turn: 't', text: 'I will read' };
  const under = ['user: Look at the workspace', 'user: And the logs', 'assistant: I will read'];
  expect(draw([], line, T0 + 2_000, [proven(s2), proven(s1)])).toEqual(under);
  expect(draw([], { ...line, text: 'I will read' }, T0 + 2_100, [proven(s2), proven(s1)])).toEqual(under);
});

test("the first live line of a turn is drawn under the person's own message, before the transcript holds it", () => {
  const draw = reader();
  const sent = typed('s1');
  const proved = proven(sent);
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

describe('a late reading of the screen that brings a shown reply once more, as the next live text', () => {
  const long =
    'The folder holds nine repos, and two of them have open work that you may want to look at before the rest.';
  const early = long.slice(0, 80);
  const blockA: HeldDraft = { id: 't:0', turn: 't', text: early, after: v(1) };
  const stale: HeldDraft = { id: 't:2', turn: 't', text: early, after: v(3) };
  const landed = ['user: Look at the workspace', `assistant: ${long}`, 'assistant: Done.'];

  test('is not drawn, growing or ended, when both replies landed first', () => {
    const draw = reader();
    draw([question], blockA);
    expect(draw([question, said(2, long), said(3, 'Done.')], blockA, T0 + 100)).toEqual(landed);
    expect(draw([question, said(2, long), said(3, 'Done.')], stale, T0 + 200)).toEqual(landed);
    const over: HeldDraft = { ...stale, ended: true, endedAt: T0 + 300 };
    expect(draw([question, said(2, long), said(3, 'Done.')], over, T0 + 300)).toEqual(landed);
    expect(draw([question, said(2, long), said(3, 'Done.')], over, T0 + 5_000)).toEqual(landed);
  });

  test('is not drawn when it comes in the same look as both replies, longer than the live text was', () => {
    const draw = reader();
    draw([question], { ...blockA, text: long.slice(0, 20) });
    expect(draw([question, said(2, long), said(3, 'Done.')], stale, T0 + 100)).toEqual(landed);
  });

  test('and the reply that then takes its place in the stream stays while its message is late', () => {
    const draw = reader();
    draw([question], blockA);
    draw([question, said(2, long)], { ...stale, after: v(2) }, T0 + 100);
    const real: HeldDraft = { id: 't:2', turn: 't', text: 'Now the logs of the daemon.', after: v(3) };
    draw([question, said(2, long)], real, T0 + 200);
    const next: HeldDraft = { id: 't:3', turn: 't', text: 'And one more', after: v(3) };
    expect(draw([question, said(2, long), said(3, 'Done.')], next, T0 + 300)).toEqual([
      ...landed,
      'assistant: Now the logs of the daemon.',
      'assistant: And one more',
    ]);
  });

  test('is not drawn beside the live text whose message is still on its way', () => {
    const draw = reader();
    draw([question], blockA);
    const once = ['user: Look at the workspace', `assistant: ${early}`];
    expect(draw([question], { ...stale, id: 't:1', after: v(1) }, T0 + 100)).toEqual(once);
    const longer = reader();
    longer([question], { ...blockA, text: early.slice(0, 40) });
    expect(longer([question], { ...stale, id: 't:1', after: v(1), text: early.slice(0, 46) }, T0 + 100)).toEqual([
      'user: Look at the workspace',
      `assistant: ${early.slice(0, 40)}`,
    ]);
    expect(draw([question, said(2, long)], { ...stale, id: 't:1', after: v(1) }, T0 + 200)).toEqual(landed.slice(0, 2));
  });

  test('while a new reply that begins with the same words is drawn as soon as it differs, and stays', () => {
    const draw = reader();
    draw([question], blockA);
    const rows = [question, said(2, long)];
    draw(rows, blockA, T0 + 100);
    const next = (text: string): HeldDraft => ({ id: 't:1', turn: 't', text, after: v(2) });
    expect(draw(rows, next('The folder'), T0 + 200)).toEqual(landed.slice(0, 2));
    expect(draw(rows, next('The folder is clean'), T0 + 300)).toEqual([
      ...landed.slice(0, 2),
      'assistant: The folder is clean',
    ]);
    expect(draw([...rows, said(3, 'The folder is clean now.')], next('The folder is clean'), T0 + 400)).toEqual([
      ...landed.slice(0, 2),
      'assistant: The folder is clean now.',
    ]);
  });

  test('and the same words in the answer to the next message are drawn from the start', () => {
    const draw = reader();
    draw([question], blockA);
    const rows = [question, said(2, long), { ...question, id: 'u4', version: v(4), text: 'Again' }];
    draw(rows, null, T0 + 100);
    expect(draw(rows, { id: 'n:0', turn: 'n', text: 'The folder', after: v(4) }, T0 + 200).at(-1)).toBe(
      'assistant: The folder',
    );
  });
});
