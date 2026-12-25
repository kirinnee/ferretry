import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { askRoutes } from '../../../../daemon/lib/routes/ask-routes.ts';
import { requestRoutes } from '../../../../daemon/lib/routes/request-routes.ts';
import { topicRoutes } from '../../../../daemon/lib/routes/topic-routes.ts';
import type { SubFerretDirectory } from '../../../../daemon/lib/sub-ferret/index.ts';
import { type AsksRig, asksRig } from '../../../support/daemon/asks-db-rig.ts';
import { agentIn, human, routeDispatcher } from './support.ts';

/**
 * EVERY DOOR THAT MAKES SOMETHING NEW FOR THE OWNER, one row each for the four shapes of ferret: one that works by itself WITH a lead, one
 * WITHOUT a lead (Ferretry puts its question on the agenda), the owner's own, and one nobody can read. Made-up ferrets: `lead` (the owner's
 * own, started by a person), `tess` (auto, helper of `lead`), `solo` (auto, nobody above), `ada` (interactive), `ghost` (unreadable).
 */
const MODES: Record<string, { mode: string; lead?: string; birth?: string }> = {
  lead: { mode: 'interactive', birth: 'person' },
  tess: { mode: 'auto', lead: 'lead', birth: 'agent' },
  solo: { mode: 'auto', birth: 'person' },
  ada: { mode: 'interactive', birth: 'person' },
  helper: { mode: 'interactive', lead: 'solo', birth: 'agent' },
};
const directory: SubFerretDirectory = {
  leadOf: async id => MODES[id]?.lead,
  addressOf: async id => `call-${id}`,
  session: async id => (MODES[id] === undefined ? undefined : { mode: MODES[id].mode, birth: MODES[id].birth }),
};

let rig: AsksRig;
const held: Array<[string, string]> = [];
const hold = async (ferret: string, question: string): Promise<void> => void held.push([ferret, question]);
let ask: ReturnType<typeof routeDispatcher>;
let topic: ReturnType<typeof routeDispatcher>;
let request: ReturnType<typeof routeDispatcher>;
const created: string[] = [];
const promoted: string[] = [];

beforeAll(async () => {
  rig = await asksRig();
  ask = routeDispatcher(
    askRoutes(
      rig.service(),
      {
        sessions: { has: async () => true },
        subFerrets: directory,
        focus: { focusOf: async () => null },
        near: false,
        reach: { mayTouch: async (caller, target) => caller === target, startedByWarden: async () => false },
        passToOwner: hold,
      },
      { now: () => '2026-12-08T13:00:00.000Z' },
    ),
  );
  const fakeTopics = {
    createTopic: async () => {
      created.push('topic');
      return { id: 'A1' };
    },
    createItem: async () => {
      created.push('item');
      return { id: 'A2' };
    },
  };
  topic = routeDispatcher(
    topicRoutes(
      fakeTopics as never,
      async () => {
        created.push('agenda');
        return { id: 'A3' };
      },
      false,
      directory,
      hold,
    ),
  );
  request = routeDispatcher(
    requestRoutes(
      {
        promote: async () => {
          promoted.push('promoted');
          return { etag: 'e' };
        },
      } as never,
      directory,
      hold,
    ),
  );
});
afterAll(async () => await rig.dispose());

const ADD = { action: 'add', subject: 'Ship it?', why: 'The release is ready.', howToResolve: 'Answer yes or no.' };
const NOTICE = { ...ADD, notice: true };
const TOPIC = { topic: { title: 'Shed', premise: 'Build it.', context: '', tabs: [] } };
const ITEM = {
  item: {
    topic: 'A1',
    title: 'Three jobs on the frame',
    type: 'todo',
    about: 'The frame needs three jobs.',
    where: 'The base is level.',
    need: 'Tick them as you finish.',
    tabs: 'not-needed',
    steps: [
      { id: 'level', text: 'Check the base' },
      { id: 'brace', text: 'Fit the braces' },
    ],
    after: 'Then the roof is ordered.',
  },
};
const AGENDA = {
  agenda: {
    title: 'Spec ready',
    topic: 'A1',
    premise: 'The spec is done.',
    whereWeAre: 'Waiting on you.',
    rounds: [
      {
        action: {
          type: 'choice',
          options: [
            { id: 'now', label: 'Ship now' },
            { id: 'monday', label: 'Ship Monday' },
          ],
          recommended: 'monday',
          why: 'Friday deploys are risky.',
        },
        after: 'It goes out.',
      },
    ],
    links: { tasks: [], artifacts: [] },
  },
};

const add = async (ferret: string, body: unknown = ADD) =>
  await ask({
    method: 'POST',
    path: `/v1/ferrets/${ferret}/agenda`,
    headers: agentIn(ferret) as never,
    body: JSON.stringify(body),
  });
const post = async (route: ReturnType<typeof routeDispatcher>, path: string, ferret: string, body: unknown) =>
  await route({ method: 'POST', path, headers: agentIn(ferret) as never, body: JSON.stringify(body) });

describe('agenda add (with flags)', () => {
  test('auto WITH a lead: refused (the older rule, the lead named), nothing raised, nothing passed on', async () => {
    held.length = 0;
    const out = await add('tess');
    expect(out.status).toBe(403);
    expect(out.body).toContain('fy send call-lead');
    expect(held).toEqual([]);
  });

  test('auto WITHOUT a lead: refused, and Ferretry puts the question on the agenda (once, with the words)', async () => {
    held.length = 0;
    const out = await add('solo');
    expect(out.status).toBe(403);
    expect(out.body).toContain('Ferretry has put your question on the owner');
    expect(held).toEqual([['solo', 'Ship it?\nWhy: The release is ready.\nWhat to do: Answer yes or no.']]);
  });

  test('the WHOLE question goes on: the choices and the form fields stand in it as plain lines', async () => {
    held.length = 0;
    const out = await add('solo', {
      ...ADD,
      ask: { kind: 'multiple-choice', options: [{ label: 'Yes' }, { label: 'Later' }] },
    });
    expect(out.status).toBe(403);
    expect(held[0]?.[1]).toContain('Ask:\n  Choices: Yes / Later');
  });

  test('the owner’s own ferret is allowed, and an interactive helper of an autonomous one is refused like it', async () => {
    held.length = 0;
    expect((await add('ada')).status).toBe(200);
    expect(held).toEqual([]);
    const helper = await add('helper');
    expect(helper.status).toBe(403);
  });

  test('a ferret nobody can read is refused and nothing is passed on', async () => {
    held.length = 0;
    const out = await add('ghost');
    expect(out.status).toBe(403);
    expect(out.body).toContain('cannot be read');
    expect(held).toEqual([]);
  });

  test('a notice (with or without the buzz) is refused for a ferret that works by itself, and nothing is passed on', async () => {
    held.length = 0;
    for (const body of [NOTICE, { ...NOTICE, ping: true }]) {
      const out = await add('solo', body);
      expect(out.status).toBe(403);
      expect(out.body).toContain('you do not send the owner notices');
    }
    expect(held).toEqual([]);
    expect((await add('ada', NOTICE)).status).toBe(200);
  });
});

describe('POST /v1/topics, POST /v1/agendas with an item, POST /v1/agendas with the whole agenda', () => {
  const doors: Array<[string, string, unknown, string]> = [
    ['a topic', '/v1/topics', TOPIC, 'topic'],
    ['an item', '/v1/agendas', ITEM, 'item'],
    ['a whole agenda', '/v1/agendas', AGENDA, 'agenda'],
  ];
  for (const [name, path, body, kind] of doors) {
    test(`${name}: auto with a lead refused; auto alone refused and passed on; the owner’s own allowed; unreadable refused`, async () => {
      created.length = 0;
      held.length = 0;
      expect((await post(topic, path, 'tess', body)).status).toBe(403);
      expect((await post(topic, path, 'solo', body)).status).toBe(403);
      expect(held.map(([ferret]) => ferret)).toEqual(['solo']);
      expect((await post(topic, path, 'ghost', body)).status).toBe(403);
      expect(held).toHaveLength(1);
      expect(created).toEqual([]);
      expect((await post(topic, path, 'ada', body)).status).toBe(200);
      expect(created).toEqual([kind]);
    });
  }

  test('a CHOICE item, a topic with context and a premise-and-recommendation add reach the owner WITH what they offer', async () => {
    held.length = 0;
    const choice = {
      item: {
        topic: 'A1',
        title: 'Which port?',
        type: 'choice',
        about: 'The shed needs a door.',
        where: 'The frame is up.',
        need: 'Pick one.',
        tabs: 'not-needed',
        options: [{ label: '8080', detail: 'the usual' }, { label: '9090' }],
        recommended: '8080',
        why: 'It is free.',
        after: 'Then the roof.',
      },
    };
    expect((await post(topic, '/v1/agendas', 'solo', choice)).status).toBe(403);
    const words = held[0]?.[1] ?? '';
    expect(words).toContain('Choices: 8080 (the usual) / 9090');
    expect(words).toContain('Recommended: 8080');
    expect(words).toContain('Why: It is free.');
    held.length = 0;
    const withContext = { topic: { title: 'Shed', premise: 'Build it.', context: 'Garden, south side.', tabs: [] } };
    expect((await post(topic, '/v1/topics', 'solo', withContext)).status).toBe(403);
    expect(held[0]?.[1]).toContain('Context: Garden, south side.');
    held.length = 0;
    const withRecommendation = {
      ...ADD,
      premise: '- the shed is up',
      recommendation: { decision: 'Yes', why: 'It is dry.' },
    };
    expect((await add('solo', withRecommendation)).status).toBe(403);
    expect(held[0]?.[1]).toContain('Premise: - the shed is up');
    expect(held[0]?.[1]).toContain('Decision: Yes');
  });

  test('a RESULT is no question: a got-it item or a got-it agenda of a ferret alone is refused with where its result goes, nothing raised, nothing passed on', async () => {
    const gotIt = { item: { ...ITEM.item, type: 'got-it', steps: undefined } };
    delete (gotIt.item as { steps?: unknown }).steps;
    const gotItAgenda = {
      agenda: { ...AGENDA.agenda, rounds: [{ action: { type: 'got-it' }, after: 'It is done.' }] },
    };
    const newTopicItem = { item: { ...gotIt.item, topic: undefined, newTopic: 'Shed results' } };
    delete (newTopicItem.item as { topic?: unknown }).topic;
    for (const body of [gotIt, gotItAgenda, newTopicItem]) {
      held.length = 0;
      created.length = 0;
      const out = await post(topic, '/v1/agendas', 'solo', body);
      expect(out.status).toBe(403);
      expect(out.body).toContain('fy signal done');
      expect(held).toEqual([]);
      expect(created).toEqual([]);
      // a ferret with a live lead is told to write to its lead, as ever; Interactive is unchanged
      const withLead = await post(topic, '/v1/agendas', 'tess', body);
      expect(withLead.status).toBe(403);
      expect(withLead.body).toContain('fy send call-lead');
      expect((await post(topic, '/v1/agendas', 'ada', body)).status).toBe(200);
    }
    // a question (a choice round) is passed on as today, the words with it
    held.length = 0;
    expect((await post(topic, '/v1/agendas', 'solo', AGENDA)).status).toBe(403);
    expect(held.map(([ferret]) => ferret)).toEqual(['solo']);
  });

  test('the owner is never asked', async () => {
    created.length = 0;
    const out = await topic({
      method: 'POST',
      path: '/v1/topics',
      headers: human as never,
      body: JSON.stringify(TOPIC),
    });
    expect(out.status).toBe(200);
    expect(created).toEqual(['topic']);
  });
});

describe('promote', () => {
  const promote = async (ferret: string) => await post(request, '/v1/agendas/A5/promote', ferret, {});

  test('a lead that works by itself may not promote to the owner (passed on only when nobody is above); the owner’s own may', async () => {
    promoted.length = 0;
    held.length = 0;
    expect((await promote('solo')).status).toBe(403);
    expect(held.map(([ferret]) => ferret)).toEqual(['solo']);
    expect((await promote('tess')).status).toBe(403);
    expect((await promote('ghost')).status).toBe(403);
    expect(promoted).toEqual([]);
    expect(held).toHaveLength(1);
    expect((await promote('ada')).status).not.toBe(403);
  });
});
