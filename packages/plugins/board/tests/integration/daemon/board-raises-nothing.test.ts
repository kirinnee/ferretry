import { describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { type AgendaRaise, AskAnsweredV2, type AsksApiV2, type RaiseMeta } from '@ferretry/core-asks/contract/v2';
import { StubAsksV2Store, withAgendas } from '@ferretry/core-asks/contract/v2/testing';
import { ferretId } from '@ferretry/core-ferrets/contract/testing';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import { fixedClock } from '@ferretry/kernel/testing';
import type { Instant } from '@ferretry/std';
import { requiredSections, type Task, toReadOf, triageDepth } from '../../../contract/index.ts';
import { triage } from '../../unit/work/fixtures.ts';
import { as, boot, makeTask, PersonsFerrets } from './harness.ts';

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
const outside = (agenda = true, asksFirst = true) => {
  const clock = fixedClock('2026-12-08T12:00:00.000Z');
  const ferrets = new PersonsFerrets();
  Object.assign(ferrets, { rosterComplete: async () => true });
  ferrets.add({ id: LEAD, name: 'sky', folder: '/work/f0' });
  ferrets.add({ id: FERRET, name: 'nova', folder: FOLDER });
  return {
    /** Whether the Agenda is on, and whether the owner said "Ask me first" on the topic. */
    ...{ agenda, asksFirst },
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

type Kept = Outside & { readonly cards?: Booted['cards']; readonly id?: string };
const started = async (kept: Kept) => {
  const { clock, ferrets, store, talk, metas, told, wroteOn } = kept;
  const word = kept.asksFirst ? { autonomy: 'ask' } : {};
  const base = await boot({
    pluginInventory: () => [{ id: 'agenda', version: '5.0.0', core: false, on: kept.agenda }],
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
          // The owner said "Ask me first" on the topic: every plan of it is theirs.
          if (name === 'readTopic') return async () => ({ state: 'open', topic: word });
          if (name === 'topicFields') return async () => ({ ...word, pinned: [], title: 'Garden' });
          if (name === 'readAgenda')
            return async (id: string) => {
              const meta = metas.get(id);
              if (meta === undefined) return undefined;
              const seen = meta.onItemOnly === true ? { onItemOnly: true } : {};
              return { id, agenda: meta.agenda, ...seen, ...(wroteOn.has(id) ? { talk: 1 } : {}) };
            };
          if (name === 'topicFields') return async () => ({ ...word, pinned: [], title: 'Garden' });
          if (name === 'tell')
            return async (ferret: string, line: string, sendId: string) => {
              if (told.has(sendId)) return 'known';
              told.set(sendId, { ferret, line });
              // His words start one that ended.
              ferrets.setState(ferret as never, 'working');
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
  const put = async (work: Work): Promise<void> => {
    await base.store.write(id as never, async current => {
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
  /** What stands on the task's page for him to read. */
  const toRead = async (): Promise<readonly string[]> => toReadOf(await view());
  return {
    ...base,
    ...{ metas, told, wroteOn },
    id,
    toRead,
    talk,
    ferrets,
    put,
    send,
    heard,
    items,
    sweep,
    turnEnds,
    asksChange,
    view,
  };
};
interface World extends Awaited<ReturnType<typeof started>> {
  /** The daemon ends and starts again over what is stored. */
  readonly again: () => Promise<World>;
}
const world = async (kept: Kept = outside()): Promise<World> => {
  const w = await started(kept);
  const again = async (): Promise<World> => {
    await w.host.stop();
    return await world({ ...kept, cards: w.cards, id: w.id });
  };
  return { ...w, again };
};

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

type Actor = { readonly kind: 'owner' | 'warden' };
const stopped = (
  w: World,
  ferret: typeof FERRET,
  name: string,
  actor: Actor | undefined,
  parent?: typeof LEAD,
): void => {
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

/** How the ferret is when the Board has something to say about its work. `by`: who stopped it, where somebody did. */
const SETTINGS = {
  'it runs and does nothing about it': () => undefined,
  'it ended by itself': w => stopped(w, FERRET, 'nova', undefined),
  'it ended long ago and is archived': w => {
    stopped(w, FERRET, 'nova', undefined);
    w.ferrets.archive(FERRET);
  },
  'it was stopped': (w, by) => stopped(w, FERRET, 'nova', by),
  'there is no record of it': w => forget(w, FERRET),
  'another one started it, and that one runs': (w, by) => stopped(w, FERRET, 'nova', by, LEAD),
  'another one started it, and both were stopped': (w, by) => {
    stopped(w, FERRET, 'nova', by, LEAD);
    stopped(w, LEAD, 'sky', by);
  },
} as const satisfies Record<string, (w: World, by: Actor) => void>;
type Setting = keyof typeof SETTINGS;

/** Who is told, and whether the task's page has it for the owner at the end. */
interface Ends {
  readonly hears: 'itself' | 'its lead' | 'nobody';
  readonly left: boolean;
}
const ends = (hears: Ends['hears'], left: boolean): Ends => ({ hears, left });
const left = (hears: Ends['hears']): Ends => ends(hears, true);
/**
 * Nobody did anything about it, so the task has it, whoever was told. A ferret that is archived is started for work, not for a notice, and one that
 * ended by itself has said it is done: it is no hearer any more, and nobody above it is told in its place.
 */
const TO_KNOW: Readonly<Record<Setting, Ends>> = {
  'it runs and does nothing about it': left('itself'),
  'it ended by itself': left('nobody'),
  'it ended long ago and is archived': left('nobody'),
  'it was stopped': left('nobody'),
  'there is no record of it': left('nobody'),
  'another one started it, and that one runs': left('its lead'),
  'another one started it, and both were stopped': left('nobody'),
};
/** What he decided: who has it has it, and it stands on the task only where nobody does. */
const HIS_WORD: Readonly<Record<Setting, Ends>> = {
  ...TO_KNOW,
  'it runs and does nothing about it': ends('itself', false),
  'it ended by itself': ends('itself', false),
  'it ended long ago and is archived': ends('itself', false),
  'another one started it, and that one runs': ends('its lead', false),
};
/** Its ferret heard it at the end of that very turn. The task says it once that ferret has ended; one the owner stopped is his to know. */
const HEARD_BEFORE: Readonly<Record<Setting, Ends>> = {
  'it runs and does nothing about it': ends('nobody', false),
  'it ended by itself': left('nobody'),
  'it ended long ago and is archived': left('nobody'),
  'it was stopped': ends('nobody', false),
  'there is no record of it': ends('nobody', false),
  'another one started it, and that one runs': ends('nobody', false),
  'another one started it, and both were stopped': ends('nobody', false),
};

/**
 * What the Board used to ask the owner. `before`: it takes a ferret that runs. `after`: what happens once the ferret is as the row says. `by`: whose stop keeps the
 * words away, where the owner's own answer takes back his stop.
 */
const KINDS: readonly {
  readonly name: string;
  readonly ends: Readonly<Record<Setting, Ends>>;
  readonly before: (w: World) => Promise<unknown>;
  readonly after?: (w: World) => Promise<void>;
  readonly by?: Actor;
}[] = [
  {
    ...{ name: 'a small job is done and nobody told him', ends: TO_KNOW },
    before: async w => {
      await w.put({ kind: 'act', stage: 'work', triage: triage({ kind: 'act', size: 'tiny', quick: true } as never) });
      okay(await w.send('ferret:f1', '/stage', { stage: 'done', reason: 'the water comes at six' }));
    },
  },
  {
    ...{ name: 'a question has its answer and nobody told him', ends: TO_KNOW },
    before: async w => {
      await w.put({ kind: 'find-out', stage: 'work', triage: triage({ kind: 'find-out' }) });
      okay(await w.send('ferret:f1', '/answer', { answer: 'The clock is an hour late.' }));
    },
  },
  {
    ...{ name: 'files were changed with no plan', ends: HEARD_BEFORE },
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
      expect(await w.heard(FERRET)).toEqual([expect.stringContaining('has no plan')]);
    },
  },
  {
    ...{ name: 'a plan waits for his yes and no item shows it', ends: TO_KNOW },
    before: async w => await sendsPlan(w),
  },
  { ...{ name: 'a design waits for his yes and no item shows it', ends: TO_KNOW }, before: sendsDesign },
  {
    ...{ name: 'his yes to a plan reached nobody', ends: HIS_WORD, by: { kind: 'warden' } },
    before: async w => await sendsPlan(w),
    after: async w => okay(await w.send('owner', '/spec/approve', {})),
  },
  {
    ...{ name: 'the change he asked for reached nobody', ends: HIS_WORD, by: { kind: 'warden' } },
    before: async w => await sendsPlan(w),
    after: async w => await w.asksChange('Water it at seven.'),
  },
];

for (const kind of KINDS)
  describe(`${kind.name}: no item of the Board, and it is not lost`, () => {
    for (const setting of Object.keys(SETTINGS) as Setting[])
      test(setting, async () => {
        const w = await world();
        await kind.before(w);
        const known = [(await w.heard(FERRET)).length, (await w.heard(LEAD)).length] as const;
        const be: (w: World, by: Actor) => void = SETTINGS[setting];
        be(w, kind.by ?? { kind: 'owner' });
        await kind.after?.(w);
        const items = new Set(w.items());
        for (let looks = 0; looks < LOOKS; looks += 1) {
          await passes(w, 1);
          for (const title of w.items()) items.add(title);
        }
        const itself = (await w.heard(FERRET)).slice(known[0]);
        const lead = (await w.heard(LEAD)).slice(known[1]);
        const toRead = await w.toRead();
        const story = (await w.view()).history.map(each => (each as { readonly text?: string }).text ?? each.type);
        await w.host.stop();
        expect([...items]).toEqual([]);
        // Whoever can hear is told, and nobody else; nobody hears the same thing twice.
        const hears =
          itself.length > 0 ? (lead.length > 0 ? 'both' : 'itself') : lead.length > 0 ? 'its lead' : 'nobody';
        expect({ hears, left: toRead.length > 0 }, JSON.stringify({ itself, lead, story })).toEqual(
          kind.ends[setting] as never,
        );
        for (const heard of [itself, lead]) expect(new Set(heard).size).toBe(heard.length);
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
      let w: World = await world();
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
      expect(toRead.length > 0).toBe(kind.ends['it runs and does nothing about it'].left);
      await w.host.stop();
    });
});

describe('the Agenda is off', () => {
  for (const kind of KINDS)
    test(`${kind.name}: no item either, and the task has it`, async () => {
      const w = await world(outside(false));
      await kind.before(w);
      stopped(w, FERRET, 'nova', { kind: 'warden' });
      await kind.after?.(w);
      await passes(w);
      expect(w.items()).toEqual([]);
      expect((await w.toRead()).length > 0).toBe(kind.ends['it was stopped'].left);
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
    expect(both.join('\n')).toContain('You approved');
    // He said yes: that it waits for one is true no more.
    expect(both.join('\n')).not.toContain('waits for your yes');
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
      ...{
        kind: 'notice',
        title: 'Done: Water the garden',
        why: 'It is finished.',
        context,
        raisedBy: 'daemon',
        urgency: 1,
      },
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
      const noPlan = entry.startsWith('built-first');
      await w.put({ kind: 'make', stage: noPlan ? 'triage' : 'work', triage: triage() });
      // An item about files that were changed with no plan is over as soon as the task is at work, or its ferret runs and decides.
      if (noPlan) stopped(w, FERRET, 'nova', { kind: 'warden' });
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

describe('a task nobody works on, as the Warden asks for them', () => {
  const named = async (w: World) => {
    // No look of the Board between: its words would start the ferret again.
    await w.host.clock.advance(6 * MINUTE);
    return (await w.board().orphanedCards()).cards.map(card => card.id as string);
  };

  test('one at work whose ferret ended is named, and so is one whose plan or design waits on no item, whoever says the yes', async () => {
    const atWork = async (w: World): Promise<void> => {
      await w.put({ kind: 'make', stage: 'work', triage: triage() });
      const taken = async (current: unknown) => ({
        task: { ...(current as Task), assignee: FERRET },
        result: undefined,
      });
      await w.store.write(w.id as never, taken as never);
    };
    for (const asksFirst of [true, false])
      for (const has of [atWork, sendsPlan, sendsDesign]) {
        const w = await world(outside(true, asksFirst));
        await has(w);
        expect(await named(w)).toEqual([]);
        stopped(w, FERRET, 'nova', { kind: 'warden' });
        expect(await named(w)).toEqual([w.id]);
        await w.host.stop();
      }
  });
});
