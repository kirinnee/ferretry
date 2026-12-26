import { describe, expect, test } from 'bun:test';
import type { PluginClient, TerminalIo, VerbInvocation } from '@ferretry/kernel/manifest';
import cli from '../../../cli/index.ts';
import manifest from '../../../manifest.ts';

const TOPIC_READ = { id: 'A1', etag: 'A1.v1', topic: { title: 'T', premise: 'P', context: '', tabs: [] } };
const AGENDA_READ = {
  id: 'A2',
  etag: 'A2.v1',
  agenda: {
    title: 'A',
    topic: 'A1',
    premise: 'P',
    context: '',
    whereWeAre: 'W',
    rounds: [
      {
        action: { type: 'got-it' },
        after: 'x',
        reply: { at: '2026-12-17T00:00:00.000Z', by: 'host', answer: { effect: 'done' } },
      },
    ],
    links: { tasks: [], artifacts: [] },
  },
};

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
    'POST /v1/agendas': { id: 'A2', etag: 'A2.v1' },
    'GET /v1/agendas': { agendas: [{ id: 'A2', title: 'Spec', state: 'open', action: 'got-it' }] },
    'GET /v1/agendas/:id': AGENDA_READ,
    'PUT /v1/agendas/:id': { etag: 'A2.v2', changed: false },
    'POST /v1/agendas/:id/answer': { answered: true },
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
  test('agenda put strips only the read-only reply and refuses a misspelled round field by name', async () => {
    const document = structuredClone(AGENDA_READ);
    Object.assign(document.agenda.rounds[0] as object, { due: 'Tomorrow' });
    const r = run({ 'misspelled.yaml': JSON.stringify({ etag: document.etag, agenda: document.agenda }) });
    expect(await r.verb('topic agenda put <id>', ['A2'], { file: 'misspelled.yaml' })).toBe(1);
    expect(r.err.join('\n')).toContain('due');
    expect(r.err.join('\n')).toContain('agenda.rounds.0');
    expect(r.calls).toEqual([]);
  });
  test('new reads a bare topic or a wrapped one and sends it with a request id', async () => {
    const r = run({ 'a.yaml': TOPIC_FILE, 'b.yaml': `topic:\n  title: T\n  premise: P\n  tabs: []\nurgency: 2\n` });
    expect(await r.verb('topic new', [], { file: 'a.yaml' })).toBe(0);
    expect(await r.verb('topic new', [], { file: 'b.yaml' })).toBe(0);
    expect(r.out[0]).toContain('topic A1 created (A1.v1)');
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
    expect(await r.verb('topic show <id>', ['A1'], {})).toBe(0);
    expect(JSON.parse(r.out[0] as string)).toMatchObject({ id: 'A1' });
    expect(await r.verb('topic show <id>', ['A1'], { yaml: true })).toBe(0);
    expect(r.out[1]).toContain('etag: A1.v1');
    expect(r.out[1]).toContain('fy topic put A1 --file');
  });

  test('put sends the whole document and says whether anything changed', async () => {
    const r = run({ 'p.yaml': 'etag: A1.v1\ntopic:\n  title: T\n  premise: P\n  tabs: []\n' }, {});
    expect(await r.verb('topic put <id>', ['A1'], { file: 'p.yaml' })).toBe(0);
    expect(r.out[0]).toContain('A1 written (A1.v2)');
    const quiet = run(
      { 'p.yaml': 'etag: A1.v1\ntopic:\n  title: T\n  premise: P\n  tabs: []\n' },
      { 'PUT /v1/topics/:id': { etag: 'A1.v1', changed: false } },
    );
    await quiet.verb('topic put <id>', ['A1'], { file: 'p.yaml' });
    expect(quiet.out[0]).toBe('A1: no change');
  });

  test('ls at the owner’s terminal lists every open topic as it always did, in one call', async () => {
    const r = run({}, {}, true);
    await r.verb('topic ls', [], {});
    expect(r.out).toEqual(['A1  Release 5']);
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
        { id: 'A2', title: 'Pick a date', state: 'open', action: 'choice' },
        { id: 'A3', title: 'FYI: shipped', state: 'open', action: 'got-it' },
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
        'A1  Release 5',
        '  A2  [choice]  Pick a date',
        '  A3  [got-it]  FYI: shipped',
        'A5  Raised as',
        '  no open items',
        'Not yours (newest first):',
        'A7  Theirs',
        'A8  The owner’s',
      ].join('\n'),
    ]);
    // The items are read with the route a ferret already has: the open ones of each own topic.
    const reads = r.calls.filter(call => call.route === 'GET /v1/agendas');
    expect(reads.map(call => call.init?.query)).toEqual([
      { topic: 'A1', state: 'open' },
      { topic: 'A5', state: 'open' },
    ]);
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
    expect(r.out[0]).toContain('Yours:\nA1  Release 5');
    expect(r.out[0]).toEndWith('Not yours (newest first):\nA7  Theirs');
  });

  test('with none of its own it says so and how to make one; with no topic at all, only that', async () => {
    const some = run({}, { 'GET /v1/topics': { rows: [row('A7', 'Theirs', { from: 'f9' })], next: null } });
    await some.verb('topic ls', [], {});
    expect(some.out[0]).toBe(
      [
        'Yours: none. (A topic is made with `fy topic new --file t.yaml`.)',
        'Not yours (newest first):',
        'A7  Theirs',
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
    expect(lines.filter(line => /^A1[0-9]{2} {2}Theirs/u.test(line))).toHaveLength(20);
    expect(lines).toContain('A100  Theirs 100');
    expect(lines).not.toContain('A120  Theirs 120');
    expect(lines.at(-1)).toBe('3 more that are not yours');
  });

  test('says where the items of a topic go on when more than a page are open', async () => {
    const r = run(
      {},
      {
        'GET /v1/topics': { rows: [row('A1', 'Release 5', { from: 'f1' })], next: null },
        'GET /v1/agendas': {
          agendas: [{ id: 'A2', title: 'Pick a date', state: 'open', action: 'choice' }],
          next: 'A2',
        },
      },
    );
    await r.verb('topic ls', [], {});
    expect(r.out[0]).toContain('  more: fy topic agenda ls --topic A1 --state open --before A2');
  });

  test('stops at a page limit instead of walking a list that never ends, and says it did', async () => {
    const r = run({}, { 'GET /v1/topics': () => ({ rows: [row('A7', 'Theirs', { from: 'f9' })], next: 'again' }) });
    expect(await r.verb('topic ls', [], {})).toBe(0);
    expect(r.calls.filter(call => call.route === 'GET /v1/topics').length).toBeLessThanOrEqual(50);
    expect(r.out[0]).toContain('the list goes on');
  });
});

const AGENDA_FILE =
  'title: Spec ready\ntopic: A1\npremise: Done.\nwhereWeAre: Waiting.\nrounds:\n  - { action: { type: got-it }, after: Closed. }\n';

describe('fy topic agenda', () => {
  test('new, show and put', async () => {
    const put = `etag: A2.v1\nagenda:\n  title: A\n  topic: A1\n  premise: P\n  whereWeAre: W\n  rounds:\n    - action: { type: got-it }\n      after: x\n      reply: { at: "2026-12-17T00:00:00.000Z", by: host, answer: { effect: done } }\n    - action: { type: got-it }\n      after: y\n`;
    const r = run({
      'a.yaml': AGENDA_FILE,
      'w.yaml': `agenda:\n  title: A\n  topic: A1\n  premise: P\n  whereWeAre: W\n  rounds: [ { action: { type: got-it }, after: x } ]\n`,
      'p.yaml': put,
    });
    expect(await r.verb('topic agenda new', [], { file: 'a.yaml' })).toBe(0);
    expect(await r.verb('topic agenda new', [], { file: 'w.yaml' })).toBe(0);
    expect(r.out[0]).toContain('agenda A2 created');
    expect(await r.verb('topic agenda show <id>', ['A2'], {})).toBe(0);
    expect(await r.verb('topic agenda show <id>', ['A2'], { yaml: true })).toBe(0);
    expect(r.out.at(-1)).toContain('fy topic agenda put A2 --file');
    expect(await r.verb('topic agenda put <id>', ['A2'], { file: 'p.yaml' })).toBe(0);
    expect(r.out.at(-1)).toBe('A2: no change');
    // a reply read back from `show` is dropped: the owner's words are not the writer's to send
    const sent = r.calls.find(call => call.route === 'PUT /v1/agendas/:id')?.init?.body as {
      agenda: { rounds: object[] };
    };
    expect(sent.agenda.rounds[0]).toEqual({ action: { type: 'got-it' }, after: 'x' });
  });

  test('put leaves a file with no rounds alone for the daemon to refuse', async () => {
    const r = run({ 'p.yaml': 'etag: A2.v1\nagenda: { title: A }\n' });
    expect(await r.verb('topic agenda put <id>', ['A2'], { file: 'p.yaml' })).toBe(1);
    expect(r.err[0]).toContain('not a valid document');
    const other = run({
      'p.yaml': 'etag: A2.v1\nagenda:\n  title: A\n  topic: A1\n  premise: P\n  whereWeAre: W\n  rounds: [ 3 ]\n',
    });
    expect(await other.verb('topic agenda put <id>', ['A2'], { file: 'p.yaml' })).toBe(1);
  });

  test('ls needs a topic and lists what is on it', async () => {
    const r = run();
    expect(await r.verb('topic agenda ls', [], {})).toBe(1);
    expect(r.err[0]).toContain('say which topic');
    expect(await r.verb('topic agenda ls', [], { topic: 'A1', state: 'open' })).toBe(0);
    expect(r.out[0]).toBe('A2  [open, got-it]  Spec');
    expect(r.calls[0]?.init?.query).toEqual({ topic: 'A1', state: 'open' });
    const empty = run({}, { 'GET /v1/agendas': { agendas: [] } });
    await empty.verb('topic agenda ls', [], { topic: 'A1' });
    expect(empty.out[0]).toBe('no agendas');
    expect(empty.calls[0]?.init?.query).toEqual({ topic: 'A1' });
  });

  test('ls says where the closed ones go on, and takes the id to go on from', async () => {
    const paged = run(
      {},
      { 'GET /v1/agendas': { agendas: [{ id: 'A9', title: 'Old', state: 'answered', action: 'got-it' }], next: 'A9' } },
    );
    expect(await paged.verb('topic agenda ls', [], { topic: 'A1', state: 'closed', before: 'A20' })).toBe(0);
    expect(paged.calls[0]?.init?.query).toEqual({ topic: 'A1', state: 'closed', before: 'A20' });
    expect(paged.out[0]).toBe('A9  [answered, got-it]  Old\nmore: --state closed --before A9');
    const open = run(
      {},
      { 'GET /v1/agendas': { agendas: [{ id: 'A9', title: 'Old', state: 'open', action: 'got-it' }], next: 'A9' } },
    );
    await open.verb('topic agenda ls', [], { topic: 'A1' });
    // a walk with no state goes on with no state: a state added here would skip every agenda that is not in it
    expect(open.out[0]).toBe('A9  [open, got-it]  Old\nmore: --before A9');
    const named = run(
      {},
      { 'GET /v1/agendas': { agendas: [{ id: 'A9', title: 'Old', state: 'open', action: 'got-it' }], next: 'A9' } },
    );
    await named.verb('topic agenda ls', [], { topic: 'A1', state: 'open' });
    expect(named.out[0]).toContain('more: --state open --before A9');
  });

  test('a later reply takes a time or none: with none the daemon sets it and the answer says when it is back', async () => {
    const r = run({}, { 'POST /v1/agendas/:id/answer': { answered: true, until: '2026-12-31T10:00:00.000Z' } });
    expect(await r.verb('topic agenda answer <id>', ['A2'], { etag: 'A2.v1', later: true })).toBe(0);
    expect(r.out.at(-1)).toBe('A2 answered, back on 2026-12-31T10:00:00.000Z');
    expect(await r.verb('topic agenda answer <id>', ['A2'], { etag: 'A2.v1', later: '2027-02-01T00:00:00.000Z' })).toBe(
      0,
    );
    const bodies = r.calls.map(call => (call.init as { body: { reply: unknown } }).body.reply);
    expect(bodies).toEqual([{ type: 'later' }, { type: 'later', until: '2027-02-01T00:00:00.000Z' }]);
  });

  test('a pick-many reply is a list of the options picked, sent as a list', async () => {
    const r = run({ 'v.yaml': 'regions:\n  - eu\n  - us\n' });
    expect(await r.verb('topic agenda answer <id>', ['A2'], { etag: 'A2.v1', values: 'v.yaml' })).toBe(0);
    const reply = (r.calls.at(-1) as { init: { body: { reply: unknown } } }).init.body.reply;
    expect(reply).toEqual({ type: 'form', values: { regions: ['eu', 'us'] } });
  });

  test('answer sends exactly one reply, with the etag', async () => {
    const r = run({ 'v.yaml': 'region: eu\n' });
    const answer = async (options: VerbInvocation['options']) =>
      await r.verb('topic agenda answer <id>', ['A2'], options);
    expect(await answer({ etag: 'A2.v1' })).toBe(1);
    expect(r.err.at(-1)).toContain('exactly one reply');
    expect(await answer({ etag: 'A2.v1', reply: 'got-it', choice: 'now' })).toBe(1);
    expect(await answer({ reply: 'got-it' })).toBe(1);
    expect(r.err.at(-1)).toContain('--etag');
    expect(await answer({ etag: 'A2.v1', reply: 'nope' })).toBe(1);
    expect(r.err.at(-1)).toContain('--reply takes got-it');
    expect(await answer({ etag: 'A2.v1', reply: 'got-it' })).toBe(0);
    expect(await answer({ etag: 'A2.v1', choice: 'now', text: 'agreed' })).toBe(0);
    expect(await answer({ etag: 'A2.v1', later: '2099-01-01T00:00:00.000Z' })).toBe(0);
    expect(await answer({ etag: 'A2.v1', values: 'v.yaml' })).toBe(0);
    const bodies = r.calls
      .filter(call => call.route === 'POST /v1/agendas/:id/answer')
      .map(call => (call.init as { body: { reply: unknown } }).body.reply);
    expect(bodies).toEqual([
      { type: 'got-it' },
      { type: 'choice', choice: 'now', text: 'agreed' },
      { type: 'later', until: '2099-01-01T00:00:00.000Z' },
      { type: 'form', values: { region: 'eu' } },
    ]);
    expect(r.out.at(-1)).toBe('A2 answered');
    expect(await answer({ etag: 'bad', reply: 'got-it' })).toBe(1);
    expect(r.err.at(-1)).toContain('not a valid document');
  });
});

/** `fy agenda doc …`: the same five verbs under `fy agenda`, for when `fy topic` is off; each says the name it was run by. */
describe('fy agenda doc', () => {
  const put =
    'etag: A2.v1\nagenda:\n  title: A\n  topic: A1\n  premise: P\n  whereWeAre: W\n  rounds: [ { action: { type: got-it }, after: x } ]\n';

  test('runs the same calls as fy topic agenda and prints its own name in what it says', async () => {
    const r = run({ 'a.yaml': AGENDA_FILE, 'p.yaml': put });
    expect(await r.verb('agenda doc new', [], { file: 'a.yaml' })).toBe(0);
    expect(await r.verb('agenda doc show <id>', ['A2'], { yaml: true })).toBe(0);
    expect(r.out.at(-1)).toContain('fy agenda doc put A2 --file');
    expect(r.out.at(-1)).not.toContain('topic agenda');
    expect(await r.verb('agenda doc put <id>', ['A2'], { file: 'p.yaml' })).toBe(0);
    expect(r.calls.map(call => call.route)).toEqual(['POST /v1/agendas', 'GET /v1/agendas/:id', 'PUT /v1/agendas/:id']);
  });

  test('its refusals name the home, and the old name still says the old name', async () => {
    const home = run({ 'p.yaml': 'etag: A2.v1\nagenda: { title: A }\n' });
    expect(await home.verb('agenda doc put <id>', ['A2'], { file: 'p.yaml' })).toBe(1);
    expect(await home.verb('agenda doc put <id>', ['A2'], {})).toBe(1);
    expect(home.err.join('\n')).toContain('agenda doc put A2 --file <path | ->');
    const noEtag = run({ 'h.yaml': 'agenda: { title: A }\n' });
    expect(await noEtag.verb('agenda doc put <id>', ['A2'], { file: 'h.yaml' })).toBe(1);
    expect(noEtag.err.join('\n')).toContain('fy agenda doc show A2 --yaml');
    const old = run({ 'h.yaml': 'agenda: { title: A }\n' });
    expect(await old.verb('topic agenda put <id>', ['A2'], { file: 'h.yaml' })).toBe(1);
    expect(old.err.join('\n')).toContain('fy topic agenda show A2 --yaml');
  });

  test('answer asks for what it needs by the home name', async () => {
    const r = run();
    expect(await r.verb('agenda doc answer <id>', ['A2'], { reply: 'got-it' })).toBe(1);
    expect(r.err.at(-1)).toContain('the one `fy agenda doc show` printed');
    expect(await r.verb('agenda doc answer <id>', ['A2'], { reply: 'got-it', etag: 'A2.v1' })).toBe(0);
    expect(r.calls.at(-1)?.route).toBe('POST /v1/agendas/:id/answer');
  });
});

describe('the verbs of the two objects and the plugins that own them', () => {
  const verbs = manifest.actions?.cli ?? [];
  const named = (line: string) => verbs.find(each => each.verb === line);

  test('a topic verb belongs to Topics, so it is gone while Topics is off', () => {
    for (const line of [
      'topic new',
      'topic show <id>',
      'topic put <id>',
      'topic ls',
      'topic autonomy <id> <value>',
      'topic pin <id> <text>',
      'topic unpin <id> <pin-id>',
    ])
      expect(named(line)?.withPlugin, line).toBe('topics');
  });

  test('both names belong to Agenda and are the same verb; the list by topic has no home', () => {
    for (const rest of ['new', 'show <id>', 'put <id>', 'answer <id>']) {
      const old = named(`topic agenda ${rest}`);
      const home = named(`agenda doc ${rest}`);
      // with the Agenda off both names say so and raise nothing, whatever Topics does (a verb names ONE plugin: Agenda is the worse one to lose)
      expect(old?.withPlugin, rest).toBe('agenda');
      expect(home?.withPlugin, rest).toBe('agenda');
      expect(
        home?.options?.map(option => option.flag),
        rest,
      ).toEqual(old?.options?.map(option => option.flag));
      // the home speaks of no topic and does not name the other spelling
      expect(JSON.stringify(home), rest).not.toMatch(/topic/iu);
    }
  });

  test('a list goes by topic: it has no home under fy agenda doc', () => {
    expect(named('agenda doc ls')).toBeUndefined();
    expect(named('topic agenda ls')?.withPlugin).toBe('agenda');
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
    expect(await r.verb('topic show <id>', ['A1'], { changes: true })).toBe(0);
    expect(r.out.join('\n')).toBe('A1 has no earlier version: it has been written once');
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
    expect(await r.verb('topic show <id>', ['A1'], { changes: true })).toBe(0);
    expect(r.out.join('\n')).toContain('A1: changed since 2026-12-18T10:00:00.000Z');
    expect(r.out.join('\n')).toContain('## Premise\n\n- Old premise\n\n+ P');
  });

  test('does the same for an agenda', async () => {
    const previous = {
      id: 'A2',
      etag: 'A2.v1',
      of: 'A2.v2',
      at: PREVIOUS.at,
      agenda: { ...AGENDA_READ.agenda, whereWeAre: 'Before' },
    };
    const r = run(
      {},
      {
        'GET /v1/agendas/:id': { ...AGENDA_READ, etag: 'A2.v2', previous: { etag: 'A2.v1', at: PREVIOUS.at } },
        'GET /v1/agendas/:id/previous': previous,
      },
    );
    expect(await r.verb('topic agenda show <id>', ['A2'], { changes: true })).toBe(0);
    expect(r.out.join('\n')).toContain('## Where we are\n\n- Before\n\n+ W');
    const none = run();
    expect(await none.verb('topic agenda show <id>', ['A2'], { changes: true })).toBe(0);
    expect(none.out.join('\n')).toContain('has no earlier version');
  });

  test('agenda CLI reports a choice detail-only rewrite with both deployment targets', async () => {
    const body = (detail: string) => ({
      ...AGENDA_READ.agenda,
      rounds: [
        {
          after: 'Ship after approval.',
          action: {
            type: 'choice',
            options: [
              { id: 'ship', label: 'Ship', detail },
              { id: 'wait', label: 'Wait' },
            ],
            recommended: 'ship',
            why: 'Ready to deploy.',
          },
        },
      ],
    });
    const r = run(
      {},
      {
        'GET /v1/agendas/:id': { etag: 'A2.v2', previous: { at: PREVIOUS.at }, agenda: body('Deploy to production.') },
        'GET /v1/agendas/:id/previous': { of: 'A2.v2', at: PREVIOUS.at, agenda: body('Deploy to staging.') },
      },
    );
    expect(await r.verb('topic agenda show <id>', ['A2'], { changes: true })).toBe(0);
    expect(r.out.join('\n')).toContain('Deploy to staging.');
    expect(r.out.join('\n')).toContain('Deploy to production.');
    expect(r.out.join('\n')).not.toContain('nothing changed');
  });

  for (const kind of ['topic', 'agenda'] as const) {
    const id = kind === 'topic' ? 'A1' : 'A2';
    const route = kind === 'topic' ? 'GET /v1/topics/:id' : 'GET /v1/agendas/:id';
    const verb = kind === 'topic' ? 'topic show <id>' : 'topic agenda show <id>';
    const body = kind === 'topic' ? TOPIC_READ.topic : AGENDA_READ.agenda;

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
      expect(await r.verb(verb, [id], { changes: true })).toBe(0);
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
      expect(await r.verb(verb, [id], { changes: true })).toBe(1);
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
      expect(await r.verb(verb, [id], { changes: true })).toBe(1);
      expect(r.out).toEqual([]);
    });
  }
});

test('owner shortcuts PUT the whole topic and preserve all other fields; ferrets are refused', async () => {
  const topic = { ...TOPIC_READ.topic, autonomy: 'ask', pinned: [{ id: 'idea', text: 'Keep it' }] };
  const owner = run({}, { 'GET /v1/topics/:id': { ...TOPIC_READ, topic } }, true);
  expect(await owner.verb('topic autonomy <id> <value>', ['A1', 'own'])).toBe(0);
  expect(owner.calls.at(-1)?.init?.headers?.['x-fy-topic-owner-write']).toBe('1');
  expect(owner.calls.at(-1)?.init?.body).toEqual({ etag: 'A1.v1', topic: { ...topic, autonomy: 'own' } });
  expect(await owner.verb('topic pin <id> <text>', ['A1', 'Another idea'])).toBe(0);
  expect(owner.calls.at(-1)?.init?.body).toMatchObject({
    topic: { pinned: [topic.pinned[0], { text: 'Another idea' }] },
  });
  expect(await owner.verb('topic unpin <id> <pin-id>', ['A1', 'idea'])).toBe(0);
  expect(owner.calls.at(-1)?.init?.body).toMatchObject({ topic: { pinned: [], autonomy: 'ask' } });
  expect(await owner.verb('topic unpin <id> <pin-id>', ['A1', 'missing'])).toBe(1);
  expect(owner.err.at(-1)).toContain('no pinned suggestion');
  expect(await owner.verb('topic autonomy <id> <value>', ['A1', 'yes'])).toBe(1);
  const agent = run();
  for (const [verb, value] of [
    ['topic autonomy <id> <value>', 'own'],
    ['topic pin <id> <text>', 'text'],
    ['topic unpin <id> <pin-id>', 'idea'],
  ])
    expect(await agent.verb(verb as string, ['A1', value as string])).toBe(1);
  expect(agent.err.join(' ')).toContain("owner's");
  expect(agent.calls).toEqual([]);
});

test('topic YAML carries answered autonomy and pins, and old topics stay unanswered on round trip', async () => {
  for (const fields of [{}, { autonomy: 'own', pinned: [{ id: 'idea', text: 'Keep it' }] }]) {
    const topic = { ...TOPIC_READ.topic, pinned: [], ...fields };
    const files: Record<string, string> = {};
    const r = run(files, { 'GET /v1/topics/:id': { ...TOPIC_READ, topic } });
    expect(await r.verb('topic show <id>', ['A1'], { yaml: true })).toBe(0);
    files['roundtrip.yaml'] = r.out[0] as string;
    expect(await r.verb('topic put <id>', ['A1'], { file: 'roundtrip.yaml' })).toBe(0);
    expect(r.calls.at(-1)?.init?.body).toEqual({ etag: 'A1.v1', topic });
    if (!('autonomy' in fields)) expect(files['roundtrip.yaml']).not.toContain('autonomy:');
  }
});

describe('fy request', () => {
  const STACK = {
    rows: [
      {
        id: 'A7',
        title: 'Sign in again',
        topic: 'A1',
        expiresAt: '2026-12-20T09:00:00.000Z',
        default: 'deny',
        cause: 'other',
        waiting: 2,
        urgency: 1,
      },
      {
        id: 'A8',
        title: 'Disk is full',
        expiresAt: 'never',
        default: 'wait-for-reset',
        topic: 'A1',
        cause: 'disk-full',
        waiting: 0,
        urgency: 1,
      },
    ],
  };

  test('ls prints the stack, soonest first, and says when it is empty', async () => {
    const r = run({}, { 'GET /v1/requests': STACK });
    expect(await r.verb('request ls')).toBe(0);
    expect(r.out[0]).toBe(
      'A7  expires 2026-12-20T09:00:00.000Z, then deny  [other, 2 waiting]  Sign in again\nA8  never expires  [disk-full]  Disk is full',
    );
    const none = run({}, { 'GET /v1/requests': { rows: [] } });
    expect(await none.verb('request ls')).toBe(0);
    expect(none.out[0]).toBe('no open requests');
  });

  test('end sends the reason with a request id and says it ended', async () => {
    const r = run({}, { 'POST /v1/requests/:id/end': { ended: true } });
    expect(await r.verb('request end <id>', ['A7'], { reason: 'reset' })).toBe(0);
    expect(r.out[0]).toBe('A7 ended (reset)');
    expect(r.calls[0]?.route).toBe('POST /v1/requests/:id/end');
    expect(r.calls[0]?.init?.params).toEqual({ id: 'A7' });
    expect(r.calls[0]?.init?.body).toEqual({ reason: 'reset' });
    expect(r.calls[0]?.init?.headers?.['x-fy-request-id']).toBeDefined();
  });

  test('end that finds nothing to end says why and is no failure; a missing or unknown reason is refused before any call', async () => {
    const r = run(
      {},
      { 'POST /v1/requests/:id/end': { ended: false, reason: 'A7 is already closed: nothing was ended' } },
    );
    expect(await r.verb('request end <id>', ['A7'], { reason: 'cleared' })).toBe(0);
    expect(r.out[0]).toBe('A7 not ended: A7 is already closed: nothing was ended');
    expect(await r.verb('request end <id>', ['A7'], {})).toBe(1);
    expect(r.err.at(-1)).toBe('say why it ended: --reason reset | signed-in-elsewhere | resolved | cleared');
    expect(await r.verb('request end <id>', ['A7'], { reason: 'bored' })).toBe(1);
    expect(r.calls).toHaveLength(1);
  });
});
