import { describe, it } from 'bun:test';
import should from 'should';
import {
  GRANT_MISS_REASONS,
  GRANT_STOPPING_REASONS,
  GRANT_TERMINAL_TOOLS,
  grantFilledLineFor,
  grantKeysFitLine,
  grantMissLineFor,
  ruleMissSuspends,
  stillAskedFor,
} from '../../../contract/routes/grant-words.ts';

/**
 * THE WORDS AND LIMITS A PRE-APPROVED FILL SHARES: what the task plans carried that a grant still needs (the tool list,
 * the key shapes, the closed miss reasons and what the owner reads for each). Task plans are gone; none of these is
 * about a plan any more.
 */

describe('what a pre-approved fill may cover', () => {
  it('should cover a terminal only at sudo, su or doas on a host, and a page only at a web host', () => {
    should([...GRANT_TERMINAL_TOOLS]).eql(['sudo', 'su', 'doas']);
    should(grantKeysFitLine('terminal-sign-in', ['sudo@studio-box', 'doas@other'])).be.true();
    should(grantKeysFitLine('terminal-sign-in', ['ssh@studio-box'])).be.false();
    should(grantKeysFitLine('terminal-sign-in', ['sudo@'])).be.false();
    should(grantKeysFitLine('terminal-sign-in', ['github.com'])).be.false();
    should(grantKeysFitLine('sign-in', ['github.com', 'gist.github.com'])).be.true();
    should(grantKeysFitLine('sign-in', ['sudo@studio-box'])).be.false();
    should(grantKeysFitLine('sign-in', [])).be.false();
  });

  it('should keep no plan-only reason in the closed miss list, and every stopping reason inside it', () => {
    for (const reason of ['not-in-accounts', 'via-provider', 'tool-not-covered'])
      should(GRANT_MISS_REASONS as readonly string[]).not.containEql(reason);
    for (const reason of GRANT_STOPPING_REASONS) should(GRANT_MISS_REASONS).containEql(reason);
  });

  it('should name the standing rule misses, and stop on the ones that change what the owner approved', () => {
    for (const reason of [
      'suspended',
      'out-of-scope',
      'account-changed',
      'factor-changed',
      'proof-invalid',
      'no-history',
      'code-without-sign-in',
      'scripted-origin',
    ] as const)
      should(GRANT_MISS_REASONS).containEql(reason);
    should(GRANT_STOPPING_REASONS).containDeep([
      'account-changed',
      'factor-changed',
      'proof-invalid',
      'scripted-origin',
    ]);
    // Scope and history are not drift: a ferret outside the scope, or a form with no taps yet, suspends nothing.
    should(GRANT_STOPPING_REASONS).not.containEql('out-of-scope');
    should(GRANT_STOPPING_REASONS).not.containEql('no-history');
  });
});

describe('what the owner reads', () => {
  it('I216 should word a filled card for the owner only, naming the place, never an account or a value', () => {
    should(grantFilledLineFor({ by: 'rule' }, 'sudo@studio-box')).equal(
      'Filled under your standing sign-in rule on sudo@studio-box.',
    );
    should(grantFilledLineFor({ by: 'rule' })).equal('Filled under your standing sign-in rule.');
    // A fill is not a miss: it draws no miss line, so nothing buzzes for it.
    should(grantMissLineFor({ by: 'rule', outcome: 'filled' })).be.undefined();
  });

  it('I228 should buzz once for a miss and say nothing for a fill or a card that was not about this place', () => {
    for (const reason of GRANT_MISS_REASONS) {
      const line = grantMissLineFor({ by: 'rule', outcome: 'did-not-apply', reason });
      if (reason === 'not-here') should(line).be.undefined();
      else should(line).be.a.String().and.startWith("Your standing rule for this sign-in didn't apply:");
    }
    should(grantMissLineFor({ by: 'rule', outcome: 'filled' })).be.undefined();
    // The filled line is the owner's card only: it never rides on the agenda, which every ferret reads.
    should(grantFilledLineFor({ by: 'rule' }, 'github.com')).not.match(/Input request delivered/u);
  });

  it('I225 should name a field left filled as a reason that stops and suspends the rule', () => {
    should(GRANT_STOPPING_REASONS).containEql('did-not-move-on');
    should(ruleMissSuspends('did-not-move-on')).be.true();
    should(grantMissLineFor({ by: 'rule', outcome: 'did-not-apply', reason: 'did-not-move-on' })).equal(
      "Your standing rule for this sign-in didn't apply: the page didn't move on, so Ferretry emptied the password field. The rule is suspended until you approve it again.",
    );
  });

  it('I215 should say a rule’s miss to the owner only, by the rule, suspended where it stops', () => {
    should(grantMissLineFor({ by: 'rule', outcome: 'did-not-apply', reason: 'form-changed' })).equal(
      "Your standing rule for this sign-in didn't apply: the sign-in form changed since you approved it. The rule is suspended until you approve it again.",
    );
    should(grantMissLineFor({ by: 'rule', outcome: 'did-not-apply', reason: 'out-of-scope' })).not.containEql(
      'suspended until',
    );
  });

  it('I226 should keep the owner’s words off the ferret: the fixed sentence a ferret is told is none of the owner’s lines', () => {
    // The Vault tells the ferret one fixed sentence on a fill and nothing on a miss; every line the owner reads differs.
    const FERRET_SENTENCE = 'Filled under a rule the owner approved in advance.';
    for (const reason of GRANT_MISS_REASONS) {
      const owner = grantMissLineFor({ by: 'rule', outcome: 'did-not-apply', reason });
      if (owner !== undefined) should(owner).not.equal(FERRET_SENTENCE);
    }
    should(grantFilledLineFor({ by: 'rule' }, 'github.com')).not.equal(FERRET_SENTENCE);
  });

  it('should list what a rule cannot cover under “You’ll still be asked”, with no plan in it', () => {
    const items = stillAskedFor();
    should(items.length).be.above(0);
    should(JSON.stringify(items)).not.match(/plan/iu);
  });
});
