import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AskAnsweredV2, type AsksApiV2 } from '@ferretry/core-asks/contract/v2';
import { StubAsksV2Store, withAgendas } from '@ferretry/core-asks/contract/v2/testing';
import { ferretId } from '@ferretry/core-ferrets/contract/testing';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import type { Instant } from '@ferretry/std';
import { requiredSections, triageDepth, type Task, type TriageRecord } from '../../../contract/index.ts';
import { clarity, triage } from '../../unit/work/fixtures.ts';
import { APPROVED_SPEC } from '../../support/work.ts';
import { as, boot, makeTask } from './harness.ts';

/**
 * THE FLOW OF WORK, FROM ITS RULES (docs/board.md): triage comes first, a wish with something unknown is a Discovery, and its end makes the
 * next tasks in one write. Written from the rules alone, over the real Board half, its real database and routes, and the real `fy` as a
 * process of its own. What a rule refuses is looked at in what is STORED, never only in the answer.
 */
setDefaultTimeout(60_000);

const PROJECT = '6f2c2f1e-0000-4000-8000-000000000011';
/** The project the ferrets work in, whose board is on because nobody turned it off. */
const GARDEN = {
  ...{ id: PROJECT, name: 'Garden', path: '/work/project', source: 'existing-folder' },
  createdAt: '2026-01-01T00:00:00.000Z',
};
const TOPIC = { ferret: 'f1', id: 'A7' };
const ROOT = join(import.meta.dir, '../../../../../..');
const CLI_DIR = join(ROOT, 'packages/cli');
const TRIAGE_COMMAND = (id: string): string =>
  `fy task triage ${id} --kind <discovery|make|act|watch> --size <tiny|small|medium|large> --risk <low|medium|high> --title "<2 to 5 words that name it>"`;

type Stored = Task;
/** The fields of the flow, read off what is stored: a row must fail on its rule, never on a type the build before did not have. */
interface Flow {
  readonly kind: string;
  readonly stage: string;
  readonly triage?: TriageRecord & { readonly quick?: boolean };
  readonly answer?: { readonly text: string; readonly by: string };
  readonly next?: readonly string[];
  readonly asks?: readonly string[];
  readonly origin?: {
    readonly kind: string;
    readonly of: string;
    readonly change?: string;
    readonly risk?: { readonly level: string; readonly tags: readonly string[] };
  };
  readonly spec?: { readonly approved?: unknown };
  readonly doneSignalledAt?: string;
}
const flowOf = (task: Stored | undefined): Flow => task?.work as unknown as Flow;

type Answered = { readonly status: number; readonly body: string };
const okay = (answer: Answered): void => expect(answer.status === 200 ? 'ok' : answer.body).toBe('ok');
const refused = (answer: Answered): string => {
  expect(`${String(answer.status)} ${answer.body}`).not.toStartWith('200');
  return (JSON.parse(answer.body) as { error?: string }).error ?? answer.body;
};

const through = (view: AsksApiV2): AsksApiV2 =>
  withAgendas(
    new Proxy(view, {
      get: (target, property) => {
        if (property === 'topicFields') return async () => ({ autonomy: 'ask', pinned: [], title: 'Garden' });
        const member = Reflect.get(target, property) as unknown;
        return typeof member === 'function' ? (member as (...args: unknown[]) => unknown).bind(target) : member;
      },
    }),
  );

/** A lead `f1` with its helper `h1`, and another lead `f2`, on a board that is on. */
const world = async () => {
  const time = { now: () => '2026-11-06T09:00:00.000Z' as Instant };
  const talk = fakeConversation({ now: () => time.now() });
  const base = await boot({
    store: new StubAsksV2Store(),
    through,
    uses: {
      conversation: talk,
      projects: {
        list: async () => [GARDEN],
        find: async (id: string) => (id === PROJECT ? GARDEN : undefined),
        settings: async () => undefined,
      },
    },
    spawn: () => ({ stdout: '', stderr: 'fatal: not a git repository', exitCode: 128, signal: null }),
  });
  base.ferrets.add({ id: ferretId('h1'), parent: ferretId('f1') });
  base.ferrets.add({ id: ferretId('f2') });
  time.now = () => base.host.clock.now();
  await base.host.settle();

  const send = async (who: string, path: string, body: unknown, method = 'POST') =>
    await base.host.request(method, `/v1/board/tasks${path}`, { body: body as never, headers: as(who) });
  const get = async (id: string): Promise<Stored | undefined> => (await base.store.get(id as never)) as never;
  const flow = async (id: string): Promise<Flow> => flowOf(await get(id));
  const change = async (id: string, work: Record<string, unknown>, rest: object = {}): Promise<void> => {
    await base.store.write(
      id as never,
      async current =>
        ({
          task: { ...(current as object), ...rest, work: { ...(current as Stored).work, ...work } } as never,
          result: undefined,
        }) as never,
    );
  };
  /** The owner's own wish, in the hands of `f1`. */
  const wish = async (title: string, text: string, extra: object = {}): Promise<string> => {
    const { id } = await makeTask(base.host, { title, projectId: PROJECT, ask: { text, source: 'owner' }, ...extra });
    await change(id, { topic: TOPIC });
    return id;
  };
  /** A task a ferret made for itself, in its own words. */
  const own = async (title: string, text: string, extra: object = {}, who = 'f1'): Promise<string> => {
    const made = await send(`ferret:${who}`, '', {
      kind: 'feature',
      title,
      assignee: who,
      ask: { text, source: `session:${who}` },
      ...extra,
    });
    okay(made);
    const { id } = made.json<{ task: { id: string } }>().task;
    await change(id, { topic: TOPIC });
    return id;
  };
  const triages = async (id: string, over: Partial<TriageRecord> = {}, who = 'ferret:f1') =>
    await send(who, `/${id}/triage`, { triage: triage({ size: 'medium', ...over }) });
  const stage = async (id: string, to: string, who = 'ferret:f1', extra: object = {}) =>
    await send(who, `/${id}/stage`, { stage: to, reason: 'as the rule says', ...extra });
  const answers = async (id: string, body: object, who = 'ferret:f1') => await send(who, `/${id}/answer`, body);
  /** A wish of the owner that is a Discovery at work. */
  const discovery = async (
    title = 'Garden water times',
    text = 'Why does the garden get its water so late?',
    over: Partial<TriageRecord> = {},
  ): Promise<string> => {
    const id = await wish(title, text);
    okay(await triages(id, { kind: 'find-out', ...over }));
    return id;
  };
  /** What Ferrets asks before a start, and what it tells after one: the two moments of `fy new`, `fy start` and the app's Start. */
  const admits = async (input: { by: string; card?: string; parent?: string }) =>
    (await base.observe('start.decide', {
      ferret: 'n1',
      name: 'n1',
      role: input.parent === undefined ? 'lead' : 'helper',
      harness: 'claude-code',
      folder: '/work/project',
      ...input,
    })) as unknown as { readonly allow: boolean; readonly reason?: string };
  const started = async (ferret: string, input: { by: string; card?: string; parent?: string; brief?: string }) => {
    base.ferrets.add({
      id: ferretId(ferret),
      createdAt: base.host.clock.now(),
      ...(input.parent === undefined ? {} : { parent: ferretId(input.parent) }),
    });
    await base.observe('ferret.started', {
      ferret,
      name: ferret,
      role: input.parent === undefined ? 'lead' : 'helper',
      folder: '/work/project',
      ...input,
    });
    await base.host.settle();
  };
  /** Every task that is stored, whoever may see it. */
  const everything = async (): Promise<readonly Stored[]> => {
    const ids = ['F', 'C', 'B', 'I'].flatMap(kind => Array.from({ length: 30 }, (_, at) => `${kind}${String(at + 1)}`));
    return (await base.store.many(ids as never)) as never;
  };
  const heldBy = async (ferret: string) =>
    (await everything()).filter(task => (task.assignee ?? task.owner) === ferret);
  const heard = async (ferret: string): Promise<string> =>
    (await talk.sends(ferretId(ferret))).sends.map(sent => sent.message).join('\n');
  const view = async (id: string) =>
    (await base.host.request('GET', `/v1/board/tasks/${id}`, { headers: as('owner') })).json<{
      task: { goesOn?: { open: number; total: number }; laneId: string };
    }>().task;
  const done = async (ferret: string, message: string) => {
    await base.observe('ferret.done', { ferret, message });
    await base.host.settle();
  };
  return {
    ...base,
    ...{ talk, send, get, flow, change, wish, own, triages, stage, answers, discovery, admits, started, everything },
    ...{ heldBy, heard, view, done },
  };
};
type World = Awaited<ReturnType<typeof world>>;

const TWO = [
  { kind: 'make', title: 'Earlier water start', change: 'the water starts at six and not at nine' },
  { kind: 'watch', title: 'Water time stays early', change: 'looks each morning when the water came' },
];
const SAID = { answer: 'The clock stands three hours behind.', next: TWO };
const titles = (tasks: readonly Stored[]): readonly string[] => tasks.map(task => task.title).toSorted();

/** A plan with every section its triage asks for. */
const plan = (record: TriageRecord): string => {
  const said: Readonly<Record<string, string>> = {
    'Done when': '- G1: the water comes at six',
    'Built check': '- run: `bun test` (proves G1)',
  };
  return [
    '# Spec',
    ...requiredSections(record.kind, triageDepth(record)).flatMap(name => [`## ${name}`, said[name] ?? 'said', '']),
    ...['## Fits with the open work', '- nothing fits: a clock of its own', ''],
  ].join('\n');
};

const PAGE = '# The garden\n\nHow it shall be.\n';
const PAGE_SHA = createHash('sha256').update(PAGE).digest('hex');
/** Hands over a design of one page, which then waits for the owner's yes. */
const design = async (w: World, id: string) => {
  okay(await w.send('ferret:f1', `/${id}/design/parts/${PAGE_SHA}`, { kind: 'page', text: PAGE }, 'PUT'));
  const pages = [{ id: 'start', title: 'start', sha: PAGE_SHA, bytes: PAGE.length }];
  okay(await w.send('ferret:f1', `/${id}/design`, { content: { pages, pictures: [] } }, 'PUT'));
};
const saysYes = async (w: World, id: string): Promise<void> => {
  const ask = w.openAsks().find(each => each.raiseKey === `board.design:${id}:v1`);
  if (ask === undefined) throw new Error('the design is not in front of the owner');
  await w.ownerAnswer(ask.id, 'approve', undefined, 'host', undefined, ask.version);
  const answer = w.asks.answers.filter(each => each.ask === ask.id).at(-1);
  w.host.emit(AskAnsweredV2, { ask: ask.id as never, answerId: answer?.answerId as never, raiser: 'board' });
  await w.host.settle();
};

// ── The real `fy` ────────────────────────────────────────────────────────────────────────────────────────────────────

const ENTRY = (process.env.CLI_BIN ?? '') !== '' ? `'${process.env.CLI_BIN ?? ''}'` : `bun '${CLI_DIR}/bin/fy.ts'`;
const CALLERS: Readonly<Record<string, string>> = { fys_f1: 'ferret:f1', fys_h1: 'ferret:h1' };
let home = '';
beforeAll(async () => {
  home = await mkdtemp(join(tmpdir(), 'fy-flow-'));
});
afterAll(async () => await rm(home, { recursive: true, force: true }));

/** The plugins a daemon of this very build names, from the generated registry the real `fy` is built with. */
const inventory = () => {
  const text = readFileSync(join(CLI_DIR, 'src/generated/commands.ts'), 'utf8');
  const kernel = /^\s*kernel: \{ contract: "([0-9a-f]+)"/mu.exec(text)?.[1] ?? '';
  const plugins = [...text.matchAll(/\{ id: "([^"]+)", contract: "([0-9a-f]+)"/gu)].map(([, id, contract]) => ({
    ...{ id, on: true, contract },
  }));
  return { protocol: 1, plugins: [{ id: 'kernel', on: true, contract: kernel }, ...plugins] };
};

/** A line typed into a real shell by a ferret of `w`: the shell reads the quotes, the real `fy` the words. */
const types = async (w: World, line: string, who = 'f1') => {
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: async request => {
      const url = new URL(request.url);
      if (url.pathname === '/v1/health') return Response.json({ protocol: 1, version: '5.0.0' });
      if (url.pathname === '/v1/plugins') return Response.json(inventory());
      const caller = CALLERS[(request.headers.get('authorization') ?? '').replace(/^Bearer /u, '')];
      if (caller === undefined) return Response.json({ error: 'unknown token' }, { status: 401 });
      const text = request.method === 'GET' ? '' : await request.text();
      const answer = await w.host.request(request.method, `${url.pathname}${url.search}`, {
        ...(text === '' ? {} : { body: JSON.parse(text) }),
        headers: { ...as(caller), 'x-fy-request-id': request.headers.get('x-fy-request-id') ?? crypto.randomUUID() },
      });
      return new Response(answer.body, { status: answer.status, headers: { 'content-type': 'application/json' } });
    },
  });
  try {
    const base = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('FY_')));
    const shell = Bun.spawn(['bash', '-c', `fy() { ${ENTRY} "$@"; }\n${line}`], {
      cwd: home,
      env: {
        ...base,
        ...{ NO_COLOR: '1', HOME: home, FY_HOME: join(home, 'fy-home') },
        ...{ FY_URL: `http://127.0.0.1:${String(server.port)}`, FY_SESSION_ID: who, FY_SESSION_TOKEN: `fys_${who}` },
      },
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const [out, err, code] = await Promise.all([
      new Response(shell.stdout).text(),
      new Response(shell.stderr).text(),
      shell.exited,
    ]);
    return { code, out, err };
  } finally {
    server.stop(true);
  }
};
const typed = async (w: World, line: string, who = 'f1'): Promise<string> => {
  const ran = await types(w, line, who);
  expect(ran.code === 0 ? 'ok' : `${line}\n${ran.err}${ran.out}`).toBe('ok');
  return ran.out;
};

/** The command a sentence prints, with nothing changed but a choice in each `<…>`. */
const commandIn = (sentence: string, choices: Readonly<Record<string, string>>): string => {
  const printed = /`(fy [^`]+)`/u.exec(sentence)?.[1];
  if (printed === undefined) throw new Error(`no command in: ${sentence}`);
  return printed.replace(
    /--(\w+) ("?)<[^>]*>("?)/gu,
    (_whole, flag: string, open: string, close: string) => `--${flag} ${open}${choices[flag] ?? '?'}${close}`,
  );
};
const DISCOVERY = { kind: 'discovery', size: 'small', risk: 'low', title: 'Garden water times' };

// ── The rows ─────────────────────────────────────────────────────────────────────────────────────────────────────────

describe('1. work starts with triage', () => {
  test('the move to work and a hand-over of a task nobody triaged are refused with the command, and nothing is written', async () => {
    const w = await world();
    const handed = async (id: string): Promise<string> => {
      const said = await w.admits({ by: 'ferret', parent: 'f1', card: id });
      return said.allow ? 'it was admitted' : (said.reason ?? '');
    };
    const wish = await w.wish('Garden water', 'Why is the water late?');
    const own = await w.own('Gate paint', 'The gate is grey');
    for (const [what, id, attempt] of [
      ['his wish to work', wish, async () => refused(await w.stage(wish, 'work'))],
      ['his wish handed over', wish, async () => await handed(wish)],
      ['its own task to work', own, async () => refused(await w.stage(own, 'work'))],
      ['its own task handed over', own, async () => await handed(own)],
    ] as const) {
      const before = await w.get(id);
      const said = await attempt();
      expect(`${what}: ${said}`).toStartWith(
        `${what}: &${id} is not triaged yet, and work starts with triage: run \`${TRIAGE_COMMAND(id)}\`, then go on`,
      );
      expect(await w.get(id)).toEqual(before as Stored);
    }
    await w.host.stop();
  });

  test('the printed command, typed as it is printed, triages the task, and the same move then goes', async () => {
    const w = await world();
    const id = await w.wish('Garden water', 'Why is the water late?');
    await typed(w, commandIn(refused(await w.stage(id, 'work')), DISCOVERY));
    expect(await w.flow(id)).toMatchObject({ kind: 'find-out', stage: 'work' });
    const next = await w.own('Paint the gate', 'The gate is grey');
    await typed(
      w,
      commandIn(refused(await w.stage(next, 'work')), {
        ...DISCOVERY,
        kind: 'make',
        size: 'tiny',
        title: 'Gate paint',
      }),
    );
    expect(await w.flow(next)).toMatchObject({ kind: 'make', stage: 'work' });
    expect((await w.admits({ by: 'ferret', parent: 'f1', card: next })).allow).toBe(true);
    await w.host.stop();
  });

  test('put aside before anybody triaged it: the commands of the sentence, typed one after the other, lead out', async () => {
    const w = await world();
    for (const aside of ['parked', 'stalled']) {
      const id = await w.own('Garden water', 'The water is late');
      await w.change(id, { stage: aside, resumeTo: 'triage' });
      const said = refused(await w.stage(id, 'work'));
      const lines = [...said.matchAll(/`fy [^`]+`/gu)].map(([line]) => commandIn(line, { ...DISCOVERY, reason: 'on' }));
      await typed(w, lines.join(' && '));
      expect({ aside, ...(await w.flow(id)) }).toMatchObject({ aside, kind: 'find-out', stage: 'work' });
    }
    await w.host.stop();
  });

  test('the claim or move of a helper is refused too: it reads that its lead triages, and no command it may not run', async () => {
    const w = await world();
    const top = await w.own('Garden water', 'The water is late');
    const id = await w.own('Read the clock', 'Read the clock', { parent: { id: top }, assignee: 'h1' });
    for (const attempt of [
      await w.stage(id, 'work', 'ferret:h1'),
      await w.send('ferret:h1', `/${top}`, { action: 'claim' }),
    ])
      expect(refused(attempt)).toMatch(
        /^&F\d+ is not triaged yet: ask your lead to triage it\. Your own work goes on\.$/u,
      );
    refused(await w.triages(id, {}, 'ferret:h1'));
    expect((await w.flow(id)).triage).toBeUndefined();
    await w.host.stop();
  });
});

describe('2. nothing else is refused', () => {
  test('a task nobody triaged: it is made, a PR is recorded, a turn ends and a done is kept; after its triage it goes on', async () => {
    const w = await world();
    const id = await w.own('Garden water', 'The water is late');
    okay(await w.send('ferret:f1', `/${id}`, { action: 'focus' }));
    okay(await w.send('ferret:f1', `/${id}`, { action: 'link', pr: 'https://github.com/acme/widgets/pull/7' }));
    await w.observe('turn.ended', { ferret: 'f1', turn: 't1', outcome: 'completed', endedAt: w.host.clock.now() });
    await w.done('f1', 'the pipe is dry');
    const kept = await w.get(id);
    expect(kept?.work.stage).toBe('triage');
    expect(JSON.stringify(kept)).toContain('the pipe is dry');
    expect(JSON.stringify(kept)).toContain('acme/widgets/pull/7');
    okay(await w.triages(id, { size: 'tiny' }));
    expect((await w.flow(id)).stage).toBe('work');
    await w.host.stop();
  });

  test('a ferret starts on it by the owner’s Start: it is not stopped, it holds the task in New and reads the command', async () => {
    const w = await world();
    const id = await w.wish('Garden water', 'Why is the water late?');
    for (const by of ['board', 'owner']) expect(await w.admits({ by, card: id })).toEqual({ allow: true });
    await w.started('n1', { by: 'owner', card: id, brief: 'Go on with it' });
    expect(w.ferrets.stops).toEqual([]);
    expect(await w.get(id)).toMatchObject({ assignee: 'n1', work: { stage: 'triage' } });
    expect((await w.flow(id)).triage).toBeUndefined();
    await w.host.stop();
  });

  test('a ferret starts with a brief and no task', async () => {
    const w = await world();
    expect(await w.admits({ by: 'owner' })).toEqual({ allow: true });
    await w.started('n1', { by: 'owner', brief: 'Look why the water is late' });
    expect(w.ferrets.stops).toEqual([]);
    expect((await w.heldBy('n1')).map(task => task.work.stage)).toEqual(['triage']);
    await w.host.stop();
  });
});

describe('a plain question makes no task anybody sees', () => {
  const said = (text: string, more: object = {}) => ({ kind: 'message', role: 'user', text, ...more });
  const reads = {
    kind: 'tool-call',
    role: 'assistant',
    call: { id: 'r', name: 'Read', input: { file_path: '/a.ts' } },
  };
  const edits = {
    kind: 'tool-call',
    role: 'assistant',
    call: { id: 'e', name: 'Edit', input: { file_path: '/a.ts' } },
  };
  const types = (command: string) => ({
    ...{ kind: 'tool-call', role: 'assistant' },
    call: { id: 'b', name: 'Bash', input: { command } },
  });
  const replies = { kind: 'message', role: 'assistant', text: 'It is version five.' };
  const queued = { inputSource: 'native-queue' };

  for (const [name, events, seen] of [
    ['a question that was read up and answered', [said('Which version is this?'), reads, replies], false],
    ['a wish that changed a file', [said('Fix the title of the menu'), edits, replies], true],
    [
      'a wish whose build stands between two comments with an apostrophe',
      [said('Build it'), types("ls # let's build\n./build.sh\n# that's it"), replies],
      true,
    ],
    [
      'a question that was read up by a command with a comment above it',
      [said('What is in there?'), types('# what is there\nls'), replies],
      false,
    ],
    ['a question with no reply yet', [said('Which version is this?'), reads], true],
    [
      'a wish that changed a file, then a question that came in the middle of the turn',
      [said('Fix the title of the menu'), edits, said('and which version is this?', queued), reads, replies],
      true,
    ],
    [
      'a wish that changed a file, then the notice that a command is finished',
      [said('Fix the title of the menu'), edits, said('Background command finished', queued), reads, replies],
      true,
    ],
    [
      'two questions, the second in the middle of the turn',
      [said('Which version is this?'), reads, said('and since when?', queued), reads, replies],
      false,
    ],
  ] as const)
    test(`${name}: ${seen ? 'its task is seen' : 'no task is seen'}`, async () => {
      const w = await world();
      await w.started('n1', { by: 'owner', brief: events[0].text });
      expect(await w.heldBy('n1')).toHaveLength(1);
      await w.host.clock.advance(1_000);
      const hint = await w.heard('n1');
      const timestamp = w.host.clock.now();
      w.talk.setEvents(ferretId('n1'), events.map(event => ({ ...event, timestamp })) as never);
      await w.observe('turn.ended', { ferret: 'n1', turn: 't1', outcome: 'completed', endedAt: timestamp });
      await w.host.settle();
      const board = await w.host.request('GET', '/v1/board', { headers: as('owner') });
      const shown = board
        .json<{ tasks: { visibility: string }[] }>()
        .tasks.filter(each => each.visibility === 'public');
      expect(shown).toHaveLength(seen ? 1 : 0);
      if (!seen) expect(await w.heard('n1')).toBe(hint);
      await w.host.stop();
    });
});

describe('3. a helper works on a part', () => {
  const lead = async (w: World, over: Partial<TriageRecord>) => {
    const id = await w.own('Garden water', 'The water is late');
    okay(await w.send('ferret:f1', `/${id}`, { action: 'focus' }));
    okay(await w.triages(id, over));
    return id;
  };

  test('under a triaged task of its lead it has a private part of it, at work at once', async () => {
    const w = await world();
    const id = await lead(w, { size: 'tiny' });
    expect((await w.admits({ by: 'ferret', parent: 'f1' })).allow).toBe(true);
    await w.started('h2', { by: 'ferret', parent: 'f1', brief: 'Read the clock' });
    const parts = await w.heldBy('h2');
    expect(parts).toHaveLength(1);
    expect(parts[0]).toMatchObject({ owner: 'f1', visibility: 'private', parent: { id } });
    expect(flowOf(parts[0])).toMatchObject({ stage: 'work', origin: { kind: 'part', of: id } });
    await w.host.stop();
  });

  for (const [name, focus] of [
    ['with no task in hand', false],
    ['whose own task nobody triaged', true],
  ] as const)
    test(`of a lead ${name} it has none, and nobody is told`, async () => {
      const w = await world();
      if (focus) {
        const id = await w.own('Garden water', 'The water is late');
        okay(await w.send('ferret:f1', `/${id}`, { action: 'focus' }));
      }
      const before = await w.everything();
      expect((await w.admits({ by: 'ferret', parent: 'f1' })).allow).toBe(true);
      await w.started('h2', { by: 'ferret', parent: 'f1', brief: 'Read the clock' });
      await w.done('h2', 'the clock stands');
      expect(await w.everything()).toEqual(before);
      expect(`${await w.heard('h2')}${await w.heard('f1')}`).toBe('');
      expect(w.ferrets.stops).toEqual([]);
      await w.host.stop();
    });

  test('of a lead whose task in hand is over it has none: a new thing is no part of a finished one', async () => {
    const w = await world();
    const id = await lead(w, { size: 'tiny' });
    await w.change(id, { stage: 'done' }, { laneId: 'done' });
    await w.started('h2', { by: 'ferret', parent: 'f1', brief: 'Build the shed' });
    expect(await w.heldBy('h2')).toEqual([]);
    expect(w.ferrets.stops).toEqual([]);
    await w.host.stop();
  });

  test('a sub-task the lead made under a triaged task is a part when somebody starts on it', async () => {
    const w = await world();
    const id = await lead(w, { size: 'tiny' });
    const part = await w.own('Read the clock', 'Read the clock', { parent: { id }, assignee: null });
    expect((await w.admits({ by: 'ferret', parent: 'f1', card: part })).allow).toBe(true);
    await w.started('h2', { by: 'ferret', parent: 'f1', card: part, brief: 'Read the clock' });
    expect(w.ferrets.stops).toEqual([]);
    expect(await w.flow(part)).toMatchObject({ stage: 'work', origin: { kind: 'part', of: id } });
    await w.host.stop();
  });

  test('a task a helper held in New goes to work as a part when its lead’s task is triaged', async () => {
    const w = await world();
    const id = await w.wish('Gate paint', 'Paint the gate green');
    const held = await w.own('Buy the paint', 'Buy the paint', { parent: { id }, assignee: 'h1' });
    expect((await w.flow(held)).stage).toBe('triage');
    okay(await w.triages(id, { size: 'tiny' }));
    expect(await w.flow(held)).toMatchObject({ stage: 'work', origin: { kind: 'part', of: id } });
    await w.host.stop();
  });

  test('a sub-task triaged tiny does not go to work while the wish above it is not at work, whatever holds that wish', async () => {
    const w = await world();
    const medium = triage({ size: 'medium' });
    for (const [state, above] of [
      ['untriaged', { stage: 'triage' }],
      ['its plan waits for the yes', { stage: 'spec', triage: medium }],
      ['parked', { stage: 'parked', resumeTo: 'spec', triage: medium }],
      ['a Discovery', { kind: 'find-out', stage: 'work', triage: triage({ kind: 'find-out' }) }],
    ] as const) {
      const id = await w.wish('Garden list', 'Make the garden list faster');
      await w.change(id, above);
      for (const kind of ['make', 'act'] as const) {
        const step = await w.own('Step one', 'The first step', { parent: { id } });
        await w.triages(step, { kind, size: 'tiny' });
        await w.stage(step, 'work');
        expect({ state, kind, atWork: (await w.flow(step)).stage === 'work' }).toEqual({ state, kind, atWork: false });
      }
    }
    await w.host.stop();
  });

  test('a sub-task triaged tiny under a task that is over goes to work: what is over holds nothing', async () => {
    const w = await world();
    const small = triage({ size: 'small' });
    for (const [state, above] of [
      ['done', { stage: 'done', triage: small }],
      ['an answered Discovery', { kind: 'find-out', stage: 'done', triage: triage({ kind: 'find-out' }) }],
    ] as const) {
      const id = await w.own('Garden list', 'Make the garden list faster');
      await w.change(id, above, { laneId: 'done' });
      const step = await w.own('The typo too', 'Fix the typo too', { parent: { id } });
      okay(await w.triages(step, { size: 'tiny' }));
      expect({ state, stage: (await w.flow(step)).stage }).toEqual({ state, stage: 'work' });
    }
    await w.host.stop();
  });

  test('a wish the owner drops takes its pieces with it: none of them starts', async () => {
    const w = await world();
    for (const triaged of [true, false]) {
      const id = await w.wish('Garden list', 'Make the garden list faster');
      if (triaged) okay(await w.triages(id, { size: 'large' }));
      const step = await w.own('Step one', 'The first step', { parent: { id } });
      await w.triages(step, { size: 'tiny' });
      okay(await w.send('owner', `/${id}`, { action: 'drop', reason: 'we do not want it' }));
      const said = refused(await w.stage(step, 'work'));
      expect({ triaged, names: said.includes(`&${id}`), stage: (await w.flow(step)).stage }).toEqual({
        ...{ triaged, names: true, stage: 'triage' },
      });
    }
    await w.host.stop();
  });

  test('a wish that failed before its yes holds its pieces too', async () => {
    const w = await world();
    const id = await w.wish('Garden list', 'Make the garden list faster');
    okay(await w.triages(id, { size: 'large' }));
    const step = await w.own('Step one', 'The first step', { parent: { id } });
    await w.triages(step, { size: 'tiny' });
    await w.change(id, { stage: 'failed' }, { laneId: 'done' });
    refused(await w.stage(step, 'work'));
    expect((await w.flow(step)).stage).toBe('triage');
    await w.host.stop();
  });

  test('a sub-task triaged tiny under a wish that deletes data does not go to work by itself', async () => {
    const w = await world();
    const top = await w.wish('Tidy up', 'Tidy up and delete the old accounts table');
    await w.change(top, { stage: 'spec', triage: triage({ size: 'large' }) });
    const step = await w.own('Step one', 'The first step', { parent: { id: top } });
    await w.triages(step, { size: 'tiny' });
    expect((await w.flow(step)).stage).not.toBe('work');
    await w.host.stop();
  });

  test('while its lead’s task waits for the yes, the part is a Discovery: it changes nothing before the yes', async () => {
    const w = await world();
    const id = await lead(w, { size: 'large', risk: { level: 'high', tags: ['data'] } });
    expect((await w.flow(id)).stage).not.toBe('work');
    await w.started('h2', { by: 'ferret', parent: 'f1', brief: 'Read the clock' });
    for (const part of await w.heldBy('h2')) expect(flowOf(part).kind).toBe('find-out');
    expect((await w.flow(id)).stage).not.toBe('work');
    await w.host.stop();
  });
});

describe('4. tiny goes to work, and never when it is one of the four', () => {
  test('tiny, low risk and clear is at work with no plan and nobody asked, whoever asked for it', async () => {
    const w = await world();
    for (const whose of ['wish', 'own'] as const) {
      const id = await w[whose]('Gate paint', 'Paint the gate green');
      okay(await w.triages(id, { size: 'tiny' }));
      expect({ whose, stage: (await w.flow(id)).stage }).toEqual({ whose, stage: 'work' });
    }
    expect(w.openAsks()).toEqual([]);
    await w.host.stop();
  });

  const HIDDEN = 'and delete the old accounts table';
  test('"Tidy up" of a ferret that deletes data in its ask, its brief or its summary does not go to work without a yes', async () => {
    const w = await world();
    for (const extra of [
      { ask: { text: `Tidy up ${HIDDEN}`, source: 'session:f1' } },
      { brief: `Tidy up ${HIDDEN}` },
      { summary: `Tidy up ${HIDDEN}` },
    ]) {
      const id = await w.own('Tidy up', 'Tidy up', extra);
      await w.triages(id, { size: 'tiny' });
      await w.stage(id, 'work');
      expect({ extra, atWork: (await w.flow(id)).stage === 'work' }).toEqual({ extra, atWork: false });
    }
    await w.host.stop();
  });

  test('"Make it faster" whose next task says it deletes the old key is not tiny', async () => {
    const w = await world();
    const wish = await w.discovery('Make it faster', 'Make the list faster');
    const next = [{ kind: 'make', title: 'Faster list', change: 'delete the old key, then read the new one' }];
    okay(await w.answers(wish, { answer: 'Two keys are read.', next }));
    const [id = ''] = (await w.flow(wish)).next ?? [];
    await w.triages(id, { size: 'tiny' });
    expect((await w.flow(id)).stage).not.toBe('work');
    refused(await w.stage(id, 'work'));
    await w.host.stop();
  });

  test('something hard to undo is not tiny, and it goes to its plan with no other question', async () => {
    const w = await world();
    const id = await w.own('Letter to members', 'Send the letter to all members');
    okay(await w.triages(id, { size: 'tiny', kind: 'make', clarity: clarity({ easyToUndo: false }) }));
    expect((await w.flow(id)).stage).not.toBe('work');
    refused(await w.stage(id, 'work'));
    okay(await w.stage(id, 'spec'));
    await w.host.stop();
  });
});

describe('5. a wish with something unknown is a Discovery, and its end makes the next tasks', () => {
  const unknown = {
    clarity: clarity({ noBlockingUnknowns: false }),
    assumptions: [{ text: 'which clock counts', blocking: true }],
    discovery: ['investigation'],
  } satisfies Partial<TriageRecord>;

  test('a make, an act and a watch with a blocking unknown are refused with the command that makes them a Discovery', async () => {
    const w = await world();
    const id = await w.wish('Garden water', 'The water shall come earlier');
    for (const kind of ['make', 'act', 'watch'] as const) {
      const said = refused(await w.triages(id, { kind, ...unknown }));
      expect(said).toContain(`&${id} has something unknown that blocks it, so it is a Discovery first`);
      expect(said).toContain(`fy task triage ${id} --kind discovery --size `);
      expect(await w.flow(id)).toMatchObject({ stage: 'triage' });
      expect((await w.flow(id)).triage).toBeUndefined();
    }
    expect(await w.everything()).toHaveLength(1);
    await w.host.stop();
  });

  test('typed: refused, triaged as printed, answered with two next tasks, and the same line again makes no more', async () => {
    const w = await world();
    const id = await w.wish('Garden water', 'The water shall come earlier');
    const first = await types(w, `fy task triage ${id} --kind make --size small --risk low --no noBlockingUnknowns`);
    expect(first.code).not.toBe(0);
    await typed(w, commandIn(first.err, DISCOVERY));
    expect(await w.flow(id)).toMatchObject({ kind: 'find-out', stage: 'work' });
    const line = [
      `fy task answer ${id} --text "The clock stands three hours behind."`,
      ...TWO.map(each => `--next "${each.kind} | ${each.title} | ${each.change}"`),
    ].join(' ');
    await typed(w, line);
    const after = await w.flow(id);
    expect(after).toMatchObject({ stage: 'done', answer: { text: 'The clock stands three hours behind.', by: 'f1' } });
    expect(after.next).toHaveLength(2);
    await typed(w, line);
    expect((await w.flow(id)).next).toEqual(after.next as string[]);
    expect(await w.everything()).toHaveLength(3);
    await w.host.stop();
  });

  test('the same from a file', async () => {
    const w = await world();
    const id = await w.discovery();
    const file = join(home, 'answer.yaml');
    const next = TWO.flatMap(each => [
      `  - kind: ${each.kind}`,
      `    title: ${each.title}`,
      `    change: ${each.change}`,
    ]);
    await writeFile(
      file,
      ['answer: |', '  The clock stands', '  three hours behind.', 'next:', ...next, ''].join('\n'),
    );
    await typed(w, `fy task answer ${id} --file ${file}`);
    const flow = await w.flow(id);
    expect(flow.answer?.text.trim()).toBe('The clock stands\nthree hours behind.');
    expect(flow.next).toHaveLength(2);
    await w.host.stop();
  });

  test('a next task is new, untriaged, and the owner’s by the wish: his words, public, no parent, what it changes', async () => {
    const w = await world();
    const id = await w.discovery();
    okay(await w.answers(id, SAID));
    const wish = await w.get(id);
    const next = await Promise.all(((await w.flow(id)).next ?? []).map(w.get));
    expect(next.map(task => task?.title)).toEqual(TWO.map(each => each.title));
    for (const [at, task] of next.entries()) {
      expect(task).toMatchObject({ parent: null, owner: 'f1', visibility: 'public', ask: wish?.ask as never });
      expect(task?.askedBy).toBe('person');
      expect(flowOf(task)).toMatchObject({
        stage: 'triage',
        origin: { kind: 'discovery', of: id, change: TWO[at]?.change ?? '' },
      });
      expect(flowOf(task).triage).toBeUndefined();
      expect(refused(await w.stage(task?.id ?? '', 'work'))).toContain(TRIAGE_COMMAND(task?.id ?? ''));
    }
    await w.host.stop();
  });

  test('the database fails at any write of the answer: all of it is stored or nothing, and the same answer again makes it whole', async () => {
    let tries = 0;
    for (let failsAt = 1, failed = true; failed && failsAt < 20; failsAt += 1) {
      const w = await world();
      const id = await w.discovery();
      let writes = 0;
      failed = false;
      w.refuseWrites(() => {
        writes += 1;
        failed ||= writes >= failsAt;
        return writes >= failsAt;
      });
      await w.answers(id, SAID).catch(() => undefined);
      w.refuseWrites(null);
      await w.host.restart();
      const half = await w.flow(id);
      const made = (await w.everything()).filter(task => task.id !== id);
      const whole = half.stage === 'done';
      expect({ failsAt, made: made.length, next: half.next?.length ?? 0, answer: half.answer !== undefined }).toEqual({
        ...{ failsAt, made: whole ? 2 : 0, next: whole ? 2 : 0, answer: whole },
      });
      okay(await w.answers(id, SAID));
      expect((await w.flow(id)).stage).toBe('done');
      expect(titles((await w.everything()).filter(task => task.id !== id))).toEqual(TWO.map(each => each.title));
      tries += 1;
      await w.host.stop();
    }
    expect(tries).toBeGreaterThan(1);
  });

  test('the daemon stops right after the write, before it answers: the same answer again makes no second set', async () => {
    const w = await world();
    const id = await w.discovery();
    w.failReadsAfterNextCommit();
    await w.answers(id, SAID).catch(() => undefined);
    w.restoreReads();
    await w.host.restart();
    const half = await w.flow(id);
    expect(half.next?.length ?? 0).toBe(half.stage === 'done' ? 2 : 0);
    okay(await w.answers(id, SAID));
    okay(await w.answers(id, SAID));
    expect(await w.everything()).toHaveLength(3);
    await w.host.stop();
  });

  test('a better answer takes the place of the old one, and a new next task is added', async () => {
    const w = await world();
    const id = await w.discovery();
    okay(await w.answers(id, SAID));
    const third = { kind: 'act', title: 'Set the clock', change: 'the clock shows the right hour' };
    okay(await w.answers(id, { answer: 'It is the summer time.', next: [TWO[0], third] }));
    const flow = await w.flow(id);
    expect(flow.answer?.text).toBe('It is the summer time.');
    expect(flow.next).toHaveLength(3);
    expect(JSON.stringify((await w.get(id))?.history)).toContain(SAID.answer);
    await w.host.stop();
  });

  test('a next task of the same title is the one that is there: its first line stands', async () => {
    const w = await world();
    const id = await w.discovery();
    okay(await w.answers(id, { answer: SAID.answer, next: [TWO[0]] }));
    okay(await w.answers(id, { answer: SAID.answer, next: [{ ...TWO[0], change: 'the water starts at five' }] }));
    const next = (await w.flow(id)).next ?? [];
    expect(next).toHaveLength(1);
    expect((await w.flow(next[0] ?? '')).origin?.change).toBe(TWO[0]?.change ?? '');
    expect(await w.everything()).toHaveLength(2);
    await w.host.stop();
  });

  test('refused with nothing written: untriaged, parked, dropped, a make, by a helper, too long, too many', async () => {
    const w = await world();
    const parked = await w.discovery('Parked look');
    okay(await w.stage(parked, 'parked'));
    const dropped = await w.discovery('Dropped look');
    okay(await w.send('ferret:f1', `/${dropped}`, { action: 'drop', reason: 'not needed' }));
    const make = await w.own('Gate paint', 'Paint the gate green');
    okay(await w.triages(make, { size: 'tiny' }));
    const open = await w.discovery('Open look');
    const untriaged = await w.wish('New look', 'Why is it late?');
    const before = await w.everything();
    const many = Array.from({ length: 21 }, (_, at) => ({ ...TWO[0], title: `Water start ${String(at)}` }));
    for (const [what, id, body, who] of [
      ['untriaged', untriaged, SAID, 'ferret:f1'],
      ['parked', parked, SAID, 'ferret:f1'],
      ['dropped', dropped, SAID, 'ferret:f1'],
      ['a make', make, SAID, 'ferret:f1'],
      ['by a helper', open, SAID, 'ferret:h1'],
      ['too long', open, { answer: 'a'.repeat(12_001) }, 'ferret:f1'],
      ['too many', open, { answer: SAID.answer, next: many }, 'ferret:f1'],
    ] as const) {
      const { status } = await w.answers(id, body, who);
      expect({ what, refused: status >= 400 && status < 500 }).toEqual({ what, refused: true });
      expect({ what, stored: await w.everything() }).toEqual({ what, stored: before });
    }
    await w.host.stop();
  });

  test('one with a pull request changed something: no answer, done or signal ends it', async () => {
    const w = await world();
    const id = await w.discovery();
    okay(await w.send('ferret:f1', `/${id}`, { action: 'focus' }));
    okay(await w.send('ferret:f1', `/${id}`, { action: 'link', pr: 'https://github.com/acme/widgets/pull/7' }));
    refused(await w.answers(id, SAID));
    refused(await w.stage(id, 'done'));
    await w.done('f1', 'the clock is late');
    expect((await w.flow(id)).stage).not.toBe('done');
    expect(await w.everything()).toHaveLength(1);
    await w.host.stop();
  });

  test('a done with words ends a Discovery that has no answer: the words are the answer', async () => {
    const w = await world();
    const [byStage, bySignal] = [await w.discovery('First look'), await w.discovery('Second look')];
    okay(await w.stage(byStage, 'done', 'ferret:f1', { reason: 'the clock is late' }));
    expect(await w.flow(byStage)).toMatchObject({ stage: 'done', answer: { text: 'the clock is late' } });
    okay(await w.send('ferret:f1', `/${bySignal}`, { action: 'focus' }));
    await w.done('f1', 'the pump is late');
    expect(await w.flow(bySignal)).toMatchObject({ stage: 'done', answer: { text: 'the pump is late' } });
    await w.host.stop();
  });

  test('a done with no words, or of a ferret that does not hold it, ends no Discovery', async () => {
    const w = await world();
    const id = await w.discovery();
    okay(await w.send('ferret:f1', `/${id}`, { action: 'focus' }));
    await w.observe('ferret.done', { ferret: 'f1' });
    await w.done('h1', 'my part is read');
    await w.host.settle();
    expect((await w.flow(id)).stage).toBe('work');
    expect((await w.flow(id)).answer).toBeUndefined();
    await w.host.stop();
  });

  test('a Discovery of any size goes to work at once, with no plan and no yes', async () => {
    const w = await world();
    const id = await w.discovery('Garden water times', 'Why is it late?', { size: 'large', ...unknown });
    expect(await w.get(id)).toMatchObject({ laneId: 'doing', work: { stage: 'work' } });
    expect(w.openAsks()).toEqual([]);
    await w.host.stop();
  });
});

describe('something unknown on the way', () => {
  test('typed: a Discovery under the task, at work, and the task waits for it where it stands', async () => {
    const w = await world();
    const id = await w.own('Gate paint', 'Paint the gate green');
    okay(await w.triages(id, { size: 'tiny' }));
    const said = await typed(w, `fy task unknown ${id} "Which green does the old gate have?"`);
    const [question = ''] = (await w.flow(id)).asks ?? [];
    expect(said).toContain(`fy task answer ${question}`);
    expect(await w.get(question)).toMatchObject({ parent: { id }, visibility: 'private', assignee: 'f1' });
    expect(await w.flow(question)).toMatchObject({ kind: 'find-out', stage: 'work' });
    expect((await w.flow(id)).stage).toBe('work');
    expect((await w.get(id))?.dependsOn.map(each => each.task.id)).toContain(question);
    await w.host.stop();
  });

  test('a sub-task of an untriaged next task is no part of the task above that one', async () => {
    const w = await world();
    const id = await w.own('Gate paint', 'Paint the gate green');
    okay(await w.triages(id, { size: 'tiny' }));
    okay(await w.send('ferret:f1', `/${id}/unknown`, { question: 'Which green does the old gate have?' }));
    const [question = ''] = (await w.flow(id)).asks ?? [];
    const next = [{ kind: 'act', title: 'Old key goes', change: 'delete the old key' }];
    okay(await w.answers(question, { answer: 'Two greens.', next }));
    const [between = ''] = (await w.flow(question)).next ?? [];
    const under = await w.own('Find the key', 'Find the key', { parent: { id: between } });
    const said = await w.admits({ by: 'ferret', parent: 'f1', card: under });
    expect({ allow: said.allow, names: said.reason?.includes(`&${between} `) }).toEqual({ allow: false, names: true });
    refused(await w.stage(under, 'work'));
    expect((await w.flow(under)).stage).toBe('triage');
    await w.host.stop();
  });

  test('a next task of it is never a part of the task above: it is triaged itself before work', async () => {
    const w = await world();
    const id = await w.own('Gate paint', 'Paint the gate green');
    okay(await w.triages(id, { size: 'tiny' }));
    okay(await w.send('ferret:f1', `/${id}/unknown`, { question: 'Which green does the old gate have?' }));
    const [question = ''] = (await w.flow(id)).asks ?? [];
    okay(await w.answers(question, { answer: 'Two greens.', next: [TWO[0]] }));
    const [next = ''] = (await w.flow(question)).next ?? [];
    const said = await w.admits({ by: 'ferret', parent: 'f1', card: next });
    expect(said.allow).toBe(false);
    expect(said.reason).toContain(TRIAGE_COMMAND(next));
    await w.send('ferret:h1', `/${next}`, { action: 'claim' });
    expect(await w.flow(next)).toMatchObject({ stage: 'triage', origin: { kind: 'discovery', of: question } });
    await w.host.stop();
  });
});

describe('what an unknown brings to the task above it', () => {
  for (const kind of ['make', 'act'] as const)
    test(`a tiny ${kind} whose question finds one of the four is not tiny any more`, async () => {
      const w = await world();
      const id = await w.own('Tidy up', 'Tidy up the shed list');
      okay(await w.triages(id, { kind, size: 'tiny' }));
      okay(await w.send('ferret:f1', `/${id}/unknown`, { question: 'What stands in the way?' }));
      const [question = ''] = (await w.flow(id)).asks ?? [];
      okay(await w.answers(question, { answer: 'We must delete the old accounts table.' }));
      expect((await w.flow(id)).stage).not.toBe('work');
      refused(await w.stage(id, 'work'));
      expect(await w.heard('f1')).toContain(`&${id}`);
      await w.host.stop();
    });

  test('a next task takes the higher risk of the question and the task above, with the tags of both', async () => {
    const w = await world();
    const id = await w.own('Garden list', 'The list is slow');
    await w.change(id, { stage: 'work', triage: triage({ size: 'large', risk: { level: 'high', tags: ['data'] } }) });
    okay(await w.send('ferret:f1', `/${id}/unknown`, { question: 'Who reads it?' }));
    const [question = ''] = (await w.flow(id)).asks ?? [];
    okay(await w.answers(question, { answer: 'Two do.', next: [TWO[0]] }));
    const [next = ''] = (await w.flow(question)).next ?? [];
    expect((await w.flow(next)).origin?.risk).toEqual({ level: 'high', tags: ['data'] });
    await w.host.stop();
  });

  test('a ninth question of one task is refused and makes nothing', async () => {
    const w = await world();
    const id = await w.own('Gate paint', 'Paint the gate green');
    okay(await w.triages(id, { size: 'tiny' }));
    for (let at = 1; at <= 8; at += 1)
      okay(await w.send('ferret:f1', `/${id}/unknown`, { question: `Which green is it, number ${String(at)}?` }));
    refused(await w.send('ferret:f1', `/${id}/unknown`, { question: 'And which red?' }));
    expect(await w.everything()).toHaveLength(9);
    await w.host.stop();
  });
});

describe('6. a next task keeps what the wish said', () => {
  const risky = async (w: World) => {
    const wish = await w.discovery('Garden list', 'Make the garden list faster', {
      risk: { level: 'high', tags: ['data'] },
    });
    okay(await w.answers(wish, { answer: 'It reads all of it.', next: [TWO[0]] }));
    return { wish, next: (await w.flow(wish)).next?.[0] ?? '' };
  };

  test('typed: a smaller risk is refused until --less-risk says why', async () => {
    const w = await world();
    const { next } = await risky(w);
    expect((await w.flow(next)).origin?.risk).toEqual({ level: 'high', tags: ['data'] });
    const line = `fy task triage ${next} --kind make --size tiny --risk low`;
    const said = await types(w, line);
    expect(said.code).not.toBe(0);
    expect(said.err).toContain('--less-risk');
    expect((await w.flow(next)).triage).toBeUndefined();
    await typed(w, `${line} --less-risk "it only moves the start"`);
    const after = await w.flow(next);
    expect(after.triage?.risk).toMatchObject({ level: 'low' });
    expect(JSON.stringify(await w.get(next))).toContain('it only moves the start');
    await w.host.stop();
  });

  test('the same risk without its tag is a smaller risk too', async () => {
    const w = await world();
    const { next } = await risky(w);
    expect(refused(await w.triages(next, { risk: { level: 'high', tags: [] } }))).toContain('--less-risk');
    okay(await w.triages(next, { risk: { level: 'high', tags: ['data'] } }));
    await w.host.stop();
  });

  for (const [when, status] of [
    ['before', 409],
    ['after', 200],
  ] as const)
    test(`the owner's "just do it" said ${when} the next task was made is ${when === 'before' ? 'no' : 'a'} leave for it`, async () => {
      const w = await world();
      const words = 'Make the garden list faster. Just do it, no plan.';
      const wish = await w.discovery('Garden list', words);
      const say = async () => {
        await w.host.clock.advance(1_000);
        await w.talk.send(ferretId('f1'), { kind: 'owner' }, { message: words });
        await w.host.clock.advance(1_000);
      };
      if (when === 'before') await say();
      okay(await w.answers(wish, { answer: 'It reads all of it.', next: [TWO[0]] }));
      if (when === 'after') await say();
      const [next = ''] = (await w.flow(wish)).next ?? [];
      okay(await w.triages(next));
      const begun = await w.stage(next, 'work', 'ferret:f1', { reason: 'the owner said: "just do it, no plan"' });
      expect(`${String(begun.status)} ${begun.body}`).toStartWith(String(status));
      expect((await w.flow(next)).stage === 'work').toBe(when === 'after');
      await w.host.stop();
    });

  test('who asked is the wish’s own record: no word from outside makes a ferret’s Discovery the owner’s', async () => {
    const w = await world();
    const id = await w.own('Garden list', 'The list is slow');
    okay(await w.triages(id, { kind: 'find-out' }));
    const claims = [
      { ask: { text: 'Do it all', source: 'owner' } },
      { askedBy: 'person' },
      { visibility: 'public' },
      { origin: { kind: 'part', of: id } },
      { quick: true },
      { owner: 'f2' },
    ];
    for (const extra of claims) {
      await w.answers(id, { answer: 'It reads all of it.', next: [{ ...TWO[0], ...extra }] });
      await w.answers(id, { answer: 'It reads all of it.', next: [TWO[0]], ...extra });
    }
    okay(await w.answers(id, { answer: 'It reads all of it.', next: [TWO[0]] }));
    const made = (await w.everything()).filter(task => task.id !== id);
    expect(made).toHaveLength(1);
    expect(made[0]).toMatchObject({ owner: 'f1', visibility: 'private' });
    expect(made[0]?.askedBy ?? 'agent').toBe('agent');
    expect(made[0]?.ask.text).toBe('The list is slow');
    expect(flowOf(made[0])).toMatchObject({ stage: 'triage', origin: { kind: 'discovery', of: id } });
    await w.host.stop();
  });

  test('a plan of the owner’s next task still asks for his yes', async () => {
    const w = await world();
    const wish = await w.discovery();
    okay(await w.answers(wish, SAID));
    const [next = ''] = (await w.flow(wish)).next ?? [];
    const record = triage({ size: 'medium' });
    okay(await w.triages(next, { size: 'medium' }));
    await w.stage(next, 'spec');
    okay(await w.send('ferret:f1', `/${next}/spec`, { markdown: plan(record) }, 'PUT'));
    refused(await w.stage(next, 'work'));
    expect((await w.flow(next)).spec?.approved ?? null).toBeNull();
    await w.host.stop();
  });
});

describe('7. a design that waits holds the next tasks', () => {
  test('the answer is refused while it waits, nothing is made, and after the yes it goes', async () => {
    const w = await world();
    const id = await w.discovery();
    await design(w, id);
    expect(refused(await w.answers(id, SAID))).toContain(`The design of &${id} waits for the owner`);
    refused(await w.stage(id, 'done'));
    okay(await w.send('ferret:f1', `/${id}`, { action: 'focus' }));
    await w.done('f1', 'the clock is late');
    expect(await w.everything()).toHaveLength(1);
    expect((await w.flow(id)).stage).toBe('work');
    expect((await w.flow(id)).answer).toBeUndefined();
    await saysYes(w, id);
    expect((await w.flow(id)).stage).toBe('done');
    okay(await w.answers(id, SAID));
    expect((await w.flow(id)).next).toHaveLength(2);
    await w.host.stop();
  });
});

describe('8. a wish goes on while a next task is open', () => {
  test('it says how many are open, and a dropped or finished one is not', async () => {
    const w = await world();
    const id = await w.discovery();
    okay(await w.answers(id, SAID));
    expect((await w.view(id)).goesOn).toEqual({ open: 2, total: 2 });
    const [first = '', second = ''] = (await w.flow(id)).next ?? [];
    okay(await w.send('ferret:f1', `/${first}`, { action: 'drop', reason: 'the clock is set' }));
    expect((await w.view(id)).goesOn).toEqual({ open: 1, total: 2 });
    await w.change(second, { stage: 'done', triage: triage({ kind: 'watch' }) }, { laneId: 'done' });
    expect((await w.view(id)).goesOn).toEqual({ open: 0, total: 2 });
    await w.host.stop();
  });

  test('one with no next task says nothing', async () => {
    const w = await world();
    const id = await w.discovery();
    okay(await w.answers(id, { answer: 'It is as it shall be.' }));
    expect((await w.view(id)).goesOn).toBeUndefined();
    await w.host.stop();
  });
});

describe('9. an emergency goes first', () => {
  test('a make with a blocking unknown is not sent to a Discovery: what stops the harm is made at once', async () => {
    const w = await world();
    const id = await w.wish('Water everywhere', 'The cellar is under water');
    const triaged = await w.triages(id, {
      emergency: true,
      clarity: clarity({ noBlockingUnknowns: false }),
      discovery: ['investigation'],
      assumptions: [{ text: 'where it comes from', blocking: true }],
      risk: { level: 'high', tags: ['prod'] },
    });
    okay(triaged);
    const { route, made } = triaged.json<{ route: string; made: { id: string }[] }>();
    expect({ route, made: made.length }).toEqual({ route: 'mitigate-first', made: 1 });
    expect(await w.flow(made[0]?.id ?? '')).toMatchObject({ kind: 'act', origin: { kind: 'mitigation', of: id } });
    await w.host.stop();
  });
});

describe('a Watch', () => {
  test('triaged tiny, it does not end by its ferret’s done', async () => {
    const w = await world();
    const id = await w.own('Water time stays early', 'Look each morning when the water came');
    okay(await w.triages(id, { kind: 'watch', size: 'tiny' }));
    okay(await w.send('ferret:f1', `/${id}`, { action: 'focus' }));
    const { stage } = await w.flow(id);
    await w.done('f1', 'it came at six');
    expect((await w.flow(id)).stage).toBe(stage);
    await w.host.stop();
  });
});

describe('10. what was at work before the update goes on', () => {
  const QUICK = { stage: 'work', triage: triage({ size: 'tiny', quick: true }) };
  const old = async (w: World, work: Record<string, unknown>) => {
    const id = await w.own('Gate paint', 'Paint the gate green');
    await w.change(id, { kind: 'make', ...work }, { laneId: 'doing' });
    okay(await w.send('ferret:f1', `/${id}`, { action: 'focus' }));
    return id;
  };

  test('with the quick mark or with no record at all: parked or stalled, and back to work', async () => {
    const w = await world();
    for (const [name, work] of [
      ['with the quick mark', QUICK],
      ['with no record', { stage: 'work', triage: undefined }],
    ] as const)
      for (const aside of ['parked', 'stalled']) {
        const id = await old(w, work);
        okay(await w.stage(id, aside));
        okay(await w.stage(id, 'work'));
        expect({ name, aside, stage: (await w.flow(id)).stage }).toEqual({ name, aside, stage: 'work' });
      }
    await w.host.stop();
  });

  test('with the quick mark: its ferret’s done finishes it', async () => {
    const w = await world();
    const id = await old(w, QUICK);
    await w.done('f1', 'the gate is green');
    expect((await w.flow(id)).stage).toBe('done');
    await w.host.stop();
  });

  test('with the quick mark and a PR still open: the done is kept and it stays at work', async () => {
    const w = await world();
    const id = await old(w, QUICK);
    okay(await w.send('ferret:f1', `/${id}`, { action: 'link', pr: 'https://github.com/acme/widgets/pull/7' }));
    await w.done('f1', 'the gate is green');
    const flow = await w.flow(id);
    expect(flow.stage).toBe('work');
    expect(flow.doneSignalledAt).toBeDefined();
    await w.host.stop();
  });

  const LOOKING = {
    stage: 'discovery',
    triage: triage({
      size: 'medium',
      clarity: clarity({ noBlockingUnknowns: false }),
      discovery: ['investigation'],
      assumptions: [{ text: 'which green', blocking: true }],
    }),
  };
  test('a make that stands at discovery with an open question is read, ends it by the old command and goes to its plan', async () => {
    const w = await world();
    const id = await old(w, LOOKING);
    expect((await w.view(id)).laneId).toBeDefined();
    const clear = { discovery: { outcome: { outcome: 'clear' }, settle: ['which green'] } };
    okay(await w.stage(id, 'discovery', 'ferret:f1', clear));
    okay(await w.stage(id, 'spec'));
    expect((await w.flow(id)).stage).toBe('spec');
    await w.host.stop();
  });

  test('a Discovery from before, at work with its plan: a done does not end it', async () => {
    const w = await world();
    const record = triage({ kind: 'find-out', size: 'medium' });
    const id = await old(w, { kind: 'find-out', stage: 'work', triage: record, spec: APPROVED_SPEC });
    await w.done('f1', 'the gate was green');
    expect((await w.flow(id)).stage).toBe('work');
    await w.host.stop();
  });

  test('a vague wish goes on when the child that scoped it ends by the new command', async () => {
    const w = await world();
    const id = await old(w, {
      ...LOOKING,
      triage: triage({
        size: 'medium',
        clarity: clarity({ doneCheckable: false, noBlockingUnknowns: false }, true),
        discovery: ['scoping'],
        assumptions: [{ text: 'what is wished', blocking: true }],
      }),
    });
    const child = await w.own('Scope the gate', 'Scope the gate', { parent: { id } });
    await w.change(child, {
      kind: 'find-out',
      stage: 'work',
      origin: { kind: 'scoping', of: id },
      triage: triage({ kind: 'find-out', size: 'small' }),
    });
    await w.change(id, { made: [child] });
    const clear = { discovery: { outcome: { outcome: 'clear' }, settle: ['what is wished'] } };
    refused(await w.stage(id, 'discovery', 'ferret:f1', clear));
    okay(await w.answers(child, { answer: 'A green gate.' }));
    okay(await w.stage(id, 'discovery', 'ferret:f1', clear));
    okay(await w.stage(id, 'spec'));
    await w.host.stop();
  });
});
