import { describe, expect, test } from 'bun:test';
import { ferretId } from '@ferretry/core-ferrets/contract/testing';
import { StubAsksV2Store, withAgendas } from '@ferretry/core-asks/contract/v2/testing';
import { AskAnsweredV2, type RaiseMeta } from '@ferretry/core-asks/contract/v2';
import { fixedClock } from '@ferretry/kernel/testing';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import { requiredSections, triageDepth, UNREAD_KIND } from '../../../contract/index.ts';
import { triage } from '../../unit/work/fixtures.ts';
import { as, boot, makeTask } from './harness.ts';

/**
 * The yes to a plan is seen only on an item of the ferret that leads the task (the owner, 29 Dec 2026: "they should all go through the agenda that ferrets
 * create"), over the real Board half: what becomes of a plan no item shows, and of the plan of a task that was put aside.
 */
const SPEC = [
  '# Spec',
  ...requiredSections('make', triageDepth(triage())).flatMap(name => [
    `## ${name}`,
    name === 'Decisions' ? '- as it was [rule]' : 'said',
    '',
  ]),
  '## Fits with the open work',
  '- nothing fits: these tests are about something else',
  '',
].join('\n');
const LEAD = 'f1';
const MINUTE = 60_000;

/** `said`: what the owner said on its topic; `null`: nothing, so the yes is its lead's to give. */
const world = async (owner = LEAD, agenda = true, said: 'ask' | null = 'ask') => {
  const autonomy = said ?? undefined;
  /** On which item each question stands; what each was raised with. */
  const on = new Map<string, string>();
  /** The item every question stands on, and what that item asks itself. */
  const shown: { item?: string; answers: readonly string[] } = { answers: [] };
  /** The questions that rest; who leads the thing of each now, as Asks was told. */
  const asleep = new Set<string>();
  const led = new Map<string, { readonly ferret: string; readonly alsoOn?: readonly string[] }>();
  const metas = new Map<string, RaiseMeta>();
  /** What a question was closed with: the stand-in Asks does not keep it, Asks does. */
  const notes = new Map<string, string>();
  const store = new StubAsksV2Store();
  // The stand-in Asks dates what it holds from this moment.
  const clock = fixedClock('2026-12-08T12:00:00.000Z');
  const talk = fakeConversation({ now: () => clock.now() });
  const base = await boot({
    ...{ store, clock, uses: { conversation: talk } },
    pluginInventory: () => [{ id: 'agenda', version: '5.0.0', core: false, on: agenda }],
    through: view => {
      const whole = withAgendas(view);
      return new Proxy(whole, {
        get: (target, name) => {
          if (name === 'raiseAgenda')
            return async (...args: Parameters<NonNullable<typeof whole.raiseAgenda>>) => {
              const id = await target.raiseAgenda?.(...args);
              metas.set(String(id), args[1]);
              if (args[1].onItemOnly === true && args[1].raiseKey !== undefined)
                led.set(args[1].raiseKey, {
                  ferret: String(args[2]),
                  ...(args[1].alsoOn === undefined ? {} : { alsoOn: args[1].alsoOn }),
                });
              return id;
            };
          // "Ask me first" on the topic: every plan of it is the owner's.
          if (name === 'readTopic') return async () => ({ state: 'open', topic: { autonomy } });
          if (name === 'topicFields') return async () => ({ autonomy, pinned: [], title: 'Garden' });
          if (name === 'readAgenda')
            return async (id: string) => ({
              id,
              ...(metas.get(id)?.onItemOnly === true ? { onItemOnly: true } : {}),
              ...(on.has(id) || shown.item !== undefined ? { on: on.get(id) ?? shown.item } : {}),
              ...(id === shown.item
                ? { action: { type: 'choice', options: shown.answers.map(label => ({ id: label, label })) } }
                : {}),
              waiting: asleep.has(id) ? 'ferret' : 'owner',
            });
          if (name === 'leadsNow')
            return async (key: string, leads: { readonly ferret: string; readonly alsoOn?: readonly string[] }) => {
              const same = JSON.stringify(led.get(key)) === JSON.stringify(leads);
              led.set(key, leads);
              return !same;
            };
          if (name === 'closeIfRevision')
            return async (...args: Parameters<typeof whole.closeIfRevision>) => {
              const closed = await target.closeIfRevision(...args);
              if (closed.consumed && args[2].note !== undefined) notes.set(String(args[0]), args[2].note);
              return closed;
            };
          if (name === 'show')
            return async (id: Parameters<typeof whole.show>[0]) => {
              const read = await target.show(id);
              const closeNote = notes.get(String(id));
              return read === undefined || closeNote === undefined ? read : { ...read, closeNote };
            };
          const value = Reflect.get(target, name) as unknown;
          return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(target) : value;
        },
      });
    },
  });
  // Every record is read: a ferret there is none of is gone, not still loading.
  Object.assign(base.ferrets, { rosterComplete: async () => true });
  base.ferrets.add({ id: ferretId('f0') });
  base.ferrets.add({ id: ferretId(LEAD), parent: ferretId('f0') });
  await base.host.request('PUT', '/v1/board/projects/unfiled/switch', { body: { on: true }, headers: as('owner') });
  const { id } = await makeTask(base.host, { title: 'Water the garden' });
  await base.store.write(id as never, async current => ({
    task: {
      ...(current as object),
      owner,
      work: { kind: 'make', stage: 'spec', triage: triage(), topic: { ferret: LEAD, id: 'A7' } },
    } as never,
    result: undefined,
  }));
  const sent = await base.host.request('PUT', `/v1/board/tasks/${id}/spec`, {
    body: { markdown: SPEC },
    headers: as('owner'),
  });
  if (sent.status !== 200) throw new Error(sent.body);
  const of = (prefix: string) => base.everyAsk().filter(ask => ask.raiseKey?.startsWith(`board.${prefix}:`) === true);
  /** The Board's clock looks, `minutes` later. */
  const later = async (minutes: number): Promise<void> => {
    await clock.advance(minutes * MINUTE);
    await base.jobs.get('board-sweep')?.run(new AbortController().signal);
    await base.host.settle();
  };
  /** What the Board says goes to the lead of a helper: here `f0`. */
  const words = async () =>
    (await talk.sends(ferretId('f0'))).sends.map(each => each.message).filter(each => each.includes('cannot see it'));
  const stage = async (to: string, who = 'owner') => {
    const moved = await base.host.request('POST', `/v1/board/tasks/${id}/stage`, {
      body: { stage: to, reason: 'the rain does it' },
      headers: as(who),
    });
    expect(moved.status === 200 ? 'ok' : moved.body).toBe('ok');
  };
  const note = async (text: string) => {
    const sent = await base.host.request('POST', `/v1/board/tasks/${id}`, {
      body: { action: 'note', text },
      headers: as('owner'),
    });
    expect(sent.status === 200 ? 'ok' : sent.body).toBe('ok');
  };
  const [question] = of('spec');
  if (question === undefined) throw new Error('nothing was asked');
  return {
    ...{ ...base, id, on, shown, asleep, led, metas, notes, talk, question, later, words, stage, note },
    /** The stand-in Asks counts its own time: what is asked from here on was asked `minutes` after the start. */
    askedAfter: (minutes: number) => {
      store.clock = minutes * 60;
    },
    plans: () => of('spec').map(ask => ask.state),
    /** The Board raises no notice about a plan nobody shows: none, ever. */
    notices: () => base.everyAsk().filter(ask => ask.raiseKey?.startsWith('board.not-shown:') === true),
    /** What stands on the task for the owner to read: the Board's way when no ferret did it. */
    waits: async () =>
      ((await base.store.get(id as never))?.worldBlocks ?? []).filter(
        block => block.kind === UNREAD_KIND && block.freedAt === undefined,
      ),
  };
};

describe('a plan no item shows', () => {
  test('is asked to be seen on an item of its ferret, or of a lead above it', async () => {
    const w = await world();
    expect(w.metas.get(w.question.id)).toMatchObject({ onItemOnly: true, alsoOn: ['f0'] });
    await w.host.stop();
  });

  test('stands alone, as it always did, where the Agenda is off: no ferret has an item to show it on, and nobody is told to', async () => {
    const w = await world(LEAD, false);
    expect(w.metas.get(w.question.id)).toMatchObject({ raiseKey: w.question.raiseKey });
    // A yes never stands by itself, also when nobody shows it: the task's page has it.
    expect(w.metas.get(w.question.id)?.onItemOnly).toBe(true);
    await w.later(60);
    expect([await w.words(), w.notices().length]).toEqual([[], 0]);
    await w.host.stop();
  });

  test('its ferret hears it once more a minute after its turn; nobody else did anything in ten more: the task has it, and no item is raised', async () => {
    const w = await world();
    await w.later(0.5);
    expect([await w.words(), w.notices().length, (await w.waits()).length]).toEqual([[], 0, 0]);
    await w.later(1);
    expect(await w.words()).toEqual([expect.stringContaining(`The spec of &${w.id} (version 1), which`)]);
    await w.later(9);
    expect(await w.waits()).toHaveLength(0);
    await w.later(3);
    expect(await w.waits()).toHaveLength(1);
    await w.later(30);
    expect(await w.words()).toHaveLength(1);
    expect(await w.waits()).toHaveLength(1);
    // The Board raised no item of its own for it, and the question itself is as it was.
    expect(w.notices()).toEqual([]);
    expect(w.plans()).toEqual(['open']);
    expect((await w.store.get(w.id as never))?.work.spec?.approved).toBeUndefined();
    await w.host.stop();
  });

  test('the answer to the ferret that writes a new version says whether the owner sees it', async () => {
    const w = await world();
    const write = async (from: string) => {
      const sent = await w.host.request('PUT', `/v1/board/tasks/${w.id}/spec`, {
        body: { markdown: SPEC.replace('said', from) },
        headers: as(`ferret:${LEAD}`),
      });
      return sent.status === 200 ? sent.json<{ readonly next?: string }>().next : sent.body;
    };
    expect(await write('said again')).toStartWith(
      `The owner does NOT see it yet: no open item of yours names &${w.id}.`,
    );
    Object.assign(w.shown, { item: 'A900', answers: ['A map', 'A list'] });
    expect(await write('said a third time')).toBe(
      'The owner sees it now, with Approve, on the item ^A900: raise no second question about it.',
    );
    Object.assign(w.shown, { answers: ['Build it', 'No'] });
    expect(await write('said a last time')).toContain(
      'on the item ^A900, and that item asks "Build it" of its own beside it',
    );
    await w.host.stop();
  });

  test('seven more notes come into the story after the word: it goes out once, and the task has it', async () => {
    const w = await world();
    await w.later(2);
    expect(await w.words()).toHaveLength(1);
    for (const n of [1, 2, 3, 4, 5, 6, 7]) await w.note(`the bed number ${String(n)} is measured`);
    await w.later(9);
    expect(await w.waits()).toHaveLength(0);
    await w.later(3);
    expect([(await w.words()).length, (await w.waits()).length, w.notices().length]).toEqual([1, 1, 0]);
    await w.host.stop();
  });

  test('shown on an item: no word and nothing on the task; out of sight and its ferret stopped: its lead hears it, nothing is raised', async () => {
    const w = await world();
    w.on.set(w.question.id, 'A90');
    await w.later(70);
    expect([await w.words(), w.notices().length, (await w.waits()).length]).toEqual([[], 0, 0]);
    w.on.delete(w.question.id);
    w.ferrets.setState(ferretId(LEAD), 'stopped');
    await w.later(11);
    expect(await w.words()).toHaveLength(1);
    expect(w.notices()).toEqual([]);
    await w.host.stop();
  });

  test('seen, and out of sight again: it is another occasion, and the road tells again, counted from then', async () => {
    const w = await world();
    w.ferrets.setState(ferretId(LEAD), 'stopped');
    await w.later(70);
    expect(await w.words()).toHaveLength(1);
    w.on.set(w.question.id, 'A90');
    await w.later(1);
    w.on.delete(w.question.id);
    await w.later(11);
    expect(await w.words()).toHaveLength(2);
    expect(w.notices()).toEqual([]);
    expect(w.plans()).toEqual(['open']);
    await w.host.stop();
  });

  test('the owner answered its item with words and the ferret says nothing on it: the word after a minute, the task after ten more', async () => {
    const w = await world();
    w.on.set(w.question.id, 'A90');
    await w.later(30);
    w.asleep.add('A90');
    await w.later(0.5);
    expect([await w.words(), w.notices().length]).toEqual([[], 0]);
    await w.later(1);
    expect(await w.words()).toEqual([expect.stringContaining('it sleeps until it is written again')]);
    await w.later(13);
    expect(await w.waits()).toHaveLength(1);
    expect(w.notices()).toEqual([]);
    await w.host.stop();
  });

  test('the owner answered its item: a ferret that works on hears it after ten minutes, and the task has it after ten more', async () => {
    const w = await world();
    w.on.set(w.question.id, 'A90');
    await w.later(1);
    w.ferrets.add({ id: ferretId(LEAD), parent: ferretId('f0'), state: 'working' });
    w.asleep.add('A90');
    await w.later(9);
    expect(await w.words()).toEqual([]);
    await w.later(1);
    expect(await w.words()).toHaveLength(1);
    await w.later(19);
    expect(await w.waits()).toHaveLength(1);
    expect([(await w.words()).length, w.notices().length]).toEqual([1, 0]);
    await w.host.stop();
  });

  test('the owner answered its item, and its ferret stopped at once: its lead hears it with no wait, nothing is raised', async () => {
    const w = await world();
    const stands = (state: 'working' | 'stopped', stateAt: string) =>
      w.ferrets.add({ id: ferretId(LEAD), parent: ferretId('f0'), state, stateAt: stateAt as never });
    w.on.set(w.question.id, 'A90');
    await w.later(1);
    stands('working', '2026-12-08T12:01:00.000Z');
    w.asleep.add('A90');
    await w.later(5);
    expect([await w.words(), w.notices().length]).toEqual([[], 0]);
    stands('stopped', '2026-12-08T12:06:00.000Z');
    await w.later(1);
    expect(await w.words()).toHaveLength(1);
    expect(w.notices()).toEqual([]);
    await w.host.stop();
  });

  test('another ferret leads the task now: Asks hears who, and that one gets the word', async () => {
    const w = await world();
    w.ferrets.add({ id: ferretId('f5') });
    await w.later(11);
    expect(await w.words()).toHaveLength(1);
    await w.store.write(w.id as never, async current => ({
      task: { ...(current as object), owner: 'f5' } as never,
      result: undefined,
    }));
    await w.later(1);
    expect(w.led.get(w.question.raiseKey ?? '')).toEqual({ ferret: 'f5' });
    await w.later(10);
    const heard = (await w.talk.sends(ferretId('f5'))).sends.map(each => each.message);
    expect(heard).toEqual([expect.stringContaining('no open item of yours names')]);
    expect(w.notices()).toHaveLength(0);
    await w.host.stop();
  });

  test('while not every ferret is read Asks hears nothing about who leads: the question stays on the item of the lead above', async () => {
    const w = await world();
    const before = w.led.get(w.question.raiseKey ?? '');
    expect(before).toEqual({ ferret: LEAD, alsoOn: ['f0'] });
    const calls: unknown[] = [];
    const { set } = w.led;
    w.led.set = (key, leads) => {
      calls.push(leads);
      return set.call(w.led, key, leads);
    };
    Object.assign(w.ferrets, { rosterComplete: async () => false });
    await w.later(1);
    expect(calls).toEqual([]);
    Object.assign(w.ferrets, { rosterComplete: async () => true });
    await w.later(1);
    expect(calls).toEqual([before]);
    await w.host.stop();
  });

  test('its ferret ended by itself and nobody leads it: it is told once, and started for it; no item is raised', async () => {
    const w = await world('f0');
    w.ferrets.add({
      id: ferretId('f0'),
      state: 'stopped',
      cause: { kind: 'completed', at: '2026-12-08T12:00:00.000Z' } as never,
    });
    await w.later(11);
    const heard = (await w.talk.sends(ferretId('f0'))).sends.map(each => each.message);
    expect(heard.filter(each => each.includes('cannot see it'))).toHaveLength(1);
    expect(w.notices()).toEqual([]);
    await w.later(30);
    expect(
      (await w.talk.sends(ferretId('f0'))).sends.filter(each => each.message.includes('cannot see it')),
    ).toHaveLength(1);
    await w.host.stop();
  });

  test('a person has the task now: nobody shows it, no ferret hears it, and the task has it', async () => {
    const w = await world();
    await w.store.write(w.id as never, async current => ({
      task: { ...(current as object), owner: 'device:phone' } as never,
      result: undefined,
    }));
    await w.later(11);
    expect(w.notices()).toHaveLength(0);
    expect(await w.waits()).toHaveLength(1);
    await w.host.stop();
  });

  test('a ferret there is no record of: nobody to tell, and the task has it', async () => {
    const w = await world('f9');
    await w.later(11);
    expect(w.notices()).toHaveLength(0);
    expect(await w.waits()).toHaveLength(1);
    await w.host.stop();
  });

  test('a yes that is its lead’s, and no ferret runs: the task says so; the lead runs again: it hears that it decides, once, and the line goes', async () => {
    for (const read of [false, true]) {
      const w = await world('f9', true, null);
      await w.later(11);
      expect((await w.waits()).map(block => block.note)).toEqual([
        'A spec waits for a yes, and no ferret runs that could say it. Approve is on this page.',
      ]);
      await w.later(30);
      expect(await w.waits()).toHaveLength(1);
      // The owner reads that line first, and starts a ferret then, as it asks for: the line is over, and the word is still due.
      if (read) {
        const over = await w.host.request('POST', `/v1/board/tasks/${w.id}`, {
          body: { action: 'unblock', kind: UNREAD_KIND, reason: 'read' },
          headers: as('owner'),
        });
        expect(over.status === 200 ? 'ok' : over.body).toBe('ok');
        expect(await w.waits()).toEqual([]);
      }
      w.ferrets.add({ id: ferretId('f9') });
      const heard = async () =>
        (await w.talk.sends(ferretId('f9'))).sends.filter(each => each.message.includes('You decide who says yes'));
      await w.later(1);
      await w.later(1);
      expect(await heard()).toHaveLength(1);
      expect(await w.waits()).toEqual([]);
      await w.later(30);
      expect(await heard()).toHaveLength(1);
      expect(await w.waits()).toEqual([]);
      expect(w.plans()).toEqual(['open']);
      await w.host.stop();
    }
  });

  test('a question from before this rule stands alone, in sight, as it did, and Asks hears whose item may hold it', async () => {
    const w = await world();
    w.metas.delete(w.question.id);
    w.led.clear();
    await w.later(70);
    expect([await w.words(), w.notices().length, w.plans()]).toEqual([[], 0, ['open']]);
    expect([...w.led]).toEqual([[w.question.raiseKey ?? '', { ferret: LEAD, alsoOn: ['f0'] }]]);
    await w.host.stop();
  });

  test('a task a person holds: its question stands on no item, and the task’s page has it', async () => {
    const w = await world('device:phone');
    expect(w.metas.get(w.question.id)?.onItemOnly).toBe(true);
    await w.host.stop();
  });
});

describe('the line on the task ends in the very act that answers the plan', () => {
  type W = Awaited<ReturnType<typeof world>>;
  const PLAN = `A spec waits for your yes. Approve is on this page.`;
  const onTheAgenda = async (w: W, choice: string, words?: string) => {
    await w.ownerAnswer(w.question.id, choice, words, 'host', undefined, w.question.version);
    const answer = w.asks.answers.filter(each => each.ask === w.question.id).at(-1);
    w.host.emit(AskAnsweredV2, { ask: w.question.id as never, answerId: answer?.answerId as never, raiser: 'board' });
    await w.host.settle();
  };
  const ANSWERS: readonly (readonly [string, (w: W) => Promise<void>])[] = [
    [
      'Approve on its page',
      async w => {
        const sent = await w.host.request('POST', `/v1/board/tasks/${w.id}/spec/approve`, {
          ...{ body: { version: 1 }, headers: as('owner') },
        });
        expect(sent.status === 200 ? 'ok' : sent.body).toBe('ok');
        expect((await w.store.get(w.id as never))?.work.spec?.approved).toBeDefined();
      },
    ],
    ['Approve on the agenda', async w => await onTheAgenda(w, 'approve')],
    ['Change it', async w => await onTheAgenda(w, 'change', 'make it smaller')],
    ['Not now', async w => await onTheAgenda(w, 'not-now')],
    [
      'a new version of its ferret',
      async w => {
        const sent = await w.host.request('PUT', `/v1/board/tasks/${w.id}/spec`, {
          ...{ body: { markdown: SPEC.replace('said', 'said again') }, headers: as(`ferret:${LEAD}`) },
        });
        expect(sent.status === 200 ? 'ok' : sent.body).toBe('ok');
      },
    ],
  ];
  test.each(ANSWERS)('%s', async (_name, answer) => {
    const w = await world();
    await w.later(11);
    await w.later(11);
    expect((await w.waits()).map(block => block.note)).toEqual([PLAN]);
    // No look of the clock comes in between.
    await answer(w);
    expect(await w.waits()).toEqual([]);
    await w.host.stop();
  });
});

describe('the plan of a task that was put aside', () => {
  test.each(['owner', `ferret:${LEAD}`])(
    'its question goes, and %s, who puts it back at its plan, has it asked again, once',
    async who => {
      const w = await world();
      await w.stage('parked', who);
      await w.later(1);
      expect(w.plans()).toEqual(['dismissed']);
      expect([...w.notes.values()]).toEqual([expect.stringContaining('The task was put aside')]);
      expect((await w.store.get(w.id as never))?.work.stage).toBe('parked');
      await w.stage('spec', who);
      await w.later(1);
      await w.later(1);
      expect(w.plans()).toEqual(['dismissed', 'open']);
      await w.host.stop();
    },
  );

  test('put aside and back at its plan between two looks: its question simply stays', async () => {
    const w = await world();
    // A look while it stands at its plan.
    await w.later(1);
    expect(w.plans()).toEqual(['open']);
    await w.stage('parked', 'owner');
    await w.stage('spec', 'owner');
    await w.later(1);
    await w.later(1);
    expect(w.plans()).toEqual(['open']);
    await w.host.stop();
  });
});

describe('the plan of a task that was joined into another one', () => {
  /** The garden the task goes into, and what joins and parts them. */
  const joining = async (w: Awaited<ReturnType<typeof world>>) => {
    const into = (await makeTask(w.host, { title: 'Garden plan' })).id;
    const send = async (path: string, body: object) => {
      const sent = await w.host.request('POST', `/v1/board/tasks/${path}`, { body, headers: as('owner') });
      expect(sent.status === 200 ? 'ok' : sent.body).toBe('ok');
    };
    return {
      join: async () => await send(`${into}/merge`, { from: [w.id], why: 'the same garden' }),
      undo: async () => await send(`${w.id}/merge/undo`, {}),
    };
  };
  const open = (states: readonly string[]) => states.filter(state => state === 'open').length;

  test('no word and nothing on the task comes for it any more; after the join is taken back the road may, counted anew', async () => {
    const w = await world();
    const { join, undo } = await joining(w);
    await w.later(0.5);
    await join();
    for (const minutes of [1, 11, 70]) await w.later(minutes);
    expect([await w.words(), w.notices().length, (await w.waits()).length, open(w.plans())]).toEqual([[], 0, 0, 0]);

    w.askedAfter(82.5);
    await undo();
    expect(open(w.plans())).toBe(1);
    await w.later(0.5);
    expect([await w.words(), w.notices().length]).toEqual([[], 0]);
    await w.later(1);
    expect(await w.words()).toEqual([expect.stringContaining(`The spec of &${w.id} (version 1), which`)]);
    await w.later(12);
    expect(w.notices()).toEqual([]);
    expect(await w.waits()).toHaveLength(1);
    expect(open(w.plans())).toBe(1);
    await w.host.stop();
  });

  test('a line on the task stays with it, and the road may speak again after the join is taken back', async () => {
    const w = await world();
    const { join, undo } = await joining(w);
    await w.later(11);
    await w.later(11);
    expect([(await w.words()).length, (await w.waits()).length, w.notices().length]).toEqual([1, 1, 0]);

    await join();
    await w.later(1);
    expect(open(w.plans())).toBe(0);
    await w.later(70);
    expect([(await w.words()).length, w.notices().length]).toEqual([1, 0]);

    w.askedAfter(93);
    await undo();
    await w.later(11);
    await w.later(11);
    expect([(await w.words()).length, w.notices().length]).toEqual([2, 0]);
    await w.host.stop();
  });
});
