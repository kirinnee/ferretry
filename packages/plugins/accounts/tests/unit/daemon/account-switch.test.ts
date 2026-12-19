import { describe, it } from 'bun:test';
import { StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';
import { ownerStanding, ownerStandingWithPasskey, StandInAdmission } from '@ferretry/core-gate/contract/testing';
import { FakeSealedDocuments, FakeVault } from '@ferretry/core-vault/contract/testing';
import { ferret, testHost } from '@ferretry/kernel/testing';
import should from 'should';
import {
  accountCodesHereOf,
  accountsToUpgrade,
  accountSwitchDifferences,
  accountSwitchOf,
  announceUpgradedSwitches,
  repointAccountSwitches,
  upgradedSwitches,
  withAccountCodesHere,
  withAccountSwitch,
} from '../../../contract/account-switch.ts';
import { codesAreMadeHere, TotpParametersSchema, withAccountDefault } from '../../../contract/routes/index.ts';
import accounts from '../../../daemon/index.ts';
import manifest from '../../../manifest.ts';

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

describe('the "codes made here" pin', () => {
  it('should read as on only beside Use automatically, so a pin left in the file never outlives its switch', () => {
    const on = withAccountCodesHere(withAccountSwitch({}, 'GITHUB', 'auto'), 'GITHUB', true);
    should(accountCodesHereOf(on, 'GITHUB')).be.true();
    should(accountCodesHereOf({ codesHere: { GITHUB: true } }, 'GITHUB')).be.false();
    should(accountCodesHereOf({ switches: { GITHUB: 'never' }, codesHere: { GITHUB: true } }, 'GITHUB')).be.false();
    should(accountCodesHereOf(undefined, 'GITHUB')).be.false();
  });

  it('should drop the pin when the switch is turned down, and leave no empty map behind', () => {
    const on = withAccountCodesHere(withAccountSwitch({}, 'GITHUB', 'auto'), 'GITHUB', true);
    should(withAccountSwitch(on, 'GITHUB', 'ask-first').codesHere).be.undefined();
    should(withAccountCodesHere(on, 'GITHUB', false).codesHere).be.undefined();
    // Every switch change starts the pin off: turning Use automatically on never carries a pin in with it.
    should(withAccountSwitch(on, 'GITHUB', 'auto').codesHere).be.undefined();
  });

  it('should never let a pin planted under Ask first come alive on the switch’s own proof', () => {
    // The review's probe: the pin is written while the account is on Ask first, then the owner turns Use automatically on.
    const planted = { codesHere: { HOME: true } } as const;
    // (a) The raw pin appearing is the codes loosening, whatever the switch reads.
    should(accountSwitchDifferences({}, planted)).eql(['lets ferrets finish a sign-in to HOME with codes made here']);
    should(
      accountSwitchDifferences({ switches: { HOME: 'never' } }, { switches: { HOME: 'never' }, ...planted }),
    ).have.length(1);
    // A pin that was already there is not a new loosening; a pin that goes is none.
    should(accountSwitchDifferences(planted, planted)).eql([]);
    should(accountSwitchDifferences(planted, {})).eql([]);
    // (b) Turning the switch on drops the planted pin, so the switch's proof carries only the switch.
    const turned = withAccountSwitch(planted, 'HOME', 'auto');
    should(accountCodesHereOf(turned, 'HOME')).be.false();
    should(accountSwitchDifferences(planted, turned)).eql(['lets ferrets use HOME with no ask']);
    // Another handle's pin is left alone.
    should(withAccountSwitch({ codesHere: { HOME: true, WORK: true } }, 'HOME', 'auto').codesHere).eql({ WORK: true });
  });

  it('should count turning the pin on as a loosening, and nothing that narrows or leaves it as it was', () => {
    const auto = { switches: { GITHUB: 'auto' } } as const;
    const on = { ...auto, codesHere: { GITHUB: true } } as const;
    should(accountSwitchDifferences(auto, on)).eql(['lets ferrets finish a sign-in to GITHUB with codes made here']);
    should(accountSwitchDifferences(on, on)).eql([]);
    should(accountSwitchDifferences(on, auto)).eql([]);
    // A pin written by hand beside a switch that is not auto reads as off, so it loosens nothing.
    // It is counted all the same as a RAW entry that appears, so it cannot ride in on a later switch proof.
    should(accountSwitchDifferences({}, { codesHere: { GITHUB: true } })).have.length(1);
    // Both at once are two loosenings, each named.
    should(accountSwitchDifferences({}, on)).have.length(2);
  });

  it('should never hand the pin to another handle: a rename or a merge drops it, and a defaults edit keeps it', () => {
    const file = { switches: { A: 'auto', B: 'auto' }, codesHere: { A: true, B: true } } as const;
    should(repointAccountSwitches(file, [{ kind: 'rename', from: 'A', to: 'A2' }]).codesHere).eql({ B: true });
    should(repointAccountSwitches(file, [{ kind: 'merge', keep: 'A', from: 'B' }]).codesHere).be.undefined();
    should(repointAccountSwitches(file, [{ kind: 'remove', handle: 'B' }]).codesHere).eql({ A: true });
    should(withAccountDefault(file, { scope: 'sites', key: 'github.com' }, 'A').codesHere).eql({ A: true, B: true });
  });

  it('should say the one-factor warning exactly when the machine holds the password AND a code seed', () => {
    const key = (automatic: boolean) =>
      ({
        id: 'tf_0123456789ab',
        kind: 'totp',
        label: 'Authenticator app',
        addedAt: '2026-01-01T00:00:00.000Z',
        addedBy: 'owner',
        automatic,
        ...(automatic ? { params: TotpParametersSchema.parse({}) } : {}),
      }) as const;
    should(codesAreMadeHere({ fields: { password: true }, factors: [key(true)] })).be.true();
    should(codesAreMadeHere({ fields: { password: true }, factors: [key(false)] })).be.false();
    should(codesAreMadeHere({ fields: { password: false }, factors: [key(true)] })).be.false();
    should(codesAreMadeHere({ fields: { password: true }, factors: [] })).be.false();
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
    const readCodes = async () =>
      (await h.request('GET', '/v1/accounts/switches')).json<{ codesHere: Record<string, boolean> }>().codesHere;
    const putCodes = async (id: string, on: boolean) =>
      await h.request('PUT', `/v1/accounts/${id}/switch`, { body: { codesHere: on } });
    /** Gives GITHUB a code seed the way the index holds one (the sealed value itself is not needed to read the pin). */
    const keepSeed = (id: string) => {
      const files = h.state('accounts');
      const def = manifest.data.state.find(each => each.name === 'accounts');
      if (def === undefined) throw new Error('Accounts declares no index');
      const index = JSON.parse(files.raw(def) ?? '{}') as {
        accounts: Record<string, { key: string; factors?: unknown[] }>;
      };
      const account = index.accounts[id];
      if (account === undefined) throw new Error(`no account ${id}`);
      account.factors = [
        {
          id: 'tf_0123456789ab',
          kind: 'totp',
          label: 'Authenticator app',
          seal: `${account.key}_TOTP_00000000`,
          params: TotpParametersSchema.parse({}),
          addedAt: '2026-01-01T00:00:00.000Z',
          addedBy: 'owner',
        },
      ];
      files.plant(def, JSON.stringify(index));
    };
    const put = async (id: string, value: string) =>
      await h.request('PUT', `/v1/accounts/${id}/switch`, { body: { switch: value } });
    return { h, state, read, put, readCodes, putCodes, keepSeed };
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

  it('should turn an account to Use automatically on the owner’s passkey, and say so on the next read', async () => {
    const { put, read } = await world();
    const set = await put('GITHUB', 'auto');
    should(set.status).equal(200);
    should(set.json<{ switches: unknown }>().switches).eql({ GITHUB: 'auto', GITLAB: 'ask-first' });
    should(await read()).eql({ GITHUB: 'auto', GITLAB: 'ask-first' });
  });

  it('should refuse Use automatically from the machine itself (no passkey to prove), in words that say to use the app', async () => {
    const { put, read, state } = await world();
    state.passkey = false;
    const refused = await put('GITHUB', 'auto');
    should(refused.status).equal(403);
    should(refused.json<{ error: string }>().error).containEql('using an account automatically needs a passkey');
    should(await read()).eql({ GITHUB: 'ask-first', GITLAB: 'ask-first' });
  });

  it('should never ask a passkey to turn an account down: Ask first and Never work at the machine', async () => {
    const { put, read, state } = await world();
    should((await put('GITHUB', 'auto')).status).equal(200);
    state.passkey = false;
    should((await put('GITHUB', 'never')).status).equal(200);
    should((await put('GITLAB', 'never')).status).equal(200);
    should(await read()).eql({ GITHUB: 'never', GITLAB: 'never' });
    should((await put('GITHUB', 'ask-first')).status).equal(200);
    should(await read()).eql({ GITHUB: 'ask-first', GITLAB: 'never' });
  });

  it('should not ask again for an account already on Use automatically, and a turn from Never back up asks the passkey', async () => {
    const { put, state } = await world();
    should((await put('GITHUB', 'auto')).status).equal(200);
    state.passkey = false;
    should((await put('GITHUB', 'auto')).status).equal(200);
    should((await put('GITHUB', 'never')).status).equal(200);
    should((await put('GITHUB', 'auto')).status).equal(403);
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
    // The upgrade wrote the owner's earlier proof as an entry of its own: nothing is asked and nothing is held.
    should(await read()).eql({ GITHUB: 'auto', GITLAB: 'ask-first' });
    state.passkey = true;
    // It is one-time: a line added later is never turned into auto, even after another boot step.
    should((await line('gitlab.com', 'GITLAB')).status).equal(200);
    await h.runJob('accounts.switch-upgrade');
    should(await read()).eql({ GITHUB: 'auto', GITLAB: 'ask-first' });
    // Turning it down is free and stays down although the line still names it.
    state.passkey = false;
    should((await put('GITHUB', 'ask-first')).status).equal(200);
    should(await read()).eql({ GITHUB: 'ask-first', GITLAB: 'ask-first' });
  });

  it('should keep the explicit state through a rename, and never give auto to a renamed account by a moved line', async () => {
    const { h, put, read } = await world();
    await put('GITHUB', 'never');
    await put('GITLAB', 'auto');
    await h.request('PUT', '/v1/accounts/defaults', { body: { scope: 'sites', key: 'gitlab.com', account: 'GITLAB' } });
    should((await h.request('POST', '/v1/accounts/GITHUB/rename', { body: { to: 'GITHUB_HOME' } })).status).equal(200);
    should((await h.request('POST', '/v1/accounts/GITLAB/rename', { body: { to: 'GITLAB_HOME' } })).status).equal(200);
    should(await read()).eql({ GITHUB_HOME: 'never', GITLAB_HOME: 'ask-first' });
  });

  it('should leave the kept account Ask first after a merge of an account that was Use automatically', async () => {
    const { h, put, read } = await world();
    await put('GITLAB', 'auto');
    const merged = await h.request('POST', '/v1/accounts/GITHUB/merge', { body: { from: 'GITLAB' } });
    should(merged.status).equal(200);
    should((await read()).GITHUB).equal('ask-first');
  });

  it('should pause Use automatically on a rename and refuse an account that is not there', async () => {
    const { h, put, read } = await world();
    await put('GITHUB', 'never');
    await put('GITLAB', 'auto');
    should((await h.request('POST', '/v1/accounts/GITHUB/rename', { body: { to: 'GITHUB_HOME' } })).status).equal(200);
    should((await h.request('POST', '/v1/accounts/GITLAB/rename', { body: { to: 'GITLAB_HOME' } })).status).equal(200);
    should(await read()).eql({ GITHUB_HOME: 'never', GITLAB_HOME: 'ask-first' });
    should((await put('NOPE', 'never')).status).equal(404);
  });

  it('should start every account with codes not made here', async () => {
    const { readCodes } = await world();
    should(await readCodes()).eql({ GITHUB: false, GITLAB: false });
  });

  it('should refuse codes made here for an account with no code seed, and for one that is not on Use automatically', async () => {
    const { put, putCodes, readCodes, keepSeed } = await world();
    await put('GITLAB', 'auto');
    const noSeed = await putCodes('GITLAB', true);
    should(noSeed.status).equal(409);
    should(noSeed.json<{ code: string }>().code).equal('no-seed');
    keepSeed('GITHUB');
    const notAuto = await putCodes('GITHUB', true);
    should(notAuto.status).equal(409);
    should(notAuto.json<{ code: string }>().code).equal('not-automatic');
    should(await readCodes()).eql({ GITHUB: false, GITLAB: false });
    should((await putCodes('NOPE', true)).status).equal(404);
  });

  it('should turn codes made here on only with the owner’s passkey, in its own proof, and off without one', async () => {
    const { put, putCodes, readCodes, keepSeed, state } = await world();
    keepSeed('GITHUB');
    should((await put('GITHUB', 'auto')).status).equal(200);
    state.passkey = false;
    const refused = await putCodes('GITHUB', true);
    should(refused.status).equal(403);
    should(refused.json<{ error: string }>().error).containEql('making codes here for an account needs a passkey');
    should(await readCodes()).eql({ GITHUB: false, GITLAB: false });
    state.passkey = true;
    const set = await putCodes('GITHUB', true);
    should(set.status).equal(200);
    should(set.json<{ codesHere: unknown }>().codesHere).eql({ GITHUB: true, GITLAB: false });
    // Already on: nothing changes, so nothing is asked. Turning it off never asks.
    state.passkey = false;
    should((await putCodes('GITHUB', true)).status).equal(200);
    should((await putCodes('GITHUB', false)).status).equal(200);
    should(await readCodes()).eql({ GITHUB: false, GITLAB: false });
  });

  it('should drop codes made here when the account is turned down, and not bring it back with Use automatically', async () => {
    const { put, putCodes, readCodes, keepSeed } = await world();
    keepSeed('GITHUB');
    await put('GITHUB', 'auto');
    await putCodes('GITHUB', true);
    should((await put('GITHUB', 'ask-first')).status).equal(200);
    should(await readCodes()).eql({ GITHUB: false, GITLAB: false });
    await put('GITHUB', 'auto');
    should(await readCodes()).eql({ GITHUB: false, GITLAB: false });
  });

  it('should drop a pin planted under Ask first when Use automatically is turned on, so it is not in effect', async () => {
    const { h, put, readCodes, keepSeed } = await world();
    keepSeed('GITHUB');
    // The agent's write: the pin lands while GITHUB is on Ask first, where it reads as off.
    h.setConfig('accounts.yaml', { codesHere: { GITHUB: true } });
    should(await readCodes()).eql({ GITHUB: false, GITLAB: false });
    should((await put('GITHUB', 'auto')).status).equal(200);
    should(await readCodes()).eql({ GITHUB: false, GITLAB: false });
  });

  it('should clear an inert planted pin when the owner turns codes made here off', async () => {
    const { h, putCodes, readCodes } = await world();
    h.setConfig('accounts.yaml', { codesHere: { GITHUB: true } });
    // Removing a line nobody wrote answers the file as the daemon reads it, so it shows the raw pin.
    const rawPin = async () =>
      (
        await h.request('PUT', '/v1/accounts/defaults', {
          body: { scope: 'sites', key: 'none.example', account: null },
        })
      ).json<{ defaults: { codesHere?: unknown } }>().defaults.codesHere;
    should(await rawPin()).eql({ GITHUB: true });
    should(await readCodes()).eql({ GITHUB: false, GITLAB: false });
    should((await putCodes('GITHUB', false)).status).equal(200);
    should(await rawPin()).be.undefined();
  });

  it('should refuse a body that changes nothing', async () => {
    const { h } = await world();
    should((await h.request('PUT', '/v1/accounts/GITHUB/switch', { body: {} })).status).equal(400);
  });
});
