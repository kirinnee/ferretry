import { expect, test } from 'bun:test';
import {
  canonicalSignInRule,
  signInRuleChallenge,
  signInRuleSubject,
  type SignInRuleRecord,
} from '../../../../contract/routes/index.ts';
import { FileSignInRuleStore } from '../../../../daemon/adapters/sign-in-rules/file-sign-in-rules.ts';
import { MemoryDocument } from '../support/memory-document.ts';
import { approved, approvedSwitch, DEVICE, deviceOwner, evidenceFor, GITHUB, SUDO, totpKey, world } from './support.ts';

class File extends MemoryDocument {
  fail = false;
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
  const legacy = new File(doc(old), 'old', order);
  const project = new File(undefined, 'new', order);
  const store = new FileSignInRuleStore(legacy, project);
  await store.read();
  legacy.fail = true;
  await expect(store.write({ v: 1, rules: [fresh] })).rejects.toThrow('write stopped');
  expect(order).toEqual(['new']);
  expect(JSON.parse(legacy.text!).rules[0].body.revision).toBe(1);
  expect((await new FileSignInRuleStore(legacy, project).read())!.rules).toEqual([fresh]);
});

test('revoke removes a stale old copy before the new one, so it cannot return after a partial write', async () => {
  const { old, fresh } = await records();
  const order: string[] = [];
  const legacy = new File(doc(old), 'old', order);
  const project = new File(doc(fresh), 'new', order);
  const store = new FileSignInRuleStore(legacy, project);
  await store.read();
  legacy.fail = true;
  await expect(store.write({ v: 1, rules: [] })).rejects.toThrow('write stopped');
  expect(project.writes).toBe(0);
  legacy.fail = false;
  await store.write({ v: 1, rules: [] });
  expect(order).toEqual(['old', 'new']);
  expect((await new FileSignInRuleStore(legacy, project).read())!.rules).toEqual([]);
});

test('codesOff and narrowing remove the stale old copy first and follow their rule into the new file', async () => {
  const { old, fresh } = await records(true);
  const order: string[] = [];
  const legacy = new File(doc(old), 'old', order);
  const project = new File(doc(fresh), 'new', order);
  const store = new FileSignInRuleStore(legacy, project);
  await store.read();
  const narrowed = { ...fresh, narrowed: { dropTotp: true as const, uses: 2 } };
  legacy.fail = true;
  await expect(
    store.write({ v: 1, rules: [narrowed], codesOff: [{ id: fresh.body.id, revision: fresh.body.revision }] }),
  ).rejects.toThrow();
  expect(project.writes).toBe(0);
  legacy.fail = false;
  await store.write({ v: 1, rules: [narrowed], codesOff: [{ id: fresh.body.id, revision: fresh.body.revision }] });
  expect(order).toEqual(['old', 'new']);
  expect(JSON.parse(legacy.text!).rules).toEqual([]);
  const read = (await new FileSignInRuleStore(legacy, project).read())!;
  expect(read.rules).toEqual([narrowed]);
  expect(read.codesOff).toEqual([{ id: fresh.body.id, revision: fresh.body.revision }]);
});

test('an older build can write its own file without losing the new file’s rules on coming forward again', async () => {
  const { old, fresh } = await records();
  const order: string[] = [];
  const legacy = new File(doc(old), 'old', order);
  const project = new File(undefined, 'new', order);
  const store = new FileSignInRuleStore(legacy, project);
  await store.read();
  await store.write({ v: 1, rules: [fresh] });
  const plain = await world();
  await approvedSwitch(plain);
  const first = plain.store.document!.rules[0]!;
  await approved(plain, { signIn: SUDO, fields: ['password'] });
  await plain.service.revoke(deviceOwner(), first.body.id);
  // The old writer knows only its original strict schema and cannot open or overwrite the new file.
  await new FileSignInRuleStore(legacy).write(plain.store.document!);
  const read = (await new FileSignInRuleStore(legacy, project).read())!;
  expect(read.rules).toHaveLength(2);
  expect(read.rules.some(rule => rule.body.id === fresh.body.id && rule.body.revision === fresh.body.revision)).toBe(
    true,
  );
});

test('damage in one file leaves the other readable and writable, preserving the damaged original', async () => {
  const { old, fresh } = await records();
  const order: string[] = [];
  const legacy = new File('{bad', 'old', order);
  const project = new File(doc(fresh), 'new', order);
  const warnings: string[] = [];
  let audits = 0;
  const store = new FileSignInRuleStore(
    legacy,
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
  expect(legacy.text).toBe('{bad');
  expect(warnings).toHaveLength(1);
  const other = new FileSignInRuleStore(new File(doc(old), 'old', []), new File('{bad', 'new', []));
  expect((await other.read())!.rules).toEqual([old]);
});
