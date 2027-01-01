import { checkNoticeWords } from '@ferretry/core-asks/contract/v2/testing';
import { describe, it } from 'bun:test';
import should from 'should';
import {
  type MoveProposal,
  askedInTheHour,
  proposalKey,
  proposalOfKey,
  proposalWords,
  proposedLine,
} from '../../daemon/lib/move-proposal.ts';
import { loginYesKey } from '../../daemon/lib/auto-move.ts';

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
  it('should say in its first line that the login did not start, and keep the usual line for any other reason', () => {
    const verdict: MoveProposal = { ...proposal, trigger: 'verdict' };

    const struck = proposalWords(verdict, 'Kenzo', 'claude-a-wrapper did not start');
    const stuck = proposalWords(verdict, 'Kenzo', 'it died 3 times in a row on claude-a-wrapper');

    should(struck.why).equal('claude-a-wrapper did not start. It moves to claude-b-wrapper once you approve.');
    should(stuck.why).equal('It looks stuck on its login. It moves to claude-b-wrapper once you approve.');
  });

  it('should give the actual investigation approval rule without claiming the logins are unmarked', () => {
    const words = proposalWords({ ...proposal, trigger: 'verdict' }, 'Planner', 'investigation');
    should((words.details ?? []).join('\n')).containEql('This proposed move needs your approval');
    should((words.details ?? []).join('\n')).not.containEql('one has it off');
  });
  it('should say that ONE question is for every ferret of a login that ended: no ferret as its subject, no number in the title, a Yes moves all', () => {
    // Arrange
    const ended: MoveProposal = { ...proposal, trigger: 'login_ended', episode: 'e3' };

    // Act
    const words = proposalWords(ended, 'Planner', 'claude-a-wrapper ended', undefined, 10);

    // Assert
    should(words.title).equal('Move claude-a-wrapper ferrets to claude-b-wrapper?');
    should(words.title).not.containEql('Planner');
    should(words.title).not.match(/\d/u);
    should(words.why).containEql('claude-a-wrapper ended and needs signing in again. 10 ferrets stand on it.');
    should(words.howToResolve).containEql('Approve to move all of them, each once.');
    should(words.howToResolve).containEql('Reject to leave them all on claude-a-wrapper until it is signed in again.');
    should(proposalWords(ended, 'Planner', 'x', undefined, 1).why).containEql('1 ferret stands on it.');
    should((proposalWords(ended, 'Planner', 'x', 'no fresh usage reading').details ?? []).join('\n')).containEql(
      'has no fresh usage reading, so the Warden needs your approval',
    );
    should(proposalWords(ended, 'Planner', 'x').why).containEql('Ferrets stand on it.');
    should(proposedLine(ended, 'claude-a-wrapper ended')).containEql(
      'ONE question for every ferret on claude-a-wrapper',
    );
    checkNoticeWords({ title: words.title, why: words.why, howToResolve: words.howToResolve });
  });

  it('should say why it is asked although both switches are on: the hour after the notice, which needs no answer, or two addresses', () => {
    const said = (why: Parameters<typeof proposalWords>[6], reading?: string) =>
      (proposalWords(proposal, 'Planner', 'x', reading, undefined, undefined, why).details ?? []).join('\n');
    should(said({ code: 'hour', from: Date.parse('2026-12-30T09:00:00.000Z') }, 'no fresh usage reading')).containEql(
      'Automatic moves begin Dec 30, 1:00 AM PST. Without an answer the Warden decides by itself from then on.',
    );
    should(said({ code: 'hour' })).containEql('begin one hour after the notice about them. Without an answer');
    should(said({ code: 'address' })).containEql('The two logins go to different addresses');
    for (const words of [said({ code: 'hour' }), said({ code: 'address' })])
      should(words).not.containEql('one has it off');
  });

  it('should know a question of the hour by its key alone, also after a Yes that ran out, and no other', () => {
    const of = (episode: string) => askedInTheHour(proposalKey({ ...proposal, episode }));
    should(['r5-hour', 'h9-s12-hour', 'h9-hour-w2'].map(of)).deepEqual([true, true, true]);
    should(['r5', 'h9-s12', 'h9-w2'].map(of)).deepEqual([false, false, false]);
    should(askedInTheHour(undefined)).be.false();
    should(loginYesKey('a', 'e3-s12-hour-w1')).equal(loginYesKey('a', 'e3'));
  });

  it('should lead with the question, say the Warden did not move it itself, and name the way to refuse', () => {
    // Act
    const words = proposalWords(proposal, 'Planner', 'claude-a-wrapper hit its usage limit');

    // Assert
    should(words.title).equal('Move Planner to claude-b-wrapper?');
    should(words.because).equal('claude-a-wrapper hit its usage limit');
    should(words.why).equal('Its login hit its usage limit. It moves to claude-b-wrapper once you approve.');
    should((words.details ?? []).join('\n')).containEql(
      'moves a ferret by itself only between two logins that both have "Allow automatic moves" on',
    );
    should(words.howToResolve).containEql('Reject to leave it on claude-a-wrapper');
    should((words.details ?? []).join('\n')).containEql('`fy ferret move f1 -a <runtime>`');
    should((words.details ?? []).join('\n')).containEql('`claude-b-wrapper` is ready and has room.');
    checkNoticeWords({ title: words.title, why: words.why, howToResolve: words.howToResolve });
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
    const details = (words.details ?? []).join('\n');
    should(details).containEql('no fresh reading: unknown (last read 4 min ago)');
    should(details).containEql('not known how much room it has');
    should(details).not.containEql('has room.');
    should(proposedLine(proposal, 'claude-a hit its limit', 'no fresh reading: unknown (never read)')).containEql(
      'claude-a hit its limit (no fresh reading: unknown (never read))',
    );
    should(proposedLine(proposal, 'claude-a hit its limit')).not.containEql('(no fresh');
  });
});
