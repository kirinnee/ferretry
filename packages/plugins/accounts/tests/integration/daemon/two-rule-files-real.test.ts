import { afterAll, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  canonicalSignInRule,
  signInRuleChallenge,
  signInRuleSubject,
  type SignInRuleRecord,
  SignInRuleRecordSchema,
} from '../../../contract/routes/index.ts';
import { FileSignInRuleStore } from '../../../daemon/adapters/sign-in-rules/file-sign-in-rules.ts';
import type { StateDocument } from '../../../daemon/adapters/state-document.ts';
import {
  approved,
  approvedSwitch,
  DEVICE,
  deviceOwner,
  evidenceFor,
  GITHUB,
  SUDO,
  totpKey,
  world,
} from '../../unit/daemon/sign-in-rules/support.ts';

/** One state document as a REAL private file on disk, as the kernel's port keeps it: parsed on read, a damaged text throws. */
const folder = mkdtempSync(join(tmpdir(), 'maple-two-rule-files-'));
afterAll(() => rmSync(folder, { recursive: true, force: true }));
let numbered = 0;
const nextPath = (): string => {
  numbered += 1;
  return join(folder, `rules-${numbered}.json`);
};
class DiskDocument implements StateDocument {
  readonly asides = new Map<string, string>();
  readonly path = nextPath();
  constructor(text?: string) {
    if (text !== undefined) writeFileSync(this.path, text, { mode: 0o600 });
  }
  get text(): string | undefined {
    return existsSync(this.path) ? readFileSync(this.path, 'utf8') : undefined;
  }
  async read(): Promise<unknown> {
    return this.text === undefined ? undefined : (JSON.parse(this.text) as unknown);
  }
  async write(body: unknown): Promise<void> {
    writeFileSync(this.path, JSON.stringify(body), { mode: 0o600 });
  }
  async setAside(suffix: string): Promise<void> {
    if (this.text !== undefined) this.asides.set(suffix, this.text);
  }
}

class File extends DiskDocument {
  fail = false;
  stopAfterWrite = false;
  writes = 0;
  constructor(
    text: string | undefined,
    private readonly name: string,
    private readonly order: string[],
  ) {
    super(text);
  }
  override async write(body: unknown) {
    if (this.fail) throw new Error('write stopped');
    this.order.push(this.name);
    this.writes++;
    await super.write(body);
    if (this.stopAfterWrite) throw new Error('ended after write');
  }
}
const doc = (record: SignInRuleRecord) => JSON.stringify({ v: 1, rules: [record] });
async function records(codes = false) {
  const w = await world();
  if (codes)
    w.state.listing = {
      ...w.state.listing,
      accounts: w.state.listing.accounts.map(account =>
        account.id === 'GITHUB_WORK'
          ? { ...account, factors: [totpKey('tf_000000000001', '2026-10-01T00:00:00.000Z')] }
          : account,
      ),
    } as never;
  await approvedSwitch(w, {
    signIn: GITHUB,
    fields: ['password'],
    ...(codes ? { totp: true, totpAcknowledged: true } : {}),
    scope: { kind: 'project', project: '3f6f2a8e-0000-4000-8000-000000000001' },
  });
  const made = w.store.document!.rules[0]!;
  const { projectFill: _word, ...body } = made.body;
  const canonical = canonicalSignInRule(body);
  if (!canonical.ok) throw new Error(canonical.reason);
  const challenge = signInRuleChallenge(made.proof.nonce, signInRuleSubject(made.proof.stage, canonical.text));
  const old: SignInRuleRecord = {
    ...made,
    body,
    proof: { ...made.proof, signature: Buffer.from(challenge).toString('base64url') },
  };
  w.store.document = { v: 1, rules: [old] };
  await w.service.load();
  const stage = await w.service.stage(deviceOwner(), {
    signIn: GITHUB,
    fields: ['password'],
    replaces: old.body.id,
    projectFill: true,
  });
  const proof = w.service.challengeOf(stage.stage, DEVICE)!;
  await w.service.commit(deviceOwner(), stage.stage, () => evidenceFor(proof));
  return { old, fresh: w.store.document!.rules[0]! };
}

test('an Allow writes the new file first; a crash leaves one higher revision on the next read', async () => {
  const { old, fresh } = await records();
  const order: string[] = [];
  const original = new File(doc(old), 'old', order);
  const project = new File(undefined, 'new', order);
  const store = new FileSignInRuleStore(original, project);
  await store.read();
  original.fail = true;
  await expect(store.write({ v: 1, rules: [fresh] })).rejects.toThrow('write stopped');
  expect(order).toEqual(['new']);
  expect(JSON.parse(original.text!).rules[0].body.revision).toBe(1);
  expect((await new FileSignInRuleStore(original, project).read())!.rules).toEqual([fresh]);
});

/** Distinct, synthetic approvals for adapter conflicts: keep each changed body covered by its fixture proof. */
function renamed(record: SignInRuleRecord, number: number, signIn = record.body.signIn): SignInRuleRecord {
  const body = { ...record.body, id: `sr_${number.toString(16).padStart(24, '0')}`, signIn };
  const canonical = canonicalSignInRule(SignInRuleRecordSchema.parse({ ...record, body }).body);
  if (!canonical.ok) throw new Error(canonical.reason);
  const challenge = signInRuleChallenge(record.proof.nonce, signInRuleSubject(record.proof.stage, canonical.text));
  return SignInRuleRecordSchema.parse({
    ...record,
    body,
    proof: { ...record.proof, signature: Buffer.from(challenge).toString('base64url') },
  });
}

test('different ids for one sign-in keep the old-file rule, leave other project rules available and warn once', async () => {
  const { old, fresh } = await records();
  const winner = renamed(old, 90);
  const other = renamed(fresh, 91, SUDO);
  const original = new File(doc(winner), 'old', []);
  const project = new File(JSON.stringify({ v: 1, rules: [fresh, other] }), 'new', []);
  const warnings: string[] = [];
  const store = new FileSignInRuleStore(original, project, word => warnings.push(word));
  expect((await store.read())!.rules).toEqual([winner, other]);
  expect((await store.read())!.rules).toEqual([winner, other]);
  expect(warnings).toHaveLength(1);
  expect(warnings[0]).toContain('next');
  expect(original.writes + project.writes).toBe(0);
});

test('revoking an old-file winner removes its hidden project copy FIRST, even if the daemon ends after the old write', async () => {
  const { old, fresh } = await records();
  const winner = renamed(old, 92);
  const order: string[] = [];
  const original = new File(doc(winner), 'old', order);
  const project = new File(doc(fresh), 'new', order);
  const store = new FileSignInRuleStore(original, project);
  expect((await store.read())!.rules).toEqual([winner]);
  original.stopAfterWrite = true;
  await expect(store.write({ v: 1, rules: [] })).rejects.toThrow('ended after write');
  expect(order).toEqual(['new', 'old']);
  expect((await new FileSignInRuleStore(original, project).read())!.rules).toEqual([]);
});

test('the merged cap keeps old-file rules first, warns once, and removes omitted project rules on the next write', async () => {
  const { old, fresh } = await records();
  const oldRules = Array.from({ length: 64 }, (_, index) =>
    renamed(old, index + 100, `si_${(index + 1000).toString(16).padStart(16, '0')}` as typeof GITHUB),
  );
  const original = new File(JSON.stringify({ v: 1, rules: oldRules }), 'old', []);
  const project = new File(doc(fresh), 'new', []);
  const warnings: string[] = [];
  const store = new FileSignInRuleStore(original, project, word => warnings.push(word));
  const merged = (await store.read())!;
  expect(merged.rules).toEqual(oldRules);
  await store.read();
  expect(warnings).toHaveLength(1);
  expect(warnings[0]).toContain('64');
  expect(project.writes).toBe(0);
  await store.write(merged);
  expect(JSON.parse(project.text!).rules).toEqual([]);
});

test('revoke removes a stale old copy before the new one, so it cannot return after a partial write', async () => {
  const { old, fresh } = await records();
  const order: string[] = [];
  const original = new File(doc(old), 'old', order);
  const project = new File(doc(fresh), 'new', order);
  const store = new FileSignInRuleStore(original, project);
  await store.read();
  original.fail = true;
  await expect(store.write({ v: 1, rules: [] })).rejects.toThrow('write stopped');
  expect(project.writes).toBe(0);
  original.fail = false;
  await store.write({ v: 1, rules: [] });
  expect(order).toEqual(['old', 'new']);
  expect((await new FileSignInRuleStore(original, project).read())!.rules).toEqual([]);
});

test('codesOff and narrowing remove the stale old copy first and follow their rule into the new file', async () => {
  const { old, fresh } = await records(true);
  const order: string[] = [];
  const original = new File(doc(old), 'old', order);
  const project = new File(doc(fresh), 'new', order);
  const store = new FileSignInRuleStore(original, project);
  await store.read();
  const narrowed = { ...fresh, narrowed: { dropTotp: true as const, uses: 2 } };
  original.fail = true;
  await expect(
    store.write({ v: 1, rules: [narrowed], codesOff: [{ id: fresh.body.id, revision: fresh.body.revision }] }),
  ).rejects.toThrow();
  expect(project.writes).toBe(0);
  original.fail = false;
  await store.write({ v: 1, rules: [narrowed], codesOff: [{ id: fresh.body.id, revision: fresh.body.revision }] });
  expect(order).toEqual(['old', 'new']);
  expect(JSON.parse(original.text!).rules).toEqual([]);
  const read = (await new FileSignInRuleStore(original, project).read())!;
  expect(read.rules).toEqual([narrowed]);
  expect(read.codesOff).toEqual([{ id: fresh.body.id, revision: fresh.body.revision }]);
});

test('an older build can write its own file without losing the new file’s rules on coming forward again', async () => {
  const { old, fresh } = await records();
  const order: string[] = [];
  const original = new File(doc(old), 'old', order);
  const project = new File(undefined, 'new', order);
  const store = new FileSignInRuleStore(original, project);
  await store.read();
  await store.write({ v: 1, rules: [fresh] });
  const plain = await world();
  await approvedSwitch(plain);
  const first = plain.store.document!.rules[0]!;
  await approved(plain, { signIn: SUDO, fields: ['password'] });
  await plain.service.revoke(deviceOwner(), first.body.id);
  // The old writer knows only its original strict schema and cannot open or overwrite the new file.
  await new FileSignInRuleStore(original).write(plain.store.document!);
  const read = (await new FileSignInRuleStore(original, project).read())!;
  expect(read.rules).toHaveLength(2);
  expect(read.rules.some(rule => rule.body.id === fresh.body.id && rule.body.revision === fresh.body.revision)).toBe(
    true,
  );
});

test('damage in one file leaves the other readable and writable, preserving the damaged original', async () => {
  const { old, fresh } = await records();
  const order: string[] = [];
  const original = new File('{bad', 'old', order);
  const project = new File(doc(fresh), 'new', order);
  const warnings: string[] = [];
  let audits = 0;
  const store = new FileSignInRuleStore(
    original,
    project,
    word => warnings.push(word),
    async () => {
      audits++;
    },
  );
  expect((await store.read())!.rules).toEqual([fresh]);
  expect(audits).toBe(1);
  const used = { ...fresh, usage: { count: 1 } };
  await store.write({ v: 1, rules: [used] });
  expect(original.text).toBe('{bad');
  expect(warnings).toHaveLength(1);
  const other = new FileSignInRuleStore(new File(doc(old), 'old', []), new File('{bad', 'new', []));
  expect((await other.read())!.rules).toEqual([old]);
});

test('with no second file the store is the original one alone: nothing, then what the old file holds, then what it is given', async () => {
  const { old } = await records();
  const alone = new DiskDocument();
  const store = new FileSignInRuleStore(alone);
  expect(await store.read()).toBeUndefined();
  await store.write({ v: 1, rules: [old] });
  expect((await new FileSignInRuleStore(alone).read())!.rules).toEqual([old]);
});

test('no file at all reads as nothing, and a pair that are both damaged is an error that names neither as empty', async () => {
  expect(await new FileSignInRuleStore(new DiskDocument(), new DiskDocument()).read()).toBeUndefined();
  const warnings: string[] = [];
  const both = new FileSignInRuleStore(new DiskDocument('{bad'), new DiskDocument('{worse'), word =>
    warnings.push(word),
  );
  await expect(both.read()).rejects.toThrow('could not be read');
  expect(warnings).toHaveLength(2);
});

test('equal revisions that disagree are ambiguous, so neither file fills', async () => {
  const { old, fresh } = await records();
  const twin = { ...fresh, body: { ...fresh.body, id: old.body.id, revision: old.body.revision } };
  const store = new FileSignInRuleStore(new DiskDocument(doc(old)), new DiskDocument(doc(twin as SignInRuleRecord)));
  expect((await store.read())!.rules).toEqual([]);
});

test('a declined mark follows its rule through a read and a write of the project file', async () => {
  const { old } = await records();
  const mark = { id: old.body.id, revision: old.body.revision };
  const project = new File(JSON.stringify({ v: 1, rules: [], projectFillDeclined: [mark] }), 'new', []);
  const store = new FileSignInRuleStore(new File(doc(old), 'old', []), project);
  const read = (await store.read())!;
  expect(read.rules).toEqual([old]);
  expect(read.projectFillDeclined).toEqual([mark]);
  await store.write({ ...read, rules: [{ ...old, usage: { count: 1 } }] });
  expect(JSON.parse(project.text!).projectFillDeclined).toEqual([mark]);
});

test('the marks of a hidden project copy go with it when an old-file winner is written over', async () => {
  const { old, fresh } = await records(true);
  const winner = renamed(old, 93);
  const mark = { id: fresh.body.id, revision: fresh.body.revision };
  const original = new File(doc(winner), 'old', []);
  const project = new File(
    JSON.stringify({ v: 1, rules: [fresh], codesOff: [mark], projectFillDeclined: [mark] }),
    'new',
    [],
  );
  const store = new FileSignInRuleStore(original, project);
  expect((await store.read())!.rules).toEqual([winner]);
  await store.write({ v: 1, rules: [winner] });
  const left = JSON.parse(project.text!);
  expect(left.rules).toEqual([]);
  expect(left.codesOff ?? []).toEqual([]);
  expect(left.projectFillDeclined ?? []).toEqual([]);
});

test('setting a damaged file aside names the project file, else the original, whatever the stamp holds', async () => {
  const { old, fresh } = await records();
  const stamp = '2026-11-01T12:00:00Z';
  const suffix = 'damaged-2026-11-01T12-00-00Z';
  const original = new File(doc(old), 'old', []);
  const badProject = new File('{bad', 'new', []);
  const first = new FileSignInRuleStore(original, badProject);
  await first.read();
  await first.setAside(stamp);
  expect([...badProject.asides.keys()]).toEqual([suffix]);
  expect(original.asides.size).toBe(0);
  const badOriginal = new File('{bad', 'old', []);
  const healthy = new File(doc(fresh), 'new', []);
  const second = new FileSignInRuleStore(badOriginal, healthy);
  await second.read();
  await second.setAside(stamp);
  expect([...badOriginal.asides.keys()]).toEqual([suffix]);
  expect(healthy.asides.size).toBe(0);
  const third = new File(doc(old), 'old', []);
  const fine = new FileSignInRuleStore(third, new File(undefined, 'new', []));
  await fine.read();
  await fine.setAside(stamp);
  expect([...third.asides.keys()]).toEqual([suffix]);
});
