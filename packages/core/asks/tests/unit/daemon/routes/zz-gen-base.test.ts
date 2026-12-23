// Throwaway: run at base 0cea98bb65. Raises made-up items of each kind a ferret can raise, plus one topic with a two-round agenda,
// closes the database and prints its bytes as base64 lines.
import { afterAll, beforeAll, expect, test } from 'bun:test';
import { askRoutes } from '../../../../daemon/lib/routes/ask-routes.ts';
import { topicRoutes } from '../../../../daemon/lib/routes/topic-routes.ts';
import { TopicsService } from '../../../../daemon/lib/topics/service.ts';
import { NO_SUB_FERRETS } from '../../../../daemon/lib/sub-ferret/index.ts';
import { type AsksRig, asksRig } from '../../../support/daemon/asks-db-rig.ts';
import { agentIn, human, jsonBody, routeDispatcher } from './support.ts';

const F = 'f-fixture';
let rig: AsksRig;
let ask: ReturnType<typeof routeDispatcher>;
let topics: ReturnType<typeof routeDispatcher>;
beforeAll(async () => {
  rig = await asksRig({ now: () => '2026-12-10T10:00:00.000Z' });
  ask = routeDispatcher(
    askRoutes(
      rig.service(),
      {
        sessions: { has: async () => true },
        subFerrets: { ...NO_SUB_FERRETS, leadOf: async () => undefined, addressOf: async id => `callsign-${id}` },
        focus: { focusOf: async () => null },
        reach: { mayTouch: async (a, b) => a === b, startedByWarden: async () => false },
      },
      { now: () => '2026-12-10T10:00:00.000Z' },
    ),
  );
  topics = routeDispatcher(
    topicRoutes(
      new TopicsService({
        store: rig.store(),
        asks: rig.service(),
        clock: { now: () => '2026-12-10T10:00:00.000Z' },
        publish: { changed: () => undefined },
        activity: ((key: string) => (key === 'board' ? { runningOn: async () => 0 } : { active: async () => [] })) as never,
      }),
    ),
  );
});
afterAll(async () => await rig.dispose());

const add = async (body: Record<string, unknown>) => {
  const r = await ask({ method: 'POST', path: `/v1/ferrets/${F}/agenda`, headers: agentIn(F), body: JSON.stringify({ action: 'add', ...body }) });
  expect([r.status, r.status === 200 ? '' : JSON.stringify(r.body)]).toEqual([200, '']);
};

test('make the file', async () => {
  const choice = { kind: 'multiple-choice', options: [{ label: 'Home server' }, { label: 'Cloud box' }] };
  await add({ subject: 'Where should the demo run?', why: 'Two places could host the demo.', howToResolve: 'Pick one.', ask: choice,
    context: '- The demo is small\n- It needs a public name', tabs: [{ id: 'plan', name: 'Plan', body: 'step one\n\nstep two' }] });
  await add({ subject: 'Ship the sample page?', why: 'The sample page is ready.', howToResolve: 'Answer yes or no.',
    ask: { kind: 'multiple-choice', options: [{ label: 'Yes' }, { label: 'No' }] } });
  await add({ subject: 'Allow the sample job to write files?', why: 'The job needs a scratch folder.', howToResolve: 'Approve or reject.', ask: { kind: 'permission' } });
  await add({ subject: 'Is this summary right?', why: 'A short summary of the sample run.', howToResolve: 'Say good or what is unclear.', ask: { kind: 'answer-review' } });
  await add({ subject: 'What should the sample be called?', why: 'It has no name yet.', howToResolve: 'Type a name.', ask: { kind: 'open-question' } });
  await add({ subject: 'Water the sample plants', why: 'Somebody must do it.', howToResolve: 'Do it, then press Done.', ask: { kind: 'task' } });
  await add({ subject: 'The sample run finished', why: 'It took four minutes.', howToResolve: 'Nothing to do.', notice: true });
  await add({ subject: 'Sample trip details', why: 'Two details are needed.', howToResolve: 'Fill in the form.', ask: { kind: 'task' }, kind: 'form',
    fields: [{ id: 'when', type: 'text', label: 'When is the trip?' }, { id: 'who', type: 'one', label: 'Who drives?', options: [{ label: 'Ana' }, { label: 'Ben' }] }] });
  // one topic with an agenda that has two rounds
  const t = jsonBody(await topics({ method: 'POST', path: '/v1/topics', query: [], headers: agentIn(F), body: JSON.stringify({ topic: { title: 'Sample garden', premise: 'A made-up garden.', context: '', tabs: [] } }) })) as { id: string };
  const round1 = { action: { type: 'choice', options: [{ id: 'now', label: 'Plant now' }, { id: 'later', label: 'Plant later' }], recommended: 'later', why: 'It is cold.' }, after: 'It is planted.' };
  const agenda = (rounds: unknown[]) => ({ title: 'Plant the sample seeds', topic: t.id, premise: 'The seeds are here.', whereWeAre: 'Waiting on the owner.', rounds, links: { tasks: [], artifacts: [] } });
  const made = jsonBody(await topics({ method: 'POST', path: '/v1/agendas', query: [], headers: agentIn(F), body: JSON.stringify({ agenda: agenda([round1]) }) })) as { id: string; etag: string };
  rig.service().view(F).registerSource({ apply: async () => 'applied' as const });
  const answered = await topics({ method: 'POST', path: `/v1/agendas/${made.id}/answer`, query: [], headers: human, body: JSON.stringify({ etag: made.etag, reply: { type: 'choice', choice: 'later' } }) });
  expect(answered.status).toBe(200);
  const read = jsonBody(await topics({ method: 'GET', path: `/v1/agendas/${made.id}`, query: [], headers: human })) as { etag: string };
  const round2 = { action: { type: 'got-it' }, after: 'Done.' };
  const next = await topics({ method: 'PUT', path: `/v1/agendas/${made.id}`, query: [], headers: agentIn(F), body: JSON.stringify({ etag: read.etag, agenda: agenda([round1, round2]) }) });
  expect([next.status, next.status === 200 ? '' : JSON.stringify(next.body)]).toEqual([200, '']);
  await rig.restart();
  const found: string[] = [];
  for await (const f of new Bun.Glob('**/*.sqlite*').scan({ cwd: rig.home, absolute: true })) found.push(f);
  console.log('FIXTURE-FILES ' + found.join(' ') + ' PATH ' + rig.path);
  const main = found.find(f => f.endsWith('asks.sqlite')) ?? rig.path;
  const bytes = Buffer.from(await Bun.file(main).arrayBuffer());
  console.log(`FIXTURE-SIZE ${bytes.length}`);
  await rig.dispose();
  const b64 = Buffer.from(Bun.gzipSync(bytes)).toString('base64');
  console.log(`FIXTURE-GZ ${b64.length}`);
  for (let i = 0; i < b64.length; i += 200) console.log(`FIXTURE-B64 ${b64.slice(i, i + 200)}`);
});
