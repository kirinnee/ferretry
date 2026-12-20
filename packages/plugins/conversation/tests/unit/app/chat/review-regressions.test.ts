import { expect, test } from 'bun:test';
import { JsonValueSchema } from '@ferretry/std';
import type { ObjectView } from '@ferretry/app';
import { ConversationHistory } from '../../../../app/chat/conversation-history.ts';
import { conversationEntries, readConversationRows, type ChatLogRow } from '../../../../app/chat/conversation-rows.ts';
import { withDraft } from '../../../../app/chat/reply-draft.ts';
import { TranscriptImageReader } from '../../../../daemon/reader/lib/session/image-reader.ts';

const source = { via: 'transcript' as const, identity: '0123456789abcdef', offset: 40, length: 10 };
const row = (seq: number): ChatLogRow => ({
  id: `r${seq}`,
  version: { epoch: 1, seq },
  kind: 'assistant-text',
  text: `Reply ${seq}`,
  source: { ...source, offset: seq },
});
const page = (seqs: number[], next: string | null = null) => ({
  rows: seqs.map(row),
  next,
  below: next === null ? ('start' as const) : ('more' as const),
  head: { epoch: 1, seq: 200 },
});
const view = (seqs: number[]): ObjectView => ({
  id: 'conversation:f',
  generation: 0,
  status: 'live',
  value: JsonValueSchema.parse(seqs.map(row)),
  version: { epoch: 1, seq: seqs.at(-1)! },
  asOf: 100,
  more: true,
  gaps: [],
});
const around = (seq: number) => ({
  ...page([seq]),
  hit: `r${seq}`,
  first: `1.${seq}`,
  last: `1.${seq}`,
  above: 'more' as const,
});

test('X11 refuses an unbound picture before reading the current file', async () => {
  let reads = 0;
  const reader = new TranscriptImageReader(
    { locate: async () => undefined },
    {
      fingerprint: async () => {
        reads++;
        return undefined;
      },
      readRange: async () => new Uint8Array(),
    },
    {},
  );
  await expect(reader.lookupAt('f', '40.10.0', { file: source.identity, harness: 'claude' })).rejects.toMatchObject({
    failure: 'image_source_changed',
  });
  expect(reads).toBe(0);
});

test('X6 live sync preserves a newer search piece and its visible hole', async () => {
  const history = new ConversationHistory({ page: async () => page([]), around: async () => around(120) });
  history.accept(view([100]));
  await history.reach(120, source.identity);
  history.accept(view([100, 101, 102]));
  expect(
    history
      .get()
      .rows.filter(r => r.kind !== 'gap')
      .map(r => r.id),
  ).toEqual(['r100', 'r101', 'r102', 'r120']);
  expect(history.get().holes.size).toBe(1);
  expect(history.get().rows.filter(r => history.get().holes.has(r.id))).toHaveLength(1);
});

test('X7 a forward page resolves every hole it spans', async () => {
  const history = new ConversationHistory({
    page: async () => page(Array.from({ length: 39 }, (_, i) => i + 2)),
    around: async (_id, offset) => around(offset),
  });
  history.accept(view([40]));
  await history.reach(1, source.identity);
  await history.reach(20, source.identity);
  expect(history.get().holes.size).toBe(2);
  await history.fillGap(history.get().rows[1]!.id);
  expect(history.get().holes.size).toBe(0);
  expect(history.get().rows.map(r => r.id)).toEqual(Array.from({ length: 40 }, (_, i) => `r${i + 1}`));
});

test('X7 an unresolved byte-limited forward hole remembers the last advancing cursor even at reported head', async () => {
  const queries: unknown[] = [];
  const history = new ConversationHistory({
    page: async query => {
      queries.push(query);
      return { ...page([query.after === '1.12' ? 13 : 12]), next: query.after === '1.12' ? '1.13' : '1.12' };
    },
    around: async () => around(1),
  });
  history.accept(view([40]));
  await history.reach(1, source.identity);
  const gap = history.get().rows[1]!.id;
  await history.fillGap(gap);
  await history.fillGap(history.get().rows.find(r => history.get().holes.has(r.id))!.id);
  expect(queries).toEqual([{ afterId: 'r1' }, { after: '1.12' }]);
});

test('X5 a delayed prior-turn draft joins its answer before the next opener', () => {
  const entries = conversationEntries([
    { ...row(1), kind: 'user', text: 'First question' },
    { ...row(2), text: 'First answer in full' },
    { ...row(3), kind: 'user', text: 'Next question' },
  ]);
  const drawn = withDraft(entries, { id: 'late', text: 'First answer', after: { epoch: 1, seq: 1 } }, new Map(), 100);
  expect(drawn.entries.map(r => r.id)).toEqual(['r1', 'r2', 'r3']);
  expect(drawn.entries[1]?.speechId).toBe('draft:late');
});

test('X10 unreadable ids keep independent proved versions and older paging uses a version cursor', async () => {
  const bad = (seq: number) => ({ id: null, version: { epoch: 1, seq }, kind: 'user', text: 'invented' });
  const first = readConversationRows([bad(10)])![0]!;
  const second = readConversationRows([bad(20)])![0]!;
  expect(first.version).toEqual({ epoch: 1, seq: 10 });
  expect(first.id).not.toBe(second.id);
  const queries: unknown[] = [];
  const history = new ConversationHistory({
    page: async query => {
      queries.push(query);
      return page([9]);
    },
  });
  history.accept({ ...view([10]), value: JsonValueSchema.parse([bad(10)]) });
  await history.loadOlder();
  expect(queries).toEqual([{ before: '1.10' }]);
});

test('X7 a forward page without next still saves its advancing row boundary', async () => {
  const queries: unknown[] = [];
  const history = new ConversationHistory({
    page: async query => {
      queries.push(query);
      return page([query.after === '1.12' ? 13 : 12]);
    },
    around: async () => around(1),
  });
  history.accept(view([40]));
  await history.reach(1, source.identity);
  await history.fillGap(history.get().rows[1]!.id);
  await history.fillGap(history.get().rows.find(r => history.get().holes.has(r.id))!.id);
  expect(queries).toEqual([{ afterId: 'r1' }, { after: '1.12' }]);
});
