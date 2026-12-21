import { afterAll, beforeAll, expect, test } from 'bun:test';
import type { RequestRaiseInput } from '../../../../contract/v2/index.ts';
import { agentIn } from '../routes/support.ts';
import { CHOICE, bodyOf, minutes, type RequestsRig, requestsRig } from './support.ts';

let r: RequestsRig;
beforeAll(async () => {
  r = await requestsRig();
});
afterAll(async () => await r.dispose());

test('PROBE A: a lead answers the Request it promoted (spec: a lead cannot answer a Request)', async () => {
  r.rig.leads.set('f-sub', 'f-lead');
  const topic = bodyOf(
    await r.send('POST', '/v1/topics', agentIn('f-sub'), { topic: { title: 'T', premise: 'P', tabs: [] } }),
  ) as { id: string };
  const made = bodyOf(
    await r.send('POST', '/v1/agendas', agentIn('f-sub'), {
      agenda: { title: 'Force push?', topic: topic.id, premise: 'P', whereWeAre: 'W', rounds: [CHOICE] },
    }),
  ) as { id: string };
  const done = await r.send('POST', `/v1/agendas/${made.id}/promote`, agentIn('f-lead'), {
    request: { expiresAt: r.iso(minutes(60)), default: 'deny', problemKey: 'k-probe-a', yes: ['allow'] },
  });
  expect(done.status).toBe(200);
  const etag = (bodyOf(done) as { etag: string }).etag;
  const answered = await r.send('POST', `/v1/agendas/${made.id}/answer`, agentIn('f-lead'), {
    etag,
    reply: { type: 'choice', choice: 'allow' },
  });
  console.log('PROBE A lead answer of promoted Request ->', answered.status, JSON.stringify(bodyOf(answered)));
  const read = bodyOf(await r.send('GET', `/v1/agendas/${made.id}`, agentIn('f-sub'))) as Record<string, unknown>;
  console.log('PROBE A read ->', JSON.stringify({ request: read.request, closedAs: read.closedAs }));
  expect(answered.status).toBe(403);
});

test('PROBE B: default use-option:allow is refused (allow is the yes), and an expiry yields no allow', async () => {
  const raise = (def: string) =>
    r.requests.raise(
      'warden',
      {
        title: 'Allow npm publish?',
        premise: 'api-fix wants to run npm publish.',
        round: CHOICE,
        request: { expiresAt: r.iso(minutes(10)), default: def, problemKey: `k-probe-b-${def}`, yes: ['allow'] },
      } as RequestRaiseInput,
      { requestId: `probe-b-${def}` },
    );
  await expect(raise('use-option:allow')).rejects.toThrow('never says yes');
  const made = await raise('use-option:deny');
  r.at += minutes(11);
  await r.requests.expireDue();
  const acts = (
    await r.rig
      .service()
      .view('warden')
      .answers({ ask: made.id as never })
  ).rows;
  expect(JSON.stringify(acts)).not.toContain('"choice":"allow"');
});
