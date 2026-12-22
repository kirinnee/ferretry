import { describe, it } from 'bun:test';
import should from 'should';
import {
  type AccountIndexDocument,
  AccountIndexDocumentSchema,
  accountIndexProblems,
} from '../../../contract/routes/index.ts';
import { AccountDirectory, AccountVault, LoginStoreLock, maskRoleOf } from './lib.ts';
import { CLOCK, FakeSecretCipher, MemoryLoginIndex, MemorySecretDocuments } from './support.ts';

/**
 * KINDS OF ACCOUNT (W3-1): each kind stores and reads back; a sealed field is only ever said to exist, in the list and
 * everywhere else; a recovery code is crossed off when typed and never typed twice; changing a kind keeps all
 * existing fields sealed and preserves the account.
 */

const PRIVATE = 'tok-private-value-9f3a';
const CODES = ['aaaa-1111', 'bbbb-2222', 'cccc-3333'];

function world() {
  const index = new MemoryLoginIndex();
  const sealed = new MemorySecretDocuments();
  const cipher = new FakeSecretCipher();
  const lock = new LoginStoreLock();
  let key = 0;
  const directory = new AccountDirectory(index, sealed, cipher, CLOCK, {
    lock,
    newKey: () => `L${(++key).toString(16).toUpperCase().padStart(24, '0')}`,
  });
  const vault = new AccountVault(index, sealed, cipher, { lock, clock: CLOCK });
  return { index, sealed, directory, vault };
}

const refusal = async (work: Promise<unknown>): Promise<string | undefined> =>
  ((await work.catch((error: unknown) => error)) as { refusal?: string }).refusal;

describe('every kind is stored and read back', () => {
  it('should make a new account a login, and keep each of the five kinds the owner names', async () => {
    const { directory } = world();
    should((await directory.putAccount('A', { label: 'A' })).kind).equal('login');
    for (const kind of ['api-key', 'authenticator', 'recovery-codes', 'secure-note'] as const)
      should((await directory.putAccount(kind.toUpperCase().replace('-', '_'), { label: kind, kind })).kind).equal(
        kind,
      );
    const listed = (await directory.list()).accounts.map(account => account.kind).toSorted();
    should(listed).eql(['api-key', 'authenticator', 'login', 'recovery-codes', 'secure-note']);
    // Changing the kind changes only the kind.
    await directory.putAccount('A', { password: PRIVATE });
    const changed = await directory.putAccount('A', { kind: 'api-key' });
    should(changed.kind).equal('api-key');
    should(changed.fields.password).equal(true);
  });

  it('should let an API key live on its account beside the login', async () => {
    const { directory } = world();
    await directory.putAccount('OPENAI_WORK', {
      label: 'OpenAI work',
      username: 'me@work.example',
      password: 'a-login-password-1',
      extras: [{ label: 'API key', value: 'sk-live-0123456789', sealed: true }],
    });
    const [account] = (await directory.list()).accounts;
    should(account?.kind).equal('login');
    should(account?.fields.password).equal(true);
    should(account?.extras?.map(field => [field.label, field.sealed])).eql([['API key', true]]);
  });
});

describe('a sealed field is only said to exist', () => {
  it('should show a plain extra field and say a sealed one exists, in the list and the index, never its value', async () => {
    const { directory, index, vault } = world();
    await directory.putAccount('ACME', {
      label: 'Acme',
      extras: [
        { label: 'Region', value: 'eu-west-1', sealed: false },
        { label: 'Token', value: PRIVATE, sealed: true },
      ],
      note: { text: 'the vault is behind the door', private: true },
    });
    const list = (await directory.list()).accounts[0];
    should(list?.extras?.map(field => ({ label: field.label, sealed: field.sealed, text: field.text }))).eql([
      { label: 'Region', sealed: false, text: 'eu-west-1' },
      { label: 'Token', sealed: true, text: undefined },
    ]);
    should(list?.note).eql({ sealed: true });
    const everything = JSON.stringify([list, index.accounts]);
    should(everything).not.containEql(PRIVATE);
    should(everything).not.containEql('behind the door');
    // The values are masked wherever the daemon scrubs text, under a name per field.
    const masked = [...(await vault.values()).values()];
    should(masked).containEql(PRIVATE);
    should(masked).containEql('the vault is behind the door');
  });

  it('should keep a plain note as text and a field it is told to keep, and relabel without a new value', async () => {
    const { directory } = world();
    const made = await directory.putAccount('ACME', {
      label: 'Acme',
      extras: [{ label: 'Token', value: PRIVATE, sealed: true }],
      note: { text: 'plain words', private: false },
    });
    should(made.note).eql({ sealed: false, text: 'plain words' });
    const id = made.extras?.[0]?.id as string;
    const kept = await directory.putAccount('ACME', { extras: [{ id, label: 'API token', sealed: true }] });
    should(kept.extras?.map(field => [field.label, field.sealed])).eql([['API token', true]]);
    should(await refusal(directory.putAccount('ACME', { extras: [{ id, label: 'API token', sealed: false }] }))).equal(
      'invalid_change',
    );
    should(
      await refusal(directory.putAccount('ACME', { extras: [{ id: 'xf_00000000', label: 'Nope', sealed: true }] })),
    ).equal('no_such_field');
    should(
      await refusal(
        directory.putAccount('ACME', {
          extras: [
            { label: 'Same', value: 'one-value', sealed: false },
            { label: 'same', value: 'two-value', sealed: false },
          ],
        }),
      ),
    ).equal('invalid_change');
  });

  it('should sweep the sealed value of a field that is removed and leave an account without parts clean', async () => {
    const { directory, sealed } = world();
    await directory.putAccount('ACME', {
      label: 'Acme',
      extras: [{ label: 'Token', value: PRIVATE, sealed: true }],
      recoveryCodes: CODES,
      note: { text: 'private words', private: true },
    });
    should(Object.keys((await sealed.read())?.entries ?? {})).have.length(1 + CODES.length + 1);
    const cleared = await directory.putAccount('ACME', { extras: null, recoveryCodes: null, note: null });
    should(cleared.extras).be.undefined();
    should(cleared.recoveryCodes).be.undefined();
    should(cleared.note).be.undefined();
    should(Object.keys((await sealed.read())?.entries ?? {})).have.length(0);
  });

  it('should refuse a merge that would drop a sealed part, and name why', async () => {
    const { directory } = world();
    await directory.putAccount('KEEP', { label: 'Keep' });
    await directory.putAccount('FROM', { label: 'From', recoveryCodes: CODES });
    should(await refusal(directory.merge('KEEP', 'FROM'))).equal('merge_refused');
  });

  it('should refuse a hand-edited index that points a field at another account’s seal', () => {
    const document = {
      format: 1,
      accounts: {
        A: {
          key: `L${'1'.padStart(24, '0')}`,
          label: 'A',
          kind: 'login',
          seals: {},
          createdAt: 'x',
          updatedAt: 'x',
          extras: [{ id: 'xf_00000001', label: 'T', seal: `L${'2'.padStart(24, '0')}_EXTRA_00000001` }],
        },
      },
      signIns: {},
    } as unknown as AccountIndexDocument;
    should(accountIndexProblems(document).map(problem => problem.message)).eql(["A's extra field is not its own seal"]);
  });

  it('should name every sealed part a mask is kept under', async () => {
    const { directory, index } = world();
    await directory.putAccount('ACME', {
      label: 'Acme',
      extras: [{ label: 'Token', value: PRIVATE, sealed: true }],
      recoveryCodes: CODES,
      note: { text: 'private words', private: true },
    });
    const account = index.accounts.accounts.ACME as NonNullable<AccountIndexDocument['accounts'][string]>;
    const roles = [account.extras?.[0]?.seal, account.recoveryCodes?.[1]?.seal, account.note?.seal].map(name =>
      maskRoleOf(account, name as string),
    );
    should(roles[0]).startWith('extra:xf_');
    should(roles.slice(1)).eql(['code:1', 'note']);
  });
});

describe('recovery codes', () => {
  it('should say how many are left, and cross one off the moment it is typed, never to be typed again', async () => {
    const { directory, vault, index } = world();
    const made = await directory.putAccount('BACKUP', {
      label: 'Backup',
      kind: 'recovery-codes',
      recoveryCodes: CODES,
    });
    should(made.recoveryCodes).eql({ total: 3, left: 3 });
    should(await vault.useRecoveryCode('BACKUP')).equal(CODES[0]);
    should((await directory.list()).accounts[0]?.recoveryCodes).eql({ total: 3, left: 2 });
    should(index.accounts.accounts.BACKUP?.recoveryCodes?.[0]?.usedAt).be.a.String();
    should(await vault.useRecoveryCode('BACKUP')).equal(CODES[1]);
    should(await vault.useRecoveryCode('BACKUP')).equal(CODES[2]);
    should(await refusal(vault.useRecoveryCode('BACKUP'))).equal('no_such_field');
    should((await directory.list()).accounts[0]?.recoveryCodes).eql({ total: 3, left: 0 });
  });

  it('should never hand one code to two typings that start together', async () => {
    const { directory, vault } = world();
    await directory.putAccount('BACKUP', { label: 'Backup', recoveryCodes: CODES });
    const typed = await Promise.all([vault.useRecoveryCode('BACKUP'), vault.useRecoveryCode('BACKUP')]);
    should(new Set(typed).size).equal(2);
  });

  it('should refuse a list with a code twice, and start a replaced list fresh', async () => {
    const { directory, vault } = world();
    should(await refusal(directory.putAccount('B', { label: 'B', recoveryCodes: ['dup-code-1', 'dup-code-1'] }))).equal(
      'invalid_change',
    );
    await directory.putAccount('B', { label: 'B', recoveryCodes: CODES });
    await vault.useRecoveryCode('B');
    const replaced = await directory.putAccount('B', { recoveryCodes: ['new-code-1', 'new-code-2'] });
    should(replaced.recoveryCodes).eql({ total: 2, left: 2 });
    should(await vault.useRecoveryCode('B')).equal('new-code-1');
  });

  it('should type none from a vault that cannot cross one off, and none for an account that is not there', async () => {
    const { directory, index, sealed } = world();
    await directory.putAccount('B', { label: 'B', recoveryCodes: CODES });
    const bare = new AccountVault(index, sealed, new FakeSecretCipher());
    should(await refusal(bare.useRecoveryCode('B'))).equal('no_such_field');
    should(await refusal(world().vault.useRecoveryCode('GHOST'))).equal('unknown_login');
  });
});

describe('stored account kinds', () => {
  it('should write a kind for every new account and refuse a stored record that has none', async () => {
    const w = world();
    await w.directory.putAccount('GITHUB', { label: 'GitHub', username: 'me' });
    should(w.index.accounts.accounts.GITHUB?.kind).equal('login');
    const { kind: _kind, ...withoutKind } = w.index.accounts.accounts.GITHUB!;
    should(
      AccountIndexDocumentSchema.safeParse({
        ...w.index.accounts,
        accounts: { GITHUB: withoutKind },
      }).success,
    ).equal(false);
  });

  it('should change only the kind, drop nothing, and leave a sealed field sealed', async () => {
    const w = world();
    await w.directory.putAccount('GITHUB', { label: 'GitHub', username: 'me', password: 'github-password-1' });
    await w.directory.addSignIn('GITHUB', { place: { kind: 'site', domains: ['github.com'], match: ['github.com'] } });
    await w.directory.putAccount('TOKEN', { label: 'A token', password: 'a-lone-token-value', kind: 'api-key' });
    await w.directory.putAccount('EMPTY', { label: 'Empty' });
    await w.directory.putAccount('KEPT', { label: 'Kept', kind: 'secure-note' });
    const before = JSON.stringify(await w.sealed.read());
    await w.directory.putAccount('GITHUB', { kind: 'api-key' });
    const kinds = Object.fromEntries((await w.directory.list()).accounts.map(account => [account.id, account.kind]));
    should(kinds).eql({ GITHUB: 'api-key', TOKEN: 'api-key', EMPTY: 'login', KEPT: 'secure-note' });
    const github = (await w.directory.list()).accounts.find(account => account.id === 'GITHUB');
    should(github?.username).equal('me');
    should(github?.fields.password).equal(true);
    should(github?.signIns).have.length(1);
    should(JSON.stringify(await w.sealed.read())).equal(before);
  });

  it('should leave the stored account and its sealed fields unchanged when a kind write fails', async () => {
    const w = world();
    await w.directory.putAccount('GITHUB', { label: 'GitHub', password: 'github-password-1' });
    const before = JSON.stringify(w.index.document);
    const sealed = JSON.stringify(await w.sealed.read());
    w.index.write = async () => {
      throw new Error('disk full');
    };
    await should(w.directory.putAccount('GITHUB', { kind: 'api-key' })).be.rejectedWith('disk full');
    should(JSON.stringify(w.index.document)).equal(before);
    should(JSON.stringify(await w.sealed.read())).equal(sealed);
  });
});
