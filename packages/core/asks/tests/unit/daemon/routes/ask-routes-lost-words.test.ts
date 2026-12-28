import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { MAX_WHY } from '../../../../contract/v2/index.ts';
import { askRoutes } from '../../../../daemon/lib/routes/ask-routes.ts';
import { NO_SUB_FERRETS } from '../../../../daemon/lib/sub-ferret/index.ts';
import { type AsksRig, asksRig } from '../../../support/daemon/asks-db-rig.ts';
import { agentIn, jsonBody, routeDispatcher } from './support.ts';

const FERRET = 'f-lost-words';

let rig: AsksRig;
let call: ReturnType<typeof routeDispatcher>;

beforeAll(async () => {
  rig = await asksRig();
  call = routeDispatcher(
    askRoutes(
      rig.service(),
      {
        sessions: { has: async () => true },
        subFerrets: { ...NO_SUB_FERRETS, leadOf: async () => undefined, addressOf: async id => `callsign-${id}` },
        focus: { focusOf: async () => null },
        near: false,
        reach: { mayTouch: async (caller, target) => caller === target, startedByWarden: async () => false },
      },
      { now: () => '2026-12-25T18:00:00.000Z' },
    ),
  );
});
afterAll(async () => await rig.dispose());

type Seen = {
  id: string;
  subject: string;
  why: string;
  howToResolve: string;
  context?: string | null;
};

let raised = 0;
/** Adds an item with a subject of its own and reads it back as the owner's list shows it. */
async function add(extra: Record<string, unknown>) {
  raised += 1;
  const subject = `Check the relay ${raised}`;
  const response = await call({
    method: 'POST',
    path: `/v1/ferrets/${FERRET}/agenda`,
    headers: agentIn(FERRET) as never,
    body: JSON.stringify({
      action: 'add',
      subject,
      why: 'The relay may be down.',
      howToResolve: 'Look at the relay page.',
      ...extra,
      ...(extra.why === 'SUBJECT' ? { why: subject } : {}),
    }),
  });
  const items = response.status === 200 ? (jsonBody(response) as { items: Seen[] }).items : [];
  return { response, item: items.find(each => each.subject === subject) };
}

describe('what a ferret wrote that a v2 ask has no field for is written into the item, never dropped', () => {
  test('the steps are a numbered list after what to do, a step of two lines keeps its lines under its number', async () => {
    const { item } = await add({ steps: ['Open the relay page', 'Press **Restart**\nthen wait a minute'] });
    expect(item?.howToResolve).toBe(
      'Look at the relay page.\n\nSteps:\n1. Open the relay page\n2. Press **Restart**\n   then wait a minute',
    );
    expect(item?.why).toBe('The relay may be down.');
  });

  test('the questions are a numbered list after what to do, with the pick the ferret suggests and why', async () => {
    const { item } = await add({
      questions: [
        { question: 'Restart it?', recommended: 'Yes', why: 'it clears the stuck link' },
        { question: 'Tell the team?' },
      ],
    });
    expect(item?.howToResolve).toBe(
      'Look at the relay page.\n\nQuestions:\n1. Restart it? (suggested: Yes) — it clears the stuck link\n2. Tell the team?',
    );
  });

  test('what happens if nobody answers, by when and the detail stand under why, in that order', async () => {
    const { item } = await add({
      impact: '- the relay stays down\n- phones cannot connect',
      urgency: 'before the 14:00 deploy',
      detail: 'The relay carries a browser to a daemon.',
    });
    expect(item?.why).toBe(
      'The relay may be down.\n\nIf nobody answers:\n- the relay stays down\n- phones cannot connect\n\nBy when: before the 14:00 deploy\n\nIn detail:\n\nThe relay carries a browser to a daemon.',
    );
  });

  test('by when it is needed (in Pacific time), that it stops the ferret and what it will block stand under why', async () => {
    const { item } = await add({
      neededBy: '2026-12-26T01:00:00.000Z',
      blockingNow: true,
      willBlock: 'the 6 PM round',
    });
    expect(item?.why).toBe(
      'The relay may be down.\n\nNeeded by: Fri 25 Dec, 5:00 PM Pacific\n\nThis stops the ferret until you answer.\n\nThis will block: the 6 PM round',
    );
  });

  test('one question with its own pick hands the pick on as the recommendation and does not say it twice', async () => {
    const { item } = await add({
      questions: [{ question: 'Restart it?', recommended: 'Yes', why: 'it clears the link' }],
    });
    expect(item?.howToResolve).toBe('Look at the relay page.\n\nQuestions:\n1. Restart it? — it clears the link');
    const read = await call({
      method: 'GET',
      path: `/v1/ferrets/${FERRET}/agenda/${item?.id}/document`,
      headers: agentIn(FERRET) as never,
    });
    expect((jsonBody(read) as { document: { recommendation?: string } }).document.recommendation).toBe(
      'Yes — it clears the link',
    );
  });

  test('what has no place yet (--offer-close, --stage) is refused in words and nothing is raised', async () => {
    const { response } = await add({ offerClose: true, stage: 'plan' });
    expect(response.status).toBe(400);
    expect((jsonBody(response) as { error: string }).error).toBe(
      '--offer-close is not shown yet: write into --resolve that marking it done closes the task; --stage is not shown yet: say what you need from the owner in --resolve',
    );
  });

  test('a why that only says the title again is left out, so the new words stand alone', async () => {
    const { response, item } = await add({ why: 'SUBJECT', impact: 'The relay stays down.' });
    expect(response.status).toBe(200);
    expect(item?.why).toBe('If nobody answers: The relay stays down.');
  });

  test('words that do not fit stand whole in the background, and the part that says so points there', async () => {
    const detail = `${'A long account of the relay. '.repeat(100)}END`;
    const { item } = await add({ detail });
    expect((item?.why ?? '').length).toBeLessThanOrEqual(MAX_WHY);
    expect(item?.why).toBe(
      'The relay may be down.\n\nThe rest is written in full in the background, under "Why, in full".',
    );
    expect(item?.context).toContain('Why, in full:\n\nIn detail:\n\nA long account');
    expect(item?.context?.endsWith('END')).toBe(true);
  });

  test('steps that do not fit stand whole in the background too', async () => {
    const steps = Array.from({ length: 12 }, (_, at) => `Step ${at}: ${'x'.repeat(300)}`);
    const { item } = await add({ steps });
    expect((item?.howToResolve ?? '').length).toBeLessThanOrEqual(MAX_WHY);
    expect(item?.howToResolve).toContain('under "What to do, in full"');
    expect(item?.context).toContain(`12. Step 11: ${'x'.repeat(300)}`);
  });

  test('a why or an instruction with no room even for the sentence that points to the background is refused, saying which to shorten', async () => {
    const why = await add({ why: 'w'.repeat(2040), detail: 'd'.repeat(3000) });
    expect(why.response.status).toBe(400);
    expect((jsonBody(why.response) as { error: string }).error).toContain('leave no room for one more sentence');
    expect((jsonBody(why.response) as { error: string }).error).toContain('shorten --why');
    const how = await add({ howToResolve: 'r'.repeat(2040), steps: ['one'.repeat(100), 'two'.repeat(100)] });
    expect(how.response.status).toBe(400);
    expect((jsonBody(how.response) as { error: string }).error).toContain('shorten --resolve');
  });

  test('more than the background can hold is refused with the count, nothing is cut', async () => {
    const { response } = await add({ detail: 'x'.repeat(65_000) });
    expect(response.status).toBe(400);
    expect((jsonBody(response) as { error: string }).error).toContain('Nothing is cut');
  });

  test('an item with none of them is raised as it always was', async () => {
    const { item } = await add({});
    expect([item?.why, item?.howToResolve, item?.context ?? null]).toEqual([
      'The relay may be down.',
      'Look at the relay page.',
      null,
    ]);
  });
});
