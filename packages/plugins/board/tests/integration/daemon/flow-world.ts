import { expect } from 'bun:test';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AskAnsweredV2, type AsksApiV2 } from '@ferretry/core-asks/contract/v2';
import { StubAsksV2Store, withAgendas } from '@ferretry/core-asks/contract/v2/testing';
import { ferretId } from '@ferretry/core-ferrets/contract/testing';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import type { Instant } from '@ferretry/std';
import { requiredSections, triageDepth, type Task, type TriageRecord } from '../../../contract/index.ts';
import { bornTitle } from '../../../daemon/lib/board/ferret-tasks.ts';
import { triage } from '../../unit/work/fixtures.ts';
import { as, boot, makeTask } from './harness.ts';

/** The world of the rows about the flow of work (flow-of-work.test.ts, flow-of-work-next.test.ts): a real Board half and the real `fy`. */
const PROJECT = '6f2c2f1e-0000-4000-8000-000000000011';
/** The project the ferrets work in, whose board is on because nobody turned it off. */
const GARDEN = {
  ...{ id: PROJECT, name: 'Garden', path: '/work/project', source: 'existing-folder' },
  createdAt: '2026-01-01T00:00:00.000Z',
};
const TOPIC = { ferret: 'f1', id: 'A7' };
const ROOT = join(import.meta.dir, '../../../../../..');
const CLI_DIR = join(ROOT, 'packages/cli');
export const TRIAGE_COMMAND = (id: string): string =>
  `fy task triage ${id} --kind <discovery|make|act|watch> --size <tiny|small|medium|large> --risk <low|medium|high> --title "<2 to 5 words that name it>"`;

export type Stored = Task;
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
export const flowOf = (task: Stored | undefined): Flow => task?.work as unknown as Flow;

type Answered = { readonly status: number; readonly body: string };
export const okay = (answer: Answered): void => expect(answer.status === 200 ? 'ok' : answer.body).toBe('ok');
/** Said no to, in words: neither done nor broken (a 500 is no refusal). */
export const refused = (answer: Answered): string => {
  expect(`${String(answer.status)} ${answer.body}`).toMatch(/^4\d\d /u);
  return (JSON.parse(answer.body) as { error?: string }).error ?? answer.body;
};

/** What the board said to a ferret in the owner's voice (Asks' `tell`), once per send id. */
export type Told = Map<string, { readonly ferret: string; readonly line: string }>;

const through = (view: AsksApiV2, told: Told | undefined): AsksApiV2 =>
  withAgendas(
    new Proxy(view, {
      get: (target, property) => {
        if (property === 'topicFields') return async () => ({ autonomy: 'ask', pinned: [], title: 'Garden' });
        if (property === 'readTopic') return async () => ({ state: 'open', topic: { autonomy: 'ask' } });
        if (property === 'tell' && told !== undefined)
          return async (ferret: string, line: string, sendId: string) => {
            if (told.has(sendId)) return 'known';
            told.set(sendId, { ferret, line });
            return 'queued';
          };
        const member = Reflect.get(target, property) as unknown;
        return typeof member === 'function' ? (member as (...args: unknown[]) => unknown).bind(target) : member;
      },
    }),
  );

type Spawn = NonNullable<NonNullable<Parameters<typeof boot>[0]>['spawn']>;
const NO_GIT: Spawn = () => ({ stdout: '', stderr: 'fatal: not a git repository', exitCode: 128, signal: null });

/** A lead `f1` with its helper `h1`, and another lead `f2`, on a board that is on. `spawn`: the programs of the machine; no git and no GitHub when omitted. */
export const world = async (told?: Told, spawn: Spawn = NO_GIT) => {
  const time = { now: () => '2026-11-06T09:00:00.000Z' as Instant };
  const talk = fakeConversation({ now: () => time.now() });
  const base = await boot({
    store: new StubAsksV2Store(),
    through: view => through(view, told),
    uses: {
      conversation: talk,
      projects: {
        list: async () => [GARDEN],
        find: async (id: string) => (id === PROJECT ? GARDEN : undefined),
        settings: async () => undefined,
      },
    },
    spawn,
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
  /** A ferret with the task the Board made for its owner's first message before 28 Dec 2026: none is made now, and those stand on real boards. */
  const startedBefore = async (ferret: string, brief: string): Promise<string> => {
    await started(ferret, { by: 'owner', brief });
    const id = await wish(bornTitle(brief), brief, {
      assignee: ferret,
      ask: { text: brief, source: 'owner (first message)' },
    });
    okay(await send(`ferret:${ferret}`, `/${id}`, { action: 'focus' }));
    const made = await get(id);
    // As it was stored: nothing in its story but that it was made, and on no topic.
    const { topic: _none, ...work } = (made as Stored).work;
    await base.store.write(
      id as never,
      async current =>
        ({ task: { ...(current as Stored), work, visibilitySource: 'default' } as never, result: undefined }) as never,
    );
    return id;
  };
  /** Every task that is stored, whoever may see it. */
  const everything = async (): Promise<readonly Stored[]> => {
    const ids = ['F', 'C', 'B', 'I'].flatMap(kind => Array.from({ length: 40 }, (_, at) => `${kind}${String(at + 1)}`));
    return (await base.store.many(ids as never)) as never;
  };
  const heldBy = async (ferret: string) =>
    (await everything()).filter(task => (task.assignee ?? task.owner) === ferret);
  const heard = async (ferret: string): Promise<string> =>
    (await talk.sends(ferretId(ferret))).sends.map(sent => sent.message).join('\n');
  const view = async (id: string) =>
    (await base.host.request('GET', `/v1/board/tasks/${id}`, { headers: as('owner') })).json<{
      task: {
        goesOn?: { open: number; total: number };
        laneId: string;
        worldBlocks?: readonly { freedAt?: string; freedBy: string }[];
      };
    }>().task;
  const done = async (ferret: string, message: string) => {
    await base.observe('ferret.done', { ferret, message });
    await base.host.settle();
  };
  return {
    ...base,
    ...{
      talk,
      send,
      get,
      flow,
      change,
      wish,
      own,
      triages,
      stage,
      answers,
      discovery,
      admits,
      started,
      startedBefore,
      everything,
    },
    ...{ heldBy, heard, view, done },
  };
};
export type World = Awaited<ReturnType<typeof world>>;

/** A plan with every section its triage asks for. */
export const plan = (record: TriageRecord): string => {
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

// ── The real `fy` ────────────────────────────────────────────────────────────────────────────────────────────────────

const ENTRY = (process.env.CLI_BIN ?? '') !== '' ? `'${process.env.CLI_BIN ?? ''}'` : `bun '${CLI_DIR}/bin/fy.ts'`;
const CALLERS: Readonly<Record<string, string>> = { fys_f1: 'ferret:f1', fys_h1: 'ferret:h1' };
let home = '';
/** The folder the real `fy` works in: a file that types a command opens it before its rows and closes it after them. */
export const openHome = async (): Promise<void> => {
  home = await mkdtemp(join(tmpdir(), 'fy-flow-'));
};
export const closeHome = async (): Promise<void> => await rm(home, { recursive: true, force: true });
/** A file in it. */
export const inHome = (name: string): string => join(home, name);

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
export const types = async (w: World, line: string, who = 'f1') => {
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
export const typed = async (w: World, line: string, who = 'f1'): Promise<string> => {
  const ran = await types(w, line, who);
  expect(ran.code === 0 ? 'ok' : `${line}\n${ran.err}${ran.out}`).toBe('ok');
  return ran.out;
};

/** The command a sentence prints, with nothing changed but a choice in each `<…>`. */
export const commandIn = (sentence: string, choices: Readonly<Record<string, string>>): string => {
  const printed = /`(fy [^`]+)`/u.exec(sentence)?.[1];
  if (printed === undefined) throw new Error(`no command in: ${sentence}`);
  return printed.replace(
    /--(\w+) ("?)<[^>]*>("?)/gu,
    (_whole, flag: string, open: string, close: string) => `--${flag} ${open}${choices[flag] ?? '?'}${close}`,
  );
};
export const DISCOVERY = { kind: 'discovery', size: 'small', risk: 'low', title: 'Garden water times' };

const PAGE = '# The garden\n\nHow it shall be.\n';
const PAGE_SHA = createHash('sha256').update(PAGE).digest('hex');
/** Hands over a design of one page, which then waits for the owner's yes. */
export const design = async (w: World, id: string) => {
  okay(await w.send('ferret:f1', `/${id}/design/parts/${PAGE_SHA}`, { kind: 'page', text: PAGE }, 'PUT'));
  const pages = [{ id: 'start', title: 'start', sha: PAGE_SHA, bytes: PAGE.length }];
  okay(await w.send('ferret:f1', `/${id}/design`, { content: { pages, pictures: [] } }, 'PUT'));
};
/** The owner answers the question about that design on his agenda, and the board hears it. */
export const saysYes = async (w: World, id: string, choice = 'approve', words?: string): Promise<void> => {
  const ask = w.openAsks().find(each => each.raiseKey === `board.design:${id}:v1`);
  if (ask === undefined) throw new Error('the design is not in front of the owner');
  await w.ownerAnswer(ask.id, choice, words, 'host', undefined, ask.version);
  const answer = w.asks.answers.filter(each => each.ask === ask.id).at(-1);
  w.host.emit(AskAnsweredV2, { ask: ask.id as never, answerId: answer?.answerId as never, raiser: 'board' });
  await w.host.settle();
};
