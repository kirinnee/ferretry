import { describe, it } from 'bun:test';
import should from 'should';
import {
  type MoveProposal,
  proposalKey,
  proposalOfKey,
  proposalWords,
  proposedLine,
} from '../../daemon/lib/move-proposal.ts';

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
  it('should give the actual investigation approval rule without claiming the logins are unmarked', () => {
    const words = proposalWords({ ...proposal, trigger: 'verdict' }, 'Planner', 'investigation');
    should(words.why).containEql('Investigation moves always need your approval');
    should(words.why).not.containEql('not both marked');
  });
  it('should lead with the question, say the Warden did not move it itself, and name the way to refuse', () => {
    // Act
    const words = proposalWords(proposal, 'Planner', 'claude-a-wrapper hit its usage limit');

    // Assert
    should(words.title).equal('Move Planner to claude-b-wrapper?');
    should(words.why).containEql('claude-a-wrapper hit its usage limit');
    should(words.why).containEql('moves a ferret to another login by itself only between two logins you marked');
    should(words.howToResolve).containEql('Reject to leave it on claude-a-wrapper');
    should(words.howToResolve).containEql('fy ferret move f1');
    should(words.why).containEql('claude-b-wrapper is ready and has room.');
  });

  it('should not say a login has room when it has no fresh reading, and name why', () => {
    // Act
    const words = proposalWords(
      proposal,
      'Planner',
      'claude-a-wrapper hit its usage limit',
      'no fresh reading: unknown (last read 4 min ago)',
    );

    // Assert
    should(words.why).containEql('no fresh reading: unknown (last read 4 min ago)');
    should(words.why).containEql('not known how much room it has');
    should(words.why).not.containEql('has room.');
    should(proposedLine(proposal, 'claude-a hit its limit', 'no fresh reading: unknown (never read)')).containEql(
      'claude-a hit its limit (no fresh reading: unknown (never read))',
    );
    should(proposedLine(proposal, 'claude-a hit its limit')).not.containEql('(no fresh');
  });
});
