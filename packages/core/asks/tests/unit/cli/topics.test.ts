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
      return replies[route] as never;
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

  test('ls lists the open topics, or says there are none', async () => {
    const r = run();
    await r.verb('topic ls', [], {});
    expect(r.out[0]).toBe('A1  Release 5');
    const empty = run({}, { 'GET /v1/topics': { rows: [] } });
    await empty.verb('topic ls', [], {});
    expect(empty.out[0]).toBe('no topics');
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
