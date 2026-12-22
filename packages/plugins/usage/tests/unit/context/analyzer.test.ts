import { describe, expect, test } from 'bun:test';
import type { FerretId, FerretSummary } from '@ferretry/core-ferrets/contract';
import type { ContextEvent, ContextEventPage, ContextEventsOptions } from '@ferretry/plugin-conversation/contract';
import { err, instantFromEpochMs, ok, type Result } from '@ferretry/std';
import {
  ContextAnalyzer,
  CONTEXT_LIMITS,
  type ContextAnalyzerDeps,
  packOf,
} from '../../../daemon/lib/context/analyzer.ts';
import { FoldReads, type FoldStore } from '../../../daemon/lib/context/fold-reads.ts';
import { MemoryFoldCache } from '../../../daemon/lib/context/fold-cache.ts';
import type { FerretFold } from '../../../daemon/lib/context/fold-state.ts';
import { CATALOG, message, T0, usage } from '../../support/context-fixtures.ts';

const id = (name: string): FerretId => name as FerretId;
const summary = (name: string, parent?: string, createdAt = 0): FerretSummary =>
  ({
    id: id(name),
    name: `${name} ferret`,
    harness: 'claude-code',
    ...(parent === undefined ? {} : { parent: id(parent) }),
    createdAt: new Date(T0 + createdAt * 1_000).toISOString(),
  }) as unknown as FerretSummary;

/** A transcript per ferret: pages of events, each `size` bytes wide, so a read can be cut anywhere. */
interface Transcript {
  readonly file: string;
  readonly pages: readonly (readonly ContextEvent[])[];
  readonly pageBytes?: number;
}

class Harness {
  readonly asked: { ferret: string; options: ContextEventsOptions }[] = [];
  readonly writes: string[] = [];
  readonly stored = new Map<string, FerretFold>();
  now = T0;
  transcripts = new Map<string, Transcript>();
  refusals = new Map<string, { code: string; message: string }>();
  ferrets: FerretSummary[] = [];
  yields = 0;
  /** What each page read costs in clock time. */
  tick = 0;

  readonly store: FoldStore = {
    read: async ferret => this.stored.get(ferret),
    write: async (ferret, fold) => {
      this.writes.push(ferret);
      this.stored.set(ferret, JSON.parse(JSON.stringify(fold)) as FerretFold);
    },
  };

  readonly deps: { -readonly [K in keyof ContextAnalyzerDeps]: ContextAnalyzerDeps[K] } = {
    events: async (ferret, options): Promise<Result<ContextEventPage, { code: string; message: string }>> => {
      this.asked.push({ ferret, options });
      this.now += this.tick;
      const refusal = this.refusals.get(ferret);
      if (refusal !== undefined) return err(refusal);
      const transcript = this.transcripts.get(ferret);
      if (transcript === undefined) return err({ code: 'not_found', message: 'none' });
      if (options.file !== undefined && options.file !== transcript.file)
        return err({ code: 'log_cursor_stale', message: 'another file' });
      const width = transcript.pageBytes ?? 100;
      const size = transcript.pages.length * width;
      const from = options.from ?? 0;
      const index = Math.floor(from / width);
      const page = transcript.pages[index];
      const end = page === undefined ? from : (index + 1) * width;
      return ok({ v: 1, spendFromOffset: 0, file: transcript.file, from, end, size, events: page ?? [] });
    },
    get: async ferret => this.ferrets.find(item => item.id === ferret),
    list: async () => this.ferrets,
    rates: async () => CATALOG,
    store: this.store,
    nowMs: () => this.now,
    yieldToLoop: async () => {
      this.yields += 1;
    },
  };
}

const turnOf = (seconds: number, messageId: string): ContextEvent[] => [
  message(seconds, 'user', 10),
  usage(seconds + 1, { messageId }),
];

const analyze = (analyzer: ContextAnalyzer, root = 'lead', scope: 'pack' | 'self' = 'pack', fresh = false) =>
  analyzer.analyze(id(root), scope, { fresh, mayRead: () => true });

test('a pack retains a completed snapshot while another reader extends the cached fold only part way', async () => {
  // Arrange: hold a sibling open after the lead has finished its first read.
  const h = new Harness();
  h.ferrets = [summary('lead'), summary('held', 'lead')];
  h.transcripts.set('lead', { file: 'f', pages: [turnOf(0, 'first')] });
  h.transcripts.set('held', { file: 'held', pages: [] });
  const gate = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  const events = h.deps.events;
  h.deps.events = async (ferret, options) => {
    if (ferret === id('held')) {
      started.resolve();
      await gate.promise;
    }
    return events(ferret, options);
  };
  h.deps.store = new MemoryFoldCache();
  const reads = new FoldReads({ ...h.deps, pageBytes: 100 });
  const subject = new ContextAnalyzer(h.deps, reads);
  const pack = analyze(subject);
  await started.promise;
  const initial = await reads.read(id('lead'), CATALOG, false, { bytes: 1000, deadline: T0 + 1 });
  // Act: append two pages, but allow the concurrent reader just one.
  h.transcripts.set('lead', { file: 'f', pages: [turnOf(0, 'first'), turnOf(10, 'second'), turnOf(20, 'third')] });
  const partial = await reads.read(id('lead'), CATALOG, false, { bytes: 100, deadline: T0 + 1 });
  gate.resolve();
  const actual = await pack;
  // Assert: the pack keeps the old figures and completion together; the newer partial snapshot stays separate.
  expect(partial).toMatchObject({ status: 'partial', fold: { totals: { calls: 2 } } });
  expect(initial.fold.totals.calls).toBe(1);
  expect(initial.fold).not.toHaveProperty('requests');
  expect(actual.kpis).toMatchObject({ calls: 1, cost: { usdMicros: initial.fold.totals.costMicros } });
  expect(actual.members[0]).toMatchObject({ status: 'read', calls: 1 });
  expect(actual.partial).toBeNull();
});

test('a fold at its accounting capacity stays partial and does not invent financial totals', async () => {
  const h = new Harness();
  h.ferrets = [summary('lead')];
  h.transcripts.set('lead', { file: 'invented', pages: [[usage(1, { messageId: 'x'.repeat(600_000) })]] });
  const answer = await analyze(new ContextAnalyzer(h.deps));
  expect(answer.partial).not.toBeNull();
  expect(answer.members[0]?.status).toBe('partial');
  expect(answer.members[0]?.note).toContain('memory share');
  expect(answer.kpis.calls).toBe(0);
});

for (const cachePolicy of ['write-ttl', 'read-only'] as const) {
  test(`${cachePolicy}: a repeated incomplete named page removes its old floor and a complete page restores it`, async () => {
    // Arrange
    const h = new Harness();
    h.ferrets = [summary('lead')];
    const pages = [
      [usage(1, { messageId: 'neighbor', cachePolicy })],
      [usage(2, { messageId: 'replaced', cachePolicy })],
    ];
    h.transcripts.set('lead', { file: 'f', pages });
    const subject = new ContextAnalyzer(h.deps);
    const initial = await analyze(subject);
    // Act / Assert: repeated uncertainty does not subtract twice or disturb the neighbor.
    pages.push([usage(3, { messageId: 'replaced', cachePolicy, output: undefined })]);
    pages.push([usage(4, { messageId: 'replaced', cachePolicy, input: -1 })]);
    const floor = await analyze(subject);
    expect(floor.kpis).toMatchObject({ calls: 1, tokensIn: 9100, tokensOut: 200 });
    expect(floor.kpis.cost.usdMicros).toBe(initial.kpis.cost.usdMicros / 2);
    expect(floor.partial).not.toBeNull();
    pages.push([
      usage(5, { messageId: 'replaced', cachePolicy, sessionTotal: cachePolicy === 'read-only' ? 2040 : undefined }),
    ]);
    const restored = await analyze(subject);
    expect(restored.kpis).toMatchObject({ calls: 2, tokensIn: 18200, tokensOut: 400, cost: initial.kpis.cost });
    expect(restored.partial).toBeNull();
  });
}

describe('reading a ferret’s transcript into its numbers', () => {
  test('reads page after page to the end, yields between them and keeps the fold for the next time', async () => {
    const h = new Harness();
    h.ferrets = [summary('lead')];
    h.transcripts.set('lead', { file: 'f1', pages: [turnOf(0, 'a'), turnOf(10, 'b'), turnOf(20, 'c')] });
    const answer = await analyze(new ContextAnalyzer(h.deps), 'lead', 'self');

    expect(answer.kpis).toMatchObject({ turns: 3, calls: 3 });
    expect(answer.partial).toBeNull();
    expect<unknown>(answer.members).toEqual([
      { id: 'lead', name: 'lead ferret', harness: 'claude-code', status: 'read', turns: 3, calls: 3 },
    ]);
    expect(h.asked.map(item => item.options.from)).toEqual([0, 100, 200]);
    expect(h.asked.every(item => item.options.maxBytes === CONTEXT_LIMITS.pageBytes)).toBe(true);
    expect(h.yields).toBe(2);
    expect(h.writes.at(-1)).toBe('lead');
  });

  test('a ferret read before is read on from where it stopped, with the file it came from', async () => {
    const h = new Harness();
    h.ferrets = [summary('lead')];
    h.transcripts.set('lead', { file: 'f1', pages: [turnOf(0, 'a'), turnOf(10, 'b')] });
    const analyzer = new ContextAnalyzer(h.deps);
    await analyze(analyzer, 'lead', 'self');
    h.transcripts.set('lead', { file: 'f1', pages: [turnOf(0, 'a'), turnOf(10, 'b'), turnOf(20, 'c')] });
    h.asked.length = 0;
    h.writes.length = 0;

    const answer = await analyze(analyzer, 'lead', 'self');

    expect(answer.kpis.calls).toBe(3);
    expect(h.asked).toEqual([
      { ferret: 'lead', options: { from: 200, file: 'f1', maxBytes: CONTEXT_LIMITS.pageBytes } },
    ]);
    // Asked again with nothing new, the memory LRU is refreshed after revision validation.
    h.writes.length = 0;
    await analyze(analyzer, 'lead', 'self');
    expect(h.writes).toEqual(['lead']);
  });

  test('a fresh read ignores what was kept', async () => {
    const h = new Harness();
    h.ferrets = [summary('lead')];
    h.transcripts.set('lead', { file: 'f1', pages: [turnOf(0, 'a')] });
    const analyzer = new ContextAnalyzer(h.deps);
    await analyze(analyzer, 'lead', 'self');
    h.asked.length = 0;
    const answer = await analyze(analyzer, 'lead', 'self', true);
    expect(answer.kpis.calls).toBe(1);
    expect(h.asked[0]?.options.from).toBe(0);
  });

  test('another file than the one kept is read from the start, once, and never counted twice', async () => {
    const h = new Harness();
    h.ferrets = [summary('lead')];
    h.transcripts.set('lead', { file: 'f1', pages: [turnOf(0, 'a'), turnOf(10, 'b')] });
    const analyzer = new ContextAnalyzer(h.deps);
    await analyze(analyzer, 'lead', 'self');
    h.transcripts.set('lead', { file: 'f2', pages: [turnOf(0, 'x')] });

    const answer = await analyze(analyzer, 'lead', 'self');

    expect(answer.kpis.calls).toBe(1);
    expect(answer.members[0]?.status).toBe('read');
  });

  test('says in the partial sentence that an earlier conversation is not counted when the launch records name more than one', async () => {
    const h = new Harness();
    h.ferrets = [summary('lead')];
    h.transcripts.set('lead', { file: 'f2', pages: [turnOf(0, 'x')] });
    h.deps.logins = async () => ({ first: undefined, moves: [], transcripts: 2 });
    const analyzer = new ContextAnalyzer(h.deps);

    const answer = await analyze(analyzer, 'lead', 'self');

    expect(answer.kpis.calls).toBe(1);
    expect(answer.members[0]?.status).toBe('partial');
    expect(answer.partial?.why).toContain('an earlier conversation of this ferret is not counted');
  });

  test('says in a sentence why a ferret has no numbers, and does not read it as empty', async () => {
    const h = new Harness();
    h.ferrets = [summary('lead'), summary('a', 'lead'), summary('b', 'lead'), summary('c', 'lead')];
    h.transcripts.set('lead', { file: 'f1', pages: [turnOf(0, 'a')] });
    h.refusals.set('a', { code: 'unsupported', message: 'x' });
    h.refusals.set('b', { code: 'transcript_unreadable', message: 'x' });
    // `c` has no transcript at all.
    const answer = await analyze(new ContextAnalyzer(h.deps));
    const by = (name: string) => answer.members.find(member => member.id === name);
    expect(by('lead')?.status).toBe('read');
    expect(by('a')).toMatchObject({ status: 'unreadable', note: expect.stringContaining('keeps no transcript bytes') });
    expect(by('b')).toMatchObject({ status: 'unreadable', note: expect.stringContaining('could not be read') });
    expect(by('c')).toMatchObject({ status: 'unreadable', note: expect.stringContaining('no transcript yet') });
    expect(answer.partial).toMatchObject({ readFerrets: 1, ofFerrets: 4 });
    expect(answer.partial?.why).toContain('unknown usage figures');
  });

  test('a stale answer twice in a row is a failure, not a loop', async () => {
    const h = new Harness();
    h.ferrets = [summary('lead')];
    h.refusals.set('lead', { code: 'log_cursor_stale', message: 'always' });
    await expect(analyze(new ContextAnalyzer(h.deps), 'lead', 'self')).rejects.toMatchObject({
      status: 503,
      code: 'context_unavailable',
    });
    expect(h.asked).toHaveLength(2);
  });

  test('losing the only readable transcript refuses figures instead of showing cached money or a false zero', async () => {
    const h = new Harness();
    h.ferrets = [summary('lead')];
    h.transcripts.set('lead', { file: 'original', pages: [turnOf(0, 'a')] });
    const subject = new ContextAnalyzer(h.deps);
    expect((await analyze(subject, 'lead', 'self')).kpis.calls).toBe(1);
    h.refusals.set('lead', { code: 'transcript_unreadable', message: 'invented read failure' });
    await expect(analyze(subject, 'lead', 'self')).rejects.toMatchObject({
      status: 503,
      code: 'context_unavailable',
    });
  });

  test('a record bigger than one read may take stops that ferret and says so', async () => {
    const h = new Harness();
    h.ferrets = [summary('lead')];
    h.deps.events = async () => ok({ v: 1, file: 'f', from: 0, end: 0, size: 500, events: [] });
    const answer = await analyze(new ContextAnalyzer(h.deps), 'lead', 'self');
    expect(answer.members[0]).toMatchObject({
      status: 'partial',
      note: expect.stringContaining('incomplete or too large'),
    });
    expect(answer.partial).toMatchObject({ readFerrets: 0, ofFerrets: 1 });
    expect(answer.partial?.why).toContain('paused');
  });
});

describe('the limits on one answer', () => {
  test('stops reading when the time is up, keeps what it read and says it is partial', async () => {
    const h = new Harness();
    h.ferrets = [summary('lead'), summary('a', 'lead', 10), summary('b', 'lead', 5)];
    for (const name of ['lead', 'a', 'b'])
      h.transcripts.set(name, { file: name, pages: [turnOf(0, 'a'), turnOf(10, 'b'), turnOf(20, 'c')] });
    h.tick = CONTEXT_LIMITS.elapsedMs / 2;

    const answer = await analyze(new ContextAnalyzer(h.deps));

    expect(answer.partial).toMatchObject({ readFerrets: 0, ofFerrets: 3 });
    expect(answer.partial?.why).toContain('open Context again to read on');
    expect(answer.members.every(member => member.status === 'partial')).toBe(true);
    expect(answer.members[0]?.note).toContain('read limit');
    // What was read is kept, so the next answer goes on from it.
    expect(h.writes.length).toBeGreaterThan(0);
  });

  test('stops when the bytes are spent', async () => {
    const h = new Harness();
    h.ferrets = [summary('lead')];
    h.transcripts.set('lead', {
      file: 'f',
      pageBytes: CONTEXT_LIMITS.readBytes,
      pages: [turnOf(0, 'a'), turnOf(10, 'b')],
    });
    const answer = await analyze(new ContextAnalyzer(h.deps), 'lead', 'self');
    expect(answer.partial).toMatchObject({ readFerrets: 0, ofFerrets: 1 });
    expect(answer.kpis.calls).toBe(1);
  });

  test('refuses a third analysis while two run, and a slot frees when one ends', async () => {
    const h = new Harness();
    h.ferrets = [summary('one'), summary('two'), summary('three')];
    const release: (() => void)[] = [];
    h.deps.events = async () =>
      await new Promise(resolve => {
        release.push(() => resolve(ok({ v: 1, file: 'f', from: 0, end: 10, size: 10, events: [] })));
      });
    const analyzer = new ContextAnalyzer(h.deps);
    const first = analyze(analyzer, 'one', 'self');
    const second = analyze(analyzer, 'two', 'self');
    await new Promise(resolve => setTimeout(resolve, 5));

    await expect(analyze(analyzer, 'three', 'self')).rejects.toMatchObject({ status: 429, code: 'context_busy' });
    for (const finish of release.splice(0)) finish();
    await Promise.all([first, second]);
    // A slot is free again.
    const later = analyze(analyzer, 'three', 'self');
    await new Promise(resolve => setTimeout(resolve, 5));
    for (const finish of release.splice(0)) finish();
    expect<unknown>((await later).ferret).toBe('three');
  });

  test('an owner and a ferret with less reach asking at the same moment each get only their own pack, from one read per ferret', async () => {
    const h = new Harness();
    h.ferrets = [summary('lead'), summary('a', 'lead', 1), summary('b', 'lead', 2)];
    for (const name of ['lead', 'a', 'b'])
      h.transcripts.set(name, { file: `f-${name}`, pages: [turnOf(0, `m-${name}`)] });
    const reading: (() => void)[] = [];
    const inner = h.deps.events;
    h.deps.events = async (ferret, options) => {
      await new Promise<void>(resolve => reading.push(resolve));
      return await inner(ferret, options);
    };
    const analyzer = new ContextAnalyzer(h.deps);
    const owner = analyzer.analyze(id('lead'), 'pack', { fresh: false, mayRead: () => true });
    const limited = analyzer.analyze(id('lead'), 'pack', { fresh: false, mayRead: ferret => ferret === 'a' });
    await new Promise(resolve => setTimeout(resolve, 5));
    for (let rounds = 0; rounds < 10; rounds += 1) {
      for (const go of reading.splice(0)) go();
      await new Promise(resolve => setTimeout(resolve, 2));
    }

    const [whole, narrow] = await Promise.all([owner, limited]);
    expect<unknown>(whole.members.map(member => member.id)).toEqual(['lead', 'b', 'a']);
    expect<unknown>(narrow.members.map(member => member.id)).toEqual(['a']);
    expect(narrow.kpis).toMatchObject({ ferrets: 1, calls: 1, turns: 1 });
    expect<unknown>(narrow.turns.map(row => row.ferret)).toEqual(['a']);
    expect(JSON.stringify(narrow)).not.toContain('lead ferret');
    // The folding of a transcript was shared: each ferret was read once for the two answers.
    expect(h.asked.filter(item => item.ferret === 'a').length).toBe(1);
  });

  test('reads at most three ferrets of a pack at once', async () => {
    const h = new Harness();
    h.ferrets = [summary('lead'), ...['a', 'b', 'c', 'd', 'e'].map(name => summary(name, 'lead'))];
    let open = 0;
    let most = 0;
    h.deps.events = async () => {
      open += 1;
      most = Math.max(most, open);
      await new Promise(resolve => setTimeout(resolve, 2));
      open -= 1;
      return ok({ v: 1, file: 'f', from: 0, end: 10, size: 10, events: [] });
    };
    await analyze(new ContextAnalyzer(h.deps));
    expect(most).toBe(CONTEXT_LIMITS.ferrets);
  });
});

describe('which ferrets a pack holds', () => {
  const tree = [
    summary('lead', undefined, 0),
    summary('old', 'lead', 10),
    summary('new', 'lead', 50),
    summary('grand', 'old', 60),
    summary('other', 'elsewhere', 70),
  ];

  test('is the root and everything under it, newest first, and nothing from another pack', () => {
    expect<unknown>(packOf(tree[0] as FerretSummary, tree).map(item => item.id)).toEqual([
      'lead',
      'grand',
      'new',
      'old',
    ]);
    expect<unknown>(packOf(summary('alone'), [summary('alone')]).map(item => item.id)).toEqual(['alone']);
  });

  test('a ferret reads only the members it may touch, a missing root is a 404 and scope self is the ferret alone', async () => {
    const h = new Harness();
    h.ferrets = [...tree];
    for (const item of tree) h.transcripts.set(item.id, { file: item.id, pages: [turnOf(0, 'a')] });
    const analyzer = new ContextAnalyzer(h.deps);

    const mine = await analyzer.analyze(id('lead'), 'pack', { fresh: false, mayRead: ferret => ferret !== 'grand' });
    expect<unknown>(mine.members.map(member => member.id)).toEqual(['lead', 'new', 'old']);
    const self = await analyze(analyzer, 'lead', 'self');
    expect<unknown>(self.members.map(member => member.id)).toEqual(['lead']);
    await expect(analyze(analyzer, 'ghost')).rejects.toMatchObject({ status: 404 });
  });
});

test('a thrown member read is omitted while readable pack members remain available', async () => {
  // Arrange
  const subject = new Harness();
  subject.ferrets = [summary('lead'), summary('bad', 'lead', 1)];
  subject.transcripts.set('lead', { file: 'f', pages: [turnOf(0, 'good')] });
  const events = subject.deps.events;
  subject.deps.events = async (...args) => {
    if (args[0] === id('bad')) throw new Error('invented read refusal');
    return await events(...args);
  };
  // Act
  const actual = await analyze(new ContextAnalyzer(subject.deps));
  // Assert
  expect(actual.kpis.calls).toBe(1);
  expect(actual.partial).not.toBeNull();
  expect(actual.members.find(member => member.id === id('bad'))).toMatchObject({
    status: 'unreadable',
    calls: 0,
    note: expect.stringContaining('omitted'),
  });
});

for (const cachePolicy of ['write-ttl', 'read-only'] as const) {
  test(`${cachePolicy}: incomplete usage keeps a priced neighbor visible as a floor`, async () => {
    // Arrange
    const subject = new Harness();
    subject.ferrets = [summary('lead')];
    subject.transcripts.set('lead', {
      file: 'f',
      pages: [[usage(1, { cachePolicy }), usage(2, { cachePolicy, input: undefined })]],
    });
    // Act
    const actual = await analyze(new ContextAnalyzer(subject.deps));
    // Assert
    expect(actual.kpis.calls).toBe(1);
    expect(actual.kpis.cost.usdMicros).toBeGreaterThan(0);
    expect(actual.members[0]?.status).toBe('partial');
    expect(actual.partial?.why).toContain('incomplete usage records');
  });
}

describe('the fixed load of the ferret the page is on', () => {
  test('is that ferret’s launch record against its own first request, and says so when there is none', async () => {
    const h = new Harness();
    h.ferrets = [summary('lead'), summary('kid', 'lead', 5)];
    h.transcripts.set('lead', { file: 'f1', pages: [turnOf(0, 'a')] });
    h.transcripts.set('kid', { file: 'f2', pages: [turnOf(0, 'b')] });
    h.deps.launchRecord = async ferret =>
      ferret === 'lead'
        ? { at: instantFromEpochMs(T0), entries: [{ kind: 'mcp', name: 'idle-server', bytes: 400 }] }
        : undefined;
    const answer = await analyze(new ContextAnalyzer(h.deps));
    expect(answer.fixedLoad).toMatchObject({
      ferret: 'lead',
      record: { status: 'recorded' },
      firstRequest: 9_100,
      rows: [{ name: 'idle-server', use: 'never-used' }],
    });
    h.deps.launchRecord = async () => {
      throw new Error('unreadable');
    };
    expect((await analyze(new ContextAnalyzer(h.deps), 'kid', 'self')).fixedLoad.record).toEqual({
      status: 'none',
      why: 'No launch record',
    });
    h.deps.launchRecord = undefined;
    expect((await analyze(new ContextAnalyzer(h.deps), 'kid', 'self')).fixedLoad.record).toMatchObject({
      status: 'none',
      why: expect.stringContaining('keeps no launch record'),
    });
  });
});
