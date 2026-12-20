import { describe, it } from 'bun:test';
import should from 'should';
import { MAX_PASSWORD_HISTORY, MAX_USES, type Place } from '../../../contract/routes/index.ts';
import type { Rng } from '../../../daemon/lib/generator.ts';
import { maskRoleOf } from '../../../daemon/lib/accounts.ts';
import { CountingSealed, daemonOver, MemoryLoginIndex } from './support.ts';

/**
 * W4-1a: a replaced password goes to history (sealed, the last 10), a generated one is made in the daemon and never
 * returned, and the uses of an account are names and times only (the last 200).
 */

const site = (...domains: string[]): Place => ({ kind: 'site', domains, match: domains });

function world(rng?: Rng) {
  const index = new MemoryLoginIndex();
  const sealed = new CountingSealed();
  let key = 0;
  let name = 0;
  const daemon = daemonOver(index, sealed, {
    newKey: () => `L${(++key).toString(16).toUpperCase().padStart(24, '0')}`,
    newSealedName: (accountKey, role) =>
      `${accountKey}_${role.toUpperCase()}_${(++name).toString(16).toUpperCase().padStart(8, '0')}`,
    newSignInId: () => 'si_0000000000000001',
    ...(rng === undefined ? {} : { rng }),
  });
  const entries = async () => Object.keys((await sealed.read())?.entries ?? {});
  return { index, sealed, entries, ...daemon };
}

const GITHUB = { label: 'GitHub' };

describe('history', () => {
  it('should move the old seal to history when a password is replaced, and open to the old value there', async () => {
    const w = world();
    await w.directory.putAccount('GITHUB', { ...GITHUB, password: 'first-pw' });
    const before = w.index.accounts.accounts.GITHUB?.seals.password as string;
    const summary = await w.directory.putAccount('GITHUB', { password: 'second-pw' });
    const record = w.index.accounts.accounts.GITHUB;
    should(record?.history).eql([{ seal: before, replacedAt: '2026-10-31T09:00:00.000Z' }]);
    should(record?.seals.password).not.equal(before);
    should(summary.history).eql({ kept: 1, lastChangedAt: '2026-10-31T09:00:00.000Z' });
    should(await w.entries()).containEql(before);
    should(await w.vault.fill('GITHUB', 'password', 0)).equal('second-pw');
  });

  it('should keep no history for a first password, a removed one, or the same value typed again', async () => {
    const w = world();
    const first = await w.directory.putAccount('GITHUB', { ...GITHUB, password: 'same' });
    should(first.history).be.undefined();
    await w.directory.putAccount('GITHUB', { password: 'same' });
    should(w.index.accounts.accounts.GITHUB?.history).be.undefined();
    await w.directory.putAccount('GITHUB', { password: null });
    should(w.index.accounts.accounts.GITHUB?.history).be.undefined();
    await w.directory.putAccount('GITHUB', { password: 'again' });
    should(w.index.accounts.accounts.GITHUB?.history).be.undefined();
  });

  it('should drop the 11th oldest AND delete its seal, so nothing is orphaned', async () => {
    const w = world();
    await w.directory.putAccount('GITHUB', { ...GITHUB, password: 'pw-0' });
    const firstSeal = w.index.accounts.accounts.GITHUB?.seals.password as string;
    for (let n = 1; n <= MAX_PASSWORD_HISTORY; n += 1) await w.directory.putAccount('GITHUB', { password: `pw-${n}` });
    should(w.index.accounts.accounts.GITHUB?.history).have.length(MAX_PASSWORD_HISTORY);
    should(await w.entries()).containEql(firstSeal);
    await w.directory.putAccount('GITHUB', { password: 'pw-11' });
    const record = w.index.accounts.accounts.GITHUB;
    should(record?.history).have.length(MAX_PASSWORD_HISTORY);
    should(record?.history?.some(old => old.seal === firstSeal)).be.false();
    const kept = new Set([record?.seals.password, ...(record?.history ?? []).map(old => old.seal)]);
    should(new Set(await w.entries())).eql(kept);
  });

  it('should show the owner when each old password was replaced, newest first, and no value', async () => {
    const w = world();
    await w.directory.putAccount('GITHUB', { ...GITHUB, password: 'a-1' });
    await w.directory.putAccount('GITHUB', { password: 'a-2' });
    await w.directory.putAccount('GITHUB', { password: 'a-3' });
    const view = await w.directory.historyOf('GITHUB');
    should(view.passwords).have.length(2);
    should(JSON.stringify(view)).not.match(/a-[123]/u);
    should(await w.directory.historyOf('GITHUB').catch(() => 0)).not.equal(0);
    should(
      ((await w.directory.historyOf('NOPE').catch((error: unknown) => error)) as { refusal?: string }).refusal,
    ).equal('unknown_login');
  });

  it('should keep a history seal masked under its own name, never as the password', async () => {
    const w = world();
    await w.directory.putAccount('GITHUB', { ...GITHUB, password: 'a-1' });
    await w.directory.putAccount('GITHUB', { password: 'a-2' });
    const account = w.index.accounts.accounts.GITHUB;
    if (account === undefined) throw new Error('no account');
    should(maskRoleOf(account, account.history?.[0]?.seal as string)).equal('history:0');
    should(maskRoleOf(account, account.seals.password as string)).equal('password');
    const masked = await w.vault.values();
    should(masked.get(`login:GITHUB:history:0`)).equal('a-1');
    should(masked.get(`login:GITHUB:password`)).equal('a-2');
  });

  it('should leave an account written before history reading as having none', async () => {
    const w = world();
    await w.directory.putAccount('GITHUB', { ...GITHUB, password: 'pw' });
    should(w.index.accounts.accounts.GITHUB?.history).be.undefined();
    should((await w.directory.historyOf('GITHUB')).passwords).eql([]);
  });
});

describe('uses', () => {
  async function signedIn() {
    const w = world();
    await w.directory.putAccount('GITHUB', { ...GITHUB, password: 'pw' });
    const { id } = await w.directory.addSignIn('GITHUB', { place: site('github.com') });
    return { ...w, signIn: id };
  }
  const seen = (by?: string) => ({
    at: 'github.com',
    surface: 'page' as const,
    identity: '0123456789abcdef',
    ...(by === undefined ? {} : { by }),
  });

  it('should keep who, where and when for a typed password, and nothing for a look that is not a typing', async () => {
    const w = await signedIn();
    await w.directory.observeSignIn(w.signIn, seen('you'));
    await w.directory.observeSignIn(w.signIn, seen());
    await w.directory.observeSignIn(w.signIn, seen('F-session-1'));
    const uses = (await w.directory.historyOf('GITHUB')).uses;
    should(uses).eql([
      { by: 'F-session-1', where: 'github.com', at: '2026-10-31T09:00:00.000Z' },
      { by: 'you', where: 'github.com', at: '2026-10-31T09:00:00.000Z' },
    ]);
    should(JSON.stringify(uses)).not.match(/pw/u);
  });

  it('should cap the uses at 200, dropping the oldest', async () => {
    const w = await signedIn();
    for (let n = 0; n < MAX_USES + 5; n += 1) await w.directory.observeSignIn(w.signIn, seen(`F${n}`));
    const uses = (await w.directory.historyOf('GITHUB')).uses;
    should(uses).have.length(MAX_USES);
    should(uses[0]?.by).equal(`F${MAX_USES + 4}`);
    should(uses.at(-1)?.by).equal('F5');
  });

  it('should ignore a use at a place the sign-in does not have, and keep updatedAt', async () => {
    const w = await signedIn();
    const before = w.index.accounts.accounts.GITHUB?.updatedAt;
    await w.directory.observeSignIn(w.signIn, { ...seen('you'), at: 'elsewhere.example' });
    should((await w.directory.historyOf('GITHUB')).uses).eql([]);
    await w.directory.observeSignIn(w.signIn, seen('you'));
    should(w.index.accounts.accounts.GITHUB?.updatedAt).equal(before);
  });

  it('should ignore a use when the sign-in has no account left to name', async () => {
    const w = await signedIn();
    await w.directory.observeSignIn('si_ffffffffffffffff', seen('you'));
    should((await w.directory.historyOf('GITHUB')).uses).eql([]);
  });
});

describe('generate', () => {
  /** An RNG that answers 0 always: the first character of every set. */
  const zero: Rng = { below: () => 0 };

  it('should seal the made value as the current password, keep the old, and answer only its length', async () => {
    const w = world();
    await w.directory.putAccount('GITHUB', { ...GITHUB, password: 'old-pw' });
    const answer = await w.directory.generatePassword('GITHUB', { style: 'random' });
    should(answer).eql({ account: 'GITHUB', style: 'random', length: 24, ruleApplied: false, keptOld: true });
    const made = await w.vault.fill('GITHUB', 'password', 0);
    should(made).have.length(24);
    should(made).not.equal('old-pw');
    should(JSON.stringify(answer)).not.containEql(made);
    should(w.index.accounts.accounts.GITHUB?.history).have.length(1);
    should(JSON.stringify(w.index.accounts)).not.containEql(made);
  });

  it('should make the first password of an account that had none, with nothing to keep', async () => {
    const w = world();
    await w.directory.putAccount('GITHUB', GITHUB);
    const answer = await w.directory.generatePassword('GITHUB', { style: 'pin' });
    should(answer.keptOld).be.false();
    should(answer.length).equal(6);
    should(w.index.accounts.accounts.GITHUB?.history).be.undefined();
  });

  it('should draw from the injected RNG and turn a site rule that cannot be met into a refusal', async () => {
    const w = world(zero);
    await w.directory.putAccount('GITHUB', GITHUB);
    await w.directory.generatePassword('GITHUB', { style: 'pin', length: 4 });
    should(await w.vault.fill('GITHUB', 'password', 0)).equal('0000');
    const refused = (await w.directory
      .generatePassword('GITHUB', { style: 'pin', rules: 'allowed: lower' })
      .catch((error: unknown) => error)) as { refusal?: string };
    should(refused.refusal).equal('invalid_change');
    should(await w.vault.fill('GITHUB', 'password', 0)).equal('0000');
  });

  it('should refuse an account that is not there, changing nothing', async () => {
    const w = world();
    const refused = (await w.directory
      .generatePassword('NOPE', { style: 'random' })
      .catch((error: unknown) => error)) as { refusal?: string };
    should(refused.refusal).equal('unknown_login');
  });

  it('should rethrow what is not a refusal of the site rules', async () => {
    const w = world({
      below: () => {
        throw new Error('rng broke');
      },
    });
    await w.directory.putAccount('GITHUB', GITHUB);
    should(
      ((await w.directory.generatePassword('GITHUB', { style: 'random' }).catch((e: unknown) => e)) as Error).message,
    ).equal('rng broke');
  });
});
