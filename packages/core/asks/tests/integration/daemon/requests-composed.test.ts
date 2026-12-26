/**
 * The composed daemon (the real halves, a real asks.sqlite on the driven clock): a code Request is raised by a fixed daemon part through
 * the view it is handed, shows in the owner's stack, EXPIRES in the job that already wakes snoozes, and then reads in the Inbox with the
 * default applied exactly once. An agenda written before the fields reads with none. (A Request cannot be raised over HTTP by design, so
 * the raise is the plugin view's, which is what Warden, the board, logins and the rest hold.)
 */
import { afterAll, beforeAll, expect, test } from 'bun:test';
import { FakeGate } from '@ferretry/core-gate/contract/testing';
import type { Needer } from '@ferretry/kernel/manifest';
import { type TestHost, testHost } from '@ferretry/kernel/testing';
import { AsksPortV2 } from '../../../contract/v2/index.ts';
import asks from '../../../daemon/index.ts';
import { ownerAdmission } from '../../support/daemon/owner-admission.ts';

/** A fixed daemon part as the kernel hands the port to it: a needer that is not loaded in this host. */
const part = (id: string): Needer => ({ id, permissions: {}, ownedSecretReferences: () => new Set() });

let host: TestHost;
beforeAll(async () => {
  host = await testHost({
    plugins: [asks],
    gate: ownerAdmission(),
    fakes: { gate: new FakeGate() },
    everyDirectory: true,
  });
});
afterAll(async () => await host.stop());

const CODE = {
  title: 'Enter the 6-digit code GitHub just sent',
  premise: 'api-fix is waiting at the GitHub sign-in.',
  round: {
    action: { type: 'got-it' },
    after: 'The code goes to the prompt it was raised for, once.',
  },
  request: {
    place: 'request',
    cause: 'code',
    login: 'github',
    default: 'wait-for-reset',
    problemKey: 'signin:github.com:ana',
  },
} as const;

test('a code Request expires into the Inbox with its default applied once, and the owner can still see it', async () => {
  const warden = host.provided(AsksPortV2, part('warden'));
  const expiresAt = new Date(host.clock.nowMs() + 30 * 60_000).toISOString();
  const raised = await warden.raiseRequest?.(
    { ...CODE, request: { ...CODE.request, expiresAt }, waiting: 'api-fix' },
    { requestId: 'code-1' },
  );
  expect(raised).toMatchObject({ joined: false });
  const id = raised?.id as string;

  // Five more ferrets on the same sign-in make no second Request.
  const again = await warden.raiseRequest?.(
    { ...CODE, request: { ...CODE.request, expiresAt }, waiting: 'docs-ferret' },
    { requestId: 'code-2' },
  );
  expect(again).toMatchObject({ id, joined: true });

  const stack = await host.request('GET', '/v1/requests', {});
  expect(JSON.parse(stack.body as string)).toMatchObject({
    rows: [{ id, cause: 'code', login: 'github', default: 'wait-for-reset', waiting: 2 }],
  });

  // The agenda summary's deferred count is read while the clock still stands: a read the driven clock jumps over times out and is retried.
  await host.runJob('asks-sync-summary');
  // Before its time nothing happens; after it, the one job that wakes snoozes applies the default.
  await host.clock.advance(10 * 60_000);
  await host.runJob('asks-wake');
  expect(await warden.show(id as never)).toMatchObject({ state: 'open' });
  expect(JSON.parse((await host.request('GET', `/v1/agendas/${id}`, {})).body as string).request.place).toBe('request');

  await host.clock.advance(30 * 60_000);
  await host.runJob('asks-wake');
  await host.runJob('asks-wake');
  const read = JSON.parse((await host.request('GET', `/v1/agendas/${id}`, {})).body as string);
  expect(read).toMatchObject({
    state: 'open',
    waiting: 'owner',
    request: { place: 'inbox', expired: { default: 'wait-for-reset' } },
  });
  const feed = await warden.answers({ ask: id as never });
  expect(feed.rows).toHaveLength(1);
  expect(feed.rows[0]).toMatchObject({
    by: 'asks',
    answer: { effect: 'needs-info', text: 'expired: wait-for-reset was used' },
  });
  const stackAfter = JSON.parse((await host.request('GET', '/v1/requests', {})).body as string);
  expect(stackAfter.rows).toEqual([]);
  // The push lived as long as the Request.
  expect(await warden.requestPush?.(id as never)).toEqual({ push: false, reason: 'ended' });
});

test('a sign-in, its twins, a held setting and the sign-in ahead are Requests in the list, and an item of the Board is none', async () => {
  const accounts = host.provided(AsksPortV2, part('accounts'));
  const key = 'accounts.phone-approval:pa_9';
  const own = await accounts.raise(
    { kind: 'notice', title: 'Approve on your phone', why: 'Tap Yes.', raisedBy: 'daemon' },
    { requestId: 'phone-9', raiseKey: key as never },
  );
  const twin = await accounts.oneOff?.({
    key,
    title: 'Approve on your phone',
    premise: 'Tap Yes.',
    context: '',
    after: 'It closes by itself.',
  });
  const expiresAt = new Date(host.clock.nowMs() + 30 * 60_000).toISOString();
  const request = { ...CODE.request, expiresAt };
  const ahead = await host
    .provided(AsksPortV2, part('logins'))
    .raiseRequest?.({ ...CODE, request: { ...request, problemKey: 'ahead' } }, { requestId: 'ahead-1' });
  const held = await host
    .provided(AsksPortV2, part('kernel'))
    .raiseRequest?.(
      { ...CODE, request: { ...request, problemKey: 'held' }, raiseKey: 'config-held:warden.yaml:aa' as never },
      { requestId: 'held-1' },
    );
  const item = await host
    .provided(AsksPortV2, part('board'))
    .raise(
      { kind: 'yesno', title: 'Approve the plan?', why: 'It is ready.', raisedBy: 'daemon' },
      { requestId: 'plan-1' },
    );

  const { rows } = await accounts.find({ requests: 'only', limit: 200 });
  const marks = new Map(rows.map(row => [String(row.id), row]));
  expect(marks.get(String(own))).toMatchObject({ request: 'own' });
  expect(marks.get(String(twin?.agenda))).toMatchObject({
    request: 'twin',
    requestKey: marks.get(String(own))?.requestKey,
  });
  expect(marks.get(String(twin?.topic))).toMatchObject({
    request: 'twin',
    requestKey: marks.get(String(own))?.requestKey,
  });
  expect(marks.get(String(ahead?.id))).toMatchObject({ request: 'own' });
  expect(marks.get(String(held?.id))).toMatchObject({ request: 'own' });
  expect(marks.has(String(item))).toBe(false);
  // No topic made for one of them is left among the items either.
  const items = await accounts.find({ requests: 'none', limit: 200 });
  expect(items.rows.filter(row => row.raiser === 'logins' || row.raiser === 'kernel')).toEqual([]);
  expect(items.rows.map(row => row.id)).toContain(item as never);
});

test('a Request ends by itself when its cause ends, and a stranger plugin cannot raise one', async () => {
  const warden = host.provided(AsksPortV2, part('warden'));
  const expiresAt = new Date(host.clock.nowMs() + 30 * 60_000).toISOString();
  const raised = await warden.raiseRequest?.(
    { ...CODE, request: { ...CODE.request, expiresAt, problemKey: 'k-end' } },
    { requestId: 'end-1' },
  );
  await warden.endRequest?.(raised?.id as never, 'reset', { requestId: 'end-2' });
  expect(await warden.show(raised?.id as never)).toMatchObject({ state: 'dismissed' });
  const stranger = host.provided(AsksPortV2, part('agenda'));
  await expect(
    stranger.raiseRequest?.({ ...CODE, request: { ...CODE.request, expiresAt } }, { requestId: 'stranger-1' }),
  ).rejects.toThrow('fixed daemon part');
});
