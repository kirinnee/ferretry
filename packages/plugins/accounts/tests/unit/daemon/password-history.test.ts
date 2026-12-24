import { describe, it } from 'bun:test';
import should from 'should';
import { MAX_PASSWORD_HISTORY, MAX_USES, type Place } from '../../../contract/routes/index.ts';
import type { Rng } from '../../../daemon/lib/generator.ts';
import { maskRoleOf } from '../../../daemon/lib/account-vault.ts';
import { AccountDirectory } from '../../../daemon/lib/accounts.ts';
import { CLOCK, CountingSealed, daemonOver, FakeSecretCipher, MemoryLoginIndex } from './support.ts';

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
    should(maskRoleOf(account, account.history?.[0]?.seal as string)).equal('history');
    should(maskRoleOf(account, account.seals.password as string)).equal('password');
    const masked = await w.vault.values();
    // GENERIC: no account handle and no position in the name an agent can read through the marker.
    const names = [...masked.keys()].filter(name => masked.get(name) === 'a-1');
    should(names).have.length(1);
    should(names[0]).match(/^login:history:[0-9a-f]{12}$/u);
    should(names[0]).not.match(/GITHUB|:0$/u);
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
    should(answer.length).equal(8);
    should(w.index.accounts.accounts.GITHUB?.history).be.undefined();
  });

  it('should draw from the injected RNG and turn a site rule that cannot be met into a refusal', async () => {
    const w = world(zero);
    await w.directory.putAccount('GITHUB', GITHUB);
    await w.directory.generatePassword('GITHUB', { style: 'pin', length: 8 });
    should(await w.vault.fill('GITHUB', 'password', 0)).equal('00000000');
    const refused = (await w.directory
      .generatePassword('GITHUB', { style: 'pin', rules: 'allowed: lower' })
      .catch((error: unknown) => error)) as { refusal?: string };
    should(refused.refusal).equal('invalid_change');
    should(await w.vault.fill('GITHUB', 'password', 0)).equal('00000000');
  });

  it('should refuse a site minimum above what a saved password holds, keeping the current seal', async () => {
    const w = world(zero);
    await w.directory.putAccount('GITHUB', GITHUB);
    await w.directory.generatePassword('GITHUB', { style: 'pin', length: 8 });
    const before = JSON.stringify(w.index.accounts);
    const entries = await w.entries();
    for (const rules of ['minlength: 1025', 'minlength: 9999', 'minlength: 10000', `minlength: ${'9'.repeat(100)}`]) {
      const refused = (await w.directory
        .generatePassword('GITHUB', { style: 'random', rules })
        .catch((error: unknown) => error)) as { refusal?: string; message?: string };
      should(refused.refusal).equal('invalid_change');
      should(String(refused.message)).match(/more than 1024 characters/u);
      should(JSON.stringify(w.index.accounts)).equal(before);
      should(await w.entries()).eql(entries);
    }
    should(await w.vault.fill('GITHUB', 'password', 0)).equal('00000000');
  });

  it('should make at most 1024 characters when a site minimum is exactly the limit', async () => {
    const w = world();
    await w.directory.putAccount('GITHUB', GITHUB);
    const made = await w.directory.generatePassword('GITHUB', { style: 'random', rules: 'minlength: 1024' });
    should(made.length).equal(1024);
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

describe('merge keeps the source history', () => {
  async function two() {
    const w = world();
    await w.directory.putAccount('KEEP', { label: 'Keep', password: 'keep-pw-0001' });
    await w.directory.putAccount('FROM', { label: 'From', password: 'from-pw-0001' });
    return w;
  }
  const same = 'same-pw-value';

  it('should carry the source history under the destination key, newest within the cap, and open to the old values', async () => {
    const w = await two();
    // Both end on the SAME current password (a merge needs that); each has its own older ones.
    for (const id of ['KEEP', 'FROM'])
      for (const value of [`${id}-old-pw-1`, `${id}-old-pw-2`, same])
        await w.directory.putAccount(id, { password: value });
    const fromHistory = w.index.accounts.accounts.FROM?.history ?? [];
    should(fromHistory.length).be.above(0);
    await w.directory.merge('KEEP', 'FROM');
    const keep = w.index.accounts.accounts.KEEP;
    const kept = keep?.history ?? [];
    should(kept.length).equal(6);
    for (const entry of kept) should(entry.seal.startsWith(keep?.key as string)).be.true();
    const opened = [...(await w.vault.values()).values()];
    for (const value of [
      'from-pw-0001',
      'FROM-old-pw-1',
      'FROM-old-pw-2',
      'keep-pw-0001',
      'KEEP-old-pw-1',
      'KEEP-old-pw-2',
    ])
      should(opened).containEql(value);
    // Nothing of the source is left behind.
    const keepKey = keep?.key as string;
    should((await w.entries()).every(name => name.startsWith(keepKey))).be.true();
  });

  it('should keep only the newest 10 when both histories together are longer, sweeping what is dropped', async () => {
    const w = await two();
    for (const id of ['KEEP', 'FROM'])
      for (let n = 0; n < 8; n += 1)
        await w.directory.putAccount(id, { password: `${id}-old-${String(n).padStart(2, '0')}-pw` });
    for (const id of ['KEEP', 'FROM']) await w.directory.putAccount(id, { password: same });
    const total =
      (w.index.accounts.accounts.KEEP?.history?.length ?? 0) + (w.index.accounts.accounts.FROM?.history?.length ?? 0);
    should(total).be.above(MAX_PASSWORD_HISTORY);
    await w.directory.merge('KEEP', 'FROM');
    const keep = w.index.accounts.accounts.KEEP;
    should(keep?.history).have.length(MAX_PASSWORD_HISTORY);
    // current + 10 history, no orphan.
    should(await w.entries()).have.length(MAX_PASSWORD_HISTORY + 1);
  });

  it('should merge the uses of both accounts, oldest first and the newest 200 kept', async () => {
    const w = await two();
    for (const id of ['KEEP', 'FROM']) await w.directory.putAccount(id, { password: same });
    const stamp = (id: string, n: number, by: string) => ({
      by,
      where: `${id.toLowerCase()}.example`,
      at: `2026-10-${String(10 + n).padStart(2, '0')}T09:00:00.000Z`,
    });
    const keep = w.index.accounts.accounts.KEEP;
    const from = w.index.accounts.accounts.FROM;
    if (keep === undefined || from === undefined) throw new Error('no accounts');
    w.index.accounts.accounts.KEEP = { ...keep, uses: [stamp('KEEP', 1, 'a'), stamp('KEEP', 3, 'c')] };
    w.index.accounts.accounts.FROM = { ...from, uses: [stamp('FROM', 2, 'b')] };
    await w.directory.merge('KEEP', 'FROM');
    should((await w.directory.historyOf('KEEP')).uses.map(use => use.by)).eql(['c', 'b', 'a']);
  });

  it('should refuse the merge with a sentence, changing nothing, when this daemon cannot move sealed values', async () => {
    const index = new MemoryLoginIndex();
    const sealed = new CountingSealed();
    const bare = daemonOver(index, sealed, {});
    const directory = new AccountDirectory(index, sealed, new FakeSecretCipher(), CLOCK, {
      hostName: 'studio-box.local',
    });
    await bare.directory.putAccount('KEEP', { label: 'Keep', password: same });
    await bare.directory.putAccount('FROM', { label: 'From', password: same });
    await bare.directory.putAccount('FROM', { password: 'from-old-pw-1' });
    await bare.directory.putAccount('FROM', { password: same });
    const before = JSON.stringify(index.document);
    const refused = (await directory.merge('KEEP', 'FROM').catch((error: unknown) => error)) as {
      refusal?: string;
      message?: string;
    };
    should(refused.refusal).equal('merge_refused');
    should(refused.message).match(/cannot (compare|move) sealed values/u);
    should(JSON.stringify(index.document)).equal(before);
  });
});

describe('a PIN is held to the same floor as any saved password', () => {
  it('should make an 8 digit PIN, keep it as the old one when replaced, and mask both the current and the historical one', async () => {
    const w = world();
    await w.directory.putAccount('BANK', { label: 'Bank', password: 'first-pw-value' });
    await w.directory.generatePassword('BANK', { style: 'pin' });
    const first = await w.vault.fill('BANK', 'password', 0);
    should(first).match(/^\d{8}$/u);
    await w.directory.generatePassword('BANK', { style: 'pin' });
    const masked = [...(await w.vault.values()).values()];
    should(masked).containEql(first);
    should(masked.filter(value => /^\d+$/u.test(value)).every(value => value.length >= 8)).be.true();
  });

  it('should refuse a site whose field is too short for a masked value, before anything is replaced', async () => {
    const w = world();
    await w.directory.putAccount('BANK', { label: 'Bank', password: 'first-pw-value' });
    const refused = (await w.directory
      .generatePassword('BANK', { style: 'pin', maxlength: 6 })
      .catch((error: unknown) => error)) as { refusal?: string; message?: string };
    should(refused.refusal).equal('invalid_change');
    should(refused.message).match(/fewer than 8/u);
    should(await w.vault.fill('BANK', 'password', 0)).equal('first-pw-value');
    should(w.index.accounts.accounts.BANK?.history).be.undefined();
  });
});

describe('a password typed by hand at a place with no sign-in', () => {
  it('should record one use by account and place, names only, and keep updatedAt', async () => {
    const w = world();
    await w.directory.putAccount('GITHUB', { ...GITHUB, password: 'pw-value-123' });
    const before = w.index.accounts.accounts.GITHUB?.updatedAt;
    await w.directory.usedPassword('GITHUB', { by: 'you', where: 'other.example' });
    await w.directory.usedPassword('NOPE', { by: 'you', where: 'other.example' });
    should((await w.directory.historyOf('GITHUB')).uses).eql([
      { by: 'you', where: 'other.example', at: '2026-10-31T09:00:00.000Z' },
    ]);
    should(w.index.accounts.accounts.GITHUB?.updatedAt).equal(before);
  });
});
