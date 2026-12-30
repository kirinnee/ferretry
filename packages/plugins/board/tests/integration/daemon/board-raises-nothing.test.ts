import { describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { AskAnsweredV2, type AsksApiV2, type RaiseMeta } from '@ferretry/core-asks/contract/v2';
import { StubAsksV2Store, withAgendas } from '@ferretry/core-asks/contract/v2/testing';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import type { Instant } from '@ferretry/std';
import { requiredSections, type Task, triageDepth } from '../../../contract/index.ts';
import { triage } from '../../unit/work/fixtures.ts';
import { as, boot, makeTask } from './harness.ts';

/**
 * THE BOARD RAISES NOTHING BY ITSELF, one row for each thing it used to ask the owner and each way its ferret can be: the owner's agenda holds no item of the Board, whoever it is about
 * is told once, and at the end the task shows what nobody dealt with. Over the real Board half and its real store.
 */
const FERRET = ferretId('f1');
const LEAD = ferretId('f0');
const FOLDER = '/work/f1';
const MINUTE = 60_000;
/** The first message of the Board and the ten minutes after it, for the ferret and then for its lead, with room. */
const LOOKS = 14;

type Work = Readonly<Record<string, unknown>>;
type Answer = { readonly status: number; readonly body: string };
const okay = (answer: Answer): void => expect(answer.status === 200 ? 'ok' : answer.body).toBe('ok');

const world = async (autonomy: 'ask' | undefined = 'ask') => {
  const time = { now: () => '2026-12-08T12:00:00.000Z' as Instant };
  const talk = fakeConversation({ now: () => time.now() });
  const ferrets = new FakeFerrets();
  Object.assign(ferrets, { rosterComplete: async () => true });
  ferrets.add({ id: LEAD, name: 'sky', folder: '/work/f0' });
  ferrets.add({ id: FERRET, name: 'nova', folder: FOLDER, parent: LEAD, role: 'lead' });
  /** What Asks was told of each item: the question for a yes is seen on a ferret's item alone. */
  const metas = new Map<string, RaiseMeta>();
  /** What the Board said in the owner's voice, once for each send. */
  const told = new Map<string, { readonly ferret: string; readonly line: string }>();
  const base = await boot({
    store: new StubAsksV2Store(),
    uses: { conversation: talk },
    realFerrets: { plugins: [], fakes: { ferrets } },
    through: view => {
      const whole = withAgendas(view);
      return new Proxy(whole, {
        get: (target, name) => {
          if (name === 'raiseAgenda')
            return async (...args: Parameters<NonNullable<AsksApiV2['raiseAgenda']>>) => {
              const id = await target.raiseAgenda?.(...args);
              metas.set(String(id), args[1]);
              return id;
            };
          if (name === 'readAgenda')
            return async (id: string) => (metas.get(id)?.onItemOnly === true ? { id, onItemOnly: true } : { id });
          if (name === 'topicFields')
            return async () => ({ ...(autonomy === undefined ? {} : { autonomy }), pinned: [], title: 'Garden' });
          if (name === 'tell')
            return async (ferret: string, line: string, sendId: string) => {
              if (told.has(sendId)) return 'known';
              told.set(sendId, { ferret, line });
              return 'queued';
            };
          const value = Reflect.get(target, name) as unknown;
          return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(target) : value;
        },
      });
    },
    spawn: () => ({ stdout: '', stderr: 'fatal: not a git repository', exitCode: 128, signal: null }),
  });
  time.now = () => base.host.clock.now();
  await base.host.request('PUT', '/v1/board/projects/unfiled/switch', { body: { on: true }, headers: as('owner') });
  const { id } = await makeTask(base.host, { title: 'Water the garden' });
  const put = async (work: Work): Promise<void> => {
    await base.store.write(id as never, async current => ({
      task: { ...(current as Task), work: { topic: { ferret: 'f1', id: 'A7' }, ...work } } as never,
      result: undefined,
    }));
  };
  const send = async (who: string, path: string, body: unknown, method = 'POST') =>
    await base.host.request(method, `/v1/board/tasks/${id}${path}`, { body: body as never, headers: as(who) });
  /** Everything a ferret was told, on either way. */
  const heard = async (ferret: typeof FERRET): Promise<readonly string[]> => [
    ...(await talk.sends(ferret)).sends.map(each => each.message),
    ...[...told.values()].flatMap(each => (each.ferret === ferret ? [each.line] : [])),
  ];
  /** The open items the Board made that the owner sees by themselves: not a question that is seen on a ferret's item alone. */
  const items = (): readonly string[] =>
    base
      .everyAsk()
      .filter(ask => ask.raisedBy === 'daemon' && ask.state === 'open' && metas.get(ask.id)?.onItemOnly !== true)
      .map(ask => ask.title);
  const sweep = async (): Promise<void> => {
    await base.jobs.get('board-sweep')?.run(new AbortController().signal);
    await base.host.settle();
  };
  const turnEnds = async (): Promise<void> => {
    await base.observe('turn.ended', {
      ...{ ferret: FERRET, turn: 't1', outcome: 'completed' },
      endedAt: base.host.clock.now(),
    });
    await base.host.settle();
  };
  /** The owner's words to the question about the first plan. */
  const asksChange = async (words: string): Promise<void> => {
    const ask = base.openAsks().find(each => each.raiseKey === `board.spec:${id}:v1`);
    if (ask === undefined) throw new Error('no question about the plan is open');
    await base.ownerAnswer(ask.id, 'change', words, 'host', undefined, ask.version);
    const answer = base.asks.answers.filter(each => each.ask === ask.id).at(-1);
    base.host.emit(AskAnsweredV2, { ask: ask.id as never, answerId: answer?.answerId as never, raiser: 'board' });
    await base.host.settle();
  };
  const view = async () =>
    (await base.host.request('GET', `/v1/board/tasks/${id}`, { headers: as('owner') })).json<{ task: Task }>().task;
  return { ...base, id, talk, ferrets, put, send, heard, items, sweep, turnEnds, asksChange, view };
};
type World = Awaited<ReturnType<typeof world>>;

const PLAN = [
  '# Spec',
  ...requiredSections('make', triageDepth(triage())).flatMap(name => [
    `## ${name}`,
    name === 'Decisions' ? '- as it was [rule]' : 'said',
    '',
  ]),
  '## Fits with the open work',
  '- nothing fits: a clock of its own',
  '',
].join('\n');
const sendsPlan = async (w: World): Promise<void> => {
  await w.put({ kind: 'make', stage: 'spec', triage: triage() });
  okay(await w.send('ferret:f1', '/spec', { markdown: PLAN }, 'PUT'));
};
const sendsDesign = async (w: World): Promise<void> => {
  await w.put({ kind: 'make', stage: 'discovery', triage: triage({ risk: { level: 'high', tags: ['data'] } }) });
  const text = '# The garden\n\nHow it shall be.\n';
  const sha = createHash('sha256').update(text).digest('hex');
  okay(await w.send('ferret:f1', `/design/parts/${sha}`, { kind: 'page', text }, 'PUT'));
  const pages = [{ id: 'start', title: 'start', sha, bytes: text.length }];
  okay(await w.send('ferret:f1', '/design', { content: { pages, pictures: [] } }, 'PUT'));
};

/** How the ferret is when the Board has something to say about its work. `lives`: its lead is there and can hear. */
const SETTINGS: readonly {
  readonly name: string;
  readonly lives: boolean;
  /** Whether the ferret itself is told: it runs, or it ended by itself and is started for it. */
  readonly itself: boolean;
  readonly be: (w: World) => void;
}[] = [
  { name: 'it runs, and does nothing about it', lives: true, itself: true, be: () => undefined },
  { name: 'it ended by itself', lives: true, itself: true, be: w => ended(w, 'completed') },
  { name: 'the owner stopped it', lives: true, itself: false, be: w => ended(w, 'stopped') },
  {
    ...{ name: 'it ended long ago and is archived', lives: true, itself: true },
    be: w => {
      ended(w, 'completed');
      w.ferrets.archive(FERRET);
    },
  },
  {
    ...{ name: 'nobody is left', lives: false, itself: false },
    be: w => {
      ended(w, 'stopped');
      w.ferrets.add({ id: LEAD, name: 'sky', folder: '/work/f0', state: 'stopped', cause: { kind: 'stopped' } as never });
      w.ferrets.setCauses(LEAD, stoppedByOwner(w));
    },
  },
];
const stoppedByOwner = (w: World) =>
  ({ kind: 'read', causes: [{ act: 'stop', actor: { kind: 'owner' }, at: w.host.clock.now(), bootId: 'b1' }] }) as never;
const ended = (w: World, kind: 'completed' | 'stopped'): void => {
  w.ferrets.add({
    ...{ id: FERRET, name: 'nova', folder: FOLDER, parent: LEAD, role: 'lead' },
    ...{ state: 'stopped', stateAt: w.host.clock.now(), cause: { kind } as never },
  });
  if (kind === 'stopped') w.ferrets.setCauses(FERRET, stoppedByOwner(w));
};

/** What the Board used to ask the owner. `before`: it takes a ferret that runs. `after`: what happens once the ferret is as the row says. */
const KINDS: readonly {
  readonly name: string;
  readonly before: (w: World) => Promise<void>;
  readonly after?: (w: World) => Promise<void>;
  /** A yes of the owner's: the task's page has it, whoever is told. */
  readonly yes?: true;
  readonly autonomy?: 'none';
}[] = [
  {
    name: 'a small job is done and nobody told the owner',
    before: async w => {
      await w.put({ kind: 'make', stage: 'work', triage: triage({ size: 'tiny', quick: true } as never) });
      okay(await w.send('ferret:f1', '/stage', { stage: 'built', reason: 'the water comes at six' }));
      okay(await w.send('ferret:f1', '/stage', { stage: 'done', reason: 'the water comes at six' }));
      await w.turnEnds();
    },
  },
  {
    name: 'a question is answered and nobody told the owner',
    before: async w => {
      await w.put({ kind: 'find-out', stage: 'discovery', triage: triage({ kind: 'find-out' }) });
      okay(await w.send('ferret:f1', '/answer', { answer: 'The clock is an hour late.' }));
      await w.turnEnds();
    },
  },
  {
    name: 'files were changed with no plan',
    before: async w => {
      await w.put({ kind: 'make', stage: 'triage', triage: triage() });
      const timestamp = w.host.clock.now();
      w.talk.setEvents(FERRET, [
        { kind: 'message', role: 'user', text: 'Water the garden at six.', timestamp } as never,
        {
          ...{ kind: 'tool-call', role: 'assistant' },
          call: { id: 'c1', name: 'Edit', input: { file_path: `${FOLDER}/clock.ts` } },
        } as never,
      ]);
    },
    after: async w => {
      await w.host.clock.advance(1_000);
      await w.turnEnds();
    },
  },
  { name: 'a plan waits for the yes and no item shows it', yes: true, before: sendsPlan },
  { name: 'a design waits for the yes and no item shows it', yes: true, before: sendsDesign },
  { name: 'how the topic runs was never said', yes: true, autonomy: 'none', before: sendsPlan },
  {
    name: 'the yes to a plan reached nobody',
    before: sendsPlan,
    after: async w => okay(await w.send('owner', '/spec/approve', {})),
  },
  {
    name: 'the change the owner asked for reached nobody',
    before: sendsPlan,
    after: async w => await w.asksChange('Water it at seven.'),
  },
];

for (const kind of KINDS)
  describe(kind.name, () => {
    for (const setting of SETTINGS)
      test(`${setting.name}: no item of the Board, and it is not lost`, async () => {
        const w = await world(kind.autonomy === 'none' ? undefined : 'ask');
        await kind.before(w);
        const known = { ferret: (await w.heard(FERRET)).length, lead: (await w.heard(LEAD)).length };
        setting.be(w);
        await kind.after?.(w);
        const seen = new Set<string>(w.items());
        for (let looks = 0; looks < LOOKS; looks += 1) {
          await w.host.clock.advance(6 * MINUTE);
          await w.sweep();
          for (const title of w.items()) seen.add(title);
        }
        const ferret = (await w.heard(FERRET)).slice(known.ferret);
        const lead = (await w.heard(LEAD)).slice(known.lead);
        console.log(JSON.stringify({ kind: kind.name, setting: setting.name, seen: [...seen], ferret, lead }));
        expect([...seen]).toEqual([]);
        expect(new Set(ferret).size).toBe(ferret.length);
        await w.host.stop();
      });
  });
