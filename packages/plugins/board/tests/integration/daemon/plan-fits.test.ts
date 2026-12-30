/**
 * A make plan and the open work, over the REAL board daemon half and the real Asks view (the stub store keeps agendas as the real
 * Asks does): the triage answer hands the ferret the open work, a plan with no fit is refused with lines to copy, the owner's
 * question says what his yes also does before the button, and his answer, applied once, does it.
 */
import { describe, expect, test } from 'bun:test';
import { AskAnsweredV2, type AsksApiV2 } from '@ferretry/core-asks/contract/v2';
import { withAgendas } from '@ferretry/core-asks/contract/v2/testing';
import { requiredSections, triageDepth, type TriageRecord } from '../../../contract/index.ts';
import { as, boot, makeTask } from './harness.ts';

const CLEAR = {
  kind: 'make',
  size: 'small',
  clarity: {
    answers: {
      doneCheckable: true,
      placeKnown: true,
      approachKnown: true,
      inputsReachable: true,
      noBlockingUnknowns: true,
      easyToUndo: true,
    },
    goalUnclear: false,
  },
  assumptions: [],
  discovery: null,
  risk: { level: 'low', tags: [] },
  emergency: false,
} as TriageRecord;

const TOPIC = { ferret: 'f1', id: 'A7' };
const owner = { headers: as('owner') };

const plan = (...fits: string[]): string =>
  [
    '# Make spec',
    ...requiredSections('make', triageDepth(CLEAR)).flatMap(name => [
      `## ${name}`,
      name === 'Decisions' ? '- as it was [rule]' : 'said',
      '',
    ]),
    ...(fits.length === 0 ? [] : ['## Fits with the open work', '', ...fits, '']),
  ].join('\n');

/** `screens` gets the first screen of every item the Board writes: the stub store keeps an item's row only. */
const through = (view: AsksApiV2, screens: string[]): AsksApiV2 => {
  const api = withAgendas(
    new Proxy(view, {
      get: (target, property) => {
        if (property === 'topicFields') return async () => ({ autonomy: 'ask', pinned: [], title: 'Badges' });
        if (property === 'readTopic') return async () => ({ state: 'open', topic: { autonomy: 'ask' } });
        const member = Reflect.get(target, property) as unknown;
        return typeof member === 'function' ? (member as (...args: unknown[]) => unknown).bind(target) : member;
      },
    }),
  );
  return new Proxy(api, {
    get: (target, property) => {
      if (property !== 'raiseAgenda') return Reflect.get(target, property) as unknown;
      return async (...args: Parameters<NonNullable<AsksApiV2['raiseAgenda']>>) => {
        screens.push(args[0].agenda.whereWeAre);
        return await target.raiseAgenda?.(...args);
      };
    },
  });
};

const deliver = async (world: Awaited<ReturnType<typeof boot>>, ask: string) => {
  const answer = world.asks.answers.filter(each => each.ask === ask).at(-1);
  if (answer === undefined) throw new Error('the owner has not answered that ask');
  world.host.emit(AskAnsweredV2, { ask: ask as never, answerId: answer.answerId, raiser: 'board' });
  await world.host.settle();
};

const onTopic = async (world: Awaited<ReturnType<typeof boot>>, title: string): Promise<string> => {
  const made = await makeTask(world.host, { title });
  await world.store.write(made.id as never, async current => ({
    task: { ...(current as object), work: { kind: 'make', stage: 'triage', topic: TOPIC } } as never,
    result: undefined,
  }));
  return made.id;
};

describe('board daemon half: a plan and the open work', () => {
  test('the triage answer lists the open work; a plan with no fit is refused once; the yes says and does what it also does', async () => {
    const screens: string[] = [];
    const world = await boot({ through: view => through(view, screens) });
    const old = await makeTask(world.host, { title: 'Badge colour' });
    const id = await onTopic(world, 'Badge colour in dark mode');

    const triaged = await world.host.request('POST', `/v1/board/tasks/${id}/triage`, {
      body: { triage: CLEAR },
      ...owner,
    });
    expect(triaged.status).toBe(200);
    const list = triaged.json<{ openWork?: { lines: string[]; total: number; cut: number } }>().openWork;
    expect(list?.total).toBe(1);
    expect(list?.cut).toBe(0);
    expect(list?.lines[0]).toContain(`&${old.id}`);
    expect(list?.lines[0]).toContain('Badge colour');
    await world.host.request('POST', `/v1/board/tasks/${id}/stage`, { body: { stage: 'spec' }, ...owner });

    // The same list on request, whole: the command every ferret is told to run (`fy task spec <id> --open-work all`).
    const again = await world.host.request('GET', `/v1/board/tasks/${id}/spec`, {
      query: { openWork: 'all' },
      ...owner,
    });
    expect(again.status).toBe(200);
    expect(again.json<{ openWork: { total: number } }>().openWork.total).toBe(1);

    // No section: refused in one answer, with the lines to copy.
    const refused = await world.host.request('PUT', `/v1/board/tasks/${id}/spec`, {
      body: { markdown: plan() },
      ...owner,
    });
    expect(refused.status).toBeGreaterThanOrEqual(400);
    expect(refused.body).toContain('Fits with the open work');
    expect(refused.body).toContain('lines to copy');

    // A plan that replaces the old task: the owner's question says so before the button.
    const written = await world.host.request('PUT', `/v1/board/tasks/${id}/spec`, {
      body: { markdown: plan(`- replaces &${old.id}: the same colour, newer`) },
      ...owner,
    });
    expect(written.status).toBe(200);
    const ask = world.openAsks().find(each => each.raiseKey === `board.spec:${id}:v1`);
    if (ask === undefined) throw new Error('no ask was raised');
    // The owner reads what his yes also does BEFORE the button: the item says it, by title, with no id.
    const said = screens.join('\n');
    expect(said).not.toContain(old.id);
    expect(said).toContain('How it fits the open work:');
    expect(said).toContain('replaces Badge colour: the same colour, newer');
    expect(said).toContain('Your yes also:');
    expect(said).toContain('closes Badge colour: this one replaces it');
    expect((await world.store.get(old.id as never))?.dropped).toBeNull();

    // His yes, read once from the committed feed, does it.
    await world.ownerAnswer(ask.id, 'approve', undefined, 'host', 'click-1');
    await deliver(world, ask.id);
    await deliver(world, ask.id);
    expect((await world.store.get(old.id as never))?.dropped).not.toBeNull();
    const stored = await world.store.get(id as never);
    expect(stored?.work?.stage).toBe('work');
    expect(
      stored?.history
        .filter(event => event.type === 'note')
        .map(event => JSON.stringify(event))
        .join(' '),
    ).toContain(`&${old.id} is closed`);
  });
});
