import { expect, test } from 'bun:test';
import { MemoryStateFolder } from '@ferretry/kernel/testing';
import type { CallContext } from '@ferretry/kernel/contract';
import { FerretLoopRunFiles } from '../../contract/index.ts';
import { ferretId } from '../../contract/testing/index.ts';
import { loopStampStore } from '../../daemon/lib/ferrets/loop-stamp.ts';
import feature, { damagedStampSubject } from '../../daemon/features/loop-run-repair.feature.ts';

const id = ferretId('invented');
function world(known = false) {
  const disk = new MemoryStateFolder();
  const state = disk.port([FerretLoopRunFiles]);
  disk.plant(FerretLoopRunFiles, '{', id);
  const stamp = loopStampStore(state, 'here');
  let tail: Promise<unknown> = Promise.resolve();
  const reads: unknown[] = [];
  const f = {
    kernel: { state, clock: { after: () => () => {} } },
    hooks: { providers: () => new Map([['loops', { membership: async () => (known ? 'known' : 'none') }]]) },
    pathFerret: async () => id,
    service: {
      core: { ports: { loopStamp: stamp } },
      get: async (_id: string, options?: unknown) => {
        reads.push(options);
        return undefined;
      },
      exclusive: async (_id: string, work: () => Promise<unknown>) => {
        const result = tail.then(work);
        tail = result.catch(() => undefined);
        return await result;
      },
    },
  };
  const routes = feature.register(f as never).routes;
  const get = routes?.['GET /v1/ferrets/:ferretId/loop-run/repair'];
  const post = routes?.['POST /v1/ferrets/:ferretId/loop-run/repair'];
  if (get === undefined || post === undefined) throw new Error('no repair routes');
  return { disk, state, stamp, get, post, reads };
}
const call = (body: unknown, token = 'device', claim?: CallContext['claimFreshStepUp']): CallContext =>
  ({
    actor: token === 'device' ? 'device:phone' : token === 'ferret' ? 'ferret:invented' : 'admin-cli',
    credential: token === 'ferret' ? { tokenClass: token, ferret: id } : { tokenClass: token, deviceId: 'phone' },
    governance: { governed: token === 'device', decide: () => ({ allowed: true, refusal: 'granted' }) },
    claimFreshStepUp: claim,
    request: {
      text: async () => JSON.stringify(body),
      method: 'POST',
      path: '/x',
      query: new Map(),
      headers: new Map(),
    },
    params: new Map(),
  }) as unknown as CallContext;

test('a stray damaged stamp ends only on a paired-person proof for this id and exact revision', async () => {
  const w = world();
  const revision = (await w.state.version(FerretLoopRunFiles, id))?.etag;
  if (revision === undefined) throw new Error('no revision');
  for (const token of ['admin', 'ferret'])
    await expect(w.post(call({ revision }, token, () => true))).rejects.toMatchObject({ status: 403 });
  await expect(w.post(call({ revision }))).rejects.toMatchObject({ code: 'grant_step_up_required' });
  const response = await w.post(
    call(
      { revision },
      'device',
      (act?: string, subject?: string) => act === 'detach-loop-ferret' && subject === damagedStampSubject(id, revision),
    ),
  );
  expect(response.status).toBe(200);
  expect(w.reads).toContainEqual({ forLaunch: true });
  expect(await w.state.read(FerretLoopRunFiles, id)).toEqual({ ok: true, value: { state: 'ended', home: 'here' } });
});

test('a changed damaged file and a known member use no stray repair', async () => {
  const w = world();
  const revision = (await w.state.version(FerretLoopRunFiles, id))?.etag;
  w.disk.plant(FerretLoopRunFiles, '{ changed', id);
  await expect(w.post(call({ revision }, 'device', () => true))).rejects.toMatchObject({ code: 'version-conflict' });
  const known = world(true);
  await expect(known.get(call({}))).rejects.toMatchObject({ code: 'known-member' });
  expect((await known.stamp.read(id)).unreadable).toBe(true);
});

test('a file changed during the passkey claim is refused before the remove or write', async () => {
  const w = world();
  const revision = (await w.state.version(FerretLoopRunFiles, id))?.etag;
  await expect(
    w.post(
      call({ revision }, 'device', () => {
        w.disk.plant(FerretLoopRunFiles, '{ a new damaged revision', id);
        return true;
      }),
    ),
  ).rejects.toMatchObject({ code: 'version-conflict' });
  expect((await w.stamp.read(id)).unreadable).toBe(true);
});

test('a crash between confirmed remove and whole write leaves the confirmed outside state', async () => {
  const w = world();
  const revision = (await w.state.version(FerretLoopRunFiles, id))?.etag;
  w.state.write = async () => {
    throw new Error('simulated crash after remove');
  };
  await expect(w.post(call({ revision }, 'device', () => true))).rejects.toThrow('simulated crash');
  expect(await w.stamp.read(id)).toEqual({ missing: true });
});
