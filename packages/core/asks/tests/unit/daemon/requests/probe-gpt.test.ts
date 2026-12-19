import { afterAll, beforeAll, expect, test } from 'bun:test';
import type { RequestInput, RequestRaiseInput } from '../../../../contract/v2/index.ts';
import { agentIn, human } from '../routes/support.ts';
import { CHOICE, bodyOf, minutes, type RequestsRig, requestsRig } from './support.ts';

let r: RequestsRig;
let seq = 0;
const rid = () => `p-${++seq}`;
beforeAll(async () => {
  r = await requestsRig();
});
afterAll(async () => await r.dispose());
const raise = (over: { key: string; request?: Partial<RequestInput>; waiting?: string }, caller = 'warden') =>
  r.requests.raise(
    caller,
    {
      title: 'Allow force-push?',
      premise: 'P',
      round: CHOICE,
      request: {
        expiresAt: r.iso(minutes(10)),
        default: 'deny',
        problemKey: over.key,
        yes: ['allow'],
        ...over.request,
      },
      ...(over.waiting ? { waiting: over.waiting } : {}),
    } as RequestRaiseInput,
    { requestId: rid() },
  );
const agenda = async (id: string) => bodyOf(await r.send('GET', `/v1/agendas/${id}`, human)) as any;

test('P1 owner said NO, a late joiner is told covered', async () => {
  const first = await raise({ key: 'k-no' });
  const no = await r.send('POST', `/v1/agendas/${first.id}/answer`, human, {
    etag: first.etag,
    reply: { type: 'choice', choice: 'deny' },
  });
  expect(no.status).toBe(200);
  const late = await raise({ key: 'k-no', waiting: 'f-late' });
  console.log('P1 late join after NO:', JSON.stringify(late));
  expect(late.covered).toBe(false);
});

test('P1b owner dismissed... covered?', async () => {
  const first = await raise({ key: 'k-dis' });
  await r.send('POST', `/v1/requests/${first.id}/end`, human, { reason: 'cleared' });
  const late = await raise({ key: 'k-dis', waiting: 'f-late' });
  console.log('P1b after end:', JSON.stringify(late), first.id);
});

test('P2 an expired inbox Request promoted never expires again and is never pushed', async () => {
  r.rig.leads.set('f-sub', 'f-lead');
  const topic = bodyOf(
    await r.send('POST', '/v1/topics', agentIn('f-sub'), { topic: { title: 'T', premise: 'P', tabs: [] } }),
  ) as { id: string };
  const made = bodyOf(
    await r.send('POST', '/v1/agendas', agentIn('f-sub'), {
      agenda: { title: 'Login', topic: topic.id, premise: 'P', whereWeAre: 'W', rounds: [CHOICE] },
      request: { expiresAt: r.iso(minutes(5)), default: 'park', problemKey: 'k-p2', yes: ['allow'] },
    }),
  ) as { id: string };
  r.at += minutes(6);
  expect(await r.requests.expireDue()).toBe(1);
  const pr = await r.send('POST', `/v1/agendas/${made.id}/promote`, agentIn('f-lead'), {
    request: { expiresAt: r.iso(minutes(10)), default: 'deny', problemKey: 'k-p2b', yes: ['allow'] },
  });
  console.log('P2 promote status', pr.status, pr.body);
  const read = await agenda(made.id);
  console.log('P2 read.request', JSON.stringify(read.request), read.state);
  const stack = (bodyOf(await r.send('GET', '/v1/requests', human)) as any).rows.map((x: any) => x.id);
  console.log('P2 in stack', stack.includes(made.id));
  console.log('P2 push', JSON.stringify(await r.requests.push(made.id as never)));
  r.at += minutes(11);
  const applied = await r.requests.expireDue();
  console.log('P2 expireDue after new expiry', applied);
  const stack2 = (bodyOf(await r.send('GET', '/v1/requests', human)) as any).rows.map((x: any) => x.id);
  console.log('P2 still in stack after its expiry', stack2.includes(made.id));
  expect(pr.status === 200 ? stack2.includes(made.id) : false).toBe(false);
});
