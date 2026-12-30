import { describe, it } from 'bun:test';
import { z } from 'zod';
import type { SignInRulesDocument } from '../../../../contract/routes/index.ts';
import should from 'should';
import { FileSignInRuleStore } from '../../../../daemon/adapters/sign-in-rules/index.ts';
import { SignInRuleService } from '../../../../daemon/lib/sign-in-rules/index.ts';
import { MemoryDocument } from '../support/memory-document.ts';
import { approved, FakeProofs, HOST_OWNER, NOW, world } from './support.ts';

/**
 * THE RULES FILE IS STRICT AND FAILS CLOSED (r3c-plan §5, invariant 8): anything that does not parse is zero rules,
 * audited, and the owner's next write moves the damaged file aside, never deleting it.
 */

/** A real document with one approved rule, as the service writes it. */
async function oneRule(): Promise<SignInRulesDocument> {
  const w = await world();
  await approved(w);
  if (w.store.document === undefined) throw new Error('nothing written');
  return w.store.document;
}

const damages = async (): Promise<readonly [string, string][]> => {
  const good = await oneRule();
  const [rule] = good.rules;
  if (rule === undefined) throw new Error('no rule');
  const other = { ...rule, body: { ...rule.body, id: `sr_${'e'.repeat(24)}` } };
  return [
    ['a later version', JSON.stringify({ ...good, v: 2 })],
    ['an extra key', JSON.stringify({ ...good, extra: true })],
    ['an extra key in a record', JSON.stringify({ ...good, rules: [{ ...rule, widened: true }] })],
    ['a bad rule id', JSON.stringify({ ...good, rules: [{ ...rule, body: { ...rule.body, id: 'sr_nope' } }] })],
    ['a duplicate rule id', JSON.stringify({ ...good, rules: [rule, rule] })],
    ['two rules for one sign-in', JSON.stringify({ ...good, rules: [rule, other] })],
    [
      'a terminal surface at a web host',
      JSON.stringify({ ...good, rules: [{ ...rule, body: { ...rule.body, surface: 'terminal' } }] }),
    ],
    ['a truncated file', JSON.stringify(good).slice(0, 80)],
  ];
};

describe('the standing rules file', () => {
  it('should write the document through its state file and read it back', async () => {
    const file = new MemoryDocument();
    const store = new FileSignInRuleStore(file);
    const document = await oneRule();
    await store.write(document);
    should(await store.read()).eql(document);
    should(await new FileSignInRuleStore(new MemoryDocument()).read()).be.undefined();
  });

  it('S128 should refuse every damaged document whole: zero rules, damaged, audited, never a default', async () => {
    for (const [name, text] of await damages()) {
      // Arrange
      const file = new MemoryDocument(text);
      const audits: unknown[] = [];
      const service = new SignInRuleService({
        store: new FileSignInRuleStore(file),
        accounts: { listing: async () => ({ accounts: [], signIns: [], keys: new Map() }) },
        proofs: new FakeProofs(),
        passkeys: { any: async () => true, of: async () => true },
        audit: { record: async entry => void audits.push(entry) },
        clock: { now: () => NOW },
        warn: () => undefined,
      });

      // Act
      const read = await new FileSignInRuleStore(file).read().then(
        () => 'parsed',
        () => 'refused',
      );
      await service.load();

      // Assert
      should([name, read]).eql([name, 'refused']);
      should(await service.list(HOST_OWNER)).eql({ health: 'damaged', rules: [], stages: [] });
      should(audits).have.length(1);
    }
  });

  it('should set a damaged file aside before the next write, keeping its text', async () => {
    // Arrange
    const file = new MemoryDocument('{"v":1,"rules":[');
    const store = new FileSignInRuleStore(file);

    // Act
    await store.setAside('2026-11-01T12:00:00.000Z');
    await store.write({ v: 1, rules: [] });

    // Assert
    should(file.asides.get('damaged-2026-11-01T12-00-00-000Z')).equal('{"v":1,"rules":[');
    should(JSON.parse(file.text ?? '')).eql({ v: 1, rules: [] });
  });
});

// Reader compatibility: keep the old strict body's shape in this test; it intentionally does not know projectFill.
describe('one future signed word and older readers', () => {
  it('leaves a new document byte-for-byte unchanged on read, while the base strict schema rejects it', async () => {
    const { SignInRuleBodySchema, SignInRuleRecordSchema, SignInRulesDocumentSchema } = await import(
      '../../../../contract/routes/index.ts'
    );
    const w = await world({ projectName: async () => 'Maple' });
    const { approvedSwitch, GITHUB } = await import('./support.ts');
    await approvedSwitch(w, {
      signIn: GITHUB,
      fields: ['password'],
      scope: { kind: 'project', project: '3f6f2a8e-0000-4000-8000-000000000001' },
    });
    const document = w.store.document!;
    const file = new MemoryDocument(JSON.stringify(document));
    const text = file.text;
    await new FileSignInRuleStore(new MemoryDocument(), file).read();
    should(file.text).equal(text);
    const { projectFill: _newWord, ...oldBodyShape } = SignInRuleBodySchema.shape;
    const { projectFillDeclined: _newNo, ...oldDocumentShape } = SignInRulesDocumentSchema.shape;
    const oldBody = z.strictObject(oldBodyShape);
    const oldRecord = z.strictObject({ ...SignInRuleRecordSchema.shape, body: oldBody });
    const oldDocument = z.strictObject({ ...oldDocumentShape, rules: oldRecord.array() });
    should(oldDocument.safeParse(document).success).be.false();
    should(file.text).equal(text);
    should(file.asides.size).equal(0);
  });

  it('keeps the complete original untouched when a future signed word shuts the document', async () => {
    const w = await world();
    const { SUDO } = await import('./support.ts');
    await approved(w);
    await approved(w, { signIn: SUDO, fields: ['password'] });
    const [first, second] = w.store.document!.rules;
    if (first === undefined || second === undefined) throw new Error('no fixture rules');
    const file = new MemoryDocument(
      JSON.stringify({ v: 1, rules: [{ ...first, body: { ...first.body, futureWord: true } }, second] }),
    );
    const text = file.text;
    const store = new FileSignInRuleStore(file);
    await should(store.read()).be.rejected();
    const service = new SignInRuleService({
      store,
      accounts: { listing: async () => w.state.listing },
      proofs: w.proofs,
      passkeys: { any: async () => true, of: async () => true },
      audit: { record: async () => undefined },
      clock: { now: () => NOW },
      warn: () => undefined,
    });
    await service.load();
    await service.used(second.body.id, second.body.revision, 'maple-ferret');
    should(service.fillable()).eql([]);
    should(file.text).equal(text);
  });
});
