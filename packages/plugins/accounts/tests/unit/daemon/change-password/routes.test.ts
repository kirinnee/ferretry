import { describe, it } from 'bun:test';
import { ferretStanding } from '@ferretry/core-gate/contract/testing';
import should from 'should';
import {
  PasswordChangeAnswerSchema,
  PasswordChangeListSchema,
  PasswordChangeResultSchema,
} from '../../../../contract/routes/index.ts';
import { passwordChangeRoutes } from '../../../../daemon/lib/runtime/mounts/password-changes.ts';
import { driverOf } from '../mounts/driver.ts';
import { GITHUB, settle, world } from './world.ts';

/**
 * W4-1b, the owner's routes. A ferret is refused on every one before a body is read; the owner's yes and no, their own ask, the pending
 * password's two ends and the recorded change page each do exactly one thing and return no value.
 */
function routed() {
  const w = world();
  const acted: unknown[] = [];
  const store = {
    promotePending: async (id: string) => {
      acted.push(['promote', id]);
      return true;
    },
    discardPending: async (id: string) => {
      acted.push(['discard', id]);
      return false;
    },
    setChangeUrl: async (id: string, url: string | null) => void acted.push(['url', id, url]),
  };
  return { w, acted, call: driverOf(passwordChangeRoutes(w.service, store as never)) };
}

describe('the password change routes', () => {
  it("should list the open requests and the running accounts, and answer one with the owner's yes", async () => {
    const { w, call } = routed();
    await w.service.ask('ferret-1', 'GitHub work');
    const listed = PasswordChangeListSchema.parse((await call('GET', '/v1/password-changes')).body);
    should(listed.cards).have.length(1);
    should(listed.running).eql([]);
    const answered = await call('POST', '/v1/password-changes/:id/answer', {
      params: { id: listed.cards[0]?.id as string },
      body: { choice: 'yes' },
    });
    should(PasswordChangeAnswerSchema.parse(answered.body)).eql({ kind: 'answered', choice: 'yes' });
    await settle(() => w.told.length > 0);
    should(w.state.promoted).equal(1);
    should(PasswordChangeListSchema.parse((await call('GET', '/v1/password-changes')).body).cards).have.length(0);
  });

  it('should refuse a bad id and a choice that is not yes or no', async () => {
    const { w, call } = routed();
    await w.service.ask('ferret-1', 'GitHub work');
    should(
      (await call('POST', '/v1/password-changes/:id/answer', { params: { id: 'nope' }, body: { choice: 'no' } }))
        .status,
    ).equal(400);
    const id = w.service.cards()[0]?.id as string;
    should(
      (await call('POST', '/v1/password-changes/:id/answer', { params: { id }, body: { choice: 'maybe' } })).status,
    ).equal(400);
    should(w.service.cards()).have.length(1);
  });

  it("should start the owner's own ask at once, behind their call", async () => {
    const { w, call } = routed();
    const started = await call('POST', '/v1/accounts/:id/password/change', {
      params: { id: GITHUB },
      body: { ferret: 'ferret-1' },
    });
    should(PasswordChangeResultSchema.parse(started.body).status).equal('started');
    await settle(() => w.audited.length > 0);
    should(w.state.promoted).equal(1);
    should((await call('POST', '/v1/accounts/:id/password/change', { params: { id: GITHUB }, body: {} })).status).equal(
      400,
    );
  });

  it('should settle a pending password and record the change page, and say only whether it acted', async () => {
    const { acted, call } = routed();
    should((await call('POST', '/v1/accounts/:id/password/pending/promote', { params: { id: GITHUB } })).body).eql({
      acted: true,
    });
    should((await call('POST', '/v1/accounts/:id/password/pending/discard', { params: { id: GITHUB } })).body).eql({
      acted: false,
    });
    await call('PUT', '/v1/accounts/:id/change-url', {
      params: { id: GITHUB },
      body: { changeUrl: 'https://github.com/settings/security' },
    });
    await call('PUT', '/v1/accounts/:id/change-url', { params: { id: GITHUB }, body: { changeUrl: null } });
    should(acted).eql([
      ['promote', GITHUB],
      ['discard', GITHUB],
      ['url', GITHUB, 'https://github.com/settings/security'],
      ['url', GITHUB, null],
    ]);
  });

  it('should refuse a change page that is not a plain https address', async () => {
    const { acted, call } = routed();
    for (const changeUrl of [
      'http://github.com/x',
      'https://u:p@github.com/x',
      'https://github.com/x#frag',
      'javascript:alert(1)',
      'github.com/x',
    ])
      should(
        (await call('PUT', '/v1/accounts/:id/change-url', { params: { id: GITHUB }, body: { changeUrl } })).status,
      ).equal(400);
    should(acted).eql([]);
  });

  it('should refuse a ferret on every route, before anything is read or done', async () => {
    const { w, acted, call } = routed();
    await w.service.ask('ferret-1', 'GitHub work');
    const standing = ferretStanding('ferret-1' as never);
    const id = w.service.cards()[0]?.id as string;
    const refused = [
      await call('GET', '/v1/password-changes', { standing }),
      await call('POST', '/v1/password-changes/:id/answer', { params: { id }, body: { choice: 'yes' }, standing }),
      await call('POST', '/v1/accounts/:id/password/change', {
        params: { id: GITHUB },
        body: { ferret: 'ferret-1' },
        standing,
      }),
      await call('POST', '/v1/accounts/:id/password/pending/promote', { params: { id: GITHUB }, standing }),
      await call('POST', '/v1/accounts/:id/password/pending/discard', { params: { id: GITHUB }, standing }),
      await call('PUT', '/v1/accounts/:id/change-url', { params: { id: GITHUB }, body: { changeUrl: null }, standing }),
    ];
    should(refused.map(each => each.status)).eql([403, 403, 403, 403, 403, 403]);
    should(acted).eql([]);
    should(w.service.cards()).have.length(1);
    should(w.calls.change).eql([]);
  });
});
