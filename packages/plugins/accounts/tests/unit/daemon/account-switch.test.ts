import { describe, it } from 'bun:test';
import { StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';
import { ownerStanding, ownerStandingWithPasskey, StandInAdmission } from '@ferretry/core-gate/contract/testing';
import { FakeSealedDocuments, FakeVault } from '@ferretry/core-vault/contract/testing';
import { ferret, testHost } from '@ferretry/kernel/testing';
import should from 'should';
import {
  accountsToUpgrade,
  accountSwitchDifferences,
  accountSwitchOf,
  announceUpgradedSwitches,
  repointAccountSwitches,
  upgradedSwitches,
  withAccountSwitch,
} from '../../../contract/account-switch.ts';
import { withAccountDefault } from '../../../contract/routes/index.ts';
import accounts from '../../../daemon/index.ts';

/**
 * THE ACCOUNT SWITCH (W1-10, owner ruling 17 Dec): Use automatically / Ask first / Never per account. Pure rules first
 * (the upgrade reading, what a rename or a merge does, what counts as a loosening), then the routes through the kernel:
 * a passkey ONLY when an account is turned to Use automatically, and never when it is turned down.
 */

describe('the account switch rules', () => {
  it('should read an account with no entry as Ask first, even when a default line names it', () => {
    const file = withAccountDefault({}, { scope: 'sites', key: 'github.com' }, 'GITHUB');
    should(accountSwitchOf(file, 'GITHUB')).equal('ask-first');
    should(accountSwitchOf(file, 'GITLAB')).equal('ask-first');
    should(accountSwitchOf(undefined, 'GITHUB')).equal('ask-first');
  });

  it('should carry an account a default line names to an explicit Use automatically, once, and leave the rest alone', () => {
    const file = withAccountSwitch(
      withAccountDefault(
        withAccountDefault({}, { scope: 'sites', key: 'github.com' }, 'GITHUB'),
        { scope: 'sites', key: 'gitlab.com' },
        'GITLAB',
      ),
      'GITLAB',
      'never',
    );
    should(accountsToUpgrade(file)).eql(['GITHUB']);
    const upgraded = upgradedSwitches(file);
    should(upgraded.switches).eql({ GITLAB: 'never', GITHUB: 'auto' });
    should(accountSwitchOf(upgraded, 'GITHUB')).equal('auto');
    should(upgradedSwitches(upgraded)).equal(upgraded);
  });

  it('should let the owner’s own entry decide, in either direction', () => {
    const file = withAccountDefault({}, { scope: 'sites', key: 'github.com' }, 'GITHUB');
    should(accountSwitchOf(withAccountSwitch(file, 'GITHUB', 'never'), 'GITHUB')).equal('never');
    should(accountSwitchOf(withAccountSwitch(file, 'GITHUB', 'ask-first'), 'GITHUB')).equal('ask-first');
    should(accountSwitchOf(withAccountSwitch({}, 'GITLAB', 'auto'), 'GITLAB')).equal('auto');
  });

  it('should keep the switches through an edit of the default lines', () => {
    const file = withAccountSwitch({}, 'GITLAB', 'never');
    const edited = withAccountDefault(file, { scope: 'sites', key: 'github.com' }, 'GITHUB');
    should(edited.switches).eql({ GITLAB: 'never' });
    should(withAccountDefault(edited, { scope: 'sites', key: 'github.com' }, null).switches).eql({ GITLAB: 'never' });
  });

  it('should count only a turn TO Use automatically as a loosening', () => {
    should(accountSwitchDifferences({}, { switches: { GITHUB: 'auto' } })).eql(['lets ferrets use GITHUB with no ask']);
    should(accountSwitchDifferences({ switches: { GITHUB: 'never' } }, { switches: { GITHUB: 'auto' } })).have.length(
      1,
    );
    should(accountSwitchDifferences({ switches: { GITHUB: 'auto' } }, { switches: { GITHUB: 'auto' } })).eql([]);
    should(accountSwitchDifferences({ switches: { GITHUB: 'auto' } }, { switches: { GITHUB: 'ask-first' } })).eql([]);
    should(accountSwitchDifferences({ switches: { GITHUB: 'auto' } }, {})).eql([]);
  });

  it('should not let a ferret flip an account to Use automatically by removing its entry or rewriting the lines', () => {
    const sites = { 'github.com': 'HOME' };
    const before = { sites, switches: { HOME: 'never' } } as const;
    // The review's probe: the same lines, no switches.
    const after = { sites };
    should(accountSwitchOf(after, 'HOME')).equal('ask-first');
    should(accountSwitchDifferences(before, after)).eql([]);
    should(accountSwitchDifferences({ sites, switches: { HOME: 'ask-first' } }, after)).eql([]);
    // A held suggestion that brings a line and no entry grants nothing either.
    should(accountSwitchDifferences({}, { sites })).eql([]);
  });

  it('should hold any loosening judged by the switch in effect, and skip only the announced upgrade', () => {
    should(
      accountSwitchDifferences({ switches: { A: 'ask-first', B: 'never' } }, { switches: { A: 'auto', B: 'auto' } }),
    ).have.length(2);
    const release = announceUpgradedSwitches(['A']);
    try {
      should(accountSwitchDifferences({}, { switches: { A: 'auto', B: 'auto' } })).eql([
        'lets ferrets use B with no ask',
      ]);
    } finally {
      release();
    }
    should(accountSwitchDifferences({}, { switches: { A: 'auto' } })).have.length(1);
  });

  it('should keep the explicit state through a rename, write a Use automatically down, and hand nothing to a new handle', () => {
    const file = { switches: { A: 'never', B: 'auto', C: 'ask-first' } } as const;
    should(repointAccountSwitches(file, [{ kind: 'rename', from: 'A', to: 'A2' }]).switches).eql({
      A2: 'never',
      B: 'auto',
      C: 'ask-first',
    });
    should(repointAccountSwitches(file, [{ kind: 'rename', from: 'B', to: 'B2' }]).switches).eql({
      A: 'never',
      B2: 'ask-first',
      C: 'ask-first',
    });
    should(repointAccountSwitches(file, [{ kind: 'fresh', handle: 'A' }]).switches).eql({ B: 'auto', C: 'ask-first' });
    should(repointAccountSwitches(file, [{ kind: 'remove', handle: 'A' }]).switches).eql({ B: 'auto', C: 'ask-first' });
    should(
      repointAccountSwitches({ switches: { A: 'never' } }, [{ kind: 'remove', handle: 'A' }]).switches,
    ).be.undefined();
  });

  it('should leave the kept account Ask first after a merge, whatever auto the other side held, and keep Never', () => {
    const merge = { kind: 'merge', keep: 'KEEP', from: 'OLD' } as const;
    // OLD(auto) -> KEEP with no entry: KEEP reads Ask first and no entry says otherwise.
    const old = repointAccountSwitches({ sites: { 'a.com': 'OLD' }, switches: { OLD: 'auto' } }, [merge]);
    should(accountSwitchOf(old, 'KEEP')).equal('ask-first');
    should(old.switches).be.undefined();
    should(repointAccountSwitches({ switches: { KEEP: 'auto', OLD: 'ask-first' } }, [merge]).switches).eql({
      KEEP: 'ask-first',
    });
    should(repointAccountSwitches({ switches: { KEEP: 'auto', OLD: 'never' } }, [merge]).switches).eql({
      KEEP: 'never',
    });
    should(repointAccountSwitches({ switches: { KEEP: 'never', OLD: 'auto' } }, [merge]).switches).eql({
      KEEP: 'never',
    });
  });
});

describe('the account switch routes', () => {
  /** `passkey`: whether the owner in this call holds a passkey. The judge applies only a passkey-backed write, as Gate's rule does. */
  const world = async () => {
    const state = { passkey: true };
    const gate = Object.assign(
      new StandInAdmission(() => (state.passkey ? ownerStandingWithPasskey() : ownerStanding())),
      {
        judgeConfigWrite: () => (state.passkey ? ('apply' as const) : ('hold' as const)),
      },
    );
    const h = await testHost({
      plugins: [accounts],
      gate,
      fakes: {
        gate: { audit: async () => undefined },
        vault: new FakeVault(),
        asks: new StubAsksV2Store().view('accounts'),
        sealed: new FakeSealedDocuments(),
      },
    });
    // The rule service reads its file once after start; turning an account down ends its rule, so it must be loaded.
    await h.runJob('accounts.sign-in-rules');
    for (const [id, site] of [
      ['GITHUB', 'github.com'],
      ['GITLAB', 'gitlab.com'],
    ] as const) {
      await h.request('PUT', `/v1/accounts/${id}`, { body: { label: id } });
      await h.request('POST', `/v1/accounts/${id}/sign-ins`, {
        body: { place: { kind: 'site', domains: [site], match: [site] } },
      });
    }
    const read = async () =>
      (await h.request('GET', '/v1/accounts/switches')).json<{ switches: Record<string, string> }>().switches;
    const put = async (id: string, value: string) =>
      await h.request('PUT', `/v1/accounts/${id}/switch`, { body: { switch: value } });
    return { h, state, read, put };
  };

  it('should start every account on Ask first', async () => {
    const { read } = await world();
    should(await read()).eql({ GITHUB: 'ask-first', GITLAB: 'ask-first' });
  });

  it('should refuse a ferret before the body is read, changing nothing', async () => {
    // The kernel's own gate stand-in treats `as: ferret` as a ferret; the world's owner-only gate would not.
    const h = await testHost({
      plugins: [accounts],
      fakes: {
        gate: { audit: async () => undefined },
        vault: new FakeVault(),
        asks: new StubAsksV2Store().view('accounts'),
        sealed: new FakeSealedDocuments(),
      },
    });
    const refused = await h.request('PUT', '/v1/accounts/GITHUB/switch', { body: 'nonsense', as: ferret('F1') });
    should(refused.status).equal(403);
    should(refused.json<{ code: string }>().code).equal('owner_only');
    should(h.state('accounts').files.size).equal(0);
  });

  it('should refuse a bare write of Use automatically (W1-12): it is the account’s rule and its one passkey, never a switch write', async () => {
    const { put, read } = await world();
    const refused = await put('GITHUB', 'auto');
    should(refused.status).equal(409);
    should(refused.json<{ code: string }>().code).equal('rule_required');
    should(refused.json<{ error: string }>().error).containEql('needs your passkey on its sign-in');
    should(await read()).eql({ GITHUB: 'ask-first', GITLAB: 'ask-first' });
  });

  it('should never ask a passkey to turn an account down: Ask first and Never work at the machine', async () => {
    const { put, read, state } = await world();
    state.passkey = false;
    should((await put('GITHUB', 'never')).status).equal(200);
    should((await put('GITLAB', 'never')).status).equal(200);
    should(await read()).eql({ GITHUB: 'never', GITLAB: 'never' });
    should((await put('GITHUB', 'ask-first')).status).equal(200);
    should(await read()).eql({ GITHUB: 'ask-first', GITLAB: 'never' });
    // And from Never back up is no switch write either.
    should((await put('GITLAB', 'auto')).status).equal(409);
  });

  it('should upgrade an account the owner already marked always-use ONCE, with no new passkey, and never read a later line as auto', async () => {
    const { h, put, read, state } = await world();
    const line = async (key: string, account: string) =>
      await h.request('PUT', '/v1/accounts/defaults', { body: { scope: 'sites', key, account } });
    should((await line('github.com', 'GITHUB')).status).equal(200);
    // A line grants nothing by itself: until the upgrade runs the account reads Ask first.
    should(await read()).eql({ GITHUB: 'ask-first', GITLAB: 'ask-first' });
    state.passkey = false;
    await h.runJob('accounts.switch-upgrade');
    // The upgrade wrote the owner's earlier proof as an entry of its own: nothing is asked and nothing is held. An entry
    // with no rule behind it reads Ask first, and the app is told what turns it on (the passkey on the sign-in).
    should(await read()).eql({ GITHUB: 'ask-first', GITLAB: 'ask-first' });
    const note = (await h.request('GET', '/v1/accounts/switches')).json<{ paused?: Record<string, string> }>().paused;
    should(note?.['GITHUB']).containEql('needs your passkey');
    state.passkey = true;
    // It is one-time: a line added later is never turned into auto, even after another boot step.
    should((await line('gitlab.com', 'GITLAB')).status).equal(200);
    await h.runJob('accounts.switch-upgrade');
    should(await read()).eql({ GITHUB: 'ask-first', GITLAB: 'ask-first' });
    // Turning it down is free and stays down although the line still names it.
    state.passkey = false;
    should((await put('GITHUB', 'ask-first')).status).equal(200);
    should(await read()).eql({ GITHUB: 'ask-first', GITLAB: 'ask-first' });
  });

  it('should keep Never and Ask first through a rename, and never hand a switch to a renamed account by a moved line', async () => {
    const { h, put, read } = await world();
    await put('GITHUB', 'never');
    await put('GITLAB', 'ask-first');
    await h.request('PUT', '/v1/accounts/defaults', { body: { scope: 'sites', key: 'gitlab.com', account: 'GITLAB' } });
    should((await h.request('POST', '/v1/accounts/GITHUB/rename', { body: { to: 'GITHUB_HOME' } })).status).equal(200);
    should((await h.request('POST', '/v1/accounts/GITLAB/rename', { body: { to: 'GITLAB_HOME' } })).status).equal(200);
    should(await read()).eql({ GITHUB_HOME: 'never', GITLAB_HOME: 'ask-first' });
  });

  it('should keep Never on the kept account after a merge, and refuse an account that is not there', async () => {
    const { h, put, read } = await world();
    await put('GITLAB', 'never');
    const merged = await h.request('POST', '/v1/accounts/GITHUB/merge', { body: { from: 'GITLAB' } });
    should(merged.status).equal(200);
    should((await read()).GITHUB).equal('never');
    should((await put('NOPE', 'never')).status).equal(404);
  });
});
