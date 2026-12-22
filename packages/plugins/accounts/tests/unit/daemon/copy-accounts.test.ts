import { describe, it } from 'bun:test';
import { type CloneSealer, CloneAccountsRefused } from '@ferretry/core-vault/contract';
import should from 'should';
import type { Place } from '../../../contract/routes/index.ts';
import { AccountsClone } from '../../../daemon/lib/copy-accounts.ts';
import { AccountVault, LoginEntryError, LoginStoreLock } from './lib.ts';
import { pasteable, sshWorld } from '../ssh-keys/world.ts';
import {
  CLOCK,
  daemonOver,
  FakeSecretCipher,
  MemoryLoginIndex,
  MemorySecretDocuments,
  plantSeed,
  SEED,
} from './support.ts';

/**
 * COPY ACCOUNTS TO ANOTHER MACHINE (W4-4b), Accounts' half: what travels, what never does, create-only filing, and the one
 * sealer. The Vault's key exchange is proved in the Vault's own tests; here the sealer is a stand-in that records the bytes.
 */

const site = (...domains: string[]): Place => ({ kind: 'site', domains, match: [] });
const PASSWORD = 'hunter2-hunter2';

function machine() {
  const index = new MemoryLoginIndex();
  const sealed = new MemorySecretDocuments();
  let key = 0;
  let signIn = 0;
  const daemon = daemonOver(index, sealed, {
    newKey: () => `L${(++key).toString(16).toUpperCase().padStart(24, '0')}`,
    newSignInId: () => `si_${(++signIn).toString(16).padStart(16, '0')}`,
  });
  const clone = new AccountsClone({ directory: daemon.directory, vault: daemon.vault });
  return { ...daemon, index, sealed, clone };
}

/** A sealer that keeps what it was given and "seals" it to the same bytes: enough to carry a part between two stand-ins. */
function sealer() {
  const seen: Uint8Array[] = [];
  const stand: CloneSealer = {
    seal: async bytes => {
      seen.push(bytes);
      return { nonce: 'n', ciphertext: 'c' };
    },
  };
  return { stand, seen };
}

const refusal = async (work: Promise<unknown>): Promise<string | undefined> =>
  ((await work.catch((error: unknown) => error)) as CloneAccountsRefused).refusal;

async function source() {
  const w = machine();
  await w.directory.putAccount('GITHUB', {
    label: 'GitHub',
    username: 'kirin',
    password: PASSWORD,
    tags: ['work'],
    favourite: true,
    extras: [
      { label: 'Org', value: 'durian', sealed: false },
      { label: 'PIN', value: '4321', sealed: true },
    ],
    recoveryCodes: ['aaaa-1111', 'bbbb-2222', 'cccc-3333'],
    note: { text: 'private note', private: true },
  });
  await w.directory.addSignIn('GITHUB', { place: site('github.com') });
  await w.directory.addSignIn('GITHUB', { place: { kind: 'terminal', tool: 'sudo', host: 'kirin-box' } });
  await w.directory.addFactor('GITHUB', { kind: 'sms', label: 'Phone', endsWith: '42' });
  await w.directory.addFactor('GITHUB', { kind: 'email', label: 'Mail', to: 'k***@example.com' });
  await w.directory.addFactor('GITHUB', { kind: 'push', label: 'Okta', app: 'okta-verify' });
  await w.directory.addFactor('GITHUB', { kind: 'security-key', label: 'Yubikey' });
  await plantSeed(w.directory, 'GITHUB', SEED, 'Authenticator');
  return w;
}

/** The part a source sealed, read back the way the target is handed it. */
async function carried(w: Awaited<ReturnType<typeof source>>, seeds: boolean, ids = ['GITHUB']) {
  const s = sealer();
  await w.clone.seal({ ids, seeds }, s.stand);
  return s.seen[0] as Uint8Array;
}

describe('copying accounts to another machine', () => {
  it('seals only through the sealer it was handed, once, and answers its ciphertext', async () => {
    const w = await source();
    const s = sealer();

    const sealed = await w.clone.seal({ ids: ['GITHUB'], seeds: false }, s.stand);

    should(sealed).deepEqual({ nonce: 'n', ciphertext: 'c' });
    should(s.seen).have.length(1);
  });

  it('carries name, username, password, sites, extras, unused codes, note, tags and the keys, and files them create-only', async () => {
    const w = await source();
    const t = machine();

    const filed = await t.clone.file(await carried(w, false), { ids: ['GITHUB'], seeds: false });

    should(filed).deepEqual({ imported: ['GITHUB'], skipped: [] });
    const there = await t.vault.copyOut(['GITHUB'], false);
    const here = await w.vault.copyOut(['GITHUB'], false);
    // The terminal place stayed behind (it names the source machine); everything else is the same.
    should(there.accounts[0]?.places).deepEqual([site('github.com')]);
    should({ ...there.accounts[0], places: [] }).deepEqual({ ...here.accounts[0], places: [] });
    should(there.accounts[0]?.password).equal(PASSWORD);
    should(there.accounts[0]?.recoveryCodes).have.length(3);
  });

  it('leaves a 2FA seed behind unless its own tick was on, and brings it when it was', async () => {
    const w = await source();
    const without = machine();
    const withSeed = machine();

    await without.clone.file(await carried(w, false), { ids: ['GITHUB'], seeds: false });
    await withSeed.clone.file(await carried(w, true), { ids: ['GITHUB'], seeds: true });

    const none = (await without.vault.copyOut(['GITHUB'], true)).accounts[0]?.factors;
    const some = (await withSeed.vault.copyOut(['GITHUB'], true)).accounts[0]?.factors;
    should(none?.find(factor => factor.kind === 'totp')).not.have.property('seed');
    should(some?.find(factor => factor.kind === 'totp')).have.property('seed');
    should(none?.find(factor => factor.kind === 'sms')).deepEqual({ kind: 'sms', label: 'Phone', endsWith: '42' });
    should(none?.map(factor => factor.kind)).containDeep(['email', 'push', 'security-key']);
  });

  it('puts no seed in the sealed bytes when the tick was off', async () => {
    const w = await source();

    const text = new TextDecoder().decode(await carried(w, false));

    should(text).not.containEql(SEED);
    should(text).containEql(PASSWORD);
  });

  it('leaves recovery codes already crossed off behind: crossing one off on one machine never crosses it off on the other', async () => {
    const w = await source();
    // The vault that types a code is the one built with the lock and clock a cross-off needs.
    const typing = new AccountVault(w.index, w.sealed, new FakeSecretCipher(), {
      lock: new LoginStoreLock(),
      clock: CLOCK,
    });
    await typing.useRecoveryCode('GITHUB');
    const t = machine();

    await t.clone.file(await carried(w, false), { ids: ['GITHUB'], seeds: false });

    should((await t.vault.copyOut(['GITHUB'], false)).accounts[0]?.recoveryCodes).deepEqual(['bbbb-2222', 'cccc-3333']);
    // And the source still holds the ones it kept.
    should((await w.vault.copyOut(['GITHUB'], false)).accounts[0]?.recoveryCodes).have.length(2);
  });

  it('skips an account already held at the same site and username, untouched, and lists it', async () => {
    const w = await source();
    const t = machine();
    await t.directory.putAccount('MY_GH', { label: 'Mine', username: 'KIRIN', password: 'other-password-1' });
    await t.directory.addSignIn('MY_GH', { place: site('github.com') });
    const before = JSON.stringify(await t.directory.listAll());

    const filed = await t.clone.file(await carried(w, false), { ids: ['GITHUB'], seeds: false });

    should(filed).deepEqual({ imported: [], skipped: [{ id: 'GITHUB', as: 'MY_GH', why: 'already-here' }] });
    should(JSON.stringify(await t.directory.listAll())).equal(before);
    should((await t.vault.copyOut(['MY_GH'], false)).accounts[0]?.password).equal('other-password-1');
  });

  it('never overwrites a handle it holds for another account: the copy takes a free one', async () => {
    const w = await source();
    const t = machine();
    await t.directory.putAccount('GITHUB', {
      label: 'Different',
      username: 'someone-else',
      password: 'other-password-1',
    });
    await t.directory.addSignIn('GITHUB', { place: site('gitlab.com') });

    const filed = await t.clone.file(await carried(w, false), { ids: ['GITHUB'], seeds: false });

    should(filed.imported).deepEqual(['GITHUB_2']);
    should((await t.vault.copyOut(['GITHUB'], false)).accounts[0]?.password).equal('other-password-1');
    should((await t.vault.copyOut(['GITHUB_2'], false)).accounts[0]?.password).equal(PASSWORD);
  });

  it('refuses an account that does not exist on the source, in its own sentence, and seals nothing', async () => {
    const w = await source();
    const s = sealer();

    should(await refusal(w.clone.seal({ ids: ['GITHUB', 'NOPE'], seeds: false }, s.stand))).equal('unknown_account');
    should(s.seen).have.length(0);
  });

  it('refuses a part that does not read, and one that is not the accounts the bundle names; files nothing', async () => {
    const w = await source();
    const t = machine();
    const part = await carried(w, false);

    should(await refusal(t.clone.file(new TextEncoder().encode('not json'), { ids: ['GITHUB'], seeds: false }))).equal(
      'accounts_refused',
    );
    should(await refusal(t.clone.file(part, { ids: ['OTHER'], seeds: false }))).equal('accounts_refused');
    should(await refusal(t.clone.file(part, { ids: ['GITHUB'], seeds: true }))).equal('accounts_refused');
    should((await t.directory.listAll()).accounts).have.length(0);
  });

  it('refuses an account whose value was lost, and lets a failure that is not a refusal through', async () => {
    const w = await source();
    await w.sealed.write({ format: 1, cipher: 'FAKE-REVERSED', entries: {} } as never);
    const s = sealer();

    should(await refusal(w.clone.seal({ ids: ['GITHUB'], seeds: false }, s.stand))).equal('accounts_refused');
    should(s.seen).have.length(0);
    const broken = new AccountsClone({
      directory: w.directory,
      vault: {
        copyOut: async () => {
          throw new TypeError('boom');
        },
      } as never,
    });
    const thrown = await broken.seal({ ids: ['GITHUB'], seeds: false }, s.stand).catch((error: unknown) => error);
    should(thrown).be.instanceOf(TypeError);
  });

  it('answers a store that refuses the filing with a refusal that says nothing was copied, and lets other failures through', async () => {
    const w = await source();
    const part = await carried(w, false);
    const refusing = new AccountsClone({
      directory: {
        transact: async () => {
          throw new LoginEntryError('invalid_change', 'the store is full');
        },
      } as never,
    });
    const crashing = new AccountsClone({
      directory: {
        transact: async () => {
          throw new TypeError('boom');
        },
      } as never,
    });

    should(await refusal(refusing.file(part, { ids: ['GITHUB'], seeds: false }))).equal('accounts_refused');
    should(await crashing.file(part, { ids: ['GITHUB'], seeds: false }).catch((error: unknown) => error)).be.instanceOf(
      TypeError,
    );
  });

  it('refuses to copy out when this machine cannot open values', async () => {
    const w = machine();
    const closed = new AccountsClone({ directory: w.directory });

    should(await refusal(closed.seal({ ids: ['X'], seeds: false }, sealer().stand))).equal('accounts_refused');
  });

  it('arrives with no switch entry and no history, use log or recipe', async () => {
    const w = await source();
    const t = machine();

    await t.clone.file(await carried(w, false), { ids: ['GITHUB'], seeds: false });

    const [account] = (await t.directory.listAll()).accounts;
    should(account).not.have.property('history');
    should(account).not.have.property('uses');
    should((await t.directory.listAll()).signIns.every(signIn => signIn.recipe === undefined)).equal(true);
  });

  // BLOCKER 4 of the review of #4121: duplicates are judged against what the target held BEFORE this import, and "no username" is no match.
  describe('accounts at one site', () => {
    async function twoAt(github: { one?: string; two?: string }) {
      const w = machine();
      for (const [id, username] of [
        ['ONE', github.one],
        ['TWO', github.two],
      ] as const) {
        await w.directory.putAccount(id, {
          label: id,
          kind: 'api-key',
          password: `${id}-secret-value`,
          ...(username === undefined ? {} : { username }),
        });
        await w.directory.addSignIn(id, { place: site('github.com') });
      }
      return w;
    }
    const ask = { ids: ['ONE', 'TWO'], seeds: false };

    it('copies two picked accounts with no username at one site to an empty machine: both arrive', async () => {
      const w = await twoAt({});
      const t = machine();

      const filed = await t.clone.file(await carried(w, false, ask.ids), ask);

      should(filed).deepEqual({ imported: ['ONE', 'TWO'], skipped: [] });
      should((await t.vault.copyOut(['TWO'], false)).accounts[0]?.password).equal('TWO-secret-value');
    });

    it('copies two picked accounts with the same username at one site: both arrive', async () => {
      const w = await twoAt({ one: 'kirin', two: 'Kirin' });
      const t = machine();

      const filed = await t.clone.file(await carried(w, false, ask.ids), ask);

      should(filed).deepEqual({ imported: ['ONE', 'TWO'], skipped: [] });
    });

    it('still skips an account the target held BEFORE this import at the same site and username', async () => {
      const w = await twoAt({ one: 'kirin', two: 'someone' });
      const t = machine();
      await t.directory.putAccount('MINE', { label: 'Mine', username: 'kirin', password: 'other-password-1' });
      await t.directory.addSignIn('MINE', { place: site('github.com') });

      const filed = await t.clone.file(await carried(w, false, ask.ids), ask);

      should(filed).deepEqual({ imported: ['TWO'], skipped: [{ id: 'ONE', as: 'MINE', why: 'already-here' }] });
    });

    it('does not take two missing usernames for a match with an account the target already held', async () => {
      const w = await twoAt({});
      const t = machine();
      await t.directory.putAccount('OLD', { label: 'Old', kind: 'api-key', password: 'old-secret-value-1' });
      await t.directory.addSignIn('OLD', { place: site('github.com') });

      const filed = await t.clone.file(await carried(w, false, ask.ids), ask);

      should(filed.skipped).deepEqual([]);
      should(filed.imported).deepEqual(['ONE', 'TWO']);
    });

    it('gives a second account with a taken handle the next free one (_2) and keeps its own value', async () => {
      const w = await twoAt({});
      const t = machine();
      await t.directory.putAccount('ONE', { label: 'Other', username: 'x', password: 'other-password-1' });
      await t.directory.addSignIn('ONE', { place: site('gitlab.com') });

      const filed = await t.clone.file(await carried(w, false, ask.ids), ask);

      should(filed.imported).deepEqual(['ONE_2', 'TWO']);
      should((await t.vault.copyOut(['ONE_2'], false)).accounts[0]?.password).equal('ONE-secret-value');
    });
  });

  // SSH key accounts and Git accounts (train 20): a private key is never copied, silently or otherwise.
  describe('an SSH key account', () => {
    async function withKeys() {
      const world = sshWorld();
      await world.directory.putAccount('DEPLOY', { label: 'Deploy box', kind: 'ssh-key' });
      await world.keys.putKey('DEPLOY', { privateKey: pasteable().privateKey });
      await world.directory.putAccount('GITHUB', { label: 'GitHub', username: 'kirin', password: PASSWORD });
      const clone = new AccountsClone({ directory: world.directory, vault: world.vault });
      return { world, clone };
    }
    const sentence = async (work: Promise<unknown>): Promise<string> =>
      ((await work.catch((error: unknown) => error)) as Error).message;

    it('is refused by name with a true sentence, and nothing is sealed', async () => {
      const { clone } = await withKeys();
      const s = sealer();

      const work = clone.seal({ ids: ['DEPLOY'], seeds: true }, s.stand);

      should(await refusal(work.catch((error: unknown) => Promise.reject(error)))).equal('accounts_refused');
      const said = await sentence(clone.seal({ ids: ['DEPLOY'], seeds: true }, s.stand));
      should(said).containEql('DEPLOY');
      should(said).containEql('SSH key');
      should(said).containEql('private key never leaves');
      should(s.seen).have.length(0);
    });

    it('refuses the whole copy when it is one of several picked, and no byte of the key is sealed', async () => {
      const { clone } = await withKeys();
      const s = sealer();

      should(await refusal(clone.seal({ ids: ['GITHUB', 'DEPLOY'], seeds: false }, s.stand))).equal('accounts_refused');
      should(s.seen).have.length(0);
    });

    it('is refused even before a key is added to it', async () => {
      const world = sshWorld();
      await world.directory.putAccount('EMPTY', { label: 'Empty', kind: 'ssh-key' });
      const clone = new AccountsClone({ directory: world.directory, vault: world.vault });

      should(await refusal(clone.seal({ ids: ['EMPTY'], seeds: false }, sealer().stand))).equal('accounts_refused');
    });

    it('is refused on arrival too, whoever sealed the part: nothing is filed', async () => {
      const w = await source();
      const t = machine();
      const part = JSON.parse(new TextDecoder().decode(await carried(w, false))) as { accounts: { kind: string }[] };
      part.accounts[0]!.kind = 'ssh-key';

      const said = await sentence(
        t.clone.file(new TextEncoder().encode(JSON.stringify(part)), { ids: ['GITHUB'], seeds: false }),
      );

      should(said).containEql('GITHUB');
      should(said).containEql('SSH key');
      should((await t.directory.listAll()).accounts).have.length(0);
    });
  });
});
