import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { askRoutes } from '../../../../daemon/lib/routes/ask-routes.ts';
import { NO_SUB_FERRETS } from '../../../../daemon/lib/sub-ferret/index.ts';
import { type AsksRig, asksRig } from '../../../support/daemon/asks-db-rig.ts';
import { agentIn, jsonBody, routeDispatcher } from './support.ts';

const FERRET = 'f-unshown';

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

const add = async (extra: Record<string, unknown>) =>
  await call({
    method: 'POST',
    path: `/v1/ferrets/${FERRET}/agenda`,
    headers: agentIn(FERRET) as never,
    body: JSON.stringify({
      action: 'add',
      subject: 'Check the relay',
      why: 'The relay may be down.',
      howToResolve: 'Look at the relay page.',
      ...extra,
    }),
  });

const said = (response: { body?: unknown }): string => (jsonBody(response as never) as { error?: string }).error ?? '';

describe('what an item cannot show yet is refused in words, never dropped', () => {
  test.each([
    [
      'steps',
      { steps: ['Open the page', 'Press Restart'] },
      '--step is not shown yet: write the steps into --where-file or --body-file',
    ],
    [
      'questions',
      { questions: [{ question: 'Restart it?' }] },
      '--question is not shown yet: write the question into --resolve, or into --where-file or --body-file',
    ],
    [
      'impact',
      { impact: '- the relay stays down' },
      '--impact and --urgency are not shown yet: write them into --why, or into --where-file',
    ],
    [
      'urgency',
      { urgency: 'before the 14:00 deploy' },
      '--impact and --urgency are not shown yet: write them into --why, or into --where-file',
    ],
    [
      'detail',
      { detail: 'The relay is the part that carries a browser to a daemon.' },
      '--detail is not shown yet: write it into --body-file',
    ],
  ])('%s: refused with the place to write it, and nothing is raised', async (_name, extra, sentence) => {
    const before = jsonBody(
      await call({ method: 'GET', path: `/v1/ferrets/${FERRET}/agenda`, headers: agentIn(FERRET) as never }),
    ) as { items: unknown[] };
    const response = await add(extra);
    expect(response.status).toBe(400);
    expect(said(response)).toBe(sentence);
    const after = jsonBody(
      await call({ method: 'GET', path: `/v1/ferrets/${FERRET}/agenda`, headers: agentIn(FERRET) as never }),
    ) as { items: unknown[] };
    expect(after.items).toHaveLength(before.items.length);
  });

  test('several at once are said in one answer, and an item with none of them is raised as before', async () => {
    const several = await add({ steps: ['One'], detail: 'More.' });
    expect(said(several)).toBe(
      '--step is not shown yet: write the steps into --where-file or --body-file; --detail is not shown yet: write it into --body-file',
    );
    expect((await add({})).status).toBe(200);
  });
});
