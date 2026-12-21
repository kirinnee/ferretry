import { describe, it } from 'bun:test';
import type { AccountId, SignInRuleDraft } from '../../../../contract/routes/index.ts';
import should from 'should';
import { actions, approved, approvedSwitch, GITHUB, HOST_OWNER, SUDO, world } from './support.ts';

/**
 * THE ONLY PAGE RULE IS THE SWITCH'S (W1-12b). A hand-made page rule (a 30-day rule signed before the switch existed) is
 * never taken into memory at load: it is removed from the file, audited, and named once in the log. The switch's own record
 * and the terminal rules (sudo, su, doas) are kept exactly as they were.
 */

const ACCOUNT = 'GITHUB_WORK' as AccountId;
const SUDO_DRAFT: SignInRuleDraft = { signIn: SUDO, fields: ['password'] };

/** A file as an old daemon left it: a hand-made page rule (30 days), a switch rule and a terminal rule. */
async function leftover() {
  const old = await world();
  await approved(old);
  return old;
}

describe('a leftover hand-made page rule', () => {
  it('should be retired at load: gone from memory and the file, audited, and named once with what to turn on', async () => {
    const old = await leftover();
    should(old.store.document?.rules).have.length(1);

    const again = await world({ store: old.store });

    should((await again.service.list(HOST_OWNER)).rules).eql([]);
    should(again.store.document?.rules).eql([]);
    should(actions(again)).eql(['sign-in-rule-revoked']);
    should(again.audits[0]?.detail).match({ handMade: true, account: ACCOUNT });
    should(again.warnings).eql([
      `a standing rule for ${ACCOUNT} was removed; turn on Use automatically to keep signing in`,
    ]);
    // Said once: the next start finds none.
    const third = await world({ store: again.store });
    should(third.warnings).eql([]);
    should(actions(third)).eql([]);
  });

  it('should fill nothing and read as no switch, even before the file could be rewritten', async () => {
    const old = await leftover();
    old.store.failWrites = true;
    const again = await world({ store: old.store });

    should((await again.service.list(HOST_OWNER)).rules).eql([]);
    should(again.service.fillable()).eql([]);
    should(again.service.switchState(ACCOUNT)).be.undefined();
    // The removal is retried at the next sweep, and lands.
    should(old.store.document?.rules).have.length(1);
    again.store.failWrites = false;
    await again.service.sweepRules();
    should(again.store.document?.rules).eql([]);
  });

  it('should leave the switch’s own rule and a terminal rule in force, and make switchState see only the switch', async () => {
    const first = await world();
    await approvedSwitch(first);
    await approved(first, SUDO_DRAFT);
    const handMade = await leftover();
    const mixed = structuredClone(first.store.document!);
    mixed.rules.push(
      ...structuredClone(handMade.store.document!.rules).map(rule => ({
        ...rule,
        body: { ...rule.body, id: `sr_${'9'.repeat(24)}` as never },
      })),
    );
    first.store.document = mixed;

    const again = await world({ store: first.store });

    const rules = (await again.service.list(HOST_OWNER)).rules;
    should(rules.map(rule => rule.signIn).sort()).eql([GITHUB, SUDO].sort());
    should(again.service.switchState(ACCOUNT)).eql({ kind: 'auto', codes: false });
    should(actions(again)).eql(['sign-in-rule-revoked']);
    should(again.warnings).have.length(1);
  });
});
