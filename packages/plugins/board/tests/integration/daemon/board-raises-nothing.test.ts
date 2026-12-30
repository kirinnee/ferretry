import { describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { type AgendaRaise, AskAnsweredV2, type AsksApiV2, type RaiseMeta } from '@ferretry/core-asks/contract/v2';
import { StubAsksV2Store, withAgendas } from '@ferretry/core-asks/contract/v2/testing';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import { fixedClock } from '@ferretry/kernel/testing';
import type { Instant } from '@ferretry/std';
import { requiredSections, type Task, toReadOf, triageDepth } from '../../../contract/index.ts';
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
/** Looks of the Board, six minutes apart: the first word and its ten minutes, for the ferret and then for its lead, with room. */
const LOOKS = 14;

type Work = Readonly<Record<string, unknown>>;
type Answer = { readonly status: number; readonly body: string };
const okay = (answer: Answer): void => expect(answer.status === 200 ? 'ok' : answer.body).toBe('ok');

/** What outlives the daemon: the agenda, the ferrets and what was said to them, the clock. */
const outside = () => {
  const clock = fixedClock('2026-12-08T12:00:00.000Z');
  const ferrets = new FakeFerrets();
  Object.assign(ferrets, { rosterComplete: async () => true });
  ferrets.add({ id: LEAD, name: 'sky', folder: '/work/f0' });
  ferrets.add({ id: FERRET, name: 'nova', folder: FOLDER });
  return {
    ...{ clock, ferrets, store: new StubAsksV2Store(), talk: fakeConversation({ now: () => clock.now() as Instant }) },
    /** What Asks was told of each item: the question for a yes is seen on a ferret's item alone. */
    metas: new Map<string, RaiseMeta & { readonly agenda: AgendaRaise['agenda'] }>(),
    /** The items the owner wrote on. */
    wroteOn: new Set<string>(),
    /** What the Board said in the owner's voice, once for each send. */
    told: new Map<string, { readonly ferret: string; readonly line: string }>(),
  };
};
type Outside = ReturnType<typeof outside>;
type Booted = Awaited<ReturnType<typeof boot>>;

const world = async (
  autonomy: 'ask' | undefined = 'ask',
  kept: Outside & { readonly cards?: Booted['cards']; readonly id?: string } = outside(),
) => {
  const { clock, ferrets, store, talk, metas, told, wroteOn } = kept;
  const base = await boot({
    ...{ clock, store, ...(kept.cards === undefined ? {} : { cards: kept.cards }) },
    uses: { conversation: talk },
    realFerrets: { plugins: [], fakes: { ferrets } },
    through: view => {
      const whole = withAgendas(view);
      return new Proxy(whole, {
        get: (target, name) => {
          if (name === 'raiseAgenda')
            return async (...args: Parameters<NonNullable<AsksApiV2['raiseAgenda']>>) => {
              const id = await target.raiseAgenda?.(...args);
              metas.set(String(id), { ...args[1], agenda: args[0].agenda });
              return id;
            };
          if (name === 'readAgenda')
            return async (id: string) => {
              const meta = metas.get(id);
              if (meta === undefined) return undefined;
              const seen = meta.onItemOnly === true ? { onItemOnly: true } : {};
              return { id, agenda: meta.agenda, ...seen, ...(wroteOn.has(id) ? { talk: 1 } : {}) };
            };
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
  await base.host.request('PUT', '/v1/board/projects/unfiled/switch', { body: { on: true }, headers: as('owner') });
  const id = kept.id ?? (await makeTask(base.host, { title: 'Water the garden' })).id;
  const put = async (work: Work, task = id): Promise<void> => {
    await base.store.write(task as never, async current => {
      const { history, ...rest } = current as Task;
      const event = { seq: (history.at(-1)?.seq ?? 0) + 1, at: base.host.clock.now(), actor: { kind: 'daemon' } };
      const { kind, size, risk } = (work.triage ?? triage()) as ReturnType<typeof triage>;
      const triaged = { type: 'triaged', kind, size, risk: risk.level, route: 'spec', made: [], lane: 'doing' };
      return {
        task: {
          ...{ ...rest, laneId: 'doing', owner: 'f1', assignee: null, history: [...history, { ...event, ...triaged }] },
          work: { topic: { ferret: 'f1', id: 'A7' }, ...work },
        } as never,
        result: undefined,
      };
    });
  };
  const send = async (who: string, path: string, body: unknown, method = 'POST', task = id) =>
    await base.host.request(method, `/v1/board/tasks/${task}${path}`, { body: body as never, headers: as(who) });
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
  /** What stands on the task's page for him to read. */
  const toRead = async (): Promise<readonly string[]> => toReadOf(await view());
  /** Another task on the same topic. */
  const beside = async (): Promise<string> => (await makeTask(base.host, { title: 'Count the birds' })).id;
  /** The daemon ends and starts again over what is stored. */
  const again = async (): Promise<World> => {
    await base.host.stop();
    return await world(autonomy, { ...kept, cards: base.cards, id });
  };
  return { ...base, ...{ metas, told, wroteOn, again }, id, beside, toRead, talk, ferrets, put, send, heard, items, sweep, turnEnds, asksChange, view };
};
interface World extends Omit<Awaited<ReturnType<typeof world>>, 'again'> {
  readonly again: () => Promise<World>;
}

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
const sendsPlan = async (w: World, task = w.id): Promise<void> => {
  await w.put({ kind: 'make', stage: 'spec', triage: triage() }, task);
  okay(await w.send('ferret:f1', '/spec', { markdown: PLAN }, 'PUT', task));
};
const sendsDesign = async (w: World): Promise<void> => {
  await w.put({ kind: 'make', stage: 'discovery', triage: triage({ risk: { level: 'high', tags: ['data'] } }) });
  const text = '# The garden\n\nHow it shall be.\n';
  const sha = createHash('sha256').update(text).digest('hex');
  okay(await w.send('ferret:f1', `/design/parts/${sha}`, { kind: 'page', text }, 'PUT'));
  const pages = [{ id: 'start', title: 'start', sha, bytes: text.length }];
  okay(await w.send('ferret:f1', '/design', { content: { pages, pictures: [] } }, 'PUT'));
};

type Actor = { readonly kind: 'owner' | 'warden' };
const stopped = (w: World, ferret: typeof FERRET, name: string, actor: Actor | undefined, parent?: typeof LEAD): void => {
  w.ferrets.add({
    ...{ id: ferret, name, folder: `/work/${ferret}`, state: 'stopped', stateAt: w.host.clock.now() },
    ...(parent === undefined ? {} : { parent }),
    cause: { kind: actor === undefined ? 'completed' : 'stopped' } as never,
  });
  if (actor !== undefined)
    w.ferrets.setCauses(ferret, {
      kind: 'read',
      causes: [{ act: 'stop', actor, at: w.host.clock.now(), bootId: 'b1' }],
    } as never);
};
/** There is no record of it any more. */
const forget = (w: World, ferret: typeof FERRET): void => {
  const { get, list } = w.ferrets;
  Object.assign(w.ferrets, {
    get: async (id: typeof FERRET) => (id === ferret ? undefined : await get.call(w.ferrets, id)),
    list: async (...asked: Parameters<typeof list>) =>
      (await list.call(w.ferrets, ...asked)).filter(each => each.id !== ferret),
  });
};

/** How the ferret is when the Board has something to say about its work, and who can hear it then. `by`: who stopped it, where somebody did. */
const SETTINGS: readonly {
  readonly name: string;
  readonly hears: 'itself' | 'its lead' | 'nobody';
  readonly be: (w: World, by: Actor) => void;
}[] = [
  { name: 'it runs and does nothing about it', hears: 'itself', be: () => undefined },
  { name: 'it ended by itself', hears: 'itself', be: w => stopped(w, FERRET, 'nova', undefined) },
  {
    ...{ name: 'it ended long ago and is archived', hears: 'itself' },
    be: w => {
      stopped(w, FERRET, 'nova', undefined);
      w.ferrets.archive(FERRET);
    },
  },
  { name: 'it was stopped', hears: 'nobody', be: (w, by) => stopped(w, FERRET, 'nova', by) },
  { name: 'there is no record of it', hears: 'nobody', be: w => forget(w, FERRET) },
  {
    ...{ name: 'another one started it, and that one runs', hears: 'its lead' },
    be: (w, by) => stopped(w, FERRET, 'nova', by, LEAD),
  },
  {
    ...{ name: 'another one started it, and both were stopped', hears: 'nobody' },
    be: (w, by) => {
      stopped(w, FERRET, 'nova', by, LEAD);
      stopped(w, LEAD, 'sky', by);
    },
  },
];

/**
 * What the Board used to ask the owner. `before`: it takes a ferret that runs. `after`: what happens once the ferret is as the row says. `by`: whose stop keeps the
 * words away, where the owner's own answer takes back his stop.
 */
const KINDS: readonly {
  readonly name: string;
  readonly before: (w: World) => Promise<unknown>;
  readonly after?: (w: World) => Promise<void>;
  readonly by?: Actor;
  readonly silent?: true;
  /** A ferret that runs has what it needs: nothing is left for the task's page. */
  readonly told?: true;
}[] = [
  {
    name: 'a small job is done and nobody told him',
    before: async w => {
      await w.put({ kind: 'act', stage: 'work', triage: triage({ kind: 'act', size: 'tiny', quick: true } as never) });
      okay(await w.send('ferret:f1', '/stage', { stage: 'done', reason: 'the water comes at six' }));
    },
  },
  {
    name: 'a question has its answer and nobody told him',
    before: async w => {
      await w.put({ kind: 'find-out', stage: 'work', triage: triage({ kind: 'find-out' }) });
      okay(await w.send('ferret:f1', '/answer', { answer: 'The clock is an hour late.' }));
    },
  },
  {
    ...{ name: 'files were changed with no plan', told: true },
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
      await w.host.clock.advance(1_000);
      await w.turnEnds();
    },
  },
  { name: 'a plan waits for his yes and no item shows it', before: async w => await sendsPlan(w) },
  { name: 'a design waits for his yes and no item shows it', before: sendsDesign },
  {
    ...{ name: 'how the topic runs was never said', silent: true, by: { kind: 'warden' }, told: true },
    before: async w => {
      const other = await w.beside();
      await sendsPlan(w, other);
      okay(await w.send('owner', '/spec/approve', {}, 'POST', other));
      await sendsPlan(w);
    },
    after: async w => okay(await w.send('owner', '/spec/approve', {})),
  },
  {
    ...{ name: 'his yes to a plan reached nobody', by: { kind: 'warden' }, told: true },
    before: async w => await sendsPlan(w),
    after: async w => okay(await w.send('owner', '/spec/approve', {})),
  },
  {
    ...{ name: 'the change he asked for reached nobody', by: { kind: 'warden' }, told: true },
    before: async w => await sendsPlan(w),
    after: async w => await w.asksChange('Water it at seven.'),
  },
];

for (const kind of KINDS)
  describe(`${kind.name}: no item of the Board, and it is not lost`, () => {
    for (const setting of SETTINGS)
      test(setting.name, async () => {
        const w = await world(kind.silent === true ? undefined : 'ask');
        await kind.before(w);
        const known = [(await w.heard(FERRET)).length, (await w.heard(LEAD)).length] as const;
        setting.be(w, kind.by ?? { kind: 'owner' });
        await kind.after?.(w);
        const items = new Set(w.items());
        for (let looks = 0; looks < LOOKS; looks += 1) {
          await w.host.clock.advance(6 * MINUTE);
          await w.sweep();
          for (const title of w.items()) items.add(title);
        }
        const itself = (await w.heard(FERRET)).slice(setting.hears === 'itself' && kind.told === true ? 0 : known[0]);
        const lead = (await w.heard(LEAD)).slice(known[1]);
        const toRead = await w.toRead();
        console.log(JSON.stringify({ kind: kind.name, setting: setting.name, items: [...items], itself, lead, toRead }));
        await w.host.stop();
        expect([...items]).toEqual([]);
        // Whoever can hear is told, nobody the same thing twice; nobody else is.
        expect([itself.length > 0, lead.length > 0]).toEqual([setting.hears === 'itself', setting.hears === 'its lead']);
        for (const heard of [itself, lead]) expect(new Set(heard).size).toBe(heard.length);
        // Nobody did anything about it, so the task's page has it for him.
        expect(toRead.length > 0).toBe(setting.hears === 'nobody' || kind.told !== true);
      });
  });

const passes = async (w: World, looks = LOOKS): Promise<void> => {
  for (let look = 0; look < looks; look += 1) {
    await w.host.clock.advance(6 * MINUTE);
    await w.sweep();
  }
};

describe('a restart of the daemon in the middle of it', () => {
  for (const kind of KINDS)
    test(`${kind.name}: nobody hears it a second time, and it stands on the task once`, async () => {
      let w: World = await world(kind.silent === true ? undefined : 'ask');
      await kind.before(w);
      await kind.after?.(w);
      for (let look = 0; look < LOOKS; look += 1) {
        await passes(w, 1);
        w = await w.again();
      }
      const itself = await w.heard(FERRET);
      expect(w.items()).toEqual([]);
      expect(itself.length).toBeGreaterThan(0);
      expect(new Set(itself).size).toBe(itself.length);
      const toRead = await w.toRead();
      expect(new Set(toRead).size).toBe(toRead.length);
      expect(toRead.length > 0).toBe(kind.told !== true);
      await w.host.stop();
    });
});

describe('two things nobody told him about one task', () => {
  test('both stand on its page, whole', async () => {
    const w = await world();
    await sendsDesign(w);
    stopped(w, FERRET, 'nova', { kind: 'warden' });
    await passes(w);
    const first = await w.toRead();
    expect(first.length).toBeGreaterThan(0);
    okay(await w.send('owner', '/design/approve', { version: 1 }));
    await passes(w);
    const both = await w.toRead();
    console.log(JSON.stringify({ first, both }));
    expect(both.length).toBeGreaterThan(0);
    expect(w.items()).toEqual([]);
    await w.host.stop();
  });
});

describe('a plan of a task the owner holds himself', () => {
  test('it is in no list, and Approve on the task takes his yes', async () => {
    const w = await world();
    await w.put({ kind: 'make', stage: 'spec', triage: triage() });
    await w.store.write(w.id as never, async current => ({
      task: { ...(current as Task), owner: 'owner', assignee: null } as never,
      result: undefined,
    }));
    forget(w, FERRET);
    okay(await w.send('owner', '/spec', { markdown: PLAN }, 'PUT'));
    await passes(w);
    expect(w.items()).toEqual([]);
    okay(await w.send('owner', '/spec/approve', {}));
    expect((await w.view()).work.spec?.approved?.via).toBe('owner');
    await w.host.stop();
  });
});

/** An item as the Board raised it before it stopped, with the words the owner read there. */
const before = async (w: World, entry: string, context: string): Promise<string> => {
  const raised = await w.asks.view('board').raise(
    {
      ...{ kind: 'notice', title: 'Done: Water the garden', why: 'It is finished.', context, raisedBy: 'daemon', urgency: 1 },
      about: { kind: 'task', ref: w.id },
    } as never,
    { requestId: `before.${entry}`, raiseKey: `board.${entry}` },
  );
  w.metas.set(raised, {
    ...{ requestId: `before.${entry}`, raiseKey: `board.${entry}` },
    agenda: {
      ...{ title: 'Done: Water the garden', premise: 'It is finished.', context, whereWeAre: 'It is finished.' },
      rounds: [{ action: { type: 'got-it' }, after: 'It goes from here.' }],
      links: { tasks: [w.id], artifacts: [] },
    } as never,
  });
  return raised;
};
const WORDS = 'nova says: the clock was an hour late, and the water comes at six now.';

describe('an item the Board raised before', () => {
  for (const entry of ['result:F1:1:done', 'built-first:F1:before', 'lead-line:F1:v1:gone:n1'])
    test(`${entry}: what it said stands on the task before it closes, and the machine closes it`, async () => {
      const w = await world();
      await w.put({ kind: 'make', stage: 'work', triage: triage() });
      const item = await before(w, entry, WORDS);
      // The disk is full: the words cannot be put on the task, so the item keeps them.
      w.refuseWrites();
      await passes(w, 2);
      expect((await w.asks.view('board').show(item as never))?.state).toBe('open');
      w.refuseWrites(null);
      await passes(w, 2);
      const now = await w.asks.view('board').show(item as never);
      expect([now?.state === 'open', now?.closeReason]).toEqual([false, 'superseded']);
      expect((await w.toRead()).join('\n')).toContain(WORDS);
      expect(w.items()).toEqual([]);
      await w.host.stop();
    });

  test('one he wrote on stays his, over any number of looks', async () => {
    const w = await world();
    await w.put({ kind: 'make', stage: 'work', triage: triage() });
    const item = await before(w, 'result:F1:1:done', WORDS);
    w.wroteOn.add(item);
    await passes(w, 3);
    expect((await w.asks.view('board').show(item as never))?.state).toBe('open');
    await w.host.stop();
  });

  test('one whose words cannot be read now is not closed: they stand nowhere else', async () => {
    const w = await world();
    await w.put({ kind: 'make', stage: 'work', triage: triage() });
    const item = await before(w, 'result:F1:1:done', WORDS);
    const kept = w.metas.get(item);
    w.metas.delete(item);
    await passes(w, 2);
    expect((await w.asks.view('board').show(item as never))?.state).toBe('open');
    if (kept !== undefined) w.metas.set(item, kept);
    await passes(w, 2);
    expect((await w.toRead()).join('\n')).toContain(WORDS);
    await w.host.stop();
  });

  test('the open question about a plan stays open: only he ends it', async () => {
    const w = await world();
    await sendsPlan(w);
    const question = w.openAsks().find(each => each.raiseKey === `board.spec:${w.id}:v1`);
    await passes(w);
    expect(question === undefined ? 'none' : (await w.asks.view('board').show(question.id))?.state).toBe('open');
    await w.host.stop();
  });
});
