import { describe, it } from 'bun:test';
import { StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';
import { FakeSealedDocuments, FakeVault } from '@ferretry/core-vault/contract/testing';
import { ownerStanding } from '@ferretry/core-gate/contract/testing';
import type { ApiError, CallContext } from '@ferretry/kernel/contract';
import { ferret, owner, testArrival, testHost } from '@ferretry/kernel/testing';
import should from 'should';
import {
  accountHintsFor,
  normalisedTag,
  PutAccountRequestSchema,
  searchAccounts,
} from '../../../contract/routes/index.ts';
import accounts from '../../../daemon/index.ts';
import { AccountDefaultsNotWritten } from '../../../daemon/adapters/kernel-defaults-writer.ts';
import { accountRoutes } from '../../../daemon/routes/accounts.ts';
import { AccountsSavedLogins } from '../../../daemon/lib/saved-logins-hook.ts';
import {
  AccountDefaults,
  AccountDefaultsFileBroken,
  AccountDirectory,
  AccountSwitchArchived,
  AccountVault,
  type AccountDefaultsWriter,
  type LoginDirectory,
  LoginStoreLock,
} from './lib.ts';
import { CLOCK, FakeSecretCipher, MemoryLoginIndex, MemorySecretDocuments } from './support.ts';
import type { AccountDefaultsFile } from '../../../contract/routes/index.ts';

/**
 * TAGS, FAVOURITES, ARCHIVE AND SEARCH (W3-1 part 2): tags and a favourite persist and are never a ferret's; a search reads
 * names, labels, tags, kinds and hosts and never shows a value; archive takes an account away from every ferret-facing
 * reader (the hint, a fill, a recovery code, the switch) and unarchive returns it to Ask first.
 */

const SECRET = 'sk-live-never-shown-0123';
const CODES = ['aaaa-1111', 'bbbb-2222', 'cccc-3333'];

function world() {
  const index = new MemoryLoginIndex();
  const sealed = new MemorySecretDocuments();
  const cipher = new FakeSecretCipher();
  const lock = new LoginStoreLock();
  const directory = new AccountDirectory(index, sealed, cipher, CLOCK, { lock });
  const vault = new AccountVault(index, sealed, cipher, { lock, clock: CLOCK });
  return { directory, vault };
}

const refusal = async (work: Promise<unknown>): Promise<string | undefined> =>
  ((await work.catch((error: unknown) => error)) as { refusal?: string }).refusal;

const host = async () =>
  await testHost({
    plugins: [accounts],
    fakes: {
      gate: { audit: async () => undefined },
      vault: new FakeVault(),
      asks: new StubAsksV2Store().view('accounts'),
      sealed: new FakeSealedDocuments(),
    },
  });

describe('tags and favourites', () => {
  it('should keep tags (one spelling each) and a favourite across reads, and clear them with null / false', async () => {
    const { directory } = world();
    const first = await directory.putAccount('ACME', { label: 'Acme', tags: ['  Work ', 'work   Ops', 'Billing'] });
    should(first.tags).eql(['work', 'work ops', 'billing']);
    const made = await directory.putAccount('ACME', { favourite: true });
    should(made.tags).eql(['work', 'work ops', 'billing']);
    const [read] = (await directory.list()).accounts;
    should(read?.favourite).equal(true);
    should(read?.tags).have.length(3);
    // A write that names neither keeps both.
    await directory.putAccount('ACME', { label: 'Acme 2' });
    should((await directory.list()).accounts[0]?.favourite).equal(true);
    should((await directory.list()).accounts[0]?.tags).have.length(3);
    const cleared = await directory.putAccount('ACME', { tags: null, favourite: false });
    should(cleared.tags).be.undefined();
    should(cleared.favourite).be.undefined();
  });

  it('should normalise a tag and refuse a repeat, too many and an empty one at the edge', () => {
    should(normalisedTag('  Work   Ops ')).equal('work ops');
    should(PutAccountRequestSchema.safeParse({ tags: ['Work', ' work '] }).success).be.false();
    should(
      PutAccountRequestSchema.safeParse({ tags: Array.from({ length: 13 }, (_, n) => `t${String(n)}`) }).success,
    ).be.false();
    should(PutAccountRequestSchema.safeParse({ tags: [' '] }).success).be.false();
    should(PutAccountRequestSchema.parse({ tags: ['  Work '] }).tags).eql(['work']);
  });
});

describe('search', () => {
  it('should find by name, label, tag, kind and host, and never show or match a value, a username or a note', async () => {
    const { directory } = world();
    await directory.putAccount('OPENAI', {
      label: 'OpenAI work',
      username: 'secret-username',
      kind: 'api-key',
      tags: ['ai'],
      password: SECRET,
      note: { text: 'a plain note about quokkas', private: false },
      extras: [{ label: 'Org ID', value: 'org-visible-1', sealed: false }],
    });
    await directory.addSignIn('OPENAI', { place: { kind: 'site', domains: ['platform.openai.com'], match: [] } });
    await directory.putAccount('GITHUB', { label: 'GitHub', tags: ['dev'] });
    const list = await directory.list();
    const found = (query: string) => searchAccounts(list, query).map(account => account.id);
    should(found('openai')).eql(['OPENAI']);
    should(found('OPENAI WORK')).eql(['OPENAI']);
    should(found('ai')).containEql('OPENAI');
    should(found('api-key')).eql(['OPENAI']);
    should(found('platform.openai')).eql(['OPENAI']);
    should(found('org id')).eql(['OPENAI']);
    should(found('dev')).eql(['GITHUB']);
    should(found('')).have.length(2);
    // What is only a value, a username, a note or a field's text is not searched.
    should(found(SECRET)).eql([]);
    should(found('secret-username')).eql([]);
    should(found('quokkas')).eql([]);
    should(found('org-visible-1')).eql([]);
    // And what a search answers is the owner's summaries: no sealed value anywhere in it.
    should(JSON.stringify(searchAccounts(list, 'openai'))).not.containEql(SECRET);
  });

  it('should answer through the owner list route with ?q=, and never a value', async () => {
    const h = await host();
    await h.request('PUT', '/v1/accounts/OPENAI', {
      body: {
        label: 'OpenAI',
        password: SECRET,
        tags: ['ai'],
        extras: [{ label: 'Key', value: SECRET, sealed: true }],
      },
    });
    await h.request('PUT', '/v1/accounts/GITHUB', { body: { label: 'GitHub' } });
    const byTag = await h.request('GET', '/v1/accounts', { query: { q: 'ai' } });
    should(byTag.json<{ accounts: { id: string }[] }>().accounts.map(account => account.id)).eql(['OPENAI']);
    should(byTag.body).not.containEql(SECRET);
    const byValue = await h.request('GET', '/v1/accounts', { query: { q: SECRET } });
    should(byValue.json<{ accounts: unknown[] }>().accounts).eql([]);
    should(byValue.body).not.containEql(SECRET);
  });
});

describe('archive', () => {
  it('should hide an archived account from every ferret-facing reader and keep it on the owner’s full list', async () => {
    const { directory, vault } = world();
    await directory.putAccount('HOME', {
      label: 'Home',
      username: 'me',
      password: SECRET,
      recoveryCodes: CODES,
    });
    await directory.addSignIn('HOME', { place: { kind: 'site', domains: ['home.example'], match: ['home.example'] } });
    should(accountHintsFor('home.example', await directory.list())).have.length(1);

    const archived = await directory.archive('HOME');
    should(archived.archived).equal(true);
    // The default listing: the account and its sign-in are gone, so a hint, a rule and the tree never see them.
    const active = await directory.list();
    should(active.accounts).eql([]);
    should(active.signIns).eql([]);
    should(accountHintsFor('home.example', active)).eql([]);
    // The owner's full list still holds it, marked.
    const all = await directory.listAll();
    should(all.accounts.map(account => [account.id, account.archived])).eql([['HOME', true]]);
    should(all.signIns).have.length(1);
    // A fill and a recovery code are refused by name, whoever asks.
    should(await refusal(vault.fill('HOME', 'password', 0))).equal('account_archived');
    should(await refusal(vault.fill('HOME', 'username', 0))).equal('account_archived');
    should(await refusal(vault.useRecoveryCode('HOME'))).equal('account_archived');
    // Masking still knows its value: archiving never un-masks a secret.
    should([...(await vault.values()).values()]).containEql(SECRET);
    // Archiving twice is the same answer, and a change of the account keeps it archived.
    should((await directory.archive('HOME')).archived).equal(true);
    should((await directory.putAccount('HOME', { tags: ['old'] })).archived).equal(true);

    const back = await directory.unarchive('HOME');
    should(back.archived).be.undefined();
    should((await directory.list()).accounts).have.length(1);
    should(await vault.fill('HOME', 'password', 0)).equal(SECRET);
  });

  it('should read an archived account as Never, refuse to set its switch, and step a Use automatically down to Ask first', async () => {
    const { directory } = world();
    await directory.putAccount('HOME', { label: 'Home' });
    await directory.putAccount('WORK', { label: 'Work' });
    const state = { file: { switches: { HOME: 'auto', WORK: 'auto' } } as AccountDefaultsFile };
    const writer: AccountDefaultsWriter = {
      amend: async edit => {
        state.file = edit(state.file);
      },
    };
    const defaults = new AccountDefaults({
      inEffect: () => state.file,
      writer,
      listing: async () => await directory.list(),
      archived: async () =>
        new Set((await directory.listAll()).accounts.filter(each => each.archived === true).map(each => each.id)),
    });
    // Use automatically is a live rule in this model (W1-12); the file entry alone grants nothing.
    const live = new Set<string>(['HOME', 'WORK']);
    defaults.bindRules({
      state: account => (live.has(account) ? { kind: 'auto', codes: false } : undefined),
      retire: async account => {
        live.delete(account);
      },
    });
    should(await defaults.switchOf('HOME')).equal('auto');

    // Archive: the switch is stepped down first, and the account reads Never whatever the file says.
    await defaults.stepDown('HOME');
    await directory.archive('HOME');
    should(await defaults.switchOf('HOME')).equal('never');
    should(state.file.switches?.HOME).equal('ask-first');
    should((await defaults.switches()).switches).eql({ WORK: 'auto', HOME: 'never' });
    should(await defaults.setSwitch('HOME', 'ask-first').catch((error: unknown) => error)).be.instanceOf(
      AccountSwitchArchived,
    );
    // A hand edit back to auto while archived still reads Never.
    state.file = { switches: { HOME: 'auto', WORK: 'auto' } };
    should(await defaults.switchOf('HOME')).equal('never');

    // Unarchive: stepped down again, so it returns to Ask first and automatic is the owner's passkey act, not a side effect.
    await defaults.stepDown('HOME');
    await directory.unarchive('HOME');
    should(await defaults.switchOf('HOME')).equal('ask-first');
    should(await defaults.switchOf('WORK')).equal('auto');
    // A Never the owner chose is never loosened by the step down.
    state.file = { switches: { HOME: 'never' } };
    await defaults.stepDown('HOME');
    should(state.file.switches?.HOME).equal('never');
  });

  it('should archive and unarchive over the wire, hide it from the default list and the ferret hint, and be the owner’s alone', async () => {
    const h = await host();
    await h.request('PUT', '/v1/accounts/HOME', { body: { label: 'Home', password: SECRET, tags: ['home'] } });
    await h.request('POST', '/v1/accounts/HOME/sign-ins', {
      body: { place: { kind: 'site', domains: ['home.example'], match: ['home.example'] } },
    });
    const ids = async (query: Record<string, string> = {}) =>
      (await h.request('GET', '/v1/accounts', { query })).json<{ accounts: { id: string; archived?: true }[] }>()
        .accounts;
    const hints = async () =>
      (await h.request('GET', '/v1/accounts/hint', { query: { site: 'home.example' }, as: ferret('F1') })).json<{
        hints: unknown[];
      }>().hints;
    should(await hints()).have.length(1);

    should((await h.request('POST', '/v1/accounts/HOME/archive', { as: ferret('F1') })).status).equal(403);
    should((await h.request('POST', '/v1/accounts/HOME/archive', { body: {} })).status).equal(200);
    should(await ids()).eql([]);
    should((await ids({ archived: 'include' })).map(each => [each.id, each.archived])).eql([['HOME', true]]);
    should((await ids({ archived: 'only' })).map(each => each.id)).eql(['HOME']);
    should(await hints()).eql([]);
    // The ferret's own listing of switches reads it as Never.
    const switches = await h.request('GET', '/v1/accounts/switches');
    should(switches.json<{ switches: Record<string, string> }>().switches.HOME).equal('never');
    const refused = await h.request('PUT', '/v1/accounts/HOME/switch', { body: { switch: 'ask-first' } });
    should(refused.status).equal(409);

    // The standing rules load at boot; unarchive must end the account's rule, so it needs them loaded.
    await h.runJob('accounts.sign-in-rules');
    should((await h.request('POST', '/v1/accounts/HOME/unarchive', { body: {} })).status).equal(200);
    should((await ids()).map(each => each.id)).eql(['HOME']);
    should(await hints()).have.length(1);
    should(
      (await h.request('GET', '/v1/accounts/switches')).json<{ switches: Record<string, string> }>().switches.HOME,
    ).equal('ask-first');
    should(await ids({ archived: 'only' })).eql([]);
  });
});

describe('recovery codes: add, and replace all', () => {
  it('should add codes keeping what is saved and crossed off, and replace all only when told to', async () => {
    const { directory, vault } = world();
    await directory.putAccount('BACKUP', { label: 'Backup', recoveryCodes: CODES });
    await vault.useRecoveryCode('BACKUP');
    const added = await directory.putAccount('BACKUP', { addRecoveryCodes: ['dddd-4444', 'eeee-5555'] });
    should(added.recoveryCodes).eql({ total: 5, left: 4 });
    should(await vault.useRecoveryCode('BACKUP')).equal(CODES[1]);
    // Replacing all forgets which were used: every new code starts unused.
    const replaced = await directory.putAccount('BACKUP', { recoveryCodes: ['ffff-6666', 'gggg-7777'] });
    should(replaced.recoveryCodes).eql({ total: 2, left: 2 });
    // The two are never mixed, a repeat is refused and the list has a cap.
    should(
      await refusal(directory.putAccount('BACKUP', { addRecoveryCodes: ['x-1111'], recoveryCodes: ['y-2222'] })),
    ).equal('invalid_change');
    should(await refusal(directory.putAccount('BACKUP', { addRecoveryCodes: ['same-1', 'same-1'] }))).equal(
      'invalid_change',
    );
    should(
      await refusal(
        directory.putAccount('BACKUP', {
          addRecoveryCodes: Array.from({ length: 23 }, (_, n) => `code-${String(n)}-xx`),
        }),
      ),
    ).equal('invalid_change');
    should((await directory.list()).accounts[0]?.recoveryCodes).eql({ total: 2, left: 2 });
  });
});

describe('unarchive when the switch cannot be stepped down', () => {
  const routesWith = (stepDown: () => Promise<void>) => {
    const { directory } = world();
    const routes = accountRoutes({ accounts: directory, defaults: { stepDown } as unknown as AccountDefaults });
    const call = async (key: 'POST /v1/accounts/:id/archive' | 'POST /v1/accounts/:id/unarchive') =>
      await routes[key]({
        request: {
          method: 'POST',
          path: '',
          query: new Map(),
          headers: new Map(),
          arrival: testArrival(owner()),
          text: async () => '{}',
        },
        params: new Map([['id', 'HOME']]),
        ...ownerStanding(),
      } as unknown as CallContext);
    return { directory, call };
  };
  const broken = () => {
    throw new AccountDefaultsFileBroken([]);
  };

  it('should still archive when the step down fails (it reads Never regardless), and refuse to unarchive, saying why', async () => {
    const w = routesWith(async () => broken());
    await w.directory.putAccount('HOME', { label: 'Home' });
    should((await w.call('POST /v1/accounts/:id/archive')).status).equal(200);
    const refused = await w.call('POST /v1/accounts/:id/unarchive').catch((error: unknown) => error as ApiError);
    should((refused as ApiError).status).equal(409);
    should((refused as ApiError).code).equal('defaults_file_invalid');
    should((await w.directory.listAll()).accounts[0]?.archived).equal(true);
  });

  it('should say a held or conflicting write held the unarchive, and let any other failure through', async () => {
    const held = routesWith(async () => {
      throw new AccountDefaultsNotWritten('held', 'waiting for the owner');
    });
    await held.directory.putAccount('HOME', { label: 'Home' });
    await held.directory.archive('HOME');
    should(
      ((await held.call('POST /v1/accounts/:id/unarchive').catch((error: unknown) => error)) as ApiError).code,
    ).equal('held_for_owner');
    const clash = routesWith(async () => {
      throw new AccountDefaultsNotWritten('conflict', 'changed under it');
    });
    await clash.directory.putAccount('HOME', { label: 'Home' });
    await clash.directory.archive('HOME');
    should(
      ((await clash.call('POST /v1/accounts/:id/unarchive').catch((error: unknown) => error)) as ApiError).code,
    ).equal('conflict');
    const odd = routesWith(async () => {
      throw new TypeError('a bug');
    });
    await odd.directory.putAccount('HOME', { label: 'Home' });
    await odd.directory.archive('HOME');
    should(await odd.call('POST /v1/accounts/:id/unarchive').catch((error: unknown) => error)).be.instanceOf(TypeError);
  });
});

describe('what the Vault is told of the saved accounts', () => {
  it('should leave the owner-only parts behind (the Vault reads a strict copy), and never list an archived account', async () => {
    const { directory } = world();
    await directory.putAccount('HOME', {
      label: 'Home',
      password: SECRET,
      tags: ['home'],
      favourite: true,
      kind: 'api-key',
      note: { text: 'a note', private: false },
      extras: [{ label: 'Org', value: 'acme', sealed: false }],
      recoveryCodes: CODES,
    });
    await directory.putAccount('GONE', { label: 'Gone' });
    await directory.archive('GONE');
    const hook = new AccountsSavedLogins({
      logins: { accounts: directory } as unknown as LoginDirectory,
      choice: {} as never,
    });
    const { accounts } = await hook.listing();
    should(accounts.map(account => account.id)).eql(['HOME']);
    should(Object.keys(accounts[0] ?? {}).toSorted()).eql(
      ['createdAt', 'factors', 'fields', 'id', 'label', 'signIns', 'updatedAt'].toSorted(),
    );
    should(JSON.stringify(accounts)).not.match(/acme|a note|api-key|home"/u);
  });
});

describe('the switch of an account the store cannot be read for', () => {
  const writer: AccountDefaultsWriter = { amend: async () => undefined };
  it('should read Never when the archived accounts cannot be read, and the file’s own reading when nothing is archived', async () => {
    const file: AccountDefaultsFile = { switches: { HOME: 'auto' } };
    const unreadable = new AccountDefaults({
      inEffect: () => file,
      writer,
      listing: async () => ({ accounts: [], signIns: [] }),
      archived: async () => {
        throw new Error('the store is damaged');
      },
    });
    should(await unreadable.switchOf('HOME')).equal('never');
    const plain = new AccountDefaults({
      inEffect: () => file,
      writer,
      listing: async () => ({ accounts: [], signIns: [] }),
    });
    should(await plain.switchOf('HOME')).equal('ask-first'); // a bare auto entry with no rule reads Ask first
    should((await plain.switches()).switches).eql({});
    // An unreadable file is Ask first, as it always was.
    const broken = new AccountDefaults({
      inEffect: () => {
        throw new Error('does not check');
      },
      writer,
      listing: async () => ({ accounts: [], signIns: [] }),
    });
    should(await broken.switchOf('HOME')).equal('ask-first');
  });
});
