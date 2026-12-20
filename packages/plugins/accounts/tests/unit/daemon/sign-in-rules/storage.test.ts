import { describe, it } from 'bun:test';
import {
  type AccountKey,
  SIGN_IN_SWITCH_LIFETIME_SECONDS,
  type SignInRuleStageId,
} from '../../../../contract/routes/index.ts';
import should from 'should';
import { MemoryDocument } from '../support/memory-document.ts';
import { FileSignInRuleStore } from '../../../../daemon/adapters/sign-in-rules/index.ts';
import { SignInRuleService } from '../../../../daemon/lib/sign-in-rules/index.ts';
import { DEVICE, DRAFT, deviceOwner, evidenceFor, FakeProofs, HOST_OWNER, listing, NOW } from './support.ts';

/**
 * RULES ON DISK (r3c-plan §1.2, invariant 9; secrev-1274a TG2): every file a rule writes, spied. A rule's commit writes
 * exactly `sign-in-rules.json`, and a restart reads it back and checks it again. (Task plans, which lived in memory, are
 * gone: a grant covers what a plan pre-approved.)
 */

/** The one state file, with every write counted. */
class SpyDocument extends MemoryDocument {
  writes = 0;
  override async write(body: unknown): Promise<void> {
    this.writes += 1;
    await super.write(body);
  }
}

function rulesOver(files: SpyDocument) {
  let ids = 0;
  return new SignInRuleService({
    store: new FileSignInRuleStore(files),
    accounts: { listing: async () => listing() },
    proofs: new FakeProofs(),
    passkeys: { any: async () => true, of: async () => true },
    audit: { record: async () => undefined },
    clock: { now: () => NOW },
    ids: {
      ruleId: () => `sr_${(++ids).toString(16).padStart(24, '0')}`,
      stageId: () => `srs_${(++ids).toString(16).padStart(24, '0')}` as SignInRuleStageId,
    },
    warn: () => undefined,
  });
}

describe('a standing rule is on disk, in one file', () => {
  it('S103 should write only sign-in-rules.json for a commit, and find the rule again after a restart', async () => {
    // Arrange
    const files = new SpyDocument();
    const rules = rulesOver(files);
    await rules.load();

    // Act
    const staged = await rules.stage(deviceOwner(), DRAFT, SIGN_IN_SWITCH_LIFETIME_SECONDS);
    const challenge = rules.challengeOf(staged.stage, DEVICE) ?? new Uint8Array();
    const view = await rules.commit(deviceOwner(), staged.stage, () => evidenceFor(challenge));
    const restarted = rulesOver(files);
    await restarted.load();

    // Assert
    should(files.writes).equal(1);
    should((await restarted.list(HOST_OWNER)).rules.map(rule => rule.id)).eql([view.id]);
    should(restarted.verified(view.id, 1)).be.true();
  });
});
