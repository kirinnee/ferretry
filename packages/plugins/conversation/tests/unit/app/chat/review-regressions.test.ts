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
  const parser = {
    parse: async () => {
      throw new Error('An unbound picture must not be parsed');
    },
  };
  const reader = new TranscriptImageReader(
    { locate: async () => undefined },
    {
      fingerprint: async () => {
        reads++;
        return undefined;
      },
      readRange: async () => new Uint8Array(),
    },
    { claude: parser, codex: parser },
  );
  await expect(reader.lookupAt('f', '40.10.0', { file: source.identity, harness: 'claude' })).rejects.toMatchObject({
    failure: 'image_source_changed',
  });
  expect(reads).toBe(0);
});

test('X6 live sync preserves a newer search piece and its visible hole', async () => {
  const history = new ConversationHistory({ page: async () => page([]), around: async () => around(120) });
  history.accept(view([100]));
  await history.reach({ identity: source.identity, offset: 120 });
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
    around: async place => around('offset' in place ? place.offset : 0),
  });
  history.accept(view([40]));
  await history.reach({ identity: source.identity, offset: 1 });
  await history.reach({ identity: source.identity, offset: 20 });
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
  await history.reach({ identity: source.identity, offset: 1 });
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
  await history.reach({ identity: source.identity, offset: 1 });
  await history.fillGap(history.get().rows[1]!.id);
  await history.fillGap(history.get().rows.find(r => history.get().holes.has(r.id))!.id);
  expect(queries).toEqual([{ afterId: 'r1' }, { after: '1.12' }]);
});

test('X5 a draft that beats its own opener still joins its final row', () => {
  const first = conversationEntries([{ ...row(1), kind: 'user' }]);
  const draft = { id: 'early', text: 'New answer', after: { epoch: 1, seq: 5 } };
  const pending = withDraft(first, draft, new Map(), 100);
  const rows = conversationEntries([
    { ...row(1), kind: 'user' },
    { ...row(5), kind: 'user' },
    { ...row(6), text: 'New answer in full' },
  ]);
  const drawn = withDraft(rows, draft, pending.memory, 101);
  expect(drawn.entries.map(r => r.id)).toEqual(['r1', 'r5', 'r6']);
  expect(drawn.entries[2]?.speechId).toBe('draft:early');
});

test('X10 a malformed forward boundary pages by its proved version', async () => {
  const queries: unknown[] = [];
  const bad = readConversationRows([{ id: null, version: { epoch: 1, seq: 2 }, kind: 'invalid' }])![0]!;
  const history = new ConversationHistory({
    page: async q => {
      queries.push(q);
      return page(Array.from({ length: 28 }, (_, i) => i + 3));
    },
    around: async () => ({ ...around(1), rows: [row(1), bad] }),
  });
  history.accept(view([30]));
  await history.reach({ identity: source.identity, offset: 1 });
  await history.fillGap(history.get().rows.find(r => history.get().holes.has(r.id))!.id);
  expect(queries).toEqual([{ after: '1.2' }]);
});

test('X10 an unproved first placeholder uses the next usable older anchor', async () => {
  const queries: unknown[] = [];
  const history = new ConversationHistory({
    page: async q => {
      queries.push(q);
      return page([9]);
    },
  });
  history.accept({ ...view([10]), value: JsonValueSchema.parse([null, row(10)]) });
  await history.loadOlder();
  expect(queries).toEqual([{ beforeId: 'r10' }]);
});

test.each([false, true])('X10 a valid search page repairs a malformed row with missing id=%s', async missing => {
  const history = new ConversationHistory({
    page: async () => page([]),
    around: async () => ({ ...around(10), rows: [row(9), row(10)] }),
  });
  history.accept({
    ...view([10]),
    value: JsonValueSchema.parse([{ ...row(10), id: missing ? null : 'r10', text: 123 }]),
  });
  expect(await history.reach({ identity: source.identity, offset: 10 })).toBe(true);
  const held = history.get().rows.filter(r => r.version.seq === 10);
  expect(held).toHaveLength(1);
  expect(held[0]?.source).toEqual(row(10).source);
});

test('X6 concurrent recovery and older paging settle the older status', async () => {
  const pending: ((value: ReturnType<typeof page>) => void)[] = [];
  const history = new ConversationHistory({ page: async () => await new Promise(resolve => pending.push(resolve)) });
  history.accept(view([100]));
  history.accept(view([120]));
  const older = history.loadOlder();
  pending[0]!(page(Array.from({ length: 50 }, (_, i) => 70 + i)));
  for (let i = 0; i < 10; i++) await Promise.resolve();
  pending[1]!(
    page(
      Array.from({ length: 50 }, (_, i) => 50 + i),
      '1.50',
    ),
  );
  await older;
  expect(history.get().rows[0]?.id).toBe('r50');
  expect(history.get().history).toBe('more');
});

test('X10 unproved trailing rows keep their place across a live append', () => {
  const history = new ConversationHistory({ page: async () => page([]) });
  history.accept({ ...view([100, 101]), value: JsonValueSchema.parse([row(100), null]) });
  history.accept({ ...view([100, 102]), value: JsonValueSchema.parse([row(100), null, row(102)]) });
  expect(
    history
      .get()
      .rows.filter(r => r.kind !== 'gap')
      .map(r => r.id),
  ).toEqual(['r100', 'r102']);
  expect(history.get().rows).toHaveLength(3);
  expect(history.get().holes.size).toBe(0);
});

test('X7 a complete forward page replaces an unproved boundary placeholder', async () => {
  const queries: unknown[] = [];
  const history = new ConversationHistory({
    page: async q => {
      queries.push(q);
      return page(Array.from({ length: 10 }, (_, i) => 101 + i));
    },
    around: async () => around(110),
  });
  // Without an envelope version, the unproved row must keep its neighbouring place.
  history.accept({ ...view([100]), version: undefined, value: JsonValueSchema.parse([row(100), null]) });
  await history.reach({ identity: source.identity, offset: 110 });
  await history.fillGap(history.get().rows.find(r => history.get().holes.has(r.id))!.id);
  expect(queries).toEqual([{ afterId: 'r100' }]);
  expect(history.get().holes.size).toBe(0);
  expect(history.get().rows.map(r => r.id)).toEqual(Array.from({ length: 11 }, (_, i) => `r${100 + i}`));
});

test('X6 a late rejected request cannot resurrect a gap resolved by live rows', async () => {
  let reject!: (reason: Error) => void;
  const history = new ConversationHistory({
    page: async () =>
      await new Promise((_resolve, no) => {
        reject = no;
      }),
  });
  history.accept(view([100]));
  history.accept(view([104]));
  const pending = history.fillGap(history.get().rows.find(r => history.get().holes.has(r.id))!.id);
  history.accept(view([100, 101, 102, 103, 104]));
  reject(new Error('Invented late rejection'));
  await pending;
  expect(history.get().holes.size).toBe(0);
});

test('X5 an ended draft is removed once a newer assistant row exists even when its opener was not ingested at sampling', () => {
  const entries = conversationEntries([
    { ...row(4), text: 'Old answer' },
    { ...row(5), kind: 'user' },
    { ...row(6), text: 'New answer' },
  ]);
  const draft = { id: 'lagged', text: 'New answer', after: { epoch: 1, seq: 4 }, ended: true as const, endedAt: 100 };
  const drawn = withDraft(entries, draft, new Map(), 100);
  expect(drawn.entries.map(r => r.id)).toEqual(['r4', 'r5', 'r6']);
});

test('X10 sliding past the left neighbour keeps only one unreadable place', () => {
  const history = new ConversationHistory({ page: async () => page([]) });
  history.accept({ ...view([100, 102]), value: JsonValueSchema.parse([row(100), null, row(102)]) });
  history.accept({ ...view([102, 103]), value: JsonValueSchema.parse([null, row(102), row(103)]) });
  expect(history.get().rows.map(r => r.kind)).toEqual(['assistant-text', 'gap', 'assistant-text', 'assistant-text']);
});

test('X10 a proved held row wins over the same durable id with a damaged version', () => {
  const history = new ConversationHistory({ page: async () => page([]) });
  history.accept(view([100, 101]));
  history.accept({
    ...view([100, 102]),
    value: JsonValueSchema.parse([row(100), { ...row(101), version: null }, row(102)]),
  });
  expect(history.get().rows.map(r => r.id)).toEqual(['r100', 'r101', 'r102']);
  expect(history.get().rows[1]?.kind).toBe('assistant-text');
});

test.each([false, true])('X10 a damaged place keeps its durable id across anonymous windows, reverse=%s', reverse => {
  const history = new ConversationHistory({ page: async () => page([]) });
  const identified = { id: 'r101', version: null };
  history.accept({
    ...view([100, 102]),
    value: JsonValueSchema.parse([row(100), reverse ? null : identified, row(102)]),
  });
  history.accept({
    ...view([102, 103]),
    value: JsonValueSchema.parse([reverse ? identified : null, row(102), row(103)]),
  });
  expect(history.get().rows.map(r => r.id)).toEqual(['r100', 'r101', 'r102', 'r103']);
});

test.each([false, true])(
  'X10 a partial repair preserves the next damaged place in order, anonymous=%s',
  async anonymous => {
    const history = new ConversationHistory({ page: async () => page([]), around: async () => around(101) });
    history.accept({
      ...view([100, 103]),
      value: JsonValueSchema.parse([
        row(100),
        anonymous ? null : { id: 'r101', version: null },
        anonymous ? null : { id: 'r102', version: null },
        row(103),
      ]),
    });
    await history.reach({ identity: source.identity, offset: 101 });
    expect(history.get().rows.map(r => r.kind)).toEqual(['assistant-text', 'assistant-text', 'gap', 'assistant-text']);
    expect(history.get().rows[1]?.id).toBe('r101');
  },
);

test('X10 mixed damaged-field windows retain unique places and a whole page repairs them all', async () => {
  const broken = [
    (_seq: number) => null,
    (seq: number) => ({ id: `r${seq}`, version: null }),
    (seq: number) => ({ id: null, version: row(seq).version, kind: 'invalid' }),
    (seq: number) => ({ ...row(seq), text: 123 }),
  ];
  for (const first of broken)
    for (const later of broken) {
      const history = new ConversationHistory({
        page: async () => page([]),
        around: async () => ({ ...around(108), rows: Array.from({ length: 9 }, (_, i) => row(100 + i)) }),
      });
      for (let start = 100; start <= 104; start++) {
        const seqs = Array.from({ length: 4 }, (_, i) => start + i);
        history.accept({
          ...view(seqs),
          value: JsonValueSchema.parse(
            seqs.map(seq => ([101, 102, 105].includes(seq) ? (start === 100 ? first : later)(seq) : row(seq))),
          ),
        });
        const rows = history.get().rows;
        expect(new Set(rows.map(r => r.id)).size).toBe(rows.length);
        expect(rows.filter(r => r.kind === 'gap').length).toBeLessThanOrEqual(3);
        expect(history.get().holes.size).toBe(0);
      }
      expect(await history.reach({ identity: source.identity, offset: 108 })).toBe(true);
      expect(history.get().rows.map(r => r.id)).toEqual(Array.from({ length: 9 }, (_, i) => `r${100 + i}`));
    }
});

test('X10 separately proved id and version remain usable through a later damaged copy', () => {
  const history = new ConversationHistory({ page: async () => page([]) });
  for (const bad of [
    { id: null, version: row(101).version },
    { id: 'r101', version: null },
    { id: null, version: row(101).version },
  ]) {
    history.accept({ ...view([100, 102]), value: JsonValueSchema.parse([row(100), bad, row(102)]) });
  }
  const held = history.get().rows[1]!;
  expect(held.id).toBe('r101');
  expect(held.damaged).toEqual({ id: 'r101', version: row(101).version });
});

test('X10 a lone malformed row follows its shared live prefix through append and repair', async () => {
  const history = new ConversationHistory({
    page: async () => page([]),
    around: async () => ({ ...around(101), rows: [row(101), row(102)] }),
  });
  history.accept({ ...view([101]), value: [null] });
  history.accept({ ...view([101, 102]), value: JsonValueSchema.parse([null, row(102)]) });
  expect(history.get().rows).toHaveLength(2);
  await history.reach({ identity: source.identity, offset: 101 });
  expect(history.get().rows.map(r => r.id)).toEqual(['r101', 'r102']);
});

test('X10 an id proved before the version is retained on the version-only read', () => {
  const history = new ConversationHistory({ page: async () => page([]) });
  for (const bad of [
    { id: 'r101', version: null },
    { id: null, version: row(101).version },
  ]) {
    history.accept({ ...view([100, 102]), value: JsonValueSchema.parse([row(100), bad, row(102)]) });
  }
  expect(history.get().rows[1]?.id).toBe('r101');
  expect(history.get().rows[1]?.damaged).toEqual({ id: 'r101', version: row(101).version });
});

test('X10 an unchanged malformed object prefix survives a fresh sync snapshot too', async () => {
  const history = new ConversationHistory({
    page: async () => page([]),
    around: async () => ({ ...around(101), rows: [row(101), row(102)] }),
  });
  history.accept({ ...view([101]), value: JsonValueSchema.parse([{}]) });
  history.accept({ ...view([101, 102]), value: JsonValueSchema.parse([{}, row(102)]) });
  expect(history.get().rows).toHaveLength(2);
  await history.reach({ identity: source.identity, offset: 101 });
  expect(history.get().rows.map(r => r.id)).toEqual(['r101', 'r102']);
});
