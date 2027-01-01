import { describe, it } from 'bun:test';
import should from 'should';
import {
  LEAVE_HERE,
  type MoveProposal,
  askedSoftly,
  pickOf,
  bareEpisode,
  proposalKey,
  proposalWords,
} from '../../daemon/lib/move-proposal.ts';

const proposal: MoveProposal = {
  sessionId: 's1',
  from: 'claude-a-wrapper',
  to: 'claude-b-wrapper',
  trigger: 'rate_limited',
  episode: 'r1793563200000-soft',
};

const logins = [
  { wrapper: 'claude-b-wrapper', room: '90% left', best: true as const },
  { wrapper: 'claude-c-wrapper', room: 'no fresh number, last read 25 h ago', mark: 'taken out of automatic moves' },
];

describe('the question "Move X to Y?" with the logins in it', () => {
  it('should list every login, best first, and "Leave it here" last, with what is left and the mark of a login the owner took out', () => {
    const words = proposalWords(
      proposal,
      'Willow',
      'claude-a-wrapper hit its usage limit',
      undefined,
      0,
      undefined,
      undefined,
      logins,
    );

    should(words.options?.map(option => option.label)).deepEqual(['claude-b-wrapper', 'claude-c-wrapper', LEAVE_HERE]);
    should(words.options?.[0]?.description).equal('Most room · 90% left');
    should(words.options?.[1]?.description).equal('no fresh number, last read 25 h ago · taken out of automatic moves');
    should(words.title).startWith('Move ');
  });

  it('should say no command line and no queue of other ferrets, and at most three short lines', () => {
    const words = proposalWords(
      proposal,
      'Willow',
      'claude-a-wrapper hit its usage limit',
      undefined,
      2,
      undefined,
      undefined,
      logins,
    );

    const lines = [words.because, ...(words.details ?? [])].filter(line => line !== undefined);
    should(lines.length).belowOrEqual(3);
    should(lines.join('\n')).not.match(/fy ferret move|wait behind|other ferret/u);
  });

  it('should keep the plain yes or no without logins, as before', () => {
    const words = proposalWords(proposal, 'Willow', 'claude-a-wrapper hit its usage limit', undefined, 2);

    should(words.options).equal(undefined);
    should((words.details ?? []).join('\n')).containEql('fy ferret move');
  });

  it("should give the owner's own switch as the reason, whatever number the login has", () => {
    const off: { readonly code: 'off' } = { code: 'off' };
    const words = proposalWords(
      proposal,
      'Willow',
      'it hit its limit',
      'no fresh reading: unknown (last read 25 h ago)',
      0,
      undefined,
      off,
      logins,
    );

    should((words.details ?? []).join('\n')).containEql('taken out of automatic moves');
    should((words.details ?? []).join('\n')).not.containEql('no fresh usage reading');
  });
});

describe('the mark of a question that is asked for a reason that can pass by itself', () => {
  it('should be read back from its raise key, and taken off for what a Yes or a No is kept under', () => {
    const key = proposalKey(proposal);

    should(askedSoftly(key)).equal(true);
    should(askedSoftly(proposalKey({ ...proposal, episode: 'r1793563200000' }))).equal(false);
    should(bareEpisode('r1793563200000-soft')).equal('r1793563200000');
    should(bareEpisode('r1793563200000-soft-w2')).equal('r1793563200000-w2');
    should(bareEpisode('e1')).equal('e1');
  });
});

describe('the card that comes back after a pick that failed', () => {
  it('should have a key of its own, still be soft, and give the same Yes and No key as the first card', () => {
    const again = { ...proposal, episode: 'r1793563200000-soft-f1' };

    should(proposalKey(again)).not.equal(proposalKey(proposal));
    should(askedSoftly(proposalKey(again))).equal(true);
    should(bareEpisode(again.episode)).equal('r1793563200000');
    should(bareEpisode('r1793563200000-soft-f2-w1')).equal('r1793563200000-w1');
  });

  it('should show the login that just failed as marked, with the reason as the first line', () => {
    const words = proposalWords(
      proposal,
      'Willow',
      'claude-a-wrapper hit its usage limit',
      undefined,
      0,
      'The move to claude-b-wrapper did not work: it is not at a prompt',
      { code: 'off' },
      [{ wrapper: 'claude-b-wrapper', room: '90% left', best: true as const, mark: 'just failed' }, ...logins.slice(1)],
    );

    should(words.details?.[0]).equal('The move to claude-b-wrapper did not work: it is not at a prompt');
    should(words.options?.[0]?.description).equal('Most room · 90% left · just failed');
  });
});

describe('the switch for the other ferrets of the login', () => {
  it('should add ONE press for the login with the most room, only where other ferrets stand on the login, and read back as login and "everyone"', () => {
    const alone = proposalWords(proposal, 'Willow', 'it hit its limit', undefined, 0, undefined, undefined, logins);
    const two = proposalWords(proposal, 'Willow', 'it hit its limit', undefined, 2, undefined, undefined, logins);

    should(alone.options?.map(option => option.label)).deepEqual(['claude-b-wrapper', 'claude-c-wrapper', LEAVE_HERE]);
    should(two.options?.map(option => option.label)).deepEqual([
      'claude-b-wrapper',
      'claude-c-wrapper',
      'claude-b-wrapper and the other 2 ferrets',
      LEAVE_HERE,
    ]);
    should(pickOf('claude-b-wrapper and the other 2 ferrets')).deepEqual({ login: 'claude-b-wrapper', all: true });
    should(pickOf('claude-c-wrapper')).deepEqual({ login: 'claude-c-wrapper', all: false });
  });

  it('should not add it for an ended login, which is one question for every ferret already', () => {
    const ended = proposalWords(
      { ...proposal, trigger: 'login_ended' },
      'Willow',
      'it ended',
      undefined,
      3,
      undefined,
      undefined,
      logins,
    );

    should(ended.options?.map(option => option.label)).deepEqual(['claude-b-wrapper', 'claude-c-wrapper', LEAVE_HERE]);
  });
});
