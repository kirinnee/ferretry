import { describe, it } from 'bun:test';
import should from 'should';
import { type MoveProposal, proposalKey, proposalOfKey, proposalWords } from '../../daemon/lib/move-proposal.ts';

const proposal: MoveProposal = {
  sessionId: 'f1',
  from: 'claude-a-wrapper',
  to: 'claude-b-wrapper',
  trigger: 'rate_limited',
  episode: 'h492',
};

describe('the key of a move proposal', () => {
  it('should carry everything an approved move needs, and read back as the same proposal', () => {
    // Act
    const key = proposalKey(proposal);

    // Assert
    should(key).equal('warden-move.f1.claude-a-wrapper.claude-b-wrapper.rate_limited.h492');
    should(proposalOfKey(key)).deepEqual(proposal);
  });

  it('should give no key for a name that cannot be written into one, rather than a key that reads back wrong', () => {
    // Act + Assert
    should(proposalKey({ ...proposal, to: 'claude.b' })).be.undefined();
    should(proposalKey({ ...proposal, from: '' })).be.undefined();
    should(proposalKey({ ...proposal, sessionId: 'x'.repeat(200) })).be.undefined();
  });

  it('should read any other ask, and a malformed key, as no proposal', () => {
    // Act + Assert
    should(proposalOfKey(undefined)).be.undefined();
    should(proposalOfKey('warden:auto-move-failed')).be.undefined();
    should(proposalOfKey('warden-move.f1.a.b.rate_limited')).be.undefined();
    should(proposalOfKey('warden-move.f1.a.b.sulking.h1')).be.undefined();
    should(proposalOfKey('warden-move.f1.a.b.rate_limited.h1.extra')).be.undefined();
  });

  it('should round-trip every trigger a proposal can come from', () => {
    for (const trigger of ['rate_limited', 'budget_exceeded', 'login_ended', 'verdict'] as const)
      should(proposalOfKey(proposalKey({ ...proposal, trigger }))).deepEqual({ ...proposal, trigger });
  });
});

describe('the words of a move proposal', () => {
  it('should lead with the question, say the Warden did not move it itself, and name the way to refuse', () => {
    // Act
    const words = proposalWords(proposal, 'Planner', 'claude-a-wrapper hit its usage limit');

    // Assert
    should(words.title).equal('Move Planner to claude-b-wrapper?');
    should(words.why).containEql('claude-a-wrapper hit its usage limit');
    should(words.why).containEql('moves a ferret to another login by itself only between two logins you marked');
    should(words.howToResolve).containEql('Reject to leave it on claude-a-wrapper');
    should(words.howToResolve).containEql('fy ferret move f1');
  });
});
