import { describe, it } from 'bun:test';
import should from 'should';
import type { LoginFile, ProviderPresetCatalog, ProviderQuotaReading } from '../../../contract/index.ts';
import type { CredentialStatusView } from '../../../daemon/lib/credentials/credential-status.ts';
import {
  type CredentialEntry,
  FleetCredentialCatalog,
  type FleetCredentialCatalogDeps,
  type FleetCredentialRefusal,
  FleetCredentialsService,
  type FleetCredentialsServiceDeps,
} from '../../../daemon/lib/credentials/credentials-service.ts';
import { CLAUDE_SECURE_STORAGE_VARIABLE } from '../../../daemon/lib/credentials/credentials.ts';
import { programAbsent } from '../../../daemon/lib/shared/located-program.ts';
import type { CredentialStoreInspection } from '../../../daemon/lib/shared/store-inspection.ts';

const PATHS = { fleetRoot: '/fy/fleet', userHome: '/people/you', hostCodexHome: '/people/you/.codex' } as const;
const GOVERNANCE = {} as never;

const files = (entries: Record<string, Record<string, unknown>>): ReadonlyMap<string, LoginFile> =>
  new Map(Object.entries(entries).map(([id, file]) => [id, { store: 'ferretry', ...file } as LoginFile]));

const FILES = files({
  'claude-work': { harness: 'claude-code', label: 'Work' },
  'claude-you': { harness: 'claude-code', store: 'host' },
  'codex-team': { harness: 'codex' },
  glm: {
    harness: 'claude-code',
    store: 'environment',
    env: { ANTHROPIC_AUTH_TOKEN: '${secret:ZAI_API_KEY}' },
  },
});

/**
 * A build that cannot name the store directories, over stored logins only: the production build of that shape (the
 * owned-root adapter) always supplies `resolveStore`, which is what resolves an environment login there.
 */
const STORED_ONLY = new Map([...FILES].filter(([, file]) => file.store !== 'environment'));
const NO_PATHS = { paths: undefined, logins: () => STORED_ONLY } as const;

const catalogOf = (overrides: Partial<FleetCredentialCatalogDeps> = {}) => {
  const ensured: string[] = [];
  const catalog = new FleetCredentialCatalog({
    logins: () => FILES,
    paths: PATHS,
    inspect: async () => ({ reading: { state: 'valid' }, checked: [] }),
    ensureDirectory: async path => {
      ensured.push(path);
    },
    ...overrides,
  });
  return { catalog, ensured };
};

const entryOf = async (catalog: FleetCredentialCatalog, id: string): Promise<CredentialEntry> => catalog.entry(id);

const rejection = async (work: Promise<unknown>): Promise<FleetCredentialRefusal> =>
  (await work.then(
    () => {
      throw new Error('expected a refusal');
    },
    caught => caught,
  )) as FleetCredentialRefusal;

describe('FleetCredentialCatalog — which credentials exist and where each one lives', () => {
  it('should list the logins sorted by id, each with the runtimes that use it sorted', async () => {
    const { catalog } = catalogOf({ usedBy: id => (id === 'claude-work' ? ['zeta', 'alpha'] : []) });
    const { entries } = await catalog.entries();
    should(entries.map(entry => entry.id)).eql(['claude-work', 'claude-you', 'codex-team', 'glm']);
    should(entries[0]?.usedBy).eql(['alpha', 'zeta']);
    should(entries[1]?.usedBy).eql([]);
  });

  it('should say the logins could not be read, with the reason when there is one', async () => {
    for (const [thrown, reason] of [
      [new Error('config is broken'), 'config is broken'],
      [new Error(''), 'unreadable'],
      ['not an error', 'unreadable'],
    ] as const) {
      const { catalog } = catalogOf({
        logins: () => {
          throw thrown;
        },
      });
      const refusal = await rejection(catalog.entries());
      should(refusal.code).equal('fleet_credentials_unreadable');
      should(refusal.message).equal(`this machine's logins could not be read, so they cannot be listed: ${reason}`);
    }
  });

  it('should refuse a login that does not exist, by id', async () => {
    const refusal = await rejection(catalogOf().catalog.entry('nobody'));
    should(refusal.code).equal('fleet_credential_unknown');
    should(refusal.message).equal('no login "nobody" exists on this machine');
  });

  it('should read a stored login as unreachable when this build cannot name the directories', async () => {
    const { catalog } = catalogOf(NO_PATHS);
    const work = await entryOf(catalog, 'claude-work');
    should(work.resolution).match({ unavailable: /cannot reach the directories logins are signed in to/u });
  });

  it('should answer an environment login with no paths and no host resolver, never throw', async () => {
    const reference = (cloudCredential: string) =>
      files({
        glm: FILES.get('glm') as never,
        google: { harness: 'claude-code', store: 'environment', env: {}, cloudCredential },
      });
    const { catalog } = catalogOf({ paths: undefined, logins: () => reference('gcloud-adc:~/adc/key.json') });
    const plain = await entryOf(catalog, 'glm');
    const homed = await entryOf(catalog, 'google');
    // Needs no directory: its own variables are all it launches with.
    should(plain.resolution).match({ store: 'environment', env: { ANTHROPIC_AUTH_TOKEN: '${secret:ZAI_API_KEY}' } });
    should((plain.resolution as { problem?: string }).problem).be.undefined();
    // Its credentials file is under a home this build cannot name: the cannot-launch answer the launch already reads.
    should(homed.resolution).match({ store: 'environment', problem: /under your home directory/u });
    should(catalog.emailSource(plain)).be.undefined();
    should(catalog.emailSource(homed)).be.undefined();
  });

  it('should name no account file for a host Claude login the host resolved when no home is named', async () => {
    const { catalog } = catalogOf({
      paths: undefined,
      resolveStore: () => ({
        harness: 'claude',
        store: 'host',
        secureStorage: '',
        storageDirectory: '/h/.claude',
        credentialFile: '/h/.claude/.credentials.json',
      }),
    });
    should(catalog.emailSource(await entryOf(catalog, 'claude-you'))).be.undefined();
  });

  it('should take a resolution the host gives over its own', async () => {
    const { catalog } = catalogOf({
      resolveStore: (_id, credential) => ({
        harness: credential.harness,
        store: 'host',
        unavailable: 'the host says no',
      }),
    });
    should((await entryOf(catalog, 'claude-work')).resolution).match({ unavailable: 'the host says no' });
  });
});

describe('FleetCredentialCatalog — where each login’s email is recorded', () => {
  it('should look in the person’s own .claude.json for a host Claude login, and in the store’s sign-in directory for an owned one', async () => {
    const { catalog } = catalogOf();
    should(catalog.emailSource(await entryOf(catalog, 'claude-you'))).eql({
      harness: 'claude',
      accountFile: '/people/you/.claude.json',
    });
    should(catalog.emailSource(await entryOf(catalog, 'claude-work'))).eql({
      harness: 'claude',
      accountFile: '/fy/fleet/credentials/claude-work/sign-in/.claude.json',
    });
  });

  it('should name the Codex store for a Codex login, and nothing for one with no store', async () => {
    const { catalog } = catalogOf();
    should(catalog.emailSource(await entryOf(catalog, 'codex-team'))).match({ harness: 'codex' });
    should(catalog.emailSource(await entryOf(catalog, 'glm'))).be.undefined();
    const unreachable = catalogOf(NO_PATHS);
    should(unreachable.catalog.emailSource(await entryOf(unreachable.catalog, 'claude-work'))).be.undefined();
  });
});

describe('FleetCredentialCatalog — what a sign-in launches', () => {
  it('should launch a host Claude login as the person’s own, with the empty secure-storage value and no directories', async () => {
    const { catalog, ensured } = catalogOf();
    const target = catalog.signInTarget(await entryOf(catalog, 'claude-you'));
    if (target.kind !== 'store') throw new Error('expected a store target');
    should(target.environment).eql({ [CLAUDE_SECURE_STORAGE_VARIABLE]: '' });
    should(target.arguments).eql([]);
    await target.prepare();
    should(ensured).eql([]);
  });

  it('should launch an owned Claude login in its own store, creating the store and the sign-in directory', async () => {
    const { catalog, ensured } = catalogOf();
    const target = catalog.signInTarget(await entryOf(catalog, 'claude-work'));
    if (target.kind !== 'store') throw new Error('expected a store target');
    should(target.environment).eql({
      [CLAUDE_SECURE_STORAGE_VARIABLE]: '/fy/fleet/credentials/claude-work',
      CLAUDE_CONFIG_DIR: '/fy/fleet/credentials/claude-work/sign-in',
    });
    await target.prepare();
    should(ensured).eql(['/fy/fleet/credentials/claude-work', '/fy/fleet/credentials/claude-work/sign-in']);
  });

  it('should launch Codex with its home and file storage forced', async () => {
    const { catalog, ensured } = catalogOf();
    const target = catalog.signInTarget(await entryOf(catalog, 'codex-team'));
    if (target.kind !== 'store') throw new Error('expected a store target');
    should(Object.keys(target.environment)).eql(['CODEX_HOME']);
    should(target.arguments[0]).equal('-c');
    await target.prepare();
    should(ensured).have.length(1);
  });

  it('should say there is nothing to sign in to for an environment login, and why a login cannot be reached', async () => {
    const { catalog } = catalogOf();
    should(catalog.signInTarget(await entryOf(catalog, 'glm'))).match({
      kind: 'refused',
      reason: '"glm" is authenticated by its environment variables, so there is nothing to sign in to',
    });
    const unreachable = catalogOf(NO_PATHS);
    should(unreachable.catalog.signInTarget(await entryOf(unreachable.catalog, 'claude-work'))).match({
      kind: 'refused',
    });
  });

  it('should check the store again each time: signed in when a usable login is there, with words when not', async () => {
    const inspections: CredentialStoreInspection[] = [
      { reading: { state: 'valid' }, checked: [] },
      { reading: { state: 'missing' }, checked: [{ location: 'the file /x.json', found: 'nothing' }] },
    ];
    const { catalog } = catalogOf({ inspect: async () => inspections.shift() as CredentialStoreInspection });
    const target = catalog.signInTarget(await entryOf(catalog, 'claude-work'));
    if (target.kind !== 'store') throw new Error('expected a store target');
    should(await target.check()).eql({ signedIn: true });
    should(await target.check()).eql({
      signedIn: false,
      finding: 'Checked the file /x.json — nothing there.',
    });
  });

  it('should say the store could not be read when looking in it throws', async () => {
    const { catalog } = catalogOf({
      inspect: async () => {
        throw new Error('keychain locked');
      },
    });
    const target = catalog.signInTarget(await entryOf(catalog, 'claude-work'));
    if (target.kind !== 'store') throw new Error('expected a store target');
    should(await target.check()).eql({
      signedIn: false,
      finding: 'The store this login is kept in could not be read.',
    });
  });
});

describe('FleetCredentialCatalog — a harness child runs inside its login folder’s cache sweeps', () => {
  const guarded = () => {
    const folders: string[] = [];
    const world = catalogOf({
      aroundChild: async (folder, run) => {
        folders.push(folder);
        return await run();
      },
    });
    return { ...world, folders };
  };

  it('should run an owned login’s child through the guard with that login’s own folder, and hand back what the child returned', async () => {
    const { catalog, folders } = guarded();
    const resolution = (await entryOf(catalog, 'claude-work')).resolution as never;
    should(await catalog.aroundChild(resolution, async () => 7)).equal(7);
    should(folders).eql(['/fy/fleet/credentials/claude-work']);
  });

  it('should send a sign-in child through the same guard, so its whole life is swept around', async () => {
    const { catalog, folders } = guarded();
    const target = catalog.signInTarget(await entryOf(catalog, 'codex-team'));
    if (target.kind !== 'store') throw new Error('expected a store target');
    should(await target.around(async () => 'exited')).equal('exited');
    should(folders).have.length(1);
  });

  it('should just run the child for a host login, which has no folder of ours to sweep', async () => {
    const { catalog, folders } = guarded();
    const resolution = (await entryOf(catalog, 'claude-you')).resolution as never;
    should(await catalog.aroundChild(resolution, async () => 'ran')).equal('ran');
    should(folders).eql([]);
  });

  it('should just run the child when the build supplies no guard', async () => {
    const { catalog } = catalogOf();
    const resolution = (await entryOf(catalog, 'claude-work')).resolution as never;
    should(await catalog.aroundChild(resolution, async () => 'ran')).equal('ran');
  });
});
// ── The service ──────────────────────────────────────────────────────────────────────────────────

const statusOf = (id: string, word: 'ready' | 'needs_sign_in' = 'ready'): CredentialStatusView =>
  ({
    id,
    harness: id.startsWith('codex') ? 'codex' : 'claude',
    status: {
      word,
      reason: word === 'ready' ? 'access_current' : 'not_signed_in',
      lastCheckInconclusive: false,
    },
    usage: { fiveHour: {}, weekly: {} },
  }) as unknown as CredentialStatusView;

function serviceOf(
  overrides: Partial<FleetCredentialsServiceDeps> = {},
  catalogOverrides: Partial<FleetCredentialCatalogDeps> = {},
  logins: ReadonlyMap<string, LoginFile> = FILES,
) {
  const seen: string[] = [];
  const runs: { command: readonly string[]; environment: Readonly<Record<string, string | undefined>> }[] = [];
  const { catalog } = catalogOf({ logins: () => logins, ...catalogOverrides });
  const service = new FleetCredentialsService({
    catalog,
    status: {
      view: async subject => {
        seen.push(`view ${subject.id}`);
        return statusOf(subject.id);
      },
      observe: async subject => {
        seen.push(`observe ${subject.id}`);
        return statusOf(subject.id);
      },
      checkNow: async subject => {
        seen.push(`check ${subject.id}`);
        return statusOf(subject.id);
      },
      readForMove: async subject => {
        seen.push(`move ${subject.id}`);
        return statusOf(subject.id);
      },
      readHostUsage: async (subject, by) => {
        seen.push(`host usage ${subject.id} ${by}`);
        return statusOf(subject.id);
      },
      renewCodex: async subject => {
        seen.push(`renew ${subject.id}`);
        return 'advanced';
      },
    },
    email: async () => undefined,
    machineName: () => 'box',
    locate: harness => `/usr/bin/${harness}`,
    program: async harness => ({ found: true, path: `/usr/bin/${harness}` }),
    run: async spec => {
      runs.push(spec);
      return 0;
    },
    baseEnvironment: () => ({ PATH: '/usr/bin' }),
    ...overrides,
  });
  return { service, seen, runs };
}

describe('FleetCredentialsService — a read just before a move', () => {
  it('should read the logins it is asked for, leave the terminal\u2019s own sign-in and unknown ids alone, and never reject', async () => {
    const { service, seen } = serviceOf();
    await service.observeForMove(['claude-work', 'codex-team', 'claude-you', 'nobody']);
    should(seen.filter(line => line.startsWith('move '))).eql(['move claude-work', 'move codex-team']);
    should(seen.filter(line => line.startsWith('host usage'))).eql([]);
  });

  it('should say nothing when the catalog cannot be read', async () => {
    const { service, seen } = serviceOf(
      {},
      {
        logins: () => {
          throw new Error('unreadable');
        },
      },
    );
    await service.observeForMove(['claude-work']);
    should(seen).eql([]);
  });
});

describe('FleetCredentialsService — listing', () => {
  it('should mark the runtime Runtimes made automatically, and never say no runtime uses a login it made one for', async () => {
    const { service } = serviceOf({
      shownUsers: async () => ({ 'claude-you': ['claude-you'], 'claude-work': ['main', 'work-auto'] }),
      derivedUsers: names => names.filter(name => name.endsWith('auto') || name === 'claude-you'),
    });
    const list = await service.list();
    const you = list.logins.find(login => login.id === 'claude-you');
    const work = list.logins.find(login => login.id === 'claude-work');

    should(you?.usedBy).eql(['claude-you']);
    should(you?.usedByDerived).eql(['claude-you']);
    should(you?.signOut.sentence).not.containEql('No runtime uses it');
    should(work?.usedByDerived).eql(['work-auto']);
    // Nothing derived: the field is absent, as it is on any login Runtimes made nothing for.
    should(list.logins.find(login => login.id === 'glm')?.usedByDerived).be.undefined();
  });

  it('should list every login with its status, who uses it and the acts it offers', async () => {
    const { service } = serviceOf({}, { usedBy: id => (id === 'claude-work' ? ['main'] : []) });
    const list = await service.list();
    should(list).match({ format: 1, machine: 'box' });
    should(list.logins.map(login => login.id)).eql(['claude-work', 'claude-you', 'codex-team', 'glm']);
    const work = list.logins.find(login => login.id === 'claude-work');
    should(work).match({ label: 'Work', usedBy: ['main'], sharedWithTerminal: false, status: { word: 'ready' } });
    should(work?.signOut.sentence).equal('Sign out of Work? 1 runtime will need sign-in.');
    should(list.logins.find(login => login.id === 'claude-you')?.signOut.sentence).equal(
      'Sign out of claude-you? This also signs out claude in your terminal on box. No runtime uses it.',
    );
    should(list.logins.find(login => login.id === 'glm')).match({
      checkNow: { available: false },
      signIn: {
        available: false,
        reason: '"glm" is authenticated by its environment variables, so there is nothing to sign in to.',
      },
    });
  });

  it('should publish a dead host login as "Signed out — sign in again" and every other login that needs sign-in as before', async () => {
    const { service } = serviceOf({
      status: {
        view: async subject => statusOf(subject.id, subject.id === 'codex-team' ? 'ready' : 'needs_sign_in'),
        observe: async subject => statusOf(subject.id),
        checkNow: async subject => statusOf(subject.id),
        readForMove: async subject => statusOf(subject.id),
        readHostUsage: async subject => statusOf(subject.id),
        renewCodex: async () => 'unchanged',
      },
    });
    const list = await service.list();
    const label = (id: string) => list.logins.find(login => login.id === id)?.status.label;
    should(label('claude-you')).equal('Signed out — sign in again');
    should(label('claude-work')).equal('Needs sign-in');
    // A login that is a key has nothing to sign in to.
    should(label('glm')).equal('Needs a key');
    should(label('codex-team')).equal('Ready');
  });

  it('should carry the health job’s sign-in counter and ended level on a row, and nothing for a login it holds none for', async () => {
    const since = '2026-12-08T13:17:00.000Z' as never;
    const { service } = serviceOf({
      health: {
        peek: id =>
          id === 'claude-work'
            ? { signInCounter: 3, ended: { signIn: 3, reason: 'time_limit', since } }
            : id === 'codex-team'
              ? { signInCounter: 0 }
              : undefined,
      },
    });
    const list = await service.list();
    const row = (id: string) => list.logins.find(login => login.id === id);
    should(row('claude-work')?.signInCounter).equal(3);
    should(row('claude-work')?.ended).eql({ signIn: 3, reason: 'time_limit', since });
    should(row('codex-team')?.signInCounter).equal(0);
    should(row('codex-team')?.ended).be.undefined();
    should(row('glm')?.signInCounter).be.undefined();
  });

  it('should show a login file’s provider on its row, and none when the file names none', async () => {
    const { service } = serviceOf(
      {},
      {},
      files({
        tagged: { harness: 'claude-code', store: 'environment', env: { A: '1' }, provider: 'anthropic' },
        plain: { harness: 'claude-code' },
        half: { harness: 'codex' },
      }),
    );
    const list = await service.list();
    const row = (id: string) => list.logins.find(login => login.id === id);
    should(row('tagged')?.provider).equal('anthropic');
    should(row('plain')).not.have.property('provider');
    should(row('half')).not.have.property('provider');
  });

  it('should list a login without the health fields when the health read throws', async () => {
    const { service } = serviceOf({
      health: {
        peek: () => {
          throw new Error('not loaded');
        },
      },
    });
    should((await service.list()).logins).have.length(4);
  });

  it('should not read twice for two lists asked together, and read again after a failure', async () => {
    let failing = true;
    const { service, seen } = serviceOf({
      status: {
        view: async subject => {
          seen.push(`view ${subject.id}`);
          if (failing) throw new Error('status unreadable');
          return statusOf(subject.id);
        },
        observe: async subject => statusOf(subject.id),
        checkNow: async subject => statusOf(subject.id),
        readForMove: async subject => statusOf(subject.id),
        readHostUsage: async subject => statusOf(subject.id),
        renewCodex: async () => 'unchanged',
      },
    });
    const outcomes = await Promise.allSettled([service.list(), service.list()]);
    should(outcomes.map(outcome => outcome.status)).eql(['rejected', 'rejected']);
    should(seen.filter(entry => entry === 'view claude-work')).have.length(1);

    failing = false;
    should((await service.list()).logins).have.length(4);
  });

  it('should carry the label rule: two logins of one harness with one email need labels that differ', async () => {
    const twins = files({
      one: { harness: 'claude-code' },
      two: { harness: 'claude-code', label: 'Second' },
      four: { harness: 'claude-code', label: 'Second' },
      five: { harness: 'claude-code', label: 'Distinct' },
      three: { harness: 'codex' },
    });
    const { service } = serviceOf({ email: async () => 'you@example.com' }, {}, twins);
    const list = await service.list();
    should(list.logins.map(login => [login.id, login.needsLabel])).eql([
      ['five', false],
      ['four', true],
      ['one', true],
      ['three', false],
      ['two', true],
    ]);
  });

  it('should say the address in its own field only: no sentence made here holds it (a proposal is read later by ferrets)', async () => {
    const found = files({ one: { harness: 'claude-code', label: 'Studio' }, two: { harness: 'claude-code' } });
    const { service } = serviceOf({ email: async () => 'ada@studio.example' }, {}, found);
    const list = await service.list();
    should(list.logins.map(login => login.email)).eql(['ada@studio.example', 'ada@studio.example']);
    should(list.logins.map(login => login.signOut.sentence).join(' ')).not.containEql('ada@studio.example');
    should(list.logins.find(login => login.id === 'one')?.signOut.sentence).startWith('Sign out of Studio?');
    should(list.logins.find(login => login.id === 'two')?.signOut.sentence).startWith('Sign out of two?');
  });

  it('should not name a login by a label that is the address (an older copy made one of it)', async () => {
    const found = files({ one: { harness: 'claude-code', label: 'Ada@Studio.example' } });
    const { service } = serviceOf({ email: async () => 'ada@studio.example' }, {}, found);
    const [one] = (await service.list()).logins;
    should(one?.signOut.sentence).startWith('Sign out of one?');
    should(one?.signOut.sentence).not.match(/studio\.example/iu);
  });

  it('should carry where a clone came from, a disabled block and a budget it was stood against', async () => {
    const special = files({
      cloned: {
        harness: 'claude-code',
        clonedFrom: 'claude-work',
        clonedFromDaemon: 'other-box',
        disabled: { reason: 'spend limit', until: '2099-01-01' },
        budget: { daily: { hard: 5 } },
      },
    });
    const budget = {
      timeZone: 'UTC',
      timeZoneSet: true,
      level: 'ok',
      unpriced: 0,
      measured: true,
    };
    const { service } = serviceOf({ budget: { view: () => budget as never } }, {}, special);
    const [login] = (await service.list()).logins;
    should(login).match({
      clonedFrom: 'claude-work',
      clonedFromDaemon: 'other-box',
      disabled: { reason: 'spend limit', source: 'login' },
      budget,
    });
  });

  it('should show the owner’s mark “allowed for automatic moves” only for a login marked true whose file is in effect', async () => {
    const marked = files({
      on: { harness: 'claude-code', allowAutoMove: true },
      off: { harness: 'claude-code', allowAutoMove: false },
      unset: { harness: 'claude-code' },
      broken: { harness: 'claude-code', allowAutoMove: true },
    });
    const { service } = serviceOf({ fileInEffect: id => id !== 'broken' }, {}, marked);

    const rows = (await service.list()).logins;

    should(Object.fromEntries(rows.map(row => [row.id, row.allowAutoMove]))).deepEqual({
      broken: undefined,
      off: undefined,
      on: true,
      unset: undefined,
    });
  });

  it('should show the mark when nothing says a file is out of effect, and never answer a mark from before it was taken away', async () => {
    let allowed = true;
    let inEffect = true;
    const now = 1_000;
    const { service } = serviceOf(
      { listCache: { now: () => now, freshMs: 60_000 }, fileInEffect: () => inEffect },
      { logins: () => files({ work: { harness: 'claude-code', ...(allowed ? { allowAutoMove: true } : {}) } }) },
    );

    const before = (await service.list()).logins[0]?.allowAutoMove;
    // The file breaks (its last good version stays in effect): the catalogue is the same, the mark is not.
    inEffect = false;
    const broken = (await service.list()).logins[0]?.allowAutoMove;
    inEffect = true;
    allowed = false;
    const off = (await service.list()).logins[0]?.allowAutoMove;

    should([before, broken, off]).deepEqual([true, undefined, undefined]);
  });

  it('should lay an environment login’s provider quota over its usage', async () => {
    const reading: ProviderQuotaReading = {
      source: 'zai-coding-plan',
      via: 'endpoint',
      windows: [
        { label: '5h', usedPercent: 12, resetsAt: '2026-11-01T15:00:00.000Z' as never },
        { label: 'week', usedPercent: 40 },
      ],
      exhausted: false,
      unverified: false,
      at: '2026-11-01T10:00:00.000Z' as never,
    };
    const { service } = serviceOf({ providerQuota: { peek: id => (id === 'glm' ? reading : undefined) } });
    const glm = (await service.list()).logins.find(login => login.id === 'glm');
    should(glm?.usage).match({
      fiveHour: { usedPercent: 12, resetsAt: '2026-11-01T15:00:00.000Z' },
      weekly: { usedPercent: 40 },
      source: 'provider-quota',
      provider: { source: 'zai-coding-plan' },
    });
  });
});

describe('FleetCredentialsService — the usage pass and Check now', () => {
  it('should observe only the stored logins asked for, and say nothing when the logins cannot be read', async () => {
    const { service, seen } = serviceOf();
    await service.observeAll(['claude-work', 'glm']);
    should(seen).eql(['observe claude-work']);
    await service.observeAll();
    should(seen.filter(entry => entry.startsWith('observe'))).have.length(1 + 3);

    const broken = serviceOf(
      {},
      {
        logins: () => {
          throw new Error('unreadable');
        },
      },
    );
    await broken.service.observeAll();
    should(broken.seen).eql([]);
  });

  it('should refuse a Check now from a caller nobody can vouch for', async () => {
    const refusal = await rejection(serviceOf().service.check('claude-work', undefined, true));
    should(refusal.code).equal('fleet_credential_unauthorized');
  });

  it('should check a login now and answer its row', async () => {
    const { service, seen } = serviceOf();
    const row = await service.check('claude-work', GOVERNANCE, true);
    should(row.id).equal('claude-work');
    should(seen).eql(['check claude-work']);
  });

  it('should read what is left on the terminal’s own sign-in for a person’s Check now, never for a ferret or a start', async () => {
    const host = {
      resolveStore: (_id: string, credential: { readonly harness: 'claude' | 'codex' }) => ({
        harness: credential.harness,
        store: 'host' as const,
        unavailable: 'signed in in the terminal',
      }),
    } as unknown as Partial<FleetCredentialCatalogDeps>;
    const person = serviceOf({}, host);
    should((await person.service.list()).logins.find(login => login.id === 'claude-you')?.checkNow.available).be.true();
    await person.service.check('claude-you', GOVERNANCE, true);
    should(person.seen.filter(entry => !entry.startsWith('view'))).eql(['host usage claude-you person']);

    const ferret = serviceOf({}, host);
    should((await rejection(ferret.service.check('claude-you', GOVERNANCE, false))).code).equal(
      'fleet_credential_unavailable',
    );
    should(ferret.seen).eql([]);

    const start = serviceOf({}, host);
    should((await rejection(start.service.checkForLaunch('claude-you'))).code).equal('fleet_credential_unavailable');
    should(start.seen).eql([]);
  });

  it('should read a login that was just added once: the terminal’s own by its own door, any other as the usage pass does', async () => {
    const { service, seen } = serviceOf();
    await service.readNewUsage('claude-you', 'file');
    await service.readNewUsage('claude-you', 'person');
    await service.readNewUsage('claude-work', 'file');
    await service.readNewUsage('nobody', 'file');
    should(seen).eql(['host usage claude-you file', 'host usage claude-you person', 'observe claude-work']);
  });

  it('should refuse a Check now for a login that does not exist, or one that has nothing to check', async () => {
    const { service } = serviceOf();
    should((await rejection(service.checkForLaunch('nobody'))).code).equal('fleet_credential_unknown');
    const environment = await rejection(service.checkForLaunch('glm'));
    should(environment.code).equal('fleet_credential_unavailable');
    should(environment.message).equal('This login comes from environment variables, so there is nothing to check.');
    const unreachable = serviceOf({}, NO_PATHS);
    should((await rejection(unreachable.service.checkForLaunch('claude-work'))).code).equal(
      'fleet_credential_unavailable',
    );
  });
});

describe('FleetCredentialsService — the refresher’s renewal', () => {
  it('should renew through the status service and answer its closed word, and never a harness launch of its own', async () => {
    const { service, seen } = serviceOf();
    should(await service.renewAhead('claude-work')).equal('advanced');
    should(seen).eql(['renew claude-work']);
  });

  it('should refuse absent, unowned and unavailable logins without renewing', async () => {
    const { service } = serviceOf();
    should(await service.renewAhead('nobody')).equal('unavailable');
    should(await service.renewAhead('glm')).equal('not_owned');
    const host = serviceOf();
    should(await host.service.renewAhead('claude-you')).equal('not_owned');
    should(host.seen).eql([]);
    should(await serviceOf({}, NO_PATHS).service.renewAhead('claude-work')).equal('not_owned');
  });
});

describe('FleetCredentialsService — signing out', () => {
  const afterLogout = (word: 'ready' | 'needs_sign_in', code: number | string = 0) => {
    let signedOut = false;
    const ran: { command: readonly string[]; environment: Readonly<Record<string, string | undefined>> }[] = [];
    const world = serviceOf({
      status: {
        view: async subject => statusOf(subject.id, signedOut ? word : 'ready'),
        observe: async subject => statusOf(subject.id),
        checkNow: async subject => statusOf(subject.id),
        readForMove: async subject => statusOf(subject.id),
        readHostUsage: async subject => statusOf(subject.id),
        renewCodex: async () => 'unchanged',
      },
      run: async spec => {
        ran.push(spec);
        signedOut = true;
        return code;
      },
    });
    return { service: world.service, runs: ran };
  };

  it('should run the harness’s own logout against the one store and report the login signed out', async () => {
    const { service, runs } = afterLogout('needs_sign_in');
    const outcome = await service.signOut('claude-work');
    should(outcome.outcome).equal('signed-out');
    should(runs[0]?.command).eql(['/usr/bin/claude', 'auth', 'logout']);
    should(runs[0]?.environment).match({
      PATH: '/usr/bin',
      [CLAUDE_SECURE_STORAGE_VARIABLE]: '/fy/fleet/credentials/claude-work',
    });
  });

  it('should run the harness’s logout inside the login folder’s cache sweeps, around that one child only', async () => {
    const order: string[] = [];
    const world = serviceOf(
      {
        run: async () => {
          order.push('logout');
          return 0;
        },
      },
      {
        aroundChild: async (folder, run) => {
          order.push(`before ${folder}`);
          try {
            return await run();
          } finally {
            order.push(`after ${folder}`);
          }
        },
      },
    );
    await world.service.signOut('claude-work');
    should(order).eql([
      'before /fy/fleet/credentials/claude-work',
      'logout',
      'after /fy/fleet/credentials/claude-work',
    ]);
  });

  it('should say a Codex login is signed out with codex logout, in its own home', async () => {
    const { service, runs } = afterLogout('needs_sign_in');
    await service.signOut('codex-team');
    should(runs[0]?.command.slice(-1)).eql(['logout']);
    should(Object.keys(runs[0]?.environment ?? {})).containEql('CODEX_HOME');
  });

  it('should say a login that is still there afterwards failed to sign out, by the harness’s exit code', async () => {
    const quiet = afterLogout('ready', 0);
    should(await quiet.service.signOut('claude-work')).match({
      outcome: 'failed',
      reason: 'the harness said it signed out, but a login is still there',
    });
    const failing = afterLogout('ready', 3);
    should(await failing.service.signOut('claude-work')).match({
      outcome: 'failed',
      reason: 'the harness could not sign out (it exited with code 3)',
    });
    const killed = afterLogout('ready', 'SIGTERM');
    should(await killed.service.signOut('claude-work')).match({
      outcome: 'failed',
      reason: 'the harness could not sign out (it was ended by SIGTERM)',
    });
  });

  it('should mark a login none of whose harness commands is installed, and no other', async () => {
    const missing = await serviceOf({ locate: () => undefined }).service.list();
    should(missing.logins.every(login => login.cliMissing === true)).equal(true);
    const present = await serviceOf({}).service.list();
    should(present.logins.some(login => 'cliMissing' in login)).equal(false);
    // A login is driven by its own harness: Codex installed does not help a Claude login.
    const onlyCodex = await serviceOf({
      locate: harness => (harness === 'codex' ? '/usr/bin/codex' : undefined),
    }).service.list();
    should(onlyCodex.logins.find(login => login.id === 'codex-team')?.cliMissing).equal(undefined);
    should(onlyCodex.logins.find(login => login.id === 'claude-you')?.cliMissing).equal(true);
  });

  it('should say the harness command is not installed rather than run nothing', async () => {
    const { service, runs } = serviceOf({ program: async () => programAbsent('Claude Code') });
    should(await service.signOut('claude-work')).match({
      outcome: 'failed',
      reason:
        'Claude Code is not on this machine yet. Its own command signs a login out, so nothing was changed. Install Claude Code, then look again.',
    });
    should(runs).eql([]);
  });

  it('should refuse a login that does not exist, one with nothing to sign out of, and one that cannot be reached', async () => {
    const { service } = serviceOf();
    should((await rejection(service.signOut('nobody'))).code).equal('fleet_credential_unknown');
    const environment = await rejection(service.signOut('glm'));
    should(environment.code).equal('fleet_credential_unavailable');
    should(environment.message).equal(
      '"glm" is authenticated by its environment variables, so there is nothing to sign out of.',
    );
    const unreachable = serviceOf({}, NO_PATHS);
    should((await rejection(unreachable.service.signOut('claude-work'))).message).equal(
      'This login cannot be reached on this machine.',
    );
  });
});

describe('FleetCredentialsService — Test and the presets', () => {
  const tested: unknown[] = [];
  const environment = (presets: ProviderPresetCatalog = { presets: [] }) => ({
    catalog: async () => presets,
    presets: async () => [{ id: 'zai-glm' } as never],
    secretNames: async () => new Set<string>(['ZAI_API_KEY']),
    test: async (subject: unknown, consent: unknown) => {
      tested.push([subject, consent]);
      return {
        loginId: 'glm',
        ok: true,
        code: 'ok',
        message: 'Works.',
        spent: 'nothing',
        at: '2026-11-01T10:00:00.000Z',
      } as never;
    },
  });

  it('should refuse a Test from a caller nobody can vouch for', async () => {
    should((await rejection(serviceOf().service.test('glm', { allowInference: false }, undefined))).code).equal(
      'fleet_credential_unauthorized',
    );
  });

  it('should refuse a Test of a sign-in, and when this daemon has no environment support', async () => {
    const withEnvironment = serviceOf({ environment: environment() });
    const sentence = 'Only a login made from environment variables has a Test. Use Check now for a sign-in.';
    should(
      (await rejection(withEnvironment.service.test('claude-work', { allowInference: false }, GOVERNANCE))).message,
    ).equal(sentence);
    should((await rejection(serviceOf().service.test('glm', { allowInference: false }, GOVERNANCE))).message).equal(
      sentence,
    );
  });

  it('should hand the login, its preset and the consent to the Test', async () => {
    tested.length = 0;
    const logins = files({
      glm: { harness: 'claude-code', store: 'environment', preset: 'zai-glm', env: { A: '${secret:ZAI_API_KEY}' } },
    });
    const { service } = serviceOf({ environment: environment() }, {}, logins);
    const result = await service.test('glm', { allowInference: true }, GOVERNANCE);
    should(result.ok).be.true();
    should(tested[0]).match([{ id: 'glm', preset: { id: 'zai-glm' } }, { allowInference: true }]);
  });

  it('should offer the presets this daemon has, and none when it has none', async () => {
    should(await serviceOf().service.presets()).eql({ presets: [] });
    const catalog = { presets: [] } as ProviderPresetCatalog;
    should(await serviceOf({ environment: environment(catalog) }).service.presets()).equal(catalog);
  });
});

describe('FleetCredentialsService — launchStore', () => {
  it('should hand a host-kept Claude login the EMPTY selector without looking at any store', async () => {
    let inspected = 0;
    const { service } = serviceOf(
      {},
      {
        inspect: async () => {
          inspected += 1;
          return { reading: { state: 'valid' }, checked: [] };
        },
      },
    );

    should(await service.launchStore('claude-you')).eql({
      kind: 'host',
      variables: { [CLAUDE_SECURE_STORAGE_VARIABLE]: '' },
    });
    should(inspected).equal(0);
  });

  it('should name nothing for a Codex login or an environment login: their credential is not a Claude store', async () => {
    const { service } = serviceOf();

    should(await service.launchStore('codex-team')).eql({ kind: 'none' });
    should(await service.launchStore('glm')).eql({ kind: 'none' });
  });

  it('should give a Ferretry-kept Claude login its store variable, usable only while the store NOW holds a login', async () => {
    const inspections: CredentialStoreInspection[] = [
      { reading: { state: 'valid' }, checked: [] },
      { reading: { state: 'missing' }, checked: [{ location: 'the file /x.json', found: 'nothing' }] },
    ];
    const { service } = serviceOf({}, { inspect: async () => inspections.shift() as CredentialStoreInspection });
    const variables = { [CLAUDE_SECURE_STORAGE_VARIABLE]: '/fy/fleet/credentials/claude-work' };

    should(await service.launchStore('claude-work')).eql({ kind: 'owned', variables, usable: true });
    should(await service.launchStore('claude-work')).eql({ kind: 'owned', variables, usable: false });
  });

  it('should refuse a login nobody wrote', async () => {
    const { service } = serviceOf();

    await should(service.launchStore('ghost')).rejected();
  });
});

describe('FleetCredentialsService — launchStores', () => {
  it('should name what each stored login needs to be signed in, and leave out what has nothing to name', async () => {
    const logins = files({
      ...Object.fromEntries([...FILES].map(([id, file]) => [id, file as unknown as Record<string, unknown>])),
      'codex-you': { harness: 'codex', store: 'host' },
    });
    const { service } = serviceOf({}, {}, logins);

    should(await service.launchStores()).eql([
      { id: 'claude-work', variables: { [CLAUDE_SECURE_STORAGE_VARIABLE]: '/fy/fleet/credentials/claude-work' } },
      { id: 'claude-you', variables: { [CLAUDE_SECURE_STORAGE_VARIABLE]: '' } },
      { id: 'codex-team', variables: {}, signInFile: '/fy/fleet/credentials/codex-team/auth.json' },
    ]);
  });
});

describe('FleetCredentialsService — launchStores carries the organisation type for the channel default', () => {
  it('should name a Claude login’s organisation type from what the store reads, and leave it out when none is read', async () => {
    const asked: string[] = [];
    const { service } = serviceOf({
      organizationType: async source => {
        asked.push(source.harness === 'claude' ? source.accountFile : 'codex');
        return source.harness === 'claude' && source.accountFile.includes('claude-work')
          ? 'claude_enterprise'
          : undefined;
      },
    });

    const stores = await service.launchStores();

    should(stores.find(store => store.id === 'claude-work')).containEql({ organizationType: 'claude_enterprise' });
    should(stores.find(store => store.id === 'claude-you')).not.have.property('organizationType');
    // A Codex login has no organisation type to read: the store is never asked for it.
    should(stores.find(store => store.id === 'codex-team')).not.have.property('organizationType');
    should(asked).not.containEql('codex');
  });

  it('should leave it out when the store cannot read it (the reader throws, or the machine is wired without one)', async () => {
    const failing = serviceOf({
      organizationType: async () => {
        throw new Error('unreadable');
      },
    });
    const bare = serviceOf();

    for (const { service } of [failing, bare])
      should((await service.launchStores()).some(store => 'organizationType' in store)).be.false();
  });
});

describe('FleetCredentialsService — the account ids a launch signs in as', () => {
  it("should name the ids the store reads from the login's account file, and nothing for a login with no such file", async () => {
    const asked: string[] = [];
    const { service } = serviceOf({
      accountIds: async source => {
        asked.push(source.harness === 'claude' ? source.accountFile : 'codex');
        return { accountUuid: 'acct-1', organizationUuid: 'org-1' };
      },
    });

    should(await service.accountIds('claude-work')).eql({ accountUuid: 'acct-1', organizationUuid: 'org-1' });
    should(asked.some(path => path.includes('claude-work'))).be.true();
  });

  it('should answer nothing when the store cannot read them (the reader throws, or the machine is wired without one)', async () => {
    const failing = serviceOf({
      accountIds: async () => {
        throw new Error('unreadable');
      },
    });
    const bare = serviceOf();

    for (const { service } of [failing, bare]) should(await service.accountIds('claude-work')).be.undefined();
  });

  it("should ask the terminal's own account file for a Claude login shared with the terminal, and never an owned store", async () => {
    const asked: string[] = [];
    // As the daemon wires it: a host store is not reachable through the owned root, so it names no account file there.
    const world = (overrides: Partial<FleetCredentialsServiceDeps>) =>
      serviceOf(
        { accountIds: async source => (asked.push(JSON.stringify(source)), undefined), ...overrides },
        {
          paths: undefined,
          resolveStore: (_id, credential) => ({
            harness: credential.harness,
            store: 'host',
            unavailable: 'in your terminal',
          }),
        },
      ).service;

    const known = world({ hostAccountIds: async () => ({ accountUuid: 'acct-you', organizationUuid: 'org-you' }) });
    should(await known.accountIds('claude-you')).eql({ accountUuid: 'acct-you', organizationUuid: 'org-you' });
    should(await known.accountIds('codex-team')).be.undefined();
    const failing = world({
      hostAccountIds: async () => {
        throw new Error('unreadable');
      },
    });
    should(await failing.accountIds('claude-you')).be.undefined();
    should(await world({}).accountIds('claude-you')).be.undefined();
    should(asked).eql([]);
  });

  it('should answer nothing for a login that names no account file', async () => {
    const { service } = serviceOf({ accountIds: async () => ({ accountUuid: 'a', organizationUuid: 'o' }) });

    should(await service.accountIds('glm')).be.undefined();
  });
});

describe('FleetCredentialsService — an environment login in the list, and the kept list', () => {
  const environment = {
    catalog: async () => ({ presets: [] }) as ProviderPresetCatalog,
    presets: async () => [{ id: 'zai-glm', label: 'Z.ai GLM', docs: 'https://docs.example/zai' } as never],
    secretNames: async () => new Set<string>(['ZAI_API_KEY']),
    test: async () => ({}) as never,
  };

  it('should describe an environment login’s variables and the secrets held for them', async () => {
    const { service } = serviceOf({ environment });
    const list = await service.list();
    const glm = list.logins.find(login => login.id === 'glm');
    should(glm?.environment?.variables).containDeep([{ name: 'ANTHROPIC_AUTH_TOKEN' }]);
    should(list.logins.find(login => login.id === 'claude-work')?.environment).be.undefined();
  });

  it('should answer the same list again while it is fresh, and make a new one once it is stale', async () => {
    let now = 1_000;
    const { service, seen } = serviceOf({ listCache: { now: () => now, freshMs: 100 } });
    await service.list();
    const asked = seen.length;
    await service.list();
    should(seen.length).equal(asked);
    now += 500;
    await service.list();
    should(seen.length).be.above(asked);
  });

  it('should make the list again at once when the vault’s secret names changed, so a stored secret is never answered as missing', async () => {
    // The relocate two-daemons SIT: a secret deleted then stored again inside the keep was still "needs sign-in".
    let held = new Set<string>();
    const { service, seen } = serviceOf({
      environment: { ...environment, secretNames: async () => held },
      listCache: { now: () => 1_000, freshMs: 100_000 },
    });
    await service.list();
    const asked = seen.length;
    await service.list();
    should(seen.length).equal(asked);
    held = new Set(['ZAI_API_KEY']);
    await service.list();
    should(seen.length).be.above(asked);
  });
});

describe('FleetCredentialsService — the kept list after the health job moved a counter', () => {
  it('forgetKeptLists drops the fresh list, so the next list is made again', async () => {
    const { service, seen } = serviceOf({ listCache: { now: () => 1_000, freshMs: 100_000 } });
    await service.list();
    const asked = seen.length;
    await service.list();
    should(seen.length).equal(asked);
    service.forgetKeptLists();
    await service.list();
    should(seen.length).be.above(asked);
  });
});

describe('FleetCredentialsService — a login taken over that nothing answered on yet', () => {
  const KEYED = { ANTHROPIC_AUTH_TOKEN: { secretName: 'ZAI_API_KEY', required: true } };
  const worldOf = (env: Record<string, string>, presetEnv: Record<string, unknown> = KEYED) => {
    const waiting = new Set(['glm', 'claude-work']);
    const { service } = serviceOf(
      {
        environment: {
          catalog: async () => ({ presets: [] }) as ProviderPresetCatalog,
          presets: async () => [
            {
              id: 'zai-glm',
              label: 'Z.ai GLM',
              env: presetEnv,
              quota: { source: 'none', note: 'n' },
              test: { kind: 'none', reason: 'n' },
            } as never,
          ],
          secretNames: async () => new Set<string>(['ZAI_API_KEY']),
          test: async () => ({}) as never,
        },
        untried: { has: id => waiting.has(id), settle: async () => undefined, tried: async () => undefined },
        listCache: { now: () => 1_000, freshMs: 100_000 },
      },
      {},
      files({
        'claude-work': { harness: 'claude-code' },
        glm: { harness: 'claude-code', store: 'environment', preset: 'zai-glm', env },
      }),
    );
    const statusOfLogin = async (id: string) => (await service.list()).logins.find(login => login.id === id)?.status;
    return { waiting, statusOfLogin };
  };
  const WITH_KEY = { ANTHROPIC_AUTH_TOKEN: '${secret:ZAI_API_KEY}' };

  it('should say Not tried yet, never Ready, and Ready at the very next list once it answered', async () => {
    const w = worldOf(WITH_KEY);
    should(await w.statusOfLogin('glm')).match({ word: 'ready', label: 'Not tried yet', reason: 'not_checked_yet' });
    w.waiting.clear();
    should(await w.statusOfLogin('glm')).match({ word: 'ready', label: 'Ready' });
  });

  it('should say it needs a key where its provider takes one and it holds none', async () => {
    const w = worldOf({ ANTHROPIC_BASE_URL: 'https://gate.example.test' });
    should(await w.statusOfLogin('glm')).match({
      word: 'needs_sign_in',
      label: 'Needs a key',
      explanation: /held no key/u,
    });
    // One that is signed in by the cloud's own tools waits for no key, nor does one that may go without.
    for (const free of [
      { AWS_PROFILE: { required: true } },
      { ANTHROPIC_AUTH_TOKEN: { secretName: 'X', required: false } },
    ])
      should(await worldOf({ AWS_PROFILE: 'acme' }, free).statusOfLogin('glm')).match({ label: 'Not tried yet' });
  });

  it('should leave a login that has a sign-in of its own as it is', async () => {
    should(await worldOf(WITH_KEY).statusOfLogin('claude-work')).match({ word: 'ready', label: 'Ready' });
  });
});
