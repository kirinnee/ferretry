import { describe, it } from 'bun:test';
import { OWNER_ONLY_CODE } from '@ferretry/core-gate/contract';
import { ferretStanding } from '@ferretry/core-gate/contract/testing';
import type { FerretId } from '@ferretry/kernel/contract';
import should from 'should';
import type { CopySaveView } from '../../../../contract/routes/index.ts';
import { copySaveRoutes } from '../../../../daemon/lib/runtime/mounts/copy-saves.ts';
import type { CopyAccountSaves } from '../../../../daemon/lib/secure-copy/account-saves.ts';
import { SecureCopyError } from '../../../../daemon/lib/secure-copy/errors.ts';
import { driverOf, machine, without } from './driver.ts';

/** The owner's routes for a copy saved onto an account: a person's only, no value in any answer, names only with secrets.use. */

const ID = 'cs_000000000000000000000001';
const VIEW: CopySaveView = {
  id: ID,
  ferret: 'f1',
  handle: 'key',
  state: 'pending',
  from: 'dashboard.stripe.com',
  length: 24,
  account: { id: 'ACME', label: 'Acme', isNew: false },
  field: { label: 'API key', replaces: true },
  profile: 'work',
  choices: { accounts: [{ id: 'ACME', label: 'Acme', fields: ['API key'], revision: 'r1' }], canCreate: true },
  raisedAt: '2026-12-20T09:00:00.000Z',
  expiresAt: '2026-12-20T09:15:00.000Z',
};

function world() {
  const calls: string[] = [];
  const saves = {
    list: async () => [VIEW],
    find: async (id: string) => (id === ID ? VIEW : undefined),
    save: async (id: string, choice?: unknown) => {
      calls.push(`save ${id}${JSON.stringify(choice) === '{}' ? '' : ` ${JSON.stringify(choice)}`}`);
      if (id === 'cs_eeeeeeeeeeeeeeeeeeeeeeee') throw new Error('not ours');
      if (id !== ID) throw new SecureCopyError('not_found', 'there is no such save waiting.');
      return { ...VIEW, state: 'saved' as const };
    },
    decline: async (id: string) => {
      calls.push(`decline ${id}`);
      return { ...VIEW, state: 'declined' as const };
    },
  } as unknown as CopyAccountSaves;
  return { call: driverOf(copySaveRoutes(saves)), calls };
}

describe('the owner answers a copy save', () => {
  it('should list and read the waiting saves, then save and decline them', async () => {
    const w = world();
    should((await w.call('GET', '/v1/copy-saves', { standing: machine() })).body).eql({ saves: [VIEW] });
    should((await w.call('GET', '/v1/copy-saves/:saveId', { params: { saveId: ID }, standing: machine() })).body).eql(
      VIEW,
    );
    const saved = await w.call('POST', '/v1/copy-saves/:saveId/save', {
      params: { saveId: ID },
      standing: machine(),
      body: {},
    });
    should(saved.status).equal(200);
    should((saved.body as { state: string }).state).equal('saved');
    const declined = await w.call('POST', '/v1/copy-saves/:saveId/decline', {
      params: { saveId: ID },
      standing: machine(),
    });
    should((declined.body as { state: string }).state).equal('declined');
    should(w.calls).eql([`save ${ID}`, `decline ${ID}`]);
  });

  it('should say why in words: no such save, a bad id, a refusal of the service', async () => {
    const w = world();
    const none = 'cs_ffffffffffffffffffffffff';
    should(
      (await w.call('GET', '/v1/copy-saves/:saveId', { params: { saveId: none }, standing: machine() })).status,
    ).equal(404);
    should(
      (await w.call('GET', '/v1/copy-saves/:saveId', { params: { saveId: 'nope' }, standing: machine() })).status,
    ).equal(400);
    const refused = await w.call('POST', '/v1/copy-saves/:saveId/save', {
      params: { saveId: none },
      standing: machine(),
      body: {},
    });
    should(refused).match({ status: 404, code: 'not_found' });
  });

  it("should not turn a failure that is not the service's into a sentence", async () => {
    const w = world();
    const failing = w.call('POST', '/v1/copy-saves/:saveId/save', {
      params: { saveId: 'cs_eeeeeeeeeeeeeeeeeeeeeeee' },
      standing: machine(),
      body: {},
    });
    await failing.then(
      () => should.fail('no error', 'an error', 'expected the error to pass through'),
      (error: unknown) => should((error as Error).message).equal('not ours'),
    );
  });

  it('should refuse a ferret every route, writing nothing', async () => {
    const w = world();
    const standing = ferretStanding('F1' as FerretId);
    for (const [method, path] of [
      ['GET', '/v1/copy-saves'],
      ['GET', '/v1/copy-saves/:saveId'],
      ['POST', '/v1/copy-saves/:saveId/save'],
      ['POST', '/v1/copy-saves/:saveId/decline'],
    ] as const)
      should(await w.call(method, path, { params: { saveId: ID }, standing })).match({
        status: 403,
        code: OWNER_ONLY_CODE,
      });
    should(w.calls).eql([]);
  });

  it("should hand the owner's choice to the service, and refuse a body that is not one", async () => {
    const w = world();
    const chosen = await w.call('POST', '/v1/copy-saves/:saveId/save', {
      params: { saveId: ID },
      standing: machine(),
      body: { account: 'new', name: 'Stripe', field: 'Key' },
    });
    should(chosen.status).equal(200);
    should(w.calls).eql([`save ${ID} {"account":"new","field":"Key","name":"Stripe"}`]);
    const bad = await w.call('POST', '/v1/copy-saves/:saveId/save', {
      params: { saveId: ID },
      standing: machine(),
      body: { value: 'sk-live' },
    });
    should(bad.status).equal(400);
    should(w.calls).have.length(1);
  });

  it('should leave the account named out of the answer without secrets.use', async () => {
    const w = world();
    const answer = await w.call('GET', '/v1/copy-saves', { standing: without(['secrets']) });
    should(JSON.stringify(answer.body)).not.containEql('ACME').and.not.containEql('Acme');
    should((answer.body as { saves: CopySaveView[] }).saves[0]?.account).eql({ label: 'an account', isNew: false });
    should((answer.body as { saves: CopySaveView[] }).saves[0]?.choices.accounts).eql([]);
  });
});
