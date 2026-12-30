/** Public 57's own stage/commit/writer produced this physical file with synthetic proof bytes. A real StatePort read never rewrites it. */
import { expect, test } from 'bun:test';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { state } from '@ferretry/kernel/host';
import manifest from '../../../manifest.ts';
import { OriginalSignInRulesDocumentSchema } from '../../../contract/routes/index.ts';
import { FileSignInRuleStore } from '../../../daemon/adapters/sign-in-rules/file-sign-in-rules.ts';
import { kernelStateDocument } from '../../../daemon/adapters/state-document.ts';
import { SignInRuleService } from '../../../daemon/lib/sign-in-rules/service.ts';
import { checkRuleProof } from '../../../daemon/lib/sign-in-rules/proof.ts';
import { RuleSignInGrants } from '../../../daemon/lib/sign-in-grants/rules.ts';
import { SignInGrantLedger } from '../../../daemon/lib/sign-in-grants/ledger.ts';
import {
  FakeProofs,
  GITHUB,
  SUDO,
  UNTAPPED,
  NOW,
  listing,
  tappedFact,
  totpKey,
} from '../../unit/daemon/sign-in-rules/support.ts';

const PROJECT = '3f6f2a8e-0000-4000-8000-000000000001';
test('the real base file keeps every approval and its original bytes through load and sweep', async () => {
  const raw = await readFile(new URL('../../fixtures/upgrade/sign-in-rules.v1.raw', import.meta.url), 'utf8');
  const home = await mkdtemp(join(tmpdir(), 'maple-rule-files-'));
  try {
    await mkdir(join(home, 'state/accounts'), { recursive: true });
    const oldPath = join(home, 'state/accounts/sign-in-rules.json');
    const newPath = join(home, 'state/accounts/project-sign-in-rules.json');
    await writeFile(oldPath, raw, { mode: 0o600 });
    const oldDef = manifest.data.state.find(file => file.name === 'sign-in-rules')!;
    const newDef = manifest.data.state.find(file => file.name === 'project-sign-in-rules')!;
    const port = state.createStatePort({
      home,
      pluginId: 'accounts',
      files: [oldDef, newDef],
      fs: state.createNodeHostFs(),
    });
    const store = new FileSignInRuleStore(kernelStateDocument(port, oldDef), kernelStateDocument(port, newDef));
    const values = listing();
    values.accounts = values.accounts.map(account => ({
      ...account,
      username: 'maple-user',
      factors: account.id === 'GITHUB_WORK' ? [totpKey('tf_000000000001', '2026-10-01T00:00:00.000Z')] : [],
    }));
    values.signIns = values.signIns.map(signIn =>
      signIn.id === GITHUB
        ? {
            ...signIn,
            place: { kind: 'site', domains: ['accounts.maple.test'], match: [] },
            observed: [tappedFact('accounts.maple.test')],
          }
        : signIn.id === UNTAPPED
          ? {
              ...signIn,
              place: { kind: 'site', domains: ['code.cedar.test'], match: [] },
              observed: [tappedFact('code.cedar.test')],
            }
          : signIn.id === SUDO
            ? {
                ...signIn,
                place: { kind: 'terminal', tool: 'sudo', host: 'cedar-box' },
                observed: [{ ...tappedFact('sudo@cedar-box'), surface: 'terminal' }],
              }
            : signIn,
    ) as typeof values.signIns;
    const proofs = new FakeProofs();
    const rules = new SignInRuleService({
      store,
      accounts: { listing: async () => values as never },
      proofs,
      passkeys: { any: async () => true, of: async () => true },
      audit: { record: async () => undefined },
      clock: { now: () => NOW },
      warn: () => undefined,
      terminalRules: () => true,
      projectName: async () => 'Maple',
    });
    await rules.load();
    rules.sweep();
    await rules.flush();
    const records = rules.fillable();
    expect(records).toHaveLength(3);
    const original = JSON.parse(raw);
    const { format: _format, ...body } = original;
    expect(records).toEqual(OriginalSignInRulesDocumentSchema.parse(body).rules);
    for (const record of records) expect(await checkRuleProof(record, proofs)).toBe('ok');
    const source = new RuleSignInGrants({
      rules,
      ledger: new SignInGrantLedger(),
      keys: async account => values.keys.get(account) as never,
      switchAuto: () => true,
      terminal: () => true,
      stampedProject: async () => PROJECT,
      clock: { now: () => NOW },
    });
    for (const grant of source.of('maple-ferret')) {
      const record = records.find(record => record.body.id === grant.rule!.id)!;
      expect(source.holds(grant, { sessionId: 'maple-ferret', project: PROJECT, roles: ['password'], now: NOW })).toBe(
        record.body.scope.kind !== 'project',
      );
    }
    expect(await readFile(oldPath, 'utf8')).toBe(raw);
    expect(await Bun.file(newPath).exists()).toBe(false);
    // A counted use keeps the original format and its normal usage write, without creating or migrating a project file.
    const any = records.find(record => record.body.scope.kind === 'any')!;
    await rules.used(any.body.id, any.body.revision, 'maple-ferret');
    expect(JSON.parse(await readFile(oldPath, 'utf8')).format).toBe(1);
    expect(await Bun.file(newPath).exists()).toBe(false);
    const reread = (await store.read())!;
    expect(reread.rules.find(record => record.body.id === any.body.id)!.usage.count).toBe(1);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
}, 120_000);
