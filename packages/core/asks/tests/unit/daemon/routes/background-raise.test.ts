import { itemFile } from '@ferretry/core-asks/contract/v2/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import {
  aloneRefusal,
  handedOnRefusal,
  leadEndedRefusal,
  type RaiserLook,
  raiseRefusal,
} from '../../../../daemon/lib/background-raise.ts';
import { askRoutes } from '../../../../daemon/lib/routes/ask-routes.ts';
import { topicRoutes } from '../../../../daemon/lib/routes/topic-routes.ts';
import { TopicsService } from '../../../../daemon/lib/topics/service.ts';
import { type AsksRig, asksRig } from '../../../support/daemon/asks-db-rig.ts';
import { agentIn, human, jsonBody, routeDispatcher } from './support.ts';

/** Who may put nothing before the owner, by each of the three doors, and where the refused words go. */
const LEAD = 'f-lead';
const HELPER = 'f-helper';
const ALONE = 'f-alone';
const OWN = 'f-own';
const NOW = () => new Date().toISOString();

interface Told {
  readonly to: string;
  readonly text: string;
  readonly sendId: string;
  readonly from: string;
}
let told: Told[] = [];
let looks: Record<string, RaiserLook | undefined | 'unreadable'> = {};
let tellFails = false;
let today = '';
let rig: AsksRig;
let call: ReturnType<typeof routeDispatcher>;

beforeAll(async () => {
  rig = await asksRig({ now: NOW });
  const topics = new TopicsService({
    store: rig.store(),
    asks: rig.service(),
    clock: { now: NOW },
    publish: { changed: () => undefined },
    activity: ((key: string) => (key === 'board' ? { runningOn: async () => 0 } : { active: async () => [] })) as never,
  });
  const subFerrets = {
    leadOf: async (id: string) => (id === HELPER ? LEAD : undefined),
    addressOf: async (id: string) => `${id}-name`,
  };
  const refuseRaise = raiseRefusal({
    subFerrets,
    look: async id => {
      const seen = looks[id];
      if (seen === 'unreadable') throw new Error('cannot be read');
      return seen;
    },
    tell: async (to, text, sendId, from) => {
      if (tellFails) throw new Error('the store is full');
      told.push({ to, text, sendId, from });
    },
    now: () => today,
  });
  call = routeDispatcher({
    ...askRoutes(
      rig.service(),
      {
        sessions: { has: async () => true },
        subFerrets,
        focus: { focusOf: async () => null },
        near: false,
        reach: { mayTouch: async (caller, target) => caller === target, startedByWarden: async () => false },
        refuseRaise,
      },
      { now: NOW },
    ),
    ...topicRoutes(topics, undefined, false, subFerrets, undefined, undefined, refuseRaise),
  } as never);
});
afterAll(async () => await rig.dispose());
beforeEach(() => {
  told = [];
  tellFails = false;
  today = '2026-12-26T18:00:00.000Z';
  looks = {
    [LEAD]: { background: false, live: true },
    [HELPER]: { background: true, live: true },
    [ALONE]: { background: true, live: true },
    [OWN]: { background: false, live: true },
  };
});

const post = async (path: string, who: unknown, body: unknown) =>
  await call({ method: 'POST', path, headers: who as never, body: JSON.stringify(body) });
const item = (ferret: string, extra: Record<string, unknown> = {}) =>
  post('/v1/agendas', agentIn(ferret), {
    item: itemFile({
      newTopic: 'The gate (topic)',
      title: 'The colour of the gate',
      type: 'choice',
      about: 'The paint shop closes at five.',
      where: 'Both colours are in stock.',
      need: 'Pick one.',
      tabs: [{ id: 'prices', title: 'Prices', body: 'Green 12, red 14.' }],
      after: 'It is painted.',
      options: [{ label: 'Green', detail: 'Like the fence.' }, { label: 'Red' }],
      recommended: 'Green',
      why: 'it hides the dirt',
      ...extra,
    }),
  });
const add = (ferret: string, extra: Record<string, unknown> = {}) =>
  post(`/v1/ferrets/${ferret}/agenda`, agentIn(ferret), {
    action: 'add',
    subject: 'The colour of the shed',
    why: 'The brush is wet.',
    howToResolve: 'Answer green or red.',
    context: 'The old coat is gone.',
    ask: { kind: 'multiple-choice', options: [{ label: 'Green' }, { label: 'Red' }] },
    recommendation: { decision: 'Red', why: 'it lasts' },
    tabs: [{ id: 'prices', name: 'Prices', body: 'Green 12, red 14.' }],
    ...extra,
  });
const NOTICE = { notice: true, subject: 'The pond leaks', kind: 'info', ask: undefined, recommendation: undefined };
const older = (ferret: string, action: unknown) =>
  post('/v1/agendas', agentIn(ferret), {
    agenda: {
      title: 'The roof',
      premise: 'It rains on Monday.',
      context: 'Two tiles are broken.',
      whereWeAre: 'The ladder is here.',
      rounds: [{ action, after: 'It is mended.' }],
      links: { tasks: [], artifacts: [] },
    },
  });
const CHOICE = {
  type: 'choice',
  options: [
    { id: 'now', label: 'Mend now' },
    { id: 'later', label: 'Mend later' },
  ],
  recommended: 'now',
  why: 'it is dry today',
};
const said = (answer: { status: number }) => {
  const { error, code } = jsonBody(answer as never) as { error?: string; code?: string };
  return [answer.status, code, error];
};
const NAME = `${LEAD}-name`;

describe('a ferret that has a lead', () => {
  test('its item is refused, and the daemon hands every word of it to the lead as that ferret', async () => {
    expect(said(await item(HELPER))).toEqual([403, 'forbidden', handedOnRefusal('item', NAME)]);
    expect(told.map(({ to, from }) => [to, from])).toEqual([[LEAD, HELPER]]);
    for (const word of [
      'I tried to put this item before the owner. I work for you, so it comes to you instead.',
      '**The colour of the gate**',
      'The paint shop closes at five.',
      'Both colours are in stock.',
      'Pick one.',
      'Green 12, red 14.',
      '- Green: Like the fence.\n- Red',
      'My pick: Green, because it hides the dirt',
    ])
      expect(told[0]?.text).toContain(word);
  });

  test('a part that is not needed is left out, and the fields of a form go with it', async () => {
    await item(HELPER, {
      type: 'form',
      about: 'not-needed',
      options: undefined,
      recommended: undefined,
      why: undefined,
      fields: [
        { id: 'colour', type: 'one', label: 'Which colour?', options: [{ label: 'Green' }, { label: 'Red' }] },
        { id: 'note', type: 'text', label: 'Anything else?' },
      ],
    });
    expect(told[0]?.text).not.toContain('not-needed');
    expect(told[0]?.text).toContain('- Which colour?\n  - Green\n  - Red\n- Anything else?');
  });

  test('the same by `add` with flags, and by the older door', async () => {
    expect(said(await add(HELPER))).toEqual([403, 'forbidden', handedOnRefusal('item', NAME)]);
    for (const word of [
      '**The colour of the shed**',
      'The brush is wet.',
      'Answer green or red.',
      'The old coat is gone.',
      '- Green\n- Red',
      'My pick: Red, because it lasts',
      '## Prices\n\nGreen 12, red 14.',
    ])
      expect(told[0]?.text).toContain(word);
    expect(said(await older(HELPER, CHOICE))).toEqual([403, 'forbidden', handedOnRefusal('item', NAME)]);
    for (const word of [
      '**The roof**',
      'It rains on Monday.',
      'Two tiles are broken.',
      'The ladder is here.',
      '- Mend now\n- Mend later',
      'My pick: Mend now, because it is dry today',
    ])
      expect(told[1]?.text).toContain(word);
    await older(HELPER, {
      type: 'form',
      fields: [{ id: 'who', type: 'text', label: 'Who mends it?', required: false }],
    });
    expect(told[2]?.text).toContain('- Who mends it?');
  });

  test('a notice goes to the lead too, and is called one', async () => {
    expect(said(await add(HELPER, NOTICE))).toEqual([403, 'forbidden', handedOnRefusal('notice', NAME)]);
    expect(told[0]?.text).toContain('I tried to put this notice before the owner.');
    expect(told[0]?.text).toContain('The pond leaks');
  });

  test('the same words again, under another request id, are the same message; other words, or another day, are another', async () => {
    await item(HELPER);
    await item(HELPER);
    await item(HELPER, { title: 'The colour of the door' });
    today = '2026-12-27T18:00:00.000Z';
    await item(HELPER);
    const [first, second, ...others] = told.map(({ sendId }) => sendId);
    expect(second).toBe(first as string);
    expect(new Set([first, ...others]).size).toBe(3);
  });

  test('a lead that has ended, or that nobody knows, gets nothing: the words belong in its own result', async () => {
    looks[LEAD] = { background: false, live: false };
    expect(said(await item(HELPER))).toEqual([403, 'forbidden', leadEndedRefusal('item', NAME)]);
    looks[LEAD] = undefined;
    expect(said(await add(HELPER, NOTICE))).toEqual([403, 'forbidden', leadEndedRefusal('notice', NAME)]);
    expect(told).toEqual([]);
    expect(leadEndedRefusal('item', NAME)).toContain('in your own chat and result');
  });

  test('a lead that cannot be looked up counts as running; words that cannot be handed on are sent by hand', async () => {
    looks[LEAD] = 'unreadable';
    await item(HELPER);
    expect(told).toHaveLength(1);
    tellFails = true;
    const [status, , sentence] = said(await item(HELPER));
    expect(status).toBe(403);
    expect(sentence).toContain(`fy send ${NAME}`);
  });
});

describe('a ferret with no lead', () => {
  test('one that works in the background opens nothing by any door, and is told where the words belong', async () => {
    expect(said(await item(ALONE))).toEqual([409, 'background', aloneRefusal('item')]);
    expect(said(await add(ALONE))).toEqual([409, 'background', aloneRefusal('item')]);
    expect(said(await older(ALONE, CHOICE))).toEqual([409, 'background', aloneRefusal('item')]);
    expect(said(await add(ALONE, NOTICE))).toEqual([409, 'background', aloneRefusal('notice')]);
    expect(told).toEqual([]);
    expect(aloneRefusal('item')).toContain('in your own chat and result');
  });

  test('what blocks it still reaches the owner: an approval', async () => {
    const answer = await add(ALONE, {
      ask: { kind: 'permission' },
      recommendation: undefined,
    });
    expect(answer.status).toBe(200);
  });

  test('one that the owner started, one nobody can look up, and the owner are never refused', async () => {
    expect((await item(OWN)).status).toBe(200);
    expect((await add(OWN, NOTICE)).status).toBe(200);
    looks[OWN] = 'unreadable';
    expect((await add(OWN)).status).toBe(200);
    looks[OWN] = undefined;
    expect((await item(OWN, { title: 'The colour of the bench', newTopic: 'The bench' })).status).toBe(200);
    expect(
      (
        await post(`/v1/ferrets/${ALONE}/agenda`, human, {
          action: 'add',
          subject: 'Written by the owner',
          why: 'To remember.',
          howToResolve: 'Press Got it.',
        })
      ).status,
    ).toBe(200);
  });
});
