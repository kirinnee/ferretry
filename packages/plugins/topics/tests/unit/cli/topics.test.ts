/** `fy topic …`: the verbs of Topics' own CLI half, over a client that answers each route from a table (made-up documents). */

import { describe, expect, test } from 'bun:test';
import type { PluginClient, TerminalIo, VerbInvocation } from '@ferretry/kernel/manifest';
import cli from '../../../cli/index.ts';
import manifest from '../../../manifest.ts';

const TOPIC_READ = { id: 'A1', etag: 'A1.v1', agendas: [], topic: { title: 'T', premise: 'P', context: '', tabs: [] } };

function run(files: Record<string, string> = {}, answers: Record<string, unknown> = {}, owner = false) {
  const calls: {
    route: string;
    init?: {
      params?: Record<string, string>;
      query?: Record<string, string>;
      body?: unknown;
      headers?: Record<string, string>;
    };
  }[] = [];
  const out: string[] = [];
  const err: string[] = [];
  const replies: Record<string, unknown> = {
    'POST /v1/topics': { id: 'A1', etag: 'A1.v1' },
    'GET /v1/topics': { rows: [{ id: 'A1', title: 'Release 5', state: 'open' }] },
    'GET /v1/topics/:id': TOPIC_READ,
    'PUT /v1/topics/:id': { etag: 'A1.v2', changed: true },
    'GET /v1/agendas': { agendas: [{ id: 'A2', title: 'Spec', state: 'open', action: 'got-it', whose: 'f1' }] },
    ...answers,
  };
  const client: PluginClient = {
    call: async (route, init) => {
      calls.push({ route, ...(init === undefined ? {} : { init: init as never }) });
      const answer = replies[route];
      return (typeof answer === 'function' ? answer(init) : answer) as never;
    },
    subscribe: () => () => {},
  };
  const io: TerminalIo = {
    out: text => out.push(text.replace(/\n$/u, '')),
    err: text => err.push(text.replace(/\n$/u, '')),
    isTty: false,
  };
  const half = cli.build?.({
    manifest,
    client,
    io,
    env: owner ? {} : { FY_SESSION_ID: 'f1' },
    readText: async path => {
      const found = files[path];
      if (found === undefined) throw new Error(`no such file ${path}`);
      return found;
    },
    clock: { now: () => ({}) as never, nowMs: () => 0 },
  });
  if (half === undefined) throw new Error('missing CLI half');
  const verb = async (name: string, args: string[] = [], options: VerbInvocation['options'] = {}) =>
    await (half.verbs as unknown as Record<string, (invocation: VerbInvocation) => Promise<number>>)[name]?.({
      args,
      options,
    });
  return { calls, out, err, verb };
}

const TOPIC_FILE =
  'title: Release 5\npremise: We ship.\ntabs:\n  - { id: status, title: Status, type: status, body: ok }\n';

describe('fy topic', () => {
  test('new reads a bare topic or a wrapped one and sends it with a request id', async () => {
    const r = run({ 'a.yaml': TOPIC_FILE, 'b.yaml': `topic:\n  title: T\n  premise: P\n  tabs: []\nurgency: 2\n` });
    expect(await r.verb('topic new', [], { file: 'a.yaml' })).toBe(0);
    expect(await r.verb('topic new', [], { file: 'b.yaml' })).toBe(0);
    expect(r.out[0]).toContain('topic #T1 created (A1.v1)');
    expect(r.calls[0]?.init?.body).toMatchObject({ topic: { title: 'Release 5' } });
    expect(r.calls[0]?.init?.headers?.['x-fy-request-id']).toBeDefined();
    expect(r.calls[1]?.init?.body).toMatchObject({ urgency: 2 });
  });

  test('says what is wrong with a file instead of sending it', async () => {
    const r = run({
      'bad.yaml': 'title: T\n',
      'broken.yaml': 'a: [',
      'huge.yaml': 'x'.repeat(5_000_000),
      'scalar.yaml': 'just words',
    });
    expect(await r.verb('topic new', [], {})).toBe(1);
    expect(r.err.at(-1)).toContain('say which file');
    expect(await r.verb('topic new', [], { file: 'bad.yaml' })).toBe(1);
    expect(r.err.at(-1)).toContain('not a valid document');
    expect(await r.verb('topic new', [], { file: 'broken.yaml' })).toBe(1);
    expect(r.err.at(-1)).toContain('does not parse');
    expect(await r.verb('topic new', [], { file: 'huge.yaml' })).toBe(1);
    expect(r.err.at(-1)).toContain('larger than');
    expect(await r.verb('topic new', [], { file: 'scalar.yaml' })).toBe(1);
    expect(r.err.at(-1)).toContain('not a valid document');
    expect(await r.verb('topic new', [], { file: 'missing.yaml' })).toBe(1);
    expect(r.calls).toEqual([]);
  });

  test('show prints the topic, or the very file put takes back', async () => {
    const r = run();
    expect(await r.verb('topic show <id>', ['T1'], {})).toBe(0);
    expect(JSON.parse(r.out[0] as string)).toMatchObject({ id: 'A1' });
    expect(await r.verb('topic show <id>', ['T1'], { yaml: true })).toBe(0);
    expect(r.out[1]).toContain('etag: A1.v1');
    expect(r.out[1]).toContain('fy topic put T1 --file');
  });

  test('the goal is a line of the file, under the title, and "what changed" names it', async () => {
    const topic = { title: 'Release 5', premise: 'We ship.', context: '', tabs: [], pinned: [] };
    const read = { ...TOPIC_READ, goal: 'Beans all summer.', topic, previous: { at: '2026-12-28T07:00:00.000Z' } };
    const r = run(
      { 'a.yaml': `goal: Beans.\n${TOPIC_FILE}` },
      {
        'GET /v1/topics/:id': read,
        'GET /v1/topics/:id/previous': { of: TOPIC_READ.etag, at: read.previous.at, goal: 'Peas.', topic },
      },
    );
    await r.verb('topic show <id>', ['T1'], { yaml: true });
    expect(r.out[0]).toMatch(/title: Release 5\n\s+goal: Beans all summer\.\n\s+premise: /u);
    await r.verb('topic show <id>', ['T1'], { changes: true });
    expect(r.out[1]).toContain('Goal');
    expect(r.out[1]).toContain('Peas.');
    expect(await r.verb('topic new', [], { file: 'a.yaml' })).toBe(0);
    expect(r.calls.at(-1)?.init?.body).toMatchObject({ topic: { goal: 'Beans.' } });
  });

  test('put sends the whole document and says whether anything changed', async () => {
    const r = run({ 'p.yaml': 'etag: A1.v1\ntopic:\n  title: T\n  premise: P\n  tabs: []\n' }, {});
    expect(await r.verb('topic put <id>', ['T1'], { file: 'p.yaml' })).toBe(0);
    expect(r.out[0]).toContain('#T1 written (A1.v2)');
    const quiet = run(
      { 'p.yaml': 'etag: A1.v1\ntopic:\n  title: T\n  premise: P\n  tabs: []\n' },
      { 'PUT /v1/topics/:id': { etag: 'A1.v1', changed: false } },
    );
    await quiet.verb('topic put <id>', ['T1'], { file: 'p.yaml' });
    expect(quiet.out[0]).toBe('#T1: no change');
  });

  test('put prints the daemon’s one hint under what it wrote, when there is one', async () => {
    const r = run(
      { 'p.yaml': 'etag: A1.v1\ntopic:\n  title: T\n  premise: P\n  tabs: []\n' },
      { 'PUT /v1/topics/:id': { etag: 'A1.v2', changed: true, hint: 'Read it whole first.' } },
    );
    await r.verb('topic put <id>', ['T1'], { file: 'p.yaml' });
    expect(r.out[0]).toBe('#T1 written (A1.v2)\nRead it whole first.');
  });

  test('close, open and delete go to the daemon from a ferret too (it decides who may); the answer says what happened', async () => {
    const ferret = run(
      {},
      { 'POST /v1/topics/:id/close': { closed: true }, 'POST /v1/topics/:id/delete': { deleted: true } },
    );
    expect(await ferret.verb('topic close <id>', ['T1'], { why: 'all done' })).toBe(0);
    expect(await ferret.verb('topic delete <id>', ['T1'], { why: 'a wrong start' })).toBe(0);
    expect(ferret.calls.map(call => call.route)).toEqual(['POST /v1/topics/:id/close', 'POST /v1/topics/:id/delete']);
    expect(ferret.calls[1]?.init?.body).toEqual({ why: 'a wrong start' });
    expect(ferret.out.join(' ')).toContain('is deleted');
    const r = run(
      {},
      {
        'POST /v1/topics/:id/close': { closed: true },
        'POST /v1/topics/:id/open': { opened: true },
        'POST /v1/topics/:id/delete': { deleted: true },
      },
      true,
    );
    expect(await r.verb('topic close <id>', ['T1'], { why: 'finished' })).toBe(0);
    expect(r.calls[0]?.init?.body).toEqual({ why: 'finished' });
    expect(await r.verb('topic open <id>', ['T1'], {})).toBe(0);
    expect(await r.verb('topic delete <id>', ['T1'], {})).toBe(0);
    expect(r.out).toEqual(['#T1 is closed', '#T1 is open again', '#T1 is deleted; topic open brings it back']);
    const nothing = run(
      {},
      {
        'POST /v1/topics/:id/close': { closed: false },
        'POST /v1/topics/:id/open': { opened: false },
        'POST /v1/topics/:id/delete': { deleted: false },
      },
      true,
    );
    await nothing.verb('topic close <id>', ['T1'], {});
    await nothing.verb('topic open <id>', ['T1'], {});
    await nothing.verb('topic delete <id>', ['T1'], {});
    expect(nothing.out.join(' ')).toContain('is deleted already: nothing to delete');
    expect(nothing.calls[0]?.init?.body).toEqual({});
    expect(nothing.out.join(' ')).toContain('nothing to close');
    expect(nothing.out.join(' ')).toContain('left as it is');
  });

  test('merge joins topics with a reason and says what moved and until when it can be taken back; undo takes it back', async () => {
    const joined = {
      into: 'A4',
      joined: ['A9', 'A7'],
      already: [],
      items: 5,
      open: 2,
      tabs: 3,
      word: 'ask',
      notes: ['#T9 asks before it goes on by itself, so #T4 does now.'],
      undoUntil: '2027-01-29T08:00:00.000Z',
    };
    const back = { undone: true, topic: 'A9', items: 3, notes: ['One tab stayed.'] };
    const r = run({}, { 'POST /v1/topics/:id/merge': joined, 'POST /v1/topics/:id/unmerge': back });
    expect(await r.verb('topic merge', ['T9', 'T7'], { into: 'T4', why: 'one plan' })).toBe(0);
    expect(r.calls[0]?.route).toBe('POST /v1/topics/:id/merge');
    expect(r.calls[0]?.init?.params).toEqual({ id: 'A4' });
    expect(r.calls[0]?.init?.body).toEqual({ from: ['A9', 'A7'], why: 'one plan' });
    expect(r.out.join('\n')).toContain('#T9, #T7 joined into #T4: 5 items moved (2 still wait for an answer), 3 tabs');
    expect(r.out.join('\n')).toContain(
      'take it back with: fy topic merge --undo <topic> (until 2027-01-29T08:00:00.000Z)',
    );
    expect(await r.verb('topic merge', [], { undo: 'T9' })).toBe(0);
    expect(r.calls[1]?.route).toBe('POST /v1/topics/:id/unmerge');
    expect(r.out.join('\n')).toContain('#T9 is on its own again: 3 items went back');
    expect(r.out.join('\n')).toContain('One tab stayed.');
    // Joined already: nothing to join, and no line about taking it back.
    const again = run({}, { 'POST /v1/topics/:id/merge': { ...joined, joined: [], already: ['A9'] } });
    expect(await again.verb('topic merge', ['T9'], { into: 'T4' })).toBe(0);
    expect(again.calls[0]?.init?.body).toEqual({ from: ['A9'] });
    expect(again.out.join('\n')).toContain('nothing to join: #T9 were joined into #T4 already');
    expect(again.out.join('\n')).not.toContain('take it back with');
  });

  test('ls at the owner’s terminal lists every open topic as it always did, in one call', async () => {
    const r = run({}, {}, true);
    await r.verb('topic ls', [], {});
    expect(r.out).toEqual(['#T1  Release 5']);
    expect(r.calls.map(call => call.route)).toEqual(['GET /v1/topics']);
    const empty = run({}, { 'GET /v1/topics': { rows: [] } }, true);
    await empty.verb('topic ls', [], {});
    expect(empty.out[0]).toBe('no topics');
  });
});

/** A topic row as the list route returns it: only `from` / `raiser` say whose it is. */
const row = (id: string, title: string, owner: { from?: string; raiser?: string } = {}) => ({
  id,
  title,
  state: 'open',
  type: 'topic',
  raisedBy: owner.from === undefined ? 'human' : 'agent',
  ...owner,
});

describe('fy topic ls inside a ferret', () => {
  const ITEMS: Record<string, unknown> = {
    A1: {
      agendas: [
        { id: 'A2', title: 'Pick a date', state: 'open', action: 'choice', whose: 'f1' },
        { id: 'A3', title: 'FYI: shipped', state: 'open', action: 'got-it', whose: 'f1' },
      ],
    },
    A5: { agendas: [] },
  };
  const itemsOf = (init?: { query?: Record<string, string> }) => ITEMS[init?.query?.topic ?? ''] ?? { agendas: [] };

  test('says what is yours first with its open items under it, then only how many are by others', async () => {
    const r = run(
      {},
      {
        'GET /v1/topics': {
          rows: [
            row('A7', 'Theirs', { from: 'f9' }),
            row('A1', 'Release 5', { from: 'f1' }),
            row('A8', 'The owner’s'),
            row('A5', 'Raised as', { raiser: 'f1' }),
          ],
          next: null,
        },
        'GET /v1/agendas': itemsOf,
      },
    );
    expect(await r.verb('topic ls', [], {})).toBe(0);
    expect(r.out).toEqual([
      [
        'Yours:',
        '#T1  Release 5',
        '  A2  [choice]  Pick a date  · yours',
        '  A3  [got-it]  FYI: shipped  · yours',
        '#T5  Raised as',
        '  no open items',
        'Not yours (newest first):',
        '#T7  Theirs',
        '#T8  The owner’s',
      ].join('\n'),
    ]);
    // The items are read with the route a ferret already has: the open ones of each own topic.
    const reads = r.calls.filter(call => call.route === 'GET /v1/agendas');
    expect(reads.map(call => call.init?.query)).toEqual([
      { topic: 'A1', state: 'open' },
      { topic: 'A5', state: 'open' },
    ]);
  });

  describe('what other leads tidied of its own things', () => {
    const own = {
      'GET /v1/topics': { rows: [row('A1', 'Release 5', { from: 'f1' })], next: null },
      'GET /v1/agendas': itemsOf,
    };
    const line = (more: Record<string, unknown>) => ({
      id: 9,
      ask: 'A9',
      title: 'Shed roof',
      kind: 'closed',
      what: 'topic',
      byName: 'Zeus',
      at: '2026-12-29T09:00:00.000Z',
      until: '2027-01-28T09:00:00.000Z',
      live: true,
      ...more,
    });

    test('a block of one line each, the ferret’s own asked by its id, and the rest counted', async () => {
      const r = run(
        {},
        {
          ...own,
          'GET /v1/tidy': {
            lines: [
              line({ kind: 'joined', into: 'A4', why: 'same work' }),
              line({ ask: 'A12', title: 'Pick a date', what: 'item', kind: 'joined', into: 'A13', byName: 'Hera' }),
              line({ ask: 'A5', title: 'Old plans', why: 'all done' }),
              line({ ask: 'A6', title: 'Wrong start', kind: 'deleted' }),
            ],
            more: 4,
          },
        },
      );
      await r.verb('topic ls', [], {});
      expect(r.calls.find(call => call.route === 'GET /v1/tidy')?.init?.query).toEqual({ ferret: 'f1' });
      expect(r.out[0]).toEndWith(
        [
          'Tidied by other leads:',
          "#T9 'Shed roof' joined into #T4 by Zeus: same work",
          "^A12 'Pick a date' joined into ^A13 by Hera",
          "#T5 'Old plans' closed by Zeus: all done",
          "#T6 'Wrong start' deleted by Zeus",
          'and 4 more',
        ].join('\n'),
      );
    });

    test('nothing at all, no heading either, when there is none, or the read fails', async () => {
      const none = run({}, { ...own, 'GET /v1/tidy': { lines: [], more: 0 } });
      await none.verb('topic ls', [], {});
      expect(none.out[0]).not.toContain('Tidied');
      const failed = run({}, { ...own, 'GET /v1/tidy': () => Promise.reject(new Error('the daemon is busy')) });
      expect(await failed.verb('topic ls', [], {})).toBe(0);
      expect(failed.out[0]).not.toContain('Tidied');
    });
  });

  test('follows the list’s cursor, so a topic of its own past the first page is not lost', async () => {
    const pages = [
      { rows: [row('A7', 'Theirs', { from: 'f9' })], next: 'c1' },
      { rows: [row('A1', 'Release 5', { from: 'f1' })], next: null },
    ];
    const r = run({}, { 'GET /v1/topics': () => pages.shift(), 'GET /v1/agendas': itemsOf });
    await r.verb('topic ls', [], {});
    const lists = r.calls.filter(call => call.route === 'GET /v1/topics');
    expect(lists).toHaveLength(2);
    expect(lists[0]?.init?.query?.cursor).toBeUndefined();
    expect(lists[1]?.init?.query?.cursor).toBe('c1');
    expect(r.out[0]).toContain('Yours:\n#T1  Release 5');
    expect(r.out[0]).toEndWith('Not yours (newest first):\n#T7  Theirs');
  });

  test('with none of its own it says so and how to make one; with no topic at all, only that', async () => {
    const some = run({}, { 'GET /v1/topics': { rows: [row('A7', 'Theirs', { from: 'f9' })], next: null } });
    await some.verb('topic ls', [], {});
    expect(some.out[0]).toBe(
      [
        'Yours: none. (A topic is made with `fy topic new --file t.yaml`.)',
        'Not yours (newest first):',
        '#T7  Theirs',
      ].join('\n'),
    );
    expect(some.calls.some(call => call.route === 'GET /v1/agendas')).toBe(false);
    const none = run({}, { 'GET /v1/topics': { rows: [], next: null } });
    await none.verb('topic ls', [], {});
    expect(none.out[0]).toBe('Yours: none. (A topic is made with `fy topic new --file t.yaml`.)');
  });

  test('names the newest 20 that are not yours and only counts the rest', async () => {
    const rows = Array.from({ length: 23 }, (_, at) => row(`A${at + 100}`, `Theirs ${at + 100}`, { from: 'f9' }));
    const r = run({}, { 'GET /v1/topics': { rows, next: null } });
    await r.verb('topic ls', [], {});
    const lines = (r.out[0] ?? '').split('\n');
    expect(lines.filter(line => /^#T1[0-9]{2} {2}Theirs/u.test(line))).toHaveLength(20);
    expect(lines).toContain('#T100  Theirs 100');
    expect(lines).not.toContain('#T120  Theirs 120');
    expect(lines.at(-1)).toBe('3 more that are not yours');
  });

  test('says where the items of a topic go on when more than a page are open', async () => {
    const r = run(
      {},
      {
        'GET /v1/topics': { rows: [row('A1', 'Release 5', { from: 'f1' })], next: null },
        'GET /v1/agendas': {
          agendas: [{ id: 'A2', title: 'Pick a date', state: 'open', action: 'choice', whose: 'f1' }],
          next: 'A2',
        },
      },
    );
    await r.verb('topic ls', [], {});
    expect(r.out[0]).toContain('  more: fy topic items T1 --state open --before A2');
  });

  test('stops at a page limit instead of walking a list that never ends, and says it did', async () => {
    const r = run({}, { 'GET /v1/topics': () => ({ rows: [row('A7', 'Theirs', { from: 'f9' })], next: 'again' }) });
    expect(await r.verb('topic ls', [], {})).toBe(0);
    expect(r.calls.filter(call => call.route === 'GET /v1/topics').length).toBeLessThanOrEqual(50);
    expect(r.out[0]).toContain('the list goes on');
  });
});

describe('fy topic items', () => {
  test('lists what is on a topic, only in the state asked for', async () => {
    const r = run();
    expect(await r.verb('topic items <id>', ['T1'], { state: 'open' })).toBe(0);
    expect(r.out[0]).toBe('A2  [open, got-it]  Spec  · yours');
    expect(r.calls[0]?.init?.query).toEqual({ topic: 'A1', state: 'open' });
    const empty = run({}, { 'GET /v1/agendas': { agendas: [] } });
    await empty.verb('topic items <id>', ['T1'], {});
    expect(empty.out[0]).toBe('no items');
    expect(empty.calls[0]?.init?.query).toEqual({ topic: 'A1' });
  });

  test("says whose EVERY item is, from the side of the ferret that reads: yours, another ferret's, or no ferret yet", async () => {
    const item = (id: string, whose?: string) => ({
      id,
      title: `Item ${id}`,
      state: 'answered',
      action: 'choice',
      ...(whose === undefined ? {} : { whose }),
    });
    const r = run({}, { 'GET /v1/agendas': { agendas: [item('A9', 'fx-birch'), item('A8', 'f1'), item('A7')] } });
    expect(await r.verb('topic items <id>', ['T1'], {})).toBe(0);
    expect(r.out[0]?.split('\n')).toEqual([
      "A9  [answered, choice]  Item A9  · fx-birch's, nothing for you to do",
      'A8  [answered, choice]  Item A8  · yours',
      'A7  [answered, choice]  Item A7  · no ferret yet',
    ]);
  });

  test('at the owner\'s terminal nobody is "you": it says whose an item is, and that no ferret has it', async () => {
    const mine = { id: 'A9', title: 'Which till?', state: 'open', action: 'choice', whose: 'fx-birch' };
    const none = { id: 'A8', title: 'Which lamp?', state: 'open', action: 'choice' };
    const r = run({}, { 'GET /v1/agendas': { agendas: [mine, none] } }, true);
    expect(await r.verb('topic items <id>', ['T1'], {})).toBe(0);
    expect(r.out[0]?.split('\n')).toEqual([
      "A9  [open, choice]  Which till?  · fx-birch's",
      'A8  [open, choice]  Which lamp?  · no ferret yet',
    ]);
  });

  test('`topic show` marks each item of its list from the side of the reader', async () => {
    const agendas = [
      {
        id: 'A9',
        title: 'Theirs',
        state: 'answered',
        waiting: 'ferret',
        action: 'choice',
        urgency: 1,
        at: 'x',
        whose: 'fx-birch',
      },
      { id: 'A8', title: 'Mine', state: 'open', waiting: 'owner', action: 'choice', urgency: 1, at: 'x', whose: 'f1' },
      { id: 'A7', title: 'Nobody', state: 'answered', waiting: 'ferret', action: 'choice', urgency: 1, at: 'x' },
    ];
    const r = run({}, { 'GET /v1/topics/:id': { ...TOPIC_READ, agendas } });
    expect(await r.verb('topic show <id>', ['T1'], {})).toBe(0);
    const shown = JSON.parse(r.out[0] ?? '{}') as { agendas: { id: string; mark: string }[] };
    expect(shown.agendas.map(each => [each.id, each.mark])).toEqual([
      ['A9', "fx-birch's, nothing for you to do"],
      ['A8', 'yours'],
      ['A7', 'no ferret yet'],
    ]);
  });

  test('says where the closed ones go on, and takes the id to go on from', async () => {
    const paged = run(
      {},
      {
        'GET /v1/agendas': {
          agendas: [{ id: 'A9', title: 'Old', state: 'answered', action: 'got-it', whose: 'f1' }],
          next: 'A9',
        },
      },
    );
    expect(await paged.verb('topic items <id>', ['T1'], { state: 'closed', before: 'A20' })).toBe(0);
    expect(paged.calls[0]?.init?.query).toEqual({ topic: 'A1', state: 'closed', before: 'A20' });
    expect(paged.out[0]).toBe(
      'A9  [answered, got-it]  Old  · yours\nmore: fy topic items T1 --state closed --before A9',
    );
    const open = run(
      {},
      {
        'GET /v1/agendas': {
          agendas: [{ id: 'A9', title: 'Old', state: 'open', action: 'got-it', whose: 'f1' }],
          next: 'A9',
        },
      },
    );
    await open.verb('topic items <id>', ['T1'], {});
    // a walk with no state goes on with no state: a state added here would skip every item that is not in it
    expect(open.out[0]).toBe('A9  [open, got-it]  Old  · yours\nmore: fy topic items T1 --before A9');
  });
});

describe('the verbs of Topics, by their declarations', () => {
  const verbs = manifest.actions?.cli ?? [];
  const named = (line: string) => verbs.find(each => each.verb === line);

  test('Topics declares the eight topic verbs, each its own (no other plugin named)', () => {
    for (const line of [
      'topic new',
      'topic show <id>',
      'topic put <id>',
      'topic ls',
      'topic items <id>',
      'topic autonomy <id> <value>',
      'topic pin <id> <text>',
      'topic unpin <id> <pin-id>',
    ]) {
      expect(named(line), line).toBeDefined();
      expect(named(line)?.withPlugin, line).toBeUndefined();
    }
  });

  test('the handlers answer for exactly the verbs it declares', () => {
    const half = cli.build?.({ manifest, client: {} as never, io: {} as never, clock: {} as never } as never);
    expect(Object.keys(half?.verbs ?? {}).sort()).toEqual(verbs.map(each => each.verb).sort());
  });
});

describe('fy topic show --changes', () => {
  const PREVIOUS = {
    id: 'A1',
    etag: 'A1.v1',
    of: 'A1.v2',
    at: '2026-12-18T10:00:00.000Z',
    topic: { title: 'T', premise: 'Old premise', context: '', tabs: [] },
  };

  test('says a topic written once has no earlier version, and reads nothing more', async () => {
    const r = run();
    expect(await r.verb('topic show <id>', ['T1'], { changes: true })).toBe(0);
    expect(r.out.join('\n')).toBe('#T1 has no earlier version: it has been written once');
    expect(r.calls.map(call => call.route)).toEqual(['GET /v1/topics/:id']);
  });

  test('prints what the last rewrite changed, as text', async () => {
    const r = run(
      {},
      {
        'GET /v1/topics/:id': { ...TOPIC_READ, etag: 'A1.v2', previous: { etag: 'A1.v1', at: PREVIOUS.at } },
        'GET /v1/topics/:id/previous': PREVIOUS,
      },
    );
    expect(await r.verb('topic show <id>', ['T1'], { changes: true })).toBe(0);
    expect(r.out.join('\n')).toContain('#T1: changed since 2026-12-18T10:00:00.000Z');
    expect(r.out.join('\n')).toContain('## Premise\n\n- Old premise\n\n+ P');
  });

  for (const kind of ['topic'] as const) {
    const id = 'A1';
    const word = 'T1';
    const route = 'GET /v1/topics/:id';
    const verb = 'topic show <id>';
    const body = TOPIC_READ.topic;

    test(`${verb}: a rewrite between the reads retries both and never compares v2 with itself`, async () => {
      let reads = 0;
      const r = run(
        {},
        {
          [route]: () => ({
            etag: `${id}.v${++reads === 1 ? 2 : 3}`,
            previous: { at: PREVIOUS.at },
            [kind]: { ...body, premise: reads === 1 ? 'Ship Tuesday' : 'Ship Wednesday' },
          }),
          [`${route}/previous`]: { of: `${id}.v3`, at: PREVIOUS.at, [kind]: { ...body, premise: 'Ship Tuesday' } },
        },
      );
      expect(await r.verb(verb, [word], { changes: true })).toBe(0);
      expect(r.calls.map(call => call.route)).toEqual([route, `${route}/previous`, route, `${route}/previous`]);
      expect(r.out.join('\n')).toContain('- Ship Tuesday\n\n+ Ship Wednesday');
      expect(r.out.join('\n')).not.toContain('nothing changed');
    });

    test(`${verb}: repeated rewrites stop after two pairs and ask to try again`, async () => {
      const r = run(
        {},
        {
          [route]: { etag: `${id}.v2`, previous: { at: PREVIOUS.at }, [kind]: body },
          [`${route}/previous`]: { of: `${id}.v3`, at: PREVIOUS.at, [kind]: body },
        },
      );
      expect(await r.verb(verb, [word], { changes: true })).toBe(1);
      expect(r.calls).toHaveLength(4);
      expect(r.out).toEqual([]);
      expect(r.err.join('\n')).toContain('is being rewritten right now, try again');
    });

    test(`${verb}: refuses malformed diff bodies at the read boundary`, async () => {
      const r = run(
        {},
        {
          [route]: { etag: `${id}.v2`, previous: { at: PREVIOUS.at }, [kind]: null },
          [`${route}/previous`]: { of: `${id}.v2`, at: PREVIOUS.at, [kind]: body },
        },
      );
      expect(await r.verb(verb, [word], { changes: true })).toBe(1);
      expect(r.calls.map(call => call.route)).toContain(route);
      expect(r.out).toEqual([]);
    });
  }
});

test('owner shortcuts PUT the whole topic and preserve all other fields; ferrets are refused', async () => {
  const topic = { ...TOPIC_READ.topic, autonomy: 'ask', pinned: [{ id: 'idea', text: 'Keep it' }] };
  const owner = run({}, { 'GET /v1/topics/:id': { ...TOPIC_READ, topic } }, true);
  expect(await owner.verb('topic autonomy <id> <value>', ['T1', 'own'])).toBe(0);
  expect(owner.calls.at(-1)?.init?.headers?.['x-fy-topic-owner-write']).toBe('1');
  expect(owner.calls.at(-1)?.init?.body).toEqual({ etag: 'A1.v1', topic: { ...topic, autonomy: 'own' } });
  expect(await owner.verb('topic pin <id> <text>', ['T1', 'Another idea'])).toBe(0);
  expect(owner.calls.at(-1)?.init?.body).toMatchObject({
    topic: { pinned: [topic.pinned[0], { text: 'Another idea' }] },
  });
  expect(await owner.verb('topic unpin <id> <pin-id>', ['T1', 'idea'])).toBe(0);
  expect(owner.calls.at(-1)?.init?.body).toMatchObject({ topic: { pinned: [], autonomy: 'ask' } });
  expect(await owner.verb('topic unpin <id> <pin-id>', ['T1', 'missing'])).toBe(1);
  expect(owner.err.at(-1)).toContain('no pinned suggestion');
  expect(await owner.verb('topic autonomy <id> <value>', ['T1', 'yes'])).toBe(1);
  const agent = run();
  for (const [verb, value] of [
    ['topic autonomy <id> <value>', 'own'],
    ['topic pin <id> <text>', 'text'],
    ['topic unpin <id> <pin-id>', 'idea'],
  ])
    expect(await agent.verb(verb as string, ['T1', value as string])).toBe(1);
  expect(agent.err.join(' ')).toContain("owner's");
  expect(agent.calls).toEqual([]);
});

test('topic YAML carries answered autonomy and pins, and old topics stay unanswered on round trip', async () => {
  for (const fields of [{}, { autonomy: 'own', pinned: [{ id: 'idea', text: 'Keep it' }] }]) {
    const topic = { ...TOPIC_READ.topic, pinned: [], ...fields };
    const files: Record<string, string> = {};
    const r = run(files, { 'GET /v1/topics/:id': { ...TOPIC_READ, topic } });
    expect(await r.verb('topic show <id>', ['T1'], { yaml: true })).toBe(0);
    files['roundtrip.yaml'] = r.out[0] as string;
    expect(await r.verb('topic put <id>', ['T1'], { file: 'roundtrip.yaml' })).toBe(0);
    expect(r.calls.at(-1)?.init?.body).toEqual({ etag: 'A1.v1', topic });
    if (!('autonomy' in fields)) expect(files['roundtrip.yaml']).not.toContain('autonomy:');
  }
});

describe('--new and --reason on fy topic new', () => {
  const NEAR = { 'f.yaml': TOPIC_FILE };

  test('--new needs no reason, and a blank one is none', async () => {
    for (const reason of [undefined, '   ']) {
      const r = run(NEAR);
      expect(
        await r.verb('topic new', [], { file: 'f.yaml', new: true, ...(reason === undefined ? {} : { reason }) }),
      ).toBe(0);
      expect(r.calls.map(call => call.route)).toEqual(['POST /v1/topics']);
      expect(r.calls[0]?.init?.body).toMatchObject({ newItem: {} });
      expect(JSON.stringify(r.calls[0]?.init?.body)).not.toContain('reason');
    }
  });

  test('--new with a reason sends it, trimmed, as the newItem the daemon shows on the topic', async () => {
    const r = run(NEAR);
    expect(await r.verb('topic new', [], { file: 'f.yaml', new: true, reason: '  a different release  ' })).toBe(0);
    expect(r.calls.map(call => call.route)).toEqual(['POST /v1/topics']);
    expect(r.calls[0]?.init?.body).toMatchObject({ newItem: { reason: 'a different release' } });
  });
});

describe('how a command names a topic', () => {
  const FILE = 'etag: A1.v1\ntopic:\n  title: T\n  premise: P\n  tabs: []\n';
  test('T1 and "#T1" in quotes are the same topic; A1 and ^A1 are none, and nothing is sent', async () => {
    for (const typed of ['A1', '^A1']) {
      const r = run({ 'p.yaml': FILE });
      expect(await r.verb('topic put <id>', [typed], { file: 'p.yaml' })).toBe(1);
      expect(r.err.join('')).toContain(`"${typed}" is no topic: write it like T12`);
      expect(r.calls).toEqual([]);
    }
    for (const typed of ['T1', '#T1', 't1']) {
      const r = run({ 'p.yaml': FILE });
      expect(await r.verb('topic put <id>', [typed], { file: 'p.yaml' })).toBe(0);
      expect(r.calls.at(-1)?.init?.params).toEqual({ id: 'A1' });
      expect(r.out).toEqual(['#T1 written (A1.v2)']);
    }
  });

  // A shell drops an unquoted #T1 and every word behind it: the verb comes with nothing.
  for (const verb of [
    'topic put <id>',
    'topic autonomy <id> <value>',
    'topic pin <id> <text>',
    'topic unpin <id> <pin-id>',
    'topic show <id>',
    'topic items <id>',
  ])
    test(`${verb} with no topic is an error with the cure, and touches nothing`, async () => {
      const r = run({ 'p.yaml': FILE }, {}, true);
      expect(await r.verb(verb, [], { file: 'p.yaml' })).toBe(1);
      expect(r.err).toEqual([
        'no topic is named: write it like T12, without the sign, or put it in quotes: "#T12" (a shell drops a bare # and all behind it)',
      ]);
      expect(r.calls).toEqual([]);
    });

  test('a file whose words YAML would drop is refused with its line, and nothing is sent', async () => {
    const r = run({
      'new.yaml': 'title: Release 5\npremise: We ship, see #T3 for the rules.\ntabs: []\n',
      'put.yaml': 'etag: A1.v1\ntopic:\n  title: T #T3\n  premise: P\n  tabs: []\n',
      'fine.yaml': '# my own note\ntitle: Release 5\npremise: "We ship, see #T3."\ntabs: []\n',
    });
    expect(await r.verb('topic new', [], { file: 'new.yaml' })).toBe(1);
    expect(r.err.at(-1)).toStartWith('new.yaml, line 2: YAML reads #T3 as a comment');
    expect(await r.verb('topic put <id>', ['T1'], { file: 'put.yaml' })).toBe(1);
    expect(r.err.at(-1)).toStartWith('put.yaml, line 3: YAML reads #T3 as a comment');
    expect(r.calls).toEqual([]);
    expect(await r.verb('topic new', [], { file: 'fine.yaml' })).toBe(0);
    expect(r.calls[0]?.init?.body).toMatchObject({ topic: { premise: 'We ship, see #T3.' } });
  });
});
