import { describe, expect, setDefaultTimeout, test } from 'bun:test';
import type { AsksApiV2 } from '@ferretry/core-asks/contract/v2';
import { StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';
import { ferretId } from '@ferretry/core-ferrets/contract/testing';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import type { Instant } from '@ferretry/std';
import { askedAtNote, putOnNote, requiredSections, type Task, triageDepth } from '../../../contract/index.ts';
import { withEvent } from '../../../daemon/lib/board/task-actions.ts';
import { onHisLeave } from '../../../daemon/lib/work/his-yes.ts';
import { triage } from '../../unit/work/fixtures.ts';
import { as, boot, makeTask } from './harness.ts';

setDefaultTimeout(60_000);

/**
 * WHAT THE OWNER SAID BEFORE IS NO WORD FOR THIS WORK, however long its story got since: over the real store, whose read carries only the newest notes
 * and the newest sixty other events. The item he answered and the chat are made up.
 */
const LEAD = ferretId('f1');
const TOPIC = { ferret: 'f1', id: 'A7' };
const JUST = 'Just do it, no plan.';

const world = async () => {
  const time = { now: () => '2026-11-06T09:00:00.000Z' as Instant };
  const talk = fakeConversation({ now: () => time.now() });
  /** One item on the topic that names no task: he pressed "Build it" on it and typed the words beside it. */
  const item = { at: '', words: '' };
  const agenda = () => ({
    ...{ id: 'A900', etag: 'A900.v3', topic: 'A7' },
    agenda: {
      context: '',
      links: { tasks: [], artifacts: [] },
      rounds: [
        {
          action: {
            type: 'choice',
            options: [
              { id: 'build-it', label: 'Build it', detail: 'The time stands first on small cards. Large cards stay.' },
              { id: 'no', label: 'No', detail: 'The cards stay as they are.' },
            ],
          },
          reply: {
            ...{ at: item.at, by: 'device:phone' },
            answer: {
              effect: 'choose',
              choice: 'build-it',
              version: 1,
              ...(item.words === '' ? {} : { text: item.words }),
            },
          },
        },
      ],
    },
  });
  const through = (view: AsksApiV2): AsksApiV2 =>
    new Proxy(view, {
      get: (target, name) => {
        if (name === 'find')
          return async (query: { in?: string }) =>
            query.in === 'ferret:f1' && item.at !== ''
              ? { rows: [{ id: 'A900', raiser: 'f1', at: item.at }], next: null }
              : await target.find(query as never);
        if (name === 'show')
          return async (id: string) =>
            id === 'A900' ? { id, about: { kind: 'ferret', ref: 'f1' } } : await target.show(id as never);
        if (name === 'readAgenda') return async (id: string) => (id === 'A900' ? agenda() : undefined);
        if (name === 'readTopic')
          return async (id: string) => ({
            id,
            etag: `${id}.v1`,
            state: 'open',
            lead: 'f1',
            topic: { title: id },
            agendas: [],
          });
        if (name === 'child')
          return async () => ({
            rows: item.words === '' ? [] : [{ who: 'device:phone', text: item.words, at: item.at }],
            next: null,
          });
        const value = Reflect.get(target, name) as unknown;
        return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(target) : value;
      },
    });
  const w = await boot({ store: new StubAsksV2Store(), through, uses: { conversation: talk } });
  time.now = () => w.host.clock.now();
  await w.host.request('PUT', '/v1/board/projects/unfiled/switch', { body: { on: true }, headers: as('owner') });
  const { id } = await makeTask(w.host);
  const store = async (next: (task: Task) => Task) =>
    await w.store.write(id as never, async current => ({ task: next(current as Task), result: undefined }));
  const later = async () => {
    await w.host.clock.advance(1_000);
    return w.host.clock.now();
  };
  return {
    ...{ ...w, id, item, store, later },
    get: async () => (await w.store.get(id as never)) as Task,
    chat: async (message: string) => {
      await later();
      await talk.send(LEAD, { kind: 'owner' }, { message });
      await later();
    },
    /** A line of the Board's in the story. */
    line: async (text: string) => {
      const now = await later();
      await store(task => withEvent(task, { type: 'note', text }, { now, actor: { kind: 'daemon' } }));
      await later();
    },
    /** The owner moves it from `#T5` to the topic the item lies on. */
    moves: async () => {
      await later();
      return await w.host.request('POST', '/v1/board/topics/A5/move', {
        body: { to: 'A7', tasks: [id] },
        headers: as('owner'),
      });
    },
    /** A long story after it: `many` notes, and as many moves when there are more than the sixty a read carries. */
    goesOn: async (many: number) => {
      const context = { now: await later(), actor: { kind: 'ferret', name: 'f1', ferret: 'f1' } as const };
      await store(task => {
        let next = task;
        for (let at = 0; at < many; at += 1) {
          next = withEvent(next, { type: 'note', text: `step ${String(at)}` }, context);
          if (many > 60)
            next = withEvent(next, { type: 'linked', field: 'branch', value: `step-${String(at)}` }, context);
        }
        return next;
      });
    },
    begins: async () =>
      await w.host.request('POST', `/v1/board/tasks/${id}/stage`, {
        body: { stage: 'work', reason: 'the owner said: "just do it, no plan"' },
        headers: as('ferret:f1'),
      }),
    plans: async () => {
      const record = triage();
      const said: Readonly<Record<string, string>> = {
        Decisions: '- as it was [rule]',
        'Done when': '- G1: the time stands first',
        'Built check': '- run: `bun test` (proves G1)',
      };
      const markdown = requiredSections(record.kind, triageDepth(record))
        .map(name => `## ${name}\n\n${said[name] ?? 'said'}\n`)
        .join('\n');
      const sent = await w.host.request('PUT', `/v1/board/tasks/${id}/spec`, {
        body: { markdown: `# Spec\n\n${markdown}` },
        headers: as('ferret:f1'),
      });
      return (JSON.parse(sent.body) as { approval?: { state: string } }).approval?.state ?? sent.body;
    },
  };
};
type World = Awaited<ReturnType<typeof world>>;
const stands = async (w: World, stage: 'triage' | 'spec', topic?: typeof TOPIC) =>
  await w.store(task => ({
    ...task,
    work: { kind: 'make', stage, triage: triage(), ...(topic === undefined ? {} : { topic }) } as Task['work'],
  }));
/** Words from before are no leave: a lead's move goes through all the same, says that the quote was not found, writes it in the story, and approves nothing. */
const movedOnNoLeave = async (w: World): Promise<void> => {
  const said = await w.begins();
  expect(said.status).toBe(200);
  expect(said.body).toContain('what the reason quotes was not found');
  const task = await w.get();
  expect(task.work.stage).toBe('work');
  expect(task.work.spec?.approved).toBeUndefined();
  expect(onHisLeave(task)).toBe(false);
  expect(JSON.stringify(task.history)).toContain('what the reason quotes was not found');
};
/** His words said again are his leave: the move goes through with nothing missing but the plan, and the Board records his leave. */
const movedOnHisLeave = async (w: World): Promise<void> => {
  const said = await w.begins();
  expect(said.status).toBe(200);
  expect((JSON.parse(said.body) as { next?: string }).next ?? '').not.toContain('what the reason quotes was not found');
  const task = await w.get();
  expect(task.work.stage).toBe('work');
  expect(task.work.spec?.approved).toBeUndefined();
  expect(onHisLeave(task)).toBe(true);
};

describe.each([[6], [70]])('%d notes after the line that says from when on', many => {
  test('"just do it" about the question before is no leave, and said once more it is his leave', async () => {
    const w = await world();
    await stands(w, 'triage');
    await w.chat(JUST);
    await w.line(askedAtNote(await w.later()));
    await w.goesOn(many);

    await movedOnNoLeave(w);
    await stands(w, 'triage');
    await w.chat(JUST);
    await movedOnHisLeave(w);
    await w.host.stop();
  });

  test('"just do it" typed on the topic before the task was put there is no leave, and typed there later it is his leave', async () => {
    const w = await world();
    await stands(w, 'triage', TOPIC);
    Object.assign(w.item, { at: await w.later(), words: JUST });
    await w.line(putOnNote('#T7'));
    await w.goesOn(many);

    await movedOnNoLeave(w);
    await stands(w, 'triage', TOPIC);
    w.item.at = await w.later();
    await movedOnHisLeave(w);
    await w.host.stop();
  });

  test('"Build it" pressed on the topic before is no yes to its plan: its lead decides who says one', async () => {
    const w = await world();
    await stands(w, 'spec', TOPIC);
    w.item.at = await w.later();
    await w.line(putOnNote('#T7'));
    await w.goesOn(many);

    expect(await w.plans()).toBe('waiting-lead');
    expect((await w.get()).work.stage).toBe('spec');
    await w.host.stop();
  });
});

describe.each([[6], [70]])('%d notes after the owner moved it to another topic', many => {
  const OLD = { ferret: 'f1', id: 'A5' };

  test('"just do it" typed there before is no leave, and typed there later it is his leave', async () => {
    const w = await world();
    await stands(w, 'triage', OLD);
    Object.assign(w.item, { at: await w.later(), words: JUST });
    expect((await w.moves()).status).toBe(200);
    await w.goesOn(many);

    await movedOnNoLeave(w);
    expect((await w.get()).work).toMatchObject({ stage: 'work', topic: TOPIC });
    await stands(w, 'triage', TOPIC);
    w.item.at = await w.later();
    await movedOnHisLeave(w);
    await w.host.stop();
  });

  test('"Build it" pressed there before is no yes to its plan, and one pressed there later is', async () => {
    for (const [when, state] of [
      ['before', 'waiting-lead'],
      ['after', 'approved'],
    ] as const) {
      const w = await world();
      await stands(w, 'spec', OLD);
      if (when === 'before') w.item.at = await w.later();
      expect((await w.moves()).status).toBe(200);
      await w.goesOn(many);
      if (when === 'after') w.item.at = await w.later();
      expect({ when, state: await w.plans() }).toEqual({ when, state });
      await w.host.stop();
    }
  });
});

test('with no such line the same press and the same words are his yes, and a ferret that writes the line sets no moment', async () => {
  for (const topic of [undefined, TOPIC]) {
    const w = await world();
    await stands(w, topic === undefined ? 'triage' : 'spec', topic);
    if (topic === undefined) await w.chat(JUST);
    else w.item.at = await w.later();
    for (const text of [askedAtNote(await w.later()), putOnNote('#T7')])
      await w.host.request('POST', `/v1/board/tasks/${w.id}`, {
        body: { action: 'note', text },
        headers: as('ferret:f1'),
      });

    const { facts, history } = await w.get();
    expect(history.filter(event => event.type === 'note')).toHaveLength(2);
    expect([facts?.askedAt, facts?.topicAt]).toEqual([undefined, undefined]);
    if (topic === undefined) expect((await w.begins()).status).toBe(200);
    else expect(await w.plans()).toBe('approved');
    await w.host.stop();
  }
});
