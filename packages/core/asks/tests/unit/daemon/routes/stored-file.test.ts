import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { askRoutes } from '../../../../daemon/lib/routes/ask-routes.ts';
import { topicRoutes } from '../../../../daemon/lib/routes/topic-routes.ts';
import { comparedOfDocument, unchangedFields } from '../../../../daemon/lib/unchanged.ts';
import { NO_SUB_FERRETS } from '../../../../daemon/lib/sub-ferret/index.ts';
import { TopicsService } from '../../../../daemon/lib/topics/service.ts';
import { type AsksRig, asksRig } from '../../../support/daemon/asks-db-rig.ts';
import { agentIn, human, jsonBody, routeDispatcher } from './support.ts';

/**
 * An `asks.sqlite` written by the program at base 0cea98bb65 (the one the owner runs today), with made-up words only: one item of each
 * kind a ferret can raise (a choice, a yes/no, an approval, an answer review, a question, a task, an update, a form), and one topic
 * with an agenda of two rounds. This program opens it and shows, answers, rewrites and finishes each of them.
 */
const F = 'f-fixture';
const FIXTURE = new URL('../../../fixtures/asks-0cea98bb65.sqlite.gz.b64', import.meta.url);

let rig: AsksRig;
let ask: ReturnType<typeof routeDispatcher>;
let topics: ReturnType<typeof routeDispatcher>;
const base = `/v1/ferrets/${F}/agenda`;

beforeAll(async () => {
  const home = mkdtempSync(`${tmpdir()}/fy-stored-`);
  mkdirSync(`${home}/state/asks`, { recursive: true });
  writeFileSync(
    `${home}/state/asks/asks.sqlite`,
    Bun.gunzipSync(Buffer.from((await Bun.file(FIXTURE).text()).replaceAll('\n', ''), 'base64')),
  );
  rig = await asksRig({ home });
  ask = routeDispatcher(
    askRoutes(
      rig.service(),
      {
        sessions: { has: async () => true },
        subFerrets: { ...NO_SUB_FERRETS, leadOf: async () => undefined, addressOf: async id => `callsign-${id}` },
        focus: { focusOf: async () => null },
        reach: { mayTouch: async (a, b) => a === b, startedByWarden: async () => false },
      },
      { now: () => new Date().toISOString() },
    ),
  );
  topics = routeDispatcher(
    topicRoutes(
      new TopicsService({
        store: rig.store(),
        asks: rig.service(),
        clock: { now: () => new Date().toISOString() },
        publish: { changed: () => undefined },
        activity: ((key: string) =>
          key === 'board' ? { runningOn: async () => 0 } : { active: async () => [] }) as never,
      }),
    ),
  );
});
afterAll(async () => await rig.dispose());

const doc = async (id: string) =>
  (
    jsonBody(await ask({ method: 'GET', path: `${base}/${id}/document`, headers: agentIn(F) })) as {
      document: Record<string, unknown>;
    }
  ).document;
const act = async (who: object, body: Record<string, unknown>) =>
  await ask({
    method: 'POST',
    path: base,
    headers: who as never,
    body: JSON.stringify({ action: 'resolve', ...body }),
  });
const state = async (id: string) => (await rig.service().show(id as never))?.state;
const type = async (id: string) => (await rig.service().show(id as never))?.type;

describe('a file written by the program of today', () => {
  test('every stored item shows, as the owner’s list and as the ferret’s own document', async () => {
    const list = await ask({ method: 'GET', path: base, headers: human });
    expect(list.status).toBe(200);
    for (const id of ['A1', 'A2', 'A3', 'A4', 'A5', 'A6', 'A7', 'A8']) {
      expect(await state(id)).toBe('open');
      if (id !== 'A3' && id !== 'A4' && id !== 'A6') expect((await doc(id)).title).toBeTruthy();
    }
  });

  test('a ferret rewrites a stored item with a put that names what it kept; the answer goes in the same write', async () => {
    const before = await doc('A2');
    const edited = { ...before, why: 'Rewritten by the new program.', answer: 'It is ready now.' };
    const put = await ask({
      method: 'PUT',
      path: `${base}/A2`,
      headers: agentIn(F) as never,
      body: JSON.stringify({
        ...edited,
        stillTrue: unchangedFields(comparedOfDocument(before as never), comparedOfDocument(edited as never)),
      }),
    });
    expect([put.status, put.status === 200 ? '' : JSON.stringify(put.body)].join(' ')).toMatch(/^200 /u);
    expect((await doc('A2')).why).toBe('Rewritten by the new program.');
  });

  test('the owner answers a stored choice; the ferret finishes it; his decision stays on the page and Tidy’s mark is read from the item', async () => {
    const answered = await act(human, { id: 'A1', response: { kind: 'multiple-choice', choice: 'Home server' } });
    expect(answered.status).toBe(200);
    expect(await state('A1')).toBe('answered');
    const done = await act(agentIn(F), { id: 'A1', result: 'The demo runs at home.' });
    expect(done.status).toBe(200);
    const item = (await rig.service().show('A1' as never)) as unknown as {
      why: string;
      state: string;
    };
    expect(item.state).toBe('open');
    expect(item.why).toContain('You chose Home server');
    expect(await rig.service().finishedAmong(['A1', 'A2'] as never)).toEqual(['A1'] as never);
    expect(await type('A1')).toBe('notice');
  });

  test('an unanswered stored question, a task, an update and a form finish as a Got it; the form’s old shape stays in the Log', async () => {
    for (const id of ['A5', 'A6', 'A7', 'A8']) {
      const done = await act(agentIn(F), { id, result: `Done with ${id}.` });
      expect([id, done.status]).toEqual([id, 200]);
      expect([id, await type(id)]).toEqual([id, 'notice']);
    }
    const unanswered = (await rig.service().show('A5' as never)) as unknown as { why: string };
    expect(unanswered.why.startsWith('You did not answer this:')).toBe(true);
    const update = (await rig.service().show('A7' as never)) as unknown as { why: string };
    expect(update.why.startsWith('Finished:')).toBe(true);
    const first = jsonBody(await ask({ method: 'GET', path: `${base}/A8/versions/1`, headers: human })) as {
      item: unknown;
    };
    expect(JSON.stringify(first.item)).toContain('Who drives?');
  });

  test('the near check sees a stored item: the same question again is refused, a different one is not', async () => {
    const add = async (subject: string) =>
      await ask({
        method: 'POST',
        path: base,
        headers: agentIn(F) as never,
        body: JSON.stringify({
          action: 'add',
          subject,
          why: 'Another try.',
          howToResolve: 'Pick one.',
          ask: { kind: 'multiple-choice', options: [{ label: 'One' }, { label: 'Two' }] },
        }),
      });
    expect((await add('Ship the sample page?')).status).toBe(400);
    expect((await add('Which colour for the sample roof?')).status).toBe(200);
  });

  test('the stored topic and its two-round agenda read and rewrite', async () => {
    const topic = await topics({ method: 'GET', path: '/v1/topics/A9', query: [], headers: human });
    expect(topic.status).toBe(200);
    const agenda = jsonBody(await topics({ method: 'GET', path: '/v1/agendas/A10', query: [], headers: human })) as {
      etag: string;
      agenda: {
        rounds: unknown[];
        premise: string;
        context: string;
        whereWeAre: string;
        title: string;
        topic: string;
        links: unknown;
      };
    };
    expect(agenda.agenda.rounds.length).toBe(2);
    const rounds = (agenda.agenda.rounds as Record<string, unknown>[]).map(({ reply: _reply, ...round }) => round);
    const body = { ...agenda.agenda, rounds, premise: 'The seeds are still here.' };
    const stale = await topics({
      method: 'PUT',
      path: '/v1/agendas/A10',
      query: [],
      headers: agentIn(F) as never,
      body: JSON.stringify({ etag: agenda.etag, agenda: body }),
    });
    expect(stale.status).toBe(400);
    expect(JSON.stringify(stale.body)).toContain('--still-true');
    // Naming what it kept lets the rewrite through, and the stored object really changes.
    const written = await topics({
      method: 'PUT',
      path: '/v1/agendas/A10',
      query: [],
      headers: agentIn(F) as never,
      body: JSON.stringify({
        etag: agenda.etag,
        agenda: body,
        stillTrue: ['context', 'whereWeAre', 'options', 'recommendation', 'fields'].filter(
          name => name === 'context' || name === 'whereWeAre',
        ),
      }),
    });
    expect([written.status, written.status === 200 ? '' : JSON.stringify(written.body)].join(' ')).toMatch(/^200 /u);
    const after = jsonBody(await topics({ method: 'GET', path: '/v1/agendas/A10', query: [], headers: human })) as {
      agenda: { premise: string };
    };
    expect(after.agenda.premise).toBe('The seeds are still here.');
  });
});
