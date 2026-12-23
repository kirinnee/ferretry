import { describe, it } from 'bun:test';
import should from 'should';
import { fixedClock } from '@ferretry/kernel/testing';
import { milliseconds } from '@ferretry/std';
import {
  IMPORT_MAX_BYTES,
  IMPORT_MAX_ROWS,
  IMPORT_STAGES_MAX,
  IMPORT_TTL_MS,
  type ImportId,
} from '../../../../contract/routes/index.ts';
import { AccountDirectory, AccountVault, LoginStoreLock } from '../lib.ts';
import { CLOCK, FakeSecretCipher, MemoryLoginIndex, MemorySecretDocuments } from '../support.ts';
import {
  AccountImports,
  ImportProofMissing,
  type ImportRefused,
  importSubject,
  type ImportPorts,
} from '../../../../daemon/lib/import/stages.ts';

const SEED_LINK = 'otpauth://totp/GitHub:octo?secret=JBSWY3DPEHPK3PXP&issuer=GitHub';
const HEADER = 'Title,Url,Username,Password,OTPAuth,Favorite,Archived,Tags,Notes';
const FILE = [
  HEADER,
  `GitHub,https://github.com/login,octo,pw-github-1234,${SEED_LINK},0,0,,note-private-text`,
  'Plain,example.com,me@example.com,pw-plain-5678,,0,0,,',
  'Short,short.example,s,abc,,0,0,,',
].join('\n');

/** A cipher whose seals fail on demand: a failure in the MIDDLE of a commit. */
class FlakyCipher extends FakeSecretCipher {
  constructor(private readonly fail: () => boolean) {
    super();
  }
  override async seal(name: string, plaintext: string) {
    if (this.fail()) throw new Error('disk full sealing a value');
    return await super.seal(name, plaintext);
  }
}

function world(options: { failSeal?: () => boolean; schedule?: ImportPorts['schedule'] } = {}) {
  const index = new MemoryLoginIndex();
  const sealed = new MemorySecretDocuments();
  const cipher = options.failSeal === undefined ? new FakeSecretCipher() : new FlakyCipher(options.failSeal);
  const lock = new LoginStoreLock();
  let key = 0;
  const directory = new AccountDirectory(index, sealed, cipher, CLOCK, {
    lock,
    newKey: () => `L${(++key).toString(16).toUpperCase().padStart(24, '0')}`,
  });
  const vault = new AccountVault(index, sealed, cipher, { lock, clock: CLOCK });
  const clock = fixedClock('2026-12-21T00:00:00.000Z');
  let id = 0;
  const imports = new AccountImports({
    directory,
    clock: { now: () => clock.nowMs() },
    schedule: options.schedule ?? ((expire, delay) => clock.after(milliseconds(delay), expire)),
    importId: () => `ims_${String(++id).padStart(24, '0')}` as ImportId,
  });
  return {
    index,
    directory,
    vault,
    imports,
    advance: (ms: number) => clock.advance(ms),
  };
}

const proves = (subject: string) => (given: string) => given === subject;
const refusalOf = async (work: Promise<unknown>): Promise<ImportRefused | undefined> =>
  (await work.then(
    () => undefined,
    (error: unknown) => error,
  )) as ImportRefused | undefined;

describe('the preview', () => {
  it('should retain nothing if expiry cannot be scheduled', async () => {
    const { imports } = world({
      schedule: () => {
        throw new Error('the clock is stopped');
      },
    });
    await should(imports.stage(FILE)).be.rejectedWith('the clock is stopped');
    should(await imports.list()).eql([]);
  });
  it('should enforce the byte cap even for a direct service caller', async () => {
    const { imports } = world();
    should((await refusalOf(imports.stage('x'.repeat(IMPORT_MAX_BYTES + 1))))?.status).equal(413);
    should(await imports.list()).eql([]);
  });

  it('should retain nothing and schedule nothing if the account listing fails during staging', async () => {
    let scheduled = 0;
    const { imports, directory } = world({
      schedule: () => {
        scheduled += 1;
        return () => {};
      },
    });
    directory.keyedList = async () => {
      throw new Error('the account directory is unavailable');
    };
    await should(imports.stage(FILE)).be.rejectedWith('the account directory is unavailable');
    should(scheduled).equal(0);
    should(await imports.list()).eql([]);
  });
  it('should flag every unusable field without showing its value or silently truncating a save', async () => {
    const { imports } = world();
    for (const [line, problem] of [
      [`Mail,a.example,u,pw-long-enough,bad-seed,0,0,,`, 'seed_unusable'],
      [`Mail,a.example,u,pw-long-enough,,0,0,,${'n'.repeat(4001)}`, 'note_too_long'],
      [`${'n'.repeat(81)},a.example,u,pw-long-enough,,0,0,,`, 'name_too_long'],
      [`Mail,a.example,${'u'.repeat(257)},pw-long-enough,,0,0,,`, 'username_too_long'],
      [',,,pw-long-enough,,0,0,,', 'name_missing'],
      ['Mail,not a site,u,pw-long-enough,,0,0,,', 'site_unusable'],
    ]) {
      const preview = await imports.stage(`${HEADER}\n${line}`);
      should(preview.rows[0]?.problem).equal(problem);
      should(
        (await refusalOf(imports.commit(preview.id, { items: [{ row: 0 }], seeds: true }, () => true)))?.code,
      ).equal('invalid_import_selection');
      imports.cancel(preview.id);
    }
  });
  it('should list names, hosts, usernames and flags, and never a password, a note or a seed', async () => {
    const { imports } = world();
    const preview = await imports.stage(FILE);
    should(preview.format).equal('1password');
    should(preview.rows).match([
      { row: 0, name: 'GitHub', host: 'github.com', username: 'octo', hasPassword: true, hasNote: true, hasSeed: true },
      { row: 1, name: 'Plain', host: 'example.com', hasPassword: true, hasNote: false, hasSeed: false },
      { row: 2, name: 'Short', problem: 'password_unusable' },
    ]);
    const wire = JSON.stringify(preview);
    for (const secret of ['pw-github-1234', 'pw-plain-5678', 'note-private-text', 'JBSWY3DPEHPK3PXP', 'abc,'])
      should(wire).not.containEql(secret);
  });

  it('should show a name with control characters as one clean line, and flag a username the store cannot keep', async () => {
    const { imports } = world();
    const odd = [HEADER, '"Bell\u0007 and\nbreak",odd.example,"us\u0000er",pw-odd-12345,,0,0,,'].join('\n');
    const preview = await imports.stage(odd);
    should(preview.rows[0]).match({ name: 'Bell and break', problem: 'username_unusable' });
  });

  it('should never change a username silently: flag any nonempty one the store cannot keep exactly', async () => {
    const { imports } = world();
    for (const cell of ['  octo ', ' octo', 'octo ', '   ', '\t', 'oc\u0007to', 'octo\u200B', '\u202Eoctо']) {
      const preview = await imports.stage([HEADER, `Mail,mail.example,"${cell}",pw-long-enough,,0,0,,`].join('\n'));
      should([cell, preview.rows[0]?.problem]).eql([cell, 'username_unusable']);
      should(
        (await refusalOf(imports.commit(preview.id, { items: [{ row: 0 }], seeds: false }, () => true)))?.code,
      ).equal('invalid_import_selection');
      imports.cancel(preview.id);
    }
    const empty = await imports.stage([HEADER, 'Mail,mail.example,,pw-long-enough,,0,0,,'].join('\n'));
    should(empty.rows[0]?.problem).be.undefined();
    should(empty.rows[0]?.username).be.undefined();
  });

  it('should leave raw control and format characters out of a rejected username in the preview, keeping the warning', async () => {
    const { imports } = world();
    const hostile = '\u001B[2J\u001B]0;owned\u0007o\u202Ec\u200Bto\u0085\u2028 ';
    const preview = await imports.stage([HEADER, `Mail,mail.example,"${hostile}",pw-long-enough,,0,0,,`].join('\n'));
    const shown = preview.rows[0]?.username ?? '';
    should(preview.rows[0]?.problem).equal('username_unusable');
    should(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(shown)).be.false();
    should(shown.length).be.belowOrEqual(256);
    should(shown).containEql('o');
    const long = await imports.stage(
      [HEADER, `Mail,mail.example,"${'\u200B'.repeat(256)}",pw-long-enough,,0,0,,`].join('\n'),
    );
    should(long.rows[0]?.problem).equal('username_unusable');
    should((long.rows[0]?.username ?? '').length).be.belowOrEqual(256);
  });

  it('should flag an unpaired surrogate in a username at the first preview, in every later one and at commit, saving nothing', async () => {
    const { imports, directory } = world();
    for (const cell of ['oc\uD800to', 'octo\uDC00', '\uDBFFoctо']) {
      const preview = await imports.stage([HEADER, `Mail,mail.example,"${cell}",pw-long-enough,,0,0,,`].join('\n'));
      should([cell, preview.rows[0]?.problem]).eql([cell, 'username_unusable']);
      // Neither the first answer nor any later one carries the surrogate raw or as a replacement character.
      const seen = [preview, ...(await imports.list()), await imports.view(preview.id)].map(each => each.rows[0]);
      for (const row of seen) {
        should(row?.problem).equal('username_unusable');
        should(/[\uD800-\uDFFF\uFFFD]/u.test(row?.username ?? '')).be.false();
      }
      should(
        (await refusalOf(imports.commit(preview.id, { items: [{ row: 0 }], seeds: false }, () => true)))?.code,
      ).equal('invalid_import_selection');
      imports.cancel(preview.id);
    }
    should((await directory.list()).accounts).eql([]);
  });

  it('should carry username_unusable even when another field of the same row is also unusable', async () => {
    const { imports } = world();
    const edge = await imports.stage([HEADER, 'Short,short.example," octo ",abc,,0,0,,'].join('\n'));
    should(edge.rows[0]?.problem).equal('username_unusable');
    const hidden = await imports.stage([HEADER, `Short,short.example,"oc\u200Bto",abc,${'bad-seed'},0,0,,`].join('\n'));
    should(hidden.rows[0]?.problem).equal('username_unusable');
    const site = await imports.stage([HEADER, 'Site,"http://",oc\u0007to,pw-long-enough,,0,0,,'].join('\n'));
    should(site.rows[0]?.problem).equal('username_unusable');
  });

  it('should escape U+2028 and U+2029 between ordinary characters of a rejected username', async () => {
    const { imports } = world();
    for (const [separator, shown] of [
      ['\u2028', '\\u{2028}'],
      ['\u2029', '\\u{2029}'],
    ] as const) {
      const preview = await imports.stage(
        [HEADER, `Mail,mail.example,"oc${separator}to",pw-long-enough,,0,0,,`].join('\n'),
      );
      should(preview.rows[0]?.problem).equal('username_unusable');
      should(preview.rows[0]?.username).equal(`oc${shown}to`);
    }
  });

  it('should keep a username exactly as supplied, interior spaces included, and tell two spellings apart', async () => {
    const { imports, directory, index } = world();
    await directory.putAccount('SINGLE', { label: 'Single', username: 'a b', password: 'pw-old-password' });
    await directory.addSignIn('SINGLE', { place: { kind: 'site', domains: ['spaces.example'], match: [] } });
    const preview = await imports.stage([HEADER, 'Spaces,spaces.example,"a  b",pw-spaces-1234,,0,0,,'].join('\n'));
    should(preview.rows[0]?.username).equal('a  b');
    should(preview.rows[0]?.problem).be.undefined();
    should(preview.rows[0]?.duplicateOf).be.undefined();
    const request = { items: [{ row: 0 }], seeds: false };
    const { subject } = await imports.subjectOf(preview.id, request);
    const result = await imports.commit(preview.id, request, proves(subject));
    const handle = result.created[0]!;
    should(index.accounts.accounts[handle]?.username).equal('a  b');
  });

  it('should flag a title with a joined emoji on its row, and still list every other waiting import', async () => {
    const { imports } = world();
    const first = await imports.stage(FILE);
    const joined = await imports.stage(
      [HEADER, '"Dev \u{1F469}\u200D\u{1F4BB}",joined.example,me,pw-joined-1234,,0,0,,'].join('\n'),
    );
    should(joined.rows[0]?.problem).equal('name_unusable');
    should((await refusalOf(imports.commit(joined.id, { items: [{ row: 0 }], seeds: false }, () => true)))?.code).equal(
      'invalid_import_selection',
    );
    should((await imports.list()).map(each => each.id)).eql([first.id, joined.id]);
  });

  it('should refuse, holding nothing, a file whose preview cannot be sent, so the other imports still list', async () => {
    const { imports, directory } = world();
    const first = await imports.stage(FILE);
    const listing = await directory.keyedList();
    const original = directory.keyedList.bind(directory);
    directory.keyedList = async () =>
      ({
        ...listing,
        accounts: [{ id: 'not a handle', label: 'X', username: 'octo' }],
        signIns: [{ account: 'not a handle', place: { kind: 'site', domains: ['github.com'] } }],
        keys: new Map([['not a handle', 'LAAAAAAAAAAAAAAAAAAAAAAAA']]),
      }) as never;
    const refusal = await refusalOf(imports.stage(FILE));
    directory.keyedList = original;
    should(refusal?.code).equal('malformed_import');
    should((await imports.list()).map(each => each.id)).eql([first.id]);
  });

  it('should name the same existing account in the preview and the commit when two share a site and username', async () => {
    const { imports, directory, index } = world();
    // Storage order is A then B; label order is B ("Alpha") then A ("Zeta"): the two orders used to disagree.
    await directory.putAccount('ZETA', { label: 'Zeta', username: 'octo', password: 'pw-old-password' });
    await directory.addSignIn('ZETA', { place: { kind: 'site', domains: ['github.com'], match: [] } });
    await directory.putAccount('ALPHA', { label: 'Alpha', username: 'octo', password: 'pw-old-password-2' });
    await directory.addSignIn('ALPHA', { place: { kind: 'site', domains: ['github.com'], match: [] } });
    const keyZeta = index.accounts.accounts.ZETA!.key;
    const keyAlpha = index.accounts.accounts.ALPHA!.key;
    should(keyZeta < keyAlpha).be.true();
    const preview = await imports.stage(FILE);
    should(preview.rows[0]).match({ duplicateOf: 'ZETA', duplicateKey: keyZeta });
    // The old (label-first) pick is refused as stale, and a refresh does not offer it again.
    const wrong = { items: [{ row: 0, replacePassword: true, duplicateKey: keyAlpha }], seeds: false };
    should((await refusalOf(imports.subjectOf(preview.id, wrong)))?.code).equal('stale_import_preview');
    should((await imports.view(preview.id)).rows[0]?.duplicateKey).equal(keyZeta);
    const right = { items: [{ row: 0, replacePassword: true, duplicateKey: keyZeta }], seeds: false };
    const { subject } = await imports.subjectOf(preview.id, right);
    const result = await imports.commit(preview.id, right, proves(subject));
    should(result.replaced).eql(['ZETA']);
  });

  it('should flag a login that already exists at the same host with the same username', async () => {
    const { imports, directory } = world();
    await directory.putAccount('GITHUB', { label: 'GitHub', username: 'OCTO', password: 'pw-old-password' });
    await directory.addSignIn('GITHUB', { place: { kind: 'site', domains: ['github.com'], match: [] } });
    const preview = await imports.stage(FILE);
    should(preview.rows[0]?.duplicateOf).equal('GITHUB');
    should(preview.rows[1]?.duplicateOf).be.undefined();
  });

  it('should refuse a file whose header is unknown, holding nothing, and cap the staged imports', async () => {
    const { imports } = world();
    should((await refusalOf(imports.stage('a,b\n1,2')))?.code).equal('unknown_import_format');
    should(await imports.list()).eql([]);
    for (let n = 0; n < IMPORT_STAGES_MAX; n += 1) await imports.stage(FILE);
    should((await refusalOf(imports.stage(FILE)))?.code).equal('import_stages_full');
  });

  it('should retain at most the cap when two stages overlap with one slot left', async () => {
    const { imports } = world();
    for (let n = 0; n < IMPORT_STAGES_MAX - 1; n += 1) await imports.stage(FILE);
    const outcomes = await Promise.all(
      [imports.stage(FILE), imports.stage(FILE)].map(async work => await refusalOf(work)),
    );
    should(outcomes.filter(each => each !== undefined).map(each => each?.code)).eql(['import_stages_full']);
    should((await imports.list()).length).equal(IMPORT_STAGES_MAX);
  });

  it('should refuse more rows than the cap', async () => {
    const { imports } = world();
    const many = [
      HEADER,
      ...Array.from(
        { length: IMPORT_MAX_ROWS + 1 },
        (_, n) => `T${String(n)},a${String(n)}.example,u,pw-long-enough,,0,0,,`,
      ),
    ];
    should((await refusalOf(imports.stage(many.join('\n'))))?.code).equal('import_too_many_rows');
  });
});

describe('the commit', () => {
  it('should refuse a commit that expires while waiting for the directory lock', async () => {
    const { imports, directory, advance } = world();
    const preview = await imports.stage(FILE);
    let release = () => {};
    const barrier = new Promise<void>(resolve => {
      release = resolve;
    });
    let entered = () => {};
    const locked = new Promise<void>(resolve => {
      entered = resolve;
    });
    const first = directory.transact(async () => {
      entered();
      await barrier;
    });
    await locked;
    let claims = 0;
    const pending = refusalOf(
      imports.commit(preview.id, { items: [{ row: 0 }], seeds: false }, () => {
        claims += 1;
        return true;
      }),
    );
    await advance(IMPORT_TTL_MS);
    release();
    await first;
    should((await pending)?.code).equal('unknown_import');
    should(claims).equal(0);
    should((await directory.list()).accounts).eql([]);
  });
  it('should count only seeds actually saved, excluding password-only replacements and later duplicates in a file', async () => {
    const { imports, directory } = world();
    await directory.putAccount('GITHUB', { label: 'GitHub', username: 'octo', password: 'pw-old-password' });
    await directory.addSignIn('GITHUB', { place: { kind: 'site', domains: ['github.com'], match: [] } });
    const preview = await imports.stage(FILE);
    const request = {
      items: [{ row: 0, replacePassword: true, duplicateKey: preview.rows[0]?.duplicateKey }],
      seeds: true,
    };
    const { subject, seeds } = await imports.subjectOf(preview.id, request);
    should(seeds).equal(0);
    const missing = (await imports
      .commit(preview.id, request, () => false)
      .catch((error: unknown) => error)) as ImportProofMissing;
    should(missing.summary).equal('Save 1 login');
    should((await imports.commit(preview.id, request, proves(subject))).seeds).equal(0);
    const fresh = await imports.stage(
      [
        HEADER,
        `Mail,new.example,u,pw-new-password,${SEED_LINK},0,0,,`,
        `Other,new.example,U,pw-other-password,${SEED_LINK},0,0,,`,
      ].join('\n'),
    );
    const two = { items: [{ row: 0 }, { row: 1 }], seeds: true };
    const proof = await imports.subjectOf(fresh.id, two);
    should(proof.seeds).equal(1);
    should((await imports.commit(fresh.id, two, proves(proof.subject))).seeds).equal(1);
  });

  it('should reject a reviewed replacement when the handle now names a different immutable account', async () => {
    const { imports, directory, index } = world();
    await directory.putAccount('GITHUB', { label: 'GitHub', username: 'octo', password: 'pw-old-password' });
    await directory.addSignIn('GITHUB', { place: { kind: 'site', domains: ['github.com'], match: [] } });
    const preview = await imports.stage(FILE);
    const request = {
      items: [{ row: 0, replacePassword: true, duplicateKey: preview.rows[0]?.duplicateKey }],
      seeds: false,
    };
    const proof = await imports.subjectOf(preview.id, request);
    // Simulate removal/recreation at the same handle while the owner has the passkey sheet open.
    const old = index.accounts.accounts.GITHUB!;
    const nextKey = 'LFFFFFFFFFFFFFFFFFFFFFFFF';
    index.accounts.accounts.GITHUB = { ...old, key: nextKey };
    for (const [id, signIn] of Object.entries(index.accounts.signIns))
      index.accounts.signIns[id] = { ...signIn, account: nextKey };
    let claims = 0;
    should(
      (
        await refusalOf(
          imports.commit(preview.id, request, subject => {
            claims += 1;
            return subject === proof.subject;
          }),
        )
      )?.code,
    ).equal('stale_import_preview');
    should(claims).equal(0);
    const refreshed = await imports.view(preview.id);
    should(refreshed.rows[0]?.duplicateKey).equal(nextKey);
    const next = { ...request, items: [{ ...request.items[0]!, duplicateKey: refreshed.rows[0]?.duplicateKey }] };
    should((await imports.subjectOf(preview.id, next)).subject).not.equal(proof.subject);
  });

  it('should reject a new row that became a duplicate and unreviewed replacement requests', async () => {
    const { imports, directory } = world();
    const preview = await imports.stage(FILE);
    should(
      (await refusalOf(imports.subjectOf(preview.id, { items: [{ row: 0, replacePassword: true }], seeds: false })))
        ?.code,
    ).equal('invalid_import_selection');
    await directory.putAccount('GITHUB', { label: 'GitHub', username: 'octo', password: 'pw-old-password' });
    await directory.addSignIn('GITHUB', { place: { kind: 'site', domains: ['github.com'], match: [] } });
    should(
      (await refusalOf(imports.commit(preview.id, { items: [{ row: 0 }], seeds: false }, () => true)))?.code,
    ).equal('stale_import_preview');
  });
  it('should save only the ticked rows as logins that ask first, sealing the password and the note', async () => {
    const { imports, directory, index, vault } = world();
    const { id } = await imports.stage(FILE);
    const request = { items: [{ row: 1 }], seeds: false };
    const { subject } = await imports.subjectOf(id, request);
    const result = await imports.commit(id, request, proves(subject));
    should(result).match({ created: ['PLAIN'], replaced: [], skippedDuplicates: 0, seeds: 0 });
    const listed = await directory.list();
    should(listed.accounts.map(account => account.id)).eql(['PLAIN']);
    should(listed.accounts[0]).match({ kind: 'login', username: 'me@example.com', fields: { password: true } });
    should(listed.signIns[0]?.place).match({ kind: 'site', domains: ['example.com'] });
    // Nothing for an unticked row, and no secret in the index: the password rests sealed.
    should(JSON.stringify(index.accounts)).not.containEql('pw-plain-5678');
    should(JSON.stringify(index.accounts)).not.containEql('GitHub');
    should([...(await vault.values()).values()]).containEql('pw-plain-5678');
  });

  it('should seal a note as private and save it only on a login that was ticked', async () => {
    const { imports, directory, vault } = world();
    const { id } = await imports.stage(FILE);
    const request = { items: [{ row: 0 }], seeds: false };
    await imports.commit(id, request, proves((await imports.subjectOf(id, request)).subject));
    const account = (await directory.list()).accounts[0];
    should(account?.note).match({ sealed: true });
    should(JSON.stringify(account)).not.containEql('note-private-text');
    should([...(await vault.values()).values()]).containEql('note-private-text');
  });

  it('should skip code seeds unless ticked, and bind the proof to the seed count', async () => {
    const { imports, directory } = world();
    const { id } = await imports.stage(FILE);
    const without = { items: [{ row: 0 }], seeds: false };
    const withSeeds = { items: [{ row: 0 }], seeds: true };
    const a = await imports.subjectOf(id, without);
    const b = await imports.subjectOf(id, withSeeds);
    should(a.seeds).equal(0);
    should(b.seeds).equal(1);
    should(a.subject).not.equal(b.subject);
    // A proof for "no seeds" does not commit "with seeds".
    await should(imports.commit(id, withSeeds, proves(a.subject))).be.rejectedWith(ImportProofMissing);
    should((await directory.list()).accounts).eql([]);
    const result = await imports.commit(id, withSeeds, proves(b.subject));
    should(result.seeds).equal(1);
    should((await directory.list()).accounts[0]?.factors).match([{ kind: 'totp', issuer: 'GitHub' }]);
  });

  it('should keep no seed when the row is saved without ticking seeds', async () => {
    const { imports, directory } = world();
    const { id } = await imports.stage(FILE);
    const request = { items: [{ row: 0 }], seeds: false };
    await imports.commit(id, request, proves((await imports.subjectOf(id, request)).subject));
    should((await directory.list()).accounts[0]?.factors).eql([]);
  });

  it('should bind a proof to the exact selection and refuse one for another', async () => {
    const { imports, directory } = world();
    const { id } = await imports.stage(FILE);
    const one = { items: [{ row: 0 }], seeds: false };
    const two = { items: [{ row: 0 }, { row: 1 }], seeds: false };
    const reordered = { items: [{ row: 1 }, { row: 0 }], seeds: false };
    const proofOne = (await imports.subjectOf(id, one)).subject;
    const proofTwo = (await imports.subjectOf(id, two)).subject;
    should(proofOne).not.equal(proofTwo);
    should((await imports.subjectOf(id, reordered)).subject).equal(proofTwo);
    const refused = await imports.commit(id, two, proves(proofOne)).catch((error: unknown) => error);
    should(refused).be.instanceOf(ImportProofMissing);
    should((refused as ImportProofMissing).subject).equal(proofTwo);
    should((await directory.list()).accounts).eql([]);
    should(importSubject(id, { items: [{ row: 0, replace: false }], seedRows: [] })).not.equal(
      importSubject('ims_ffffffffffffffffffffffff', { items: [{ row: 0, replace: false }], seedRows: [] }),
    );
  });

  it('should bind a proof to a whole SHA-256 that every single field changes', () => {
    type Selection = Parameters<typeof importSubject>[1];
    const row = { row: 0, replace: false };
    const selections: Selection[] = [
      { items: [row], seedRows: [] },
      { items: [{ ...row, row: 1 }], seedRows: [] },
      { items: [{ ...row, replace: true }], seedRows: [] },
      { items: [{ ...row, duplicateKey: 'a' } as Selection['items'][number]], seedRows: [] },
      { items: [row], seedRows: [0] },
    ];
    const subjects = selections.map(selection => importSubject('ims_ffffffffffffffffffffffff', selection));
    should(new Set(subjects).size).equal(selections.length);
    for (const subject of subjects) should(subject).match(/^imp_[0-9a-f]{64}$/u);
  });

  it('should skip a duplicate by default and replace its password only when ticked', async () => {
    const { imports, directory, vault } = world();
    await directory.putAccount('GITHUB', { label: 'GitHub', username: 'octo', password: 'pw-old-password' });
    await directory.addSignIn('GITHUB', { place: { kind: 'site', domains: ['github.com'], match: [] } });
    const plain = await imports.stage(FILE);
    const duplicateKey = plain.rows[0]?.duplicateKey;
    const skip = { items: [{ row: 0, duplicateKey }, { row: 1 }], seeds: false };
    const skipped = await imports.commit(plain.id, skip, proves((await imports.subjectOf(plain.id, skip)).subject));
    should(skipped).match({ created: ['PLAIN'], replaced: [], skippedDuplicates: 1 });
    should([...(await vault.values()).values()]).containEql('pw-old-password');
    const again = await imports.stage(FILE);
    const replace = { items: [{ row: 0, replacePassword: true, duplicateKey }], seeds: false };
    const replaced = await imports.commit(
      again.id,
      replace,
      proves((await imports.subjectOf(again.id, replace)).subject),
    );
    should(replaced).match({ created: [], replaced: ['GITHUB'] });
    should([...(await vault.values()).values()]).containEql('pw-github-1234');
    should((await directory.list()).accounts.length).equal(2);
  });

  it('should give a second login of the same name its own handle', async () => {
    const { imports, directory } = world();
    const twice = [HEADER, 'Mail,a.example,one,pw-one-12345,,0,0,,', 'Mail,b.example,two,pw-two-12345,,0,0,,'].join(
      '\n',
    );
    const { id } = await imports.stage(twice);
    const request = { items: [{ row: 0 }, { row: 1 }], seeds: false };
    await imports.commit(id, request, proves((await imports.subjectOf(id, request)).subject));
    should((await directory.list()).accounts.map(account => account.id)).eql(['MAIL', 'MAIL_2']);
  });

  it('should treat a second login of the same file at the same host and username as a duplicate of the first', async () => {
    const { imports, directory } = world();
    const twice = [
      HEADER,
      'Mail,a.example,one,pw-one-12345,,0,0,,',
      'Mail again,a.example,ONE,pw-two-12345,,0,0,,',
    ].join('\n');
    const { id } = await imports.stage(twice);
    const request = { items: [{ row: 0 }, { row: 1 }], seeds: false };
    const result = await imports.commit(id, request, proves((await imports.subjectOf(id, request)).subject));
    should(result).match({ created: ['MAIL'], skippedDuplicates: 1 });
    should((await directory.list()).accounts.length).equal(1);
  });

  it('should refuse a selection naming a missing, repeated or unusable row', async () => {
    const { imports } = world();
    const { id } = await imports.stage(FILE);
    for (const items of [[{ row: 9 }], [{ row: 0 }, { row: 0 }], [{ row: 2 }]])
      should((await refusalOf(imports.subjectOf(id, { items, seeds: false })))?.code).equal('invalid_import_selection');
  });

  it('should write nothing when a value fails mid-commit, and leave the import waiting', async () => {
    let sealed = 0;
    const { imports, directory, index } = world({ failSeal: () => ++sealed === 2 });
    const twice = [HEADER, 'Mail,a.example,one,pw-one-12345,,0,0,,', 'Other,b.example,two,pw-two-12345,,0,0,,'].join(
      '\n',
    );
    const { id } = await imports.stage(twice);
    const request = { items: [{ row: 0 }, { row: 1 }], seeds: false };
    await should(imports.commit(id, request, proves((await imports.subjectOf(id, request)).subject))).be.rejected();
    should((await directory.list()).accounts).eql([]);
    should(index.document).be.undefined();
    should((await imports.list()).map(each => each.id)).eql([id]);
  });

  it('should drop the file after a commit, so a second commit finds nothing', async () => {
    const { imports } = world();
    const { id } = await imports.stage(FILE);
    const request = { items: [{ row: 1 }], seeds: false };
    await imports.commit(id, request, proves((await imports.subjectOf(id, request)).subject));
    should((await refusalOf(imports.view(id)))?.code).equal('unknown_import');
    should(await imports.list()).eql([]);
  });
});

describe('what is held', () => {
  it('should zero an idle file at scheduled expiry without a further import operation', async () => {
    const { imports, advance } = world();
    await imports.stage(FILE);
    const original = Buffer.prototype.fill;
    const zeroed: number[] = [];
    Buffer.prototype.fill = function (this: Buffer, ...args: Parameters<Buffer['fill']>) {
      if (args[0] === 0) zeroed.push(this.length);
      return original.apply(this, args);
    } as Buffer['fill'];
    try {
      await advance(IMPORT_TTL_MS);
    } finally {
      Buffer.prototype.fill = original;
    }
    should(zeroed).eql([Buffer.byteLength(FILE, 'utf16le')]);
    should(await imports.list()).eql([]);
  });
  it('should drop a staged import at its time to live and when cancelled', async () => {
    const { imports, advance } = world();
    const first = await imports.stage(FILE);
    const second = await imports.stage(FILE);
    should(imports.cancel(second.id)).be.true();
    should(imports.cancel(second.id)).be.false();
    await advance(IMPORT_TTL_MS - 1);
    should((await imports.view(first.id)).id).equal(first.id);
    await advance(1);
    should((await refusalOf(imports.view(first.id)))?.status).equal(404);
    should(await imports.list()).eql([]);
  });

  it('should zero the held bytes when it drops them', async () => {
    const { imports } = world();
    const { id } = await imports.stage(FILE);
    const original = Buffer.prototype.fill;
    const zeroed: number[] = [];
    Buffer.prototype.fill = function (this: Buffer, ...args: Parameters<Buffer['fill']>) {
      if (args[0] === 0) zeroed.push(this.length);
      return original.apply(this, args);
    } as Buffer['fill'];
    try {
      imports.clear();
    } finally {
      Buffer.prototype.fill = original;
    }
    should(zeroed).eql([Buffer.byteLength(FILE, 'utf16le')]);
    should((await refusalOf(imports.view(id)))?.code).equal('unknown_import');
  });
});
