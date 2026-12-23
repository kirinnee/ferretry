import { describe, it } from 'bun:test';
import { ferretInTitle } from '@ferretry/core-asks/contract/v2';
import { checkNoticeWords } from '@ferretry/core-asks/contract/v2/testing';
import should from 'should';
import type { AuditEntry } from '../../../../daemon/lib/local-ports.ts';
import type { CopySaveView, SaveCopyRequest } from '../../../../contract/routes/index.ts';
import { CopyAccountSaves, freshAccountHandle } from '../../../../daemon/lib/secure-copy/account-saves.ts';
import { SecureCopyError } from '../../../../daemon/lib/secure-copy/errors.ts';
import { AccountDirectory, AccountVault, LoginStoreLock } from '../lib.ts';
import { FakeSecretCipher, MemoryLoginIndex, MemorySecretDocuments } from '../support.ts';

/**
 * A SECURE COPY SAVED ONTO AN ACCOUNT (W2-4b): the ferret names the place, the owner's Save writes it, and the value is
 * never in a result, an ask, the audit log, a list or a search.
 */

const VALUE = 'sk-live-FAKE-4d2e19aa77';
const FERRET = 'f1';
const CAPTURED = '2026-12-20T09:00:00.000Z';

interface Options {
  readonly accounts?: readonly string[];
  readonly from?: string | undefined;
  readonly switchOf?: 'ask-first' | 'auto' | 'never';
  readonly project?: boolean;
  /** The owner's ask cannot be raised. */
  readonly asksFail?: boolean;
  /** The directory's write fails with something that is not a stop of ours. */
  readonly writeFails?: boolean;
}

/** What the owner's card sends for the account it showed: the account named back, with the revision it was drawn at. */
const keep = (view: CopySaveView | undefined, over: Record<string, string> = {}): SaveCopyRequest =>
  ({
    account: view?.account.id,
    seen: view?.choices.accounts.find(each => each.id === view.account.id)?.revision,
    ...over,
  }) as SaveCopyRequest;

function world(options: Options = {}) {
  const live: { -readonly [K in keyof Options]: Options[K] } & { beforeTransact?: () => Promise<void> } = {
    ...options,
  };
  const index = new MemoryLoginIndex();
  const sealed = new MemorySecretDocuments();
  const cipher = new FakeSecretCipher();
  const lock = new LoginStoreLock();
  let key = 0;
  let tick = 0;
  const directory = new AccountDirectory(
    index,
    sealed,
    cipher,
    { now: () => new Date(Date.parse('2026-12-20T09:00:00.000Z') + ++tick * 1000).toISOString() as never },
    { lock, newKey: () => `L${(++key).toString(16).toUpperCase().padStart(24, '0')}` },
  );
  const vault = new AccountVault(index, sealed, cipher, {
    lock,
    clock: { now: () => '2026-12-20T09:00:00.000Z' as never },
  });
  const state = { value: VALUE as string | undefined, capturedAt: CAPTURED, now: Date.parse(CAPTURED), uses: 0 };
  const raised: { ferret: string; raise: { key: string; ferretDoes: string; why: string; context: string } }[] = [];
  const closed: { id: string; reason: string }[] = [];
  const audits: AuditEntry[] = [];
  const from = 'from' in options ? options.from : 'https://dashboard.stripe.com/apikeys';
  let ids = 0;
  const saves = new CopyAccountSaves({
    clock: { now: () => new Date(state.now).toISOString() as never },
    copies: {
      describe: (_ferret, name) =>
        state.value === undefined
          ? undefined
          : ({
              name,
              handle: `sealed:${name}`,
              from: from === undefined ? { kind: 'command' } : { kind: 'browser', origin: from },
              length: state.value.length,
              capturedAt: state.capturedAt,
            } as never),
      open: (_ferret, _name, capturedAt) => (capturedAt === state.capturedAt ? state.value : undefined),
      used: () => {
        state.uses += 1;
      },
    },
    directory: {
      list: async () => await directory.list(),
      applyAccount: async (draft, id, change) => await directory.applyAccount(draft, id, change),
      freshSignInId: draft => directory.freshSignInId(draft),
      transact: async work => {
        // Whatever the account, the project or the switch does between the owner's tap and the write turn.
        await live.beforeTransact?.();
        if (options.writeFails === true) throw new Error('the disk is full');
        return await directory.transact(work);
      },
    },
    projectOf: async () =>
      live.project === false ? undefined : { accounts: live.accounts ?? ['ACME'], profile: 'work' },
    switchOf: () => live.switchOf ?? 'ask-first',
    asks: {
      raise: async (ferret, raise) => {
        if (options.asksFail === true) return { ok: false, message: 'no ask' };
        raised.push({ ferret, raise });
        return { ok: true, id: `A${String(raised.length)}` };
      },
      close: async (id, reason) => {
        closed.push({ id, reason });
      },
    },
    audit: {
      record: async entry => {
        audits.push(entry);
      },
    },
    newId: () => `cs_${String(++ids).padStart(24, '0')}`,
    waitMs: 60_000,
  });
  return { saves, directory, vault, index, state, raised, closed, audits, live };
}

const refused = async (work: Promise<unknown>): Promise<string> => {
  const error = await work.then(
    () => undefined,
    (cause: unknown) => cause,
  );
  should(error).be.instanceOf(SecureCopyError);
  return (error as SecureCopyError).message;
};

describe('a copy saved as a new API key account', () => {
  it('should create an API key account with the source host, Ask first, and the home profile, only after Save', async () => {
    const w = world();
    const text = await w.saves.raise(FERRET, 'key' as never, {});
    should(text).containEql('Asked the owner');
    should((await w.directory.list()).accounts).have.length(0);
    const [view] = await w.saves.list();
    should(view?.account).eql({ label: 'dashboard.stripe.com', isNew: true });
    should(view?.from).equal('dashboard.stripe.com');
    should(view?.profile).equal('work');
    should(view?.field).eql({ label: 'API key', replaces: false });
    should(view?.length).equal(VALUE.length);
    await w.saves.save(view?.id as string);
    const list = await w.directory.list();
    const [account] = list.accounts;
    should(account?.kind).equal('api-key');
    should(account?.label).equal('dashboard.stripe.com');
    should(account?.extras?.map(each => [each.label, each.sealed])).eql([['API key', true]]);
    should(list.signIns.map(each => each.place)).eql([{ kind: 'site', domains: ['dashboard.stripe.com'], match: [] }]);
    should([...(await w.vault.values()).values()]).containEql(VALUE);
    should(w.closed).eql([{ id: 'A1', reason: 'withdrawn' }]);
    should(w.state.uses).equal(1);
  });

  it('should take the name the ferret gave, and a free handle when it is taken', async () => {
    const w = world();
    await w.saves.raise(FERRET, 'key' as never, { name: 'Stripe' });
    await w.saves.save(((await w.saves.list())[0] as { id: string }).id);
    w.state.capturedAt = '2026-12-20T09:05:00.000Z';
    await w.saves.raise(FERRET, 'key' as never, { name: 'Stripe' });
    const [second] = await w.saves.list();
    await w.saves.save(second?.id as string);
    should((await w.directory.list()).accounts.map(each => each.id).toSorted()).eql(['STRIPE', 'STRIPE_2']);
  });

  it('should refuse a new account for a copy with no source host', async () => {
    const w = world({ from: undefined });
    should(await refused(w.saves.raise(FERRET, 'key' as never, {}))).containEql('came from');
  });
});

describe('a copy saved as a field on an existing account', () => {
  const given = async (w: ReturnType<typeof world>) =>
    await w.directory.putAccount('ACME', { label: 'Acme', kind: 'api-key' });

  it('should seal the field on the account the ferret names', async () => {
    const w = world();
    await given(w);
    await w.saves.raise(FERRET, 'key' as never, { account: 'ACME', field: 'Secret key' });
    const [view] = await w.saves.list();
    should(view?.account).eql({ id: 'ACME', label: 'Acme', isNew: false });
    await w.saves.save(view?.id as string, keep(view));
    const [account] = (await w.directory.list()).accounts;
    should(account?.extras?.map(each => [each.label, each.sealed])).eql([['Secret key', true]]);
    should([...(await w.vault.values()).values()]).containEql(VALUE);
  });

  it('should say amber when the field already holds a value, and replace it', async () => {
    const w = world();
    await w.directory.putAccount('ACME', {
      label: 'Acme',
      kind: 'api-key',
      extras: [
        { label: 'API key', value: 'sk-old-000000', sealed: true },
        { label: 'Region', value: 'eu', sealed: false },
      ],
    });
    await w.saves.raise(FERRET, 'key' as never, { account: 'ACME' });
    const [view] = await w.saves.list();
    should(view?.field).eql({ label: 'API key', replaces: true });
    await w.saves.save(view?.id as string, keep(view));
    const [account] = (await w.directory.list()).accounts;
    should(account?.extras?.map(each => [each.label, each.sealed, each.text])).eql([
      ['Region', false, 'eu'],
      ['API key', true, undefined],
    ]);
    const held = [...(await w.vault.values()).values()];
    should(held).containEql(VALUE);
    should(held).not.containEql('sk-old-000000');
  });

  it("should refuse an account outside the ferret's project, an Unfiled ferret and an account set to Use automatically", async () => {
    const outside = world({ accounts: ['OTHER'] });
    await given(outside);
    should(await refused(outside.saves.raise(FERRET, 'key' as never, { account: 'ACME' }))).equal(
      "that is not an account this ferret's project uses.",
    );
    const unfiled = world({ project: false });
    await given(unfiled);
    should(await refused(unfiled.saves.raise(FERRET, 'key' as never, { account: 'ACME' }))).containEql('project uses');
    const auto = world({ switchOf: 'auto' });
    await given(auto);
    should(await refused(auto.saves.raise(FERRET, 'key' as never, { account: 'ACME' }))).containEql(
      'Use automatically',
    );
    should(auto.raised).have.length(0);
  });

  it('should refuse a field on a kind that holds none', async () => {
    const w = world();
    await w.directory.putAccount('ACME', { label: 'Acme', kind: 'secure-note' });
    should(await refused(w.saves.raise(FERRET, 'key' as never, { account: 'ACME' }))).containEql('kind of account');
  });

  it('should write nothing when the account changed since the save was drawn', async () => {
    const w = world();
    await given(w);
    await w.saves.raise(FERRET, 'key' as never, { account: 'ACME' });
    const [view] = await w.saves.list();
    await w.directory.putAccount('ACME', { username: 'moved' });
    should(await refused(w.saves.save(view?.id as string, keep(view)))).containEql(
      'changed since the request was drawn',
    );
    // The ask stays open, so the card is redrawn from what the account is now and can be saved again.
    should((await w.saves.list())[0]?.state).equal('pending');
    should((await w.directory.list()).accounts[0]?.extras).equal(undefined);
    should([...(await w.vault.values()).values()]).not.containEql(VALUE);
    should(w.state.uses).equal(0);
  });
});

describe('the copy and the owner', () => {
  it('should write nothing when the copy is gone or captured again, and say so', async () => {
    const w = world();
    await w.saves.raise(FERRET, 'key' as never, {});
    const [view] = await w.saves.list();
    w.state.capturedAt = '2026-12-20T09:01:00.000Z';
    should(await refused(w.saves.save(view?.id as string))).containEql('is gone');
    should((await w.directory.list()).accounts).have.length(0);
    should(await w.saves.list()).have.length(0);
  });

  it('should refuse a copy that is not live, one too long for a field, and a second save beyond the cap', async () => {
    const gone = world();
    gone.state.value = undefined;
    should(await refused(gone.saves.raise(FERRET, 'key' as never, {}))).containEql('not a live copy');
    const long = world();
    long.state.value = 'x'.repeat(1_025);
    should(await refused(long.saves.raise(FERRET, 'key' as never, {}))).containEql('at most');
    const w = world();
    for (let n = 0; n < 8; n += 1) {
      w.state.capturedAt = `2026-12-20T09:0${String(n)}:00.000Z`;
      await w.saves.raise(FERRET, 'key' as never, { name: `Site ${String(n)}` });
    }
    w.state.capturedAt = '2026-12-20T09:30:00.000Z';
    should(await refused(w.saves.raise(FERRET, 'key' as never, {}))).containEql('several saves');
  });

  it('should answer the same copy asked again with where it stands, and decline writes nothing', async () => {
    const w = world();
    await w.saves.raise(FERRET, 'key' as never, {});
    should(await w.saves.raise(FERRET, 'key' as never, {})).containEql('has not answered');
    should(w.raised).have.length(1);
    const [view] = await w.saves.list();
    const declined = await w.saves.decline(view?.id as string);
    should(declined.state).equal('declined');
    should(await w.saves.raise(FERRET, 'key' as never, {})).containEql('declined');
    should((await w.directory.list()).accounts).have.length(0);
    should((await w.saves.save(view?.id as string)).state).equal('declined');
  });

  it('should tell the ferret "saved as <field> on <account>" once saved, and expire an unanswered save', async () => {
    const w = world();
    await w.saves.raise(FERRET, 'key' as never, { name: 'Stripe', field: 'Live key' });
    await w.saves.save(((await w.saves.list())[0] as { id: string }).id);
    should(await w.saves.raise(FERRET, 'key' as never, { name: 'Stripe', field: 'Live key' })).equal(
      'saved as Live key on the new account Stripe',
    );
    const lapsing = world();
    await lapsing.saves.raise(FERRET, 'key' as never, {});
    lapsing.state.now += 61_000;
    should(await lapsing.saves.list()).have.length(0);
    should(await lapsing.saves.raise(FERRET, 'key' as never, {})).containEql('did not answer in time');
    should((await lapsing.saves.save('cs_000000000000000000000001')).state).equal('expired');
    should(await refused(lapsing.saves.save('cs_ffffffffffffffffffffffff'))).containEql('no such save');
    should(await refused(lapsing.saves.decline('cs_ffffffffffffffffffffffff'))).containEql('no such save');
  });

  it('should let go of the saves of a ferret that ended', async () => {
    const w = world();
    await w.saves.raise(FERRET, 'key' as never, {});
    await w.saves.ferretEnded('someone-else');
    should(await w.saves.list()).have.length(1);
    await w.saves.ferretEnded(FERRET);
    should(await w.saves.list()).have.length(0);
    should(w.closed.at(-1)?.reason).equal('source-gone');
  });

  it('should never put the value in a result, an ask, an audit line, a list or the index', async () => {
    const w = world();
    const said = [await w.saves.raise(FERRET, 'key' as never, { name: 'Stripe' })];
    const [view] = await w.saves.list();
    await w.saves.save(view?.id as string);
    said.push(await w.saves.raise(FERRET, 'key' as never, { name: 'Stripe' }));
    const everything = JSON.stringify([
      said,
      view,
      w.raised,
      w.audits,
      await w.saves.list(),
      await w.directory.list(),
      w.index.accounts,
    ]);
    should(everything).not.containEql(VALUE);
    should(everything).not.containEql(VALUE.slice(0, 8));
    should(w.audits.map(each => each.detail)).eql([
      { save: 'requested', account: 'STRIPE', field: 'API key', from: 'dashboard.stripe.com' },
    ]);
    should(w.raised[0]?.raise.key).equal('accounts.copy-save:cs_000000000000000000000001');
  });
});

describe('the edges of a save', () => {
  it('should hold nothing when the owner cannot be asked, and say so', async () => {
    const w = world({ asksFail: true });
    should(await refused(w.saves.raise(FERRET, 'key' as never, {}))).containEql('could not be asked');
    should(await w.saves.list()).have.length(0);
    should(w.audits).have.length(0);
  });

  it('should read one waiting save by its id, and none once it is gone', async () => {
    const w = world();
    await w.saves.raise(FERRET, 'key' as never, {});
    const [view] = await w.saves.list();
    should(await w.saves.find(view?.id as string)).eql(view);
    should(await w.saves.find('cs_ffffffffffffffffffffffff')).equal(undefined);
  });

  it('should let a failure of the account store through and leave the save waiting', async () => {
    const w = world({ writeFails: true });
    await w.saves.raise(FERRET, 'key' as never, {});
    const [view] = await w.saves.list();
    const error = await w.saves.save(view?.id as string).then(
      () => undefined,
      (cause: unknown) => cause,
    );
    should((error as Error).message).equal('the disk is full');
    should((await w.saves.list())[0]?.state).equal('pending');
    should(w.state.uses).equal(0);
  });
});

describe('what the owner saw is what Save writes against', () => {
  const plain = async (w: ReturnType<typeof world>) => {
    await w.directory.putAccount('ACME', {
      label: 'Acme',
      kind: 'api-key',
      extras: [{ label: 'Region', value: 'eu', sealed: false }],
    });
  };
  const revOf = async (w: ReturnType<typeof world>) =>
    (await w.directory.list()).accounts.find(each => each.id === 'ACME')?.updatedAt as string;

  it('should say it replaces a PLAIN field and carry every occupied label, plain and sealed', async () => {
    const w = world();
    await plain(w);
    await w.saves.raise(FERRET, 'key' as never, { account: 'ACME', field: 'region' });
    const [view] = await w.saves.list();
    should(view?.field.replaces).equal(true);
    should(view?.choices.accounts[0]?.fields).eql(['Region']);
  });

  it('should refuse a Save made against an older account revision and write nothing', async () => {
    const w = world();
    await plain(w);
    await w.saves.raise(FERRET, 'key' as never, { account: 'ACME' });
    const [view] = await w.saves.list();
    const seen = await revOf(w);
    await w.directory.putAccount('ACME', {
      label: 'Acme',
      kind: 'api-key',
      extras: [{ label: 'API key', value: 'sk-new', sealed: true }],
    });
    should(await refused(w.saves.save(view?.id as string, keep(view, { seen })))).containEql(
      'changed since the request was drawn',
    );
    should((await w.saves.list())[0]?.state).equal('pending');
    should([...(await w.vault.values()).values()]).not.containEql(VALUE);
    const again = (await w.saves.list())[0]?.choices.accounts[0]?.revision as string;
    await w.saves.save(view?.id as string, keep(view, { seen: again }));
    should([...(await w.vault.values()).values()]).containEql(VALUE);
  });

  it('should refuse a kept suggestion once the account left the project or went to Use automatically', async () => {
    const left = world();
    await plain(left);
    await left.saves.raise(FERRET, 'key' as never, { account: 'ACME' });
    const [a] = await left.saves.list();
    left.live.accounts = [];
    should(await refused(left.saves.save(a?.id as string, keep(a)))).containEql('project uses');
    const auto = world();
    await plain(auto);
    await auto.saves.raise(FERRET, 'key' as never, { account: 'ACME' });
    const [b] = await auto.saves.list();
    auto.live.switchOf = 'auto';
    should(await refused(auto.saves.save(b?.id as string, keep(b)))).containEql('Use automatically');
    should([...(await auto.vault.values()).values()]).not.containEql(VALUE);
  });

  it('should let two cards answer once: the second Save and a Decline report the first answer', async () => {
    const w = world();
    await plain(w);
    await w.saves.raise(FERRET, 'key' as never, { account: 'ACME', field: 'First' });
    const [view] = await w.saves.list();
    const id = view?.id as string;
    const [one, two, three] = await Promise.all([
      w.saves.save(id, keep(view, { field: 'First' })),
      w.saves.save(id, keep(view, { field: 'Second' })),
      w.saves.decline(id),
    ]);
    should(one.state).equal('saved');
    should(two.state).equal('saved');
    should(three.state).equal('saved');
    const [account] = (await w.directory.list()).accounts;
    should(account?.extras?.map(each => each.label)).eql(['Region', 'First']);
    should(w.state.uses).equal(1);
  });
});

describe('an existing destination is saved only as the card showed it', () => {
  const given = async (w: ReturnType<typeof world>) =>
    await w.directory.putAccount('ACME', {
      label: 'Acme',
      kind: 'api-key',
      extras: [{ label: 'Region', value: 'eu', sealed: false }],
    });
  const none = async (w: ReturnType<typeof world>) => {
    should([...(await w.vault.values()).values()]).not.containEql(VALUE);
    should((await w.saves.list())[0]?.state).equal('pending');
    should(w.state.uses).equal(0);
  };

  it('should refuse a Save that names no account or no revision, and leave the ask pending', async () => {
    const w = world();
    await given(w);
    await w.saves.raise(FERRET, 'key' as never, { account: 'ACME' });
    const [view] = await w.saves.list();
    const id = view?.id as string;
    for (const choice of [{}, { account: 'ACME' }, { seen: keep(view).seen }, { field: 'Other' }] as SaveCopyRequest[])
      should(await refused(w.saves.save(id, choice))).containEql('only as the request showed it');
    await none(w);
    await w.saves.save(id, keep(view));
    should([...(await w.vault.values()).values()]).containEql(VALUE);
  });

  it('should refuse when the account gained a field between the check and the write turn, and stay pending', async () => {
    const w = world();
    await given(w);
    await w.saves.raise(FERRET, 'key' as never, { account: 'ACME' });
    const [view] = await w.saves.list();
    w.live.beforeTransact = async () => {
      w.live.beforeTransact = undefined;
      await w.directory.putAccount('ACME', {
        extras: [
          { label: 'Region', value: 'eu', sealed: false },
          { label: 'API key', value: 'sk-added', sealed: true },
        ],
      });
    };
    should(await refused(w.saves.save(view?.id as string, keep(view)))).containEql(
      'changed since the request was drawn',
    );
    await none(w);
    should([...(await w.vault.values()).values()]).containEql('sk-added');
    const [again] = await w.saves.list();
    should(again?.field.replaces).equal(true);
    await w.saves.save(view?.id as string, keep(again));
    should([...(await w.vault.values()).values()]).containEql(VALUE);
    should([...(await w.vault.values()).values()]).not.containEql('sk-added');
  });

  it('should refuse inside the write turn when the project dropped the account or its switch went to Use automatically', async () => {
    const dropped = world();
    await given(dropped);
    await dropped.saves.raise(FERRET, 'key' as never, { account: 'ACME' });
    const [one] = await dropped.saves.list();
    dropped.live.beforeTransact = async () => {
      dropped.live.accounts = [];
    };
    should(await refused(dropped.saves.save(one?.id as string, keep(one)))).containEql('project uses');
    await none(dropped);
    const auto = world();
    await given(auto);
    await auto.saves.raise(FERRET, 'key' as never, { account: 'ACME' });
    const [two] = await auto.saves.list();
    auto.live.beforeTransact = async () => {
      auto.live.switchOf = 'auto';
    };
    should(await refused(auto.saves.save(two?.id as string, keep(two)))).containEql('Use automatically');
    await none(auto);
  });

  it("should redraw the card's choices from the live project, and read an unreadable project as none", async () => {
    const w = world({ accounts: ['ACME', 'BETA'] });
    await given(w);
    await w.directory.putAccount('BETA', { label: 'Beta', kind: 'api-key' });
    await w.saves.raise(FERRET, 'key' as never, { account: 'ACME' });
    const id = ((await w.saves.list())[0] as CopySaveView).id;
    should((await w.saves.find(id))?.choices.accounts.map(each => each.id)).eql(['ACME', 'BETA']);
    w.live.accounts = ['BETA'];
    should((await w.saves.list())[0]?.choices.accounts.map(each => each.id)).eql(['BETA']);
    should((await w.saves.find(id))?.choices.accounts.map(each => each.id)).eql(['BETA']);
    w.live.project = false;
    should((await w.saves.find(id))?.choices.accounts).eql([]);
    should((await w.saves.find(id))?.profile).equal('work');
  });
});

describe('a new account and the edges of what the owner names', () => {
  it('should refuse an account the directory does not hold, and a name for an existing account', async () => {
    const w = world();
    await w.directory.putAccount('ACME', { label: 'Acme', kind: 'api-key' });
    should(await refused(w.saves.raise(FERRET, 'key' as never, { account: 'NOPE' }))).containEql('project uses');
    await w.saves.raise(FERRET, 'key' as never, { account: 'ACME' });
    const [view] = await w.saves.list();
    should(await refused(w.saves.save(view?.id as string, { name: 'x' }))).containEql('pick New account first');
  });

  it("should draw a free handle for the name the owner typed, and stop when the ferret's own handle was taken", async () => {
    const typed = world();
    await typed.saves.raise(FERRET, 'key' as never, { name: 'Stripe' });
    const [one] = await typed.saves.list();
    await typed.directory.putAccount('STRIPE', { label: 'Other', kind: 'api-key' });
    should(await refused(typed.saves.save(one?.id as string, { name: ' ' }))).containEql('needs a name');
    await typed.saves.save(one?.id as string, { name: 'Stripe live' });
    should((await typed.directory.list()).accounts.map(each => each.id).toSorted()).eql(['STRIPE', 'STRIPE_LIVE']);
    const own = world();
    await own.saves.raise(FERRET, 'key' as never, {});
    const [two] = await own.saves.list();
    await own.directory.putAccount('DASHBOARD_STRIPE_COM', { label: 'Taken', kind: 'api-key' });
    should(await refused(own.saves.save(two?.id as string))).containEql('account changed');
    should(await own.saves.list()).have.length(0);
    should(await own.saves.raise(FERRET, 'key' as never, {})).containEql('account changed before the owner saved');
    should([...(await own.vault.values()).values()]).not.containEql(VALUE);
  });
});

describe('a handle for a new account', () => {
  it('should read as an uppercase name, start with a letter and be free', () => {
    should(freshAccountHandle('dashboard.stripe.com', new Set())).equal('DASHBOARD_STRIPE_COM');
    should(freshAccountHandle('1Password', new Set())).equal('A_1PASSWORD');
    should(freshAccountHandle('???', new Set(['API_KEY']))).equal('API_KEY_2');
  });
});

describe("the owner's choice on the card", () => {
  const two = async (w: ReturnType<typeof world>) => {
    await w.directory.putAccount('ACME', { label: 'Acme', kind: 'api-key' });
    await w.directory.putAccount('BETA', {
      label: 'Beta',
      kind: 'api-key',
      extras: [{ label: 'API key', value: 'sk-old-000000', sealed: true }],
    });
  };

  it("should list only the project's accounts that can take a field, with the sealed fields they hold", async () => {
    const w = world({ accounts: ['ACME', 'BETA'] });
    await two(w);
    await w.directory.putAccount('NOTE', { label: 'Note', kind: 'secure-note' });
    await w.saves.raise(FERRET, 'key' as never, { account: 'ACME' });
    const [view] = await w.saves.list();
    const rev = async (id: string) => (await w.directory.list()).accounts.find(each => each.id === id)?.updatedAt;
    const acme = await rev('ACME');
    const beta = await rev('BETA');
    should(view?.choices).eql({
      accounts: [
        { id: 'ACME', label: 'Acme', fields: [], revision: acme },
        { id: 'BETA', label: 'Beta', fields: ['API key'], revision: beta },
      ],
      canCreate: true,
    });
  });

  it("should save on the account the owner picked instead of the ferret's, under the field they typed", async () => {
    const w = world({ accounts: ['ACME', 'BETA'] });
    await two(w);
    await w.saves.raise(FERRET, 'key' as never, { account: 'ACME' });
    const [view] = await w.saves.list();
    const beta = view?.choices.accounts.find(each => each.id === 'BETA')?.revision as string;
    await w.saves.save(view?.id as string, { account: 'BETA', seen: beta, field: 'Secret key' } as SaveCopyRequest);
    const accounts = (await w.directory.list()).accounts;
    should(accounts.find(each => each.id === 'ACME')?.extras).equal(undefined);
    should(accounts.find(each => each.id === 'BETA')?.extras?.map(each => each.label)).eql(['API key', 'Secret key']);
    should([...(await w.vault.values()).values()]).containEql(VALUE);
  });

  it('should make a new account when the owner picks New account, named as they typed', async () => {
    const w = world({ accounts: ['ACME'] });
    await two(w);
    await w.saves.raise(FERRET, 'key' as never, { account: 'ACME' });
    const [view] = await w.saves.list();
    await w.saves.save(view?.id as string, { account: 'new', name: 'Stripe live' });
    const made = (await w.directory.list()).accounts.find(each => each.id === 'STRIPE_LIVE');
    should(made?.kind).equal('api-key');
    should(made?.label).equal('Stripe live');
    should((await w.directory.list()).accounts.find(each => each.id === 'ACME')?.extras).equal(undefined);
  });

  it('should refuse an account outside the project, one set to Use automatically, a new account with no host, and a bad name', async () => {
    const w = world({ accounts: ['ACME'] });
    await two(w);
    await w.saves.raise(FERRET, 'key' as never, { account: 'ACME' });
    const [view] = await w.saves.list();
    should(
      await refused(w.saves.save(view?.id as string, { account: 'BETA', seen: 'r' } as SaveCopyRequest)),
    ).containEql('project uses');
    should(await refused(w.saves.save(view?.id as string, { account: 'ACME', name: 'x' }))).containEql('new account');
    should(await refused(w.saves.save(view?.id as string, { field: '  ' }))).containEql('field needs a name');
    should((await w.directory.list()).accounts.find(each => each.id === 'ACME')?.extras).equal(undefined);
    const auto = world({ switchOf: 'auto', from: undefined });
    await auto.directory.putAccount('ACME', { label: 'Acme', kind: 'api-key' });
    const noHost = world({ from: undefined, accounts: ['ACME'] });
    await noHost.directory.putAccount('ACME', { label: 'Acme', kind: 'api-key' });
    await noHost.saves.raise(FERRET, 'key' as never, { account: 'ACME' });
    const [bare] = await noHost.saves.list();
    should(bare?.choices.canCreate).equal(false);
    should(await refused(noHost.saves.save(bare?.id as string, { account: 'new' }))).containEql('came from');
  });
});

describe('the words of the ask to save a copy', () => {
  it('should be understandable for the longest site, account name and field, whoever the ferret is', async () => {
    const host = `${'a'.repeat(60)}.${'b'.repeat(60)}.example.com`;
    const name = Array.from({ length: 30 }, (_, index) => `account${String(index)}`).join(' ');
    for (const to of [{ name }, {}]) {
      const w = world({ from: `https://${host}/keys` });
      await w.saves.raise(FERRET, 'key' as never, to);
      const words = w.raised[0]?.raise;
      should(words).not.equal(undefined);
      for (const callsign of [undefined, 'a'.repeat(22)])
        checkNoticeWords({
          title: `${ferretInTitle(callsign)} ${words?.ferretDoes ?? ''}`,
          why: words?.why ?? '',
          context: words?.context ?? '',
        });
    }
  });
});
