import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { AGENDA_OFF_REFUSAL } from '../../../../daemon/lib/agenda-off.ts';
import { askRoutes } from '../../../../daemon/lib/routes/ask-routes.ts';
import { topicRoutes } from '../../../../daemon/lib/routes/topic-routes.ts';
import { NO_SUB_FERRETS } from '../../../../daemon/lib/sub-ferret/index.ts';
import { TopicsService } from '../../../../daemon/lib/topics/service.ts';
import { type AsksRig, asksRig } from '../../../support/daemon/asks-db-rig.ts';
import { agentIn, human, jsonBody, routeDispatcher } from './support.ts';

/** A ferret whose agenda is off raises no item, by either door, and is told to say it in its chat. What blocks it still goes out. */
const OFF = 'f-off';
const ON = 'f-on';
const NOW = () => new Date().toISOString();
let rig: AsksRig;
let call: ReturnType<typeof routeDispatcher>;
let readable = true;

beforeAll(async () => {
  rig = await asksRig({ now: NOW });
  const topics = new TopicsService({
    store: rig.store(),
    asks: rig.service(),
    clock: { now: NOW },
    publish: { changed: () => undefined },
    activity: ((key: string) => (key === 'board' ? { runningOn: async () => 0 } : { active: async () => [] })) as never,
  });
  const agendaOn = async (ferret: string) => {
    if (!readable) throw new Error('the switch cannot be read');
    return ferret !== OFF;
  };
  call = routeDispatcher({
    ...askRoutes(
      rig.service(),
      {
        sessions: { has: async () => true },
        subFerrets: NO_SUB_FERRETS,
        focus: { focusOf: async () => null },
        near: false,
        reach: { mayTouch: async (caller, target) => caller === target, startedByWarden: async () => false },
        agendaOn,
      },
      { now: NOW },
    ),
    ...topicRoutes(topics, undefined, false, undefined, agendaOn),
  } as never);
});
afterAll(async () => await rig.dispose());

const post = async (path: string, who: unknown, body: unknown) =>
  await call({ method: 'POST', path, headers: who as never, body: JSON.stringify(body) });
const item = (who: unknown, title: string) =>
  post('/v1/agendas', who, {
    item: {
      newTopic: `${title} (topic)`,
      title,
      type: 'got-it',
      about: 'Why it matters.',
      where: 'Where it stands.',
      need: 'Press Got it.',
      tabs: 'not-needed',
      after: 'It will be done.',
    },
  });
const add = (ferret: string, who: unknown, extra: Record<string, unknown>) =>
  post(`/v1/ferrets/${ferret}/agenda`, who, {
    action: 'add',
    subject: 'The colour of the gate',
    why: 'The paint is bought.',
    howToResolve: 'Answer green or red.',
    ask: { kind: 'multiple-choice', options: [{ label: 'Green' }, { label: 'Red' }] },
    ...extra,
  });
const refusal = (answer: { status: number }) => [
  answer.status,
  (jsonBody(answer as never) as { error?: string }).error,
];

describe('agenda off for one ferret', () => {
  test('its own item is refused by both doors, and the sentence says what to do with the words', async () => {
    expect(refusal(await item(agentIn(OFF), 'The gate'))).toEqual([409, AGENDA_OFF_REFUSAL]);
    expect(refusal(await add(OFF, agentIn(OFF), {}))).toEqual([409, AGENDA_OFF_REFUSAL]);
    expect(AGENDA_OFF_REFUSAL).toContain('Say all of it in this chat now');
  });

  test('a ferret asking for a yes (a permission) or a value (an input) is refused like every question: it asks in its chat', async () => {
    expect(refusal(await add(OFF, agentIn(OFF), { ask: { kind: 'permission' } }))).toEqual([409, AGENDA_OFF_REFUSAL]);
    expect(refusal(await add(OFF, agentIn(OFF), { ask: { kind: 'open-question' } }))).toEqual([
      409,
      AGENDA_OFF_REFUSAL,
    ]);
  });

  test('a PROGRAM raises its permission as before (spend, tools, warden, accounts): it is shown open, approve runs its apply once, reject leaves it no longer open', async () => {
    const program = rig.service().view('program-a');
    const owner = rig.service().view('agenda');
    const applied: string[] = [];
    program.registerSource({
      apply: async (...given: unknown[]) => {
        applied.push(JSON.stringify(given).includes('approve') ? 'approve' : 'other');
        return 'applied';
      },
    });
    const yes = await program.raise(
      { kind: 'permission', title: 'Spend it?', why: 'A paid call.', raisedBy: 'daemon' },
      { requestId: 'prog-yes' },
    );
    expect((await program.show(yes))?.state).toBe('open');
    await owner.answer(yes, { effect: 'approve' }, { requestId: 'prog-yes-a', by: 'host' });
    expect((await program.show(yes))?.state).toBe('answered');
    expect(applied.length).toBe(1);
    const no = await program.raise(
      { kind: 'permission', title: 'Spend more?', why: 'Another call.', raisedBy: 'daemon' },
      { requestId: 'prog-no' },
    );
    await owner.answer(no, { effect: 'reject' }, { requestId: 'prog-no-a', by: 'host' });
    expect((await program.show(no))?.state).not.toBe('open');
  });

  test('a notice still goes out, and so does everything of another ferret and of the owner', async () => {
    expect(
      (await add(OFF, agentIn(OFF), { notice: true, subject: 'The pond leaks', kind: 'info', ask: undefined })).status,
    ).toBe(200);
    expect((await item(agentIn(ON), 'The shed')).status).toBe(200);
    expect((await add(ON, agentIn(ON), {})).status).toBe(200);
    expect((await add(OFF, human, { subject: 'Written by the owner' })).status).toBe(200);
  });

  const own = async (ferret: string) => {
    const query = [['ferret', ferret]] as const;
    const answer = await call({ method: 'GET', path: '/v1/agendas', query, headers: agentIn(ferret) } as never);
    expect(answer.status).toBe(200);
    return jsonBody(answer) as { agendaMode?: string };
  };
  test('its own list says how the switch stands now, for the page it reads after a compaction', async () => {
    expect((await own(OFF)).agendaMode).toBe('off');
    expect((await own(ON)).agendaMode).toBe('on');
  });

  test('a switch that cannot be read refuses nothing, and is not guessed at', async () => {
    readable = false;
    try {
      expect(await own(OFF)).not.toHaveProperty('agendaMode');
      expect((await item(agentIn(OFF), 'The fence')).status).toBe(200);
    } finally {
      readable = true;
    }
  });
});
