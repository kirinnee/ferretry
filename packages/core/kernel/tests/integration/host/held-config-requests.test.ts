/**
 * A HELD EDIT TELLS THE OWNER, over a real booted host (real config files, routes and watcher; Asks is a stand-in that provides
 * the same port NAME the real one does). The daemon raises ONE Request for the held edit when it is written, the Request ends when
 * the edit is discarded, and `POST /v1/config/discard` is the owner's: a stale etag drops nothing and a refusal from Gate leaves
 * the edit held. Nothing in the Request approves anything: the confirm and discard routes are the only way an edit leaves.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { type Admission, AdmissionPort } from '../../../contract/bound.ts';
import { definePort } from '../../../contract/define.ts';
import { errorResponse } from '../../../contract/http.ts';
import { bootHost, type RunningHost } from '../../../host/host.ts';
import { realAdapters } from '../../../host/wiring.ts';
import { definePlugin, implementDaemon } from '../../../manifest/index.ts';
import { existingHomeAt, recordingAdmission, request } from '../../unit/host/fixtures.ts';

const homes: string[] = [];
const running: RunningHost[] = [];
afterEach(async () => {
  for (const host of running.splice(0)) await host.stop();
  for (const home of homes.splice(0)) await rm(home, { recursive: true, force: true });
});

interface Raised {
  readonly input: { readonly title: string; readonly context: string; readonly raiseKey: string };
  readonly ref: string;
}

/** The Asks port by the name the real Asks provides it under, recording what the kernel raises and ends. */
function standInAsks() {
  const raised: Raised[] = [];
  const ended: { readonly ref: string; readonly reason: string }[] = [];
  const api = {
    raiseRequest: async (input: Raised['input']) => {
      const ref = `A${String(raised.length + 1)}`;
      raised.push({ input, ref });
      return { id: ref };
    },
    endRequest: async (ref: string, reason: string) => {
      ended.push({ ref, reason });
      return { ended: true };
    },
    find: async (query: { readonly key?: string; readonly keyPrefix?: string }) => ({
      rows: raised
        .filter(each => query.key === undefined || each.input.raiseKey === query.key)
        .filter(each => !ended.some(done => done.ref === each.ref))
        .map(each => ({ id: each.ref })),
      next: null,
    }),
    show: async (ref: string) => ({ raiseKey: raised.find(each => each.ref === ref)?.input.raiseKey }),
  };
  return { raised, ended, api };
}

const AsksByName = definePort<ReturnType<typeof standInAsks>['api']>('asks.v2');

async function boot(admission: Admission, asks = standInAsks()) {
  const parent = await mkdtemp(`${tmpdir()}/fy-held-requests-`);
  homes.push(parent);
  const home = `${parent}/home`;
  await existingHomeAt(home);
  const gate = definePlugin({
    id: 'gate',
    title: 'Gate',
    version: '5.0.0',
    api: 5,
    core: true,
    kinds: [],
    provides: { admission: AdmissionPort },
  });
  const asksPlugin = definePlugin({
    id: 'asks',
    title: 'Asks',
    version: '5.0.0',
    api: 5,
    core: true,
    kinds: [],
    provides: { asksV2: AsksByName },
  });
  const outcome = await bootHost({
    home,
    version: '5.0.0',
    implementations: [
      implementDaemon(gate, { build: () => ({ provides: { admission } }) }),
      implementDaemon(asksPlugin, { build: () => ({ provides: { asksV2: asks.api } }) }),
    ],
    adapters: realAdapters(home, () => {}, { binary: 'fy' }),
  });
  if (outcome.kind !== 'running') throw new Error(outcome.sentence);
  running.push(outcome.host);
  return { host: outcome.host, asks };
}

/** An admission that lets the owner's config routes through but never lets a loosening apply in the same act. */
const ownerJudge = (judge?: (act: string) => boolean): Admission =>
  ({
    ...recordingAdmission(),
    judgeConfigAccess: (input: { readonly act: string }) =>
      judge === undefined || judge(input.act)
        ? { allowed: true, mayLoosen: false }
        : { allowed: false, response: errorResponse(403, 'an agent cannot discard a held change', 'forbidden') },
  }) as Admission;

const json = (response: { readonly body: string }): Record<string, unknown> =>
  JSON.parse(response.body) as Record<string, unknown>;

async function putHeld(host: RunningHost): Promise<string> {
  const put = json(
    await host.dispatch(
      request('PUT', '/v1/config/file', { body: JSON.stringify({ path: 'plugins.yaml', text: 'work: on\n' }) }),
    ),
  );
  expect(put.outcome).toBe('pending');
  return put.etag as string;
}

const settle = async (): Promise<void> => {
  for (let turn = 0; turn < 20; turn += 1) await Bun.sleep(5);
};

const post = (host: RunningHost, path: string, body: unknown) =>
  host.dispatch(request('POST', path, { body: JSON.stringify(body) }));

describe('a held edit asks the owner', () => {
  test('is raised once when the person saves it, says it is their own save, and ends when it is discarded', async () => {
    const { host, asks } = await boot(ownerJudge());
    const etag = await putHeld(host);
    await settle();
    expect(asks.raised).toHaveLength(1);
    expect(asks.raised[0]?.input.title).toBe('Allow a change to plugins.yaml?');
    expect(asks.raised[0]?.input.context).toContain('Made by your own save.');
    expect(asks.raised[0]?.input.context).toContain('turns work on');

    // The status shows the Request beside the edit, so the app's card can name its ask.
    const status = json(await host.dispatch(request('GET', '/v1/config/status')));
    expect(status.pending).toEqual([
      expect.objectContaining({ path: 'plugins.yaml', etag, ask: 'A1', changes: expect.any(Array) }),
    ]);

    const discarded = json(await post(host, '/v1/config/discard', { path: 'plugins.yaml', etag }));
    expect(discarded).toEqual({ path: 'plugins.yaml', discarded: true });
    await settle();
    expect(asks.ended).toEqual([{ ref: 'A1', reason: 'resolved' }]);
    expect((json(await host.dispatch(request('GET', '/v1/config/status'))).pending as unknown[]).length).toBe(0);
    expect(asks.raised).toHaveLength(1);
  });

  test('confirming it ends the Request too, and the Request itself confirmed nothing', async () => {
    const { host, asks } = await boot(ownerJudge());
    const etag = await putHeld(host);
    await settle();
    // Until the owner acts the edit is held: the tighter version stays in effect.
    expect((json(await host.dispatch(request('GET', '/v1/config/status'))).pending as unknown[]).length).toBe(1);
    expect(json(await post(host, '/v1/config/confirm', { path: 'plugins.yaml', etag }))).toEqual({
      path: 'plugins.yaml',
      confirmed: true,
    });
    await settle();
    expect(asks.ended).toEqual([{ ref: 'A1', reason: 'resolved' }]);
  });

  test('the words are of the text that is held: saved again before the yes, it has new words, and a yes to the old words opens nothing', async () => {
    const { host } = await boot(ownerJudge());
    const held = async () =>
      (
        json(await host.dispatch(request('GET', '/v1/config/status'))).pending as { etag: string; changes: string[] }[]
      )[0];
    const save = async (text: string, etag?: string) =>
      json(
        await host.dispatch(
          request('PUT', '/v1/config/file', { body: JSON.stringify({ path: 'plugins.yaml', text, etag }) }),
        ),
      ) as { outcome: string; etag: string };
    const off = await save('voice: off\nlogins: off\n');
    expect(off.outcome).not.toBe('pending');
    const first = await save('voice: on\nlogins: off\n', off.etag);
    const old = first.etag;
    expect(await held()).toMatchObject({ etag: old, changes: ['turns voice on'] });
    const again = await save('voice: on\nlogins: on\n', old);
    expect([first.outcome, again.outcome]).toEqual(['pending', 'pending']);
    const now = { etag: again.etag, changes: ['turns voice on', 'turns logins on'] };
    expect(await held()).toMatchObject(now);
    await post(host, '/v1/config/confirm', { path: 'plugins.yaml', etag: old });
    expect(await held()).toMatchObject(now);
    expect(json(await post(host, '/v1/config/confirm', { path: 'plugins.yaml', etag: now.etag }))).toMatchObject({
      confirmed: true,
    });
    expect(await held()).toBeUndefined();
  });
});

describe('POST /v1/config/discard over the booted host', () => {
  test('a stale etag drops nothing and the edit stays held, with its Request', async () => {
    const { host, asks } = await boot(ownerJudge());
    await putHeld(host);
    await settle();
    expect(json(await post(host, '/v1/config/discard', { path: 'plugins.yaml', etag: 'not-the-one' }))).toEqual({
      path: 'plugins.yaml',
      discarded: false,
    });
    await settle();
    expect((json(await host.dispatch(request('GET', '/v1/config/status'))).pending as unknown[]).length).toBe(1);
    expect(asks.ended).toEqual([]);
  });

  test('Gate’s refusal (an agent credential, a device without the grant) drops nothing', async () => {
    const { host, asks } = await boot(ownerJudge(act => act !== 'discard'));
    const etag = await putHeld(host);
    await settle();
    const refused = await post(host, '/v1/config/discard', { path: 'plugins.yaml', etag });
    expect(refused.status).toBe(403);
    await settle();
    expect((json(await host.dispatch(request('GET', '/v1/config/status'))).pending as unknown[]).length).toBe(1);
    expect(asks.ended).toEqual([]);
  });

  test('with Asks absent the edit is still held and discardable, and nothing is raised', async () => {
    const parent = await mkdtemp(`${tmpdir()}/fy-held-requests-`);
    homes.push(parent);
    const home = `${parent}/home`;
    await existingHomeAt(home);
    const gate = definePlugin({
      id: 'gate',
      title: 'Gate',
      version: '5.0.0',
      api: 5,
      core: true,
      kinds: [],
      provides: { admission: AdmissionPort },
    });
    const outcome = await bootHost({
      home,
      version: '5.0.0',
      implementations: [implementDaemon(gate, { build: () => ({ provides: { admission: ownerJudge() } }) })],
      adapters: realAdapters(home, () => {}, { binary: 'fy' }),
    });
    if (outcome.kind !== 'running') throw new Error(outcome.sentence);
    running.push(outcome.host);
    const etag = await putHeld(outcome.host);
    expect(json(await post(outcome.host, '/v1/config/discard', { path: 'plugins.yaml', etag }))).toEqual({
      path: 'plugins.yaml',
      discarded: true,
    });
  });
});
