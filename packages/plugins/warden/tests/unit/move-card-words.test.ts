import { describe, it } from 'bun:test';
import should from 'should';
import {
  LEAVE_HERE,
  type MoveProposal,
  askedInTheHour as askedHour,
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
  { wrapper: 'claude-b-wrapper', room: '90% left', best: true as const, mostRoom: true as const },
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
    should(words.options?.[1]?.description).equal('no fresh number, last read 25 h ago');
    // The mark is said once, in the text, and not on each login
    should(words.details?.filter(line => line.includes('taken out of automatic moves'))).have.length(1);
    should(words.title).startWith('Where should ');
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
      [
        {
          wrapper: 'claude-b-wrapper',
          room: '90% left',
          best: true as const,
          mostRoom: true as const,
          mark: 'just failed',
        },
        ...logins.slice(1),
      ],
    );

    // What is true stands first, once: the first line, not the context
    should(words.why).equal('The move to claude-b-wrapper did not work: it is not at a prompt');
    should(words.details?.join('\n')).not.containEql('it is not at a prompt');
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

describe('a card never holds more lines than Asks takes', () => {
  const many = Array.from({ length: 14 }, (_, at) => ({
    wrapper: `claude-${String(at)}-wrapper`,
    room: '50% left',
    ...(at === 0 ? { best: true as const } : {}),
  }));

  it('should keep the two fixed lines and fill the rest with logins, the best first, and say how many are left out and where they are', () => {
    const words = proposalWords(proposal, 'Willow', 'it hit its limit', undefined, 3, undefined, undefined, many);

    should(words.options).have.length(12);
    should(words.options?.at(-1)?.label).equal(LEAVE_HERE);
    should(words.options?.[0]?.label).equal('claude-0-wrapper');
    should(words.options?.at(-2)?.label).equal('claude-0-wrapper and the other 3 ferrets');
    should(
      words.options?.filter(option => option.label.startsWith('claude-') && !option.label.includes(' and ')).length,
    ).equal(10);
    should((words.details ?? []).join('\n')).containEql('4 more logins are on the Move page.');
  });

  it('should hold twelve lines with no other ferrets too, and say nothing of the Move page when none is left out', () => {
    const twelve = proposalWords(
      proposal,
      'Willow',
      'it hit its limit',
      undefined,
      0,
      undefined,
      undefined,
      many.slice(0, 11),
    );
    const all = proposalWords(proposal, 'Willow', 'it hit its limit', undefined, 0, undefined, undefined, many);

    should(twelve.options).have.length(12);
    should((twelve.details ?? []).join('\n')).not.containEql('Move page');
    should(all.options).have.length(12);
    should((all.details ?? []).join('\n')).containEql('3 more logins are on the Move page.');
  });
});

describe('the ending of a card that came back after a failure in the first hour', () => {
  it('should be read as the hour question it is, and keep the Yes under the bare episode', () => {
    const again = { ...proposal, episode: 'h1-hour-f1' };

    should(askedHour(proposalKey(again))).equal(true);
    should(bareEpisode('h1-hour-f1')).equal('h1-hour');
    should(bareEpisode('h1-hour-soft-f2-w3')).equal('h1-hour-w3');
  });
});

describe('what the card recommends and calls "most room"', () => {
  it('should recommend nothing, and name the most room nowhere, when the only login is the one that just failed', () => {
    const only = [{ wrapper: 'claude-b-wrapper', room: '90% left', mark: 'just failed' }];
    const words = proposalWords(
      proposal,
      'Willow',
      'it hit its limit',
      undefined,
      2,
      'The move to claude-b-wrapper did not work: x',
      { code: 'room' },
      only,
    );

    should(words.recommendation).equal('Pick a login, or leave it here.');
    should(words.options?.map(option => option.label)).deepEqual(['claude-b-wrapper', LEAVE_HERE]);
    should(words.options?.[0]?.description).equal('90% left · just failed');
  });

  it('should say "Most room" only on the login that has the most left, which may be the one that failed', () => {
    const two = [
      { wrapper: 'claude-c-wrapper', room: '10% left', best: true as const },
      { wrapper: 'claude-b-wrapper', room: '12% left', mark: 'just failed', mostRoom: true as const },
    ];
    const words = proposalWords(
      { ...proposal, to: 'claude-c-wrapper' },
      'Willow',
      'it hit its limit',
      undefined,
      0,
      undefined,
      undefined,
      two,
    );

    should(words.options?.[0]?.description).equal('10% left');
    should(words.options?.[1]?.description).equal('Most room · 12% left · just failed');
    should(words.recommendation).equal('Move it to claude-c-wrapper.');
  });
});

describe('the words of a card drawn from where a ferret stands', () => {
  it('should speak of the login of the limit, and of the ferrets still on it, not of the login the ferret stands on', () => {
    const drawn: MoveProposal = { ...proposal, from: 'claude-b-wrapper', to: 'claude-c-wrapper' };
    const words = proposalWords(
      drawn,
      'Willow',
      'it hit its limit',
      undefined,
      2,
      undefined,
      undefined,
      [
        { wrapper: 'claude-c-wrapper', room: '40% left', best: true as const, mostRoom: true as const },
        { wrapper: 'claude-a-wrapper', room: 'the login it left', mark: 'put it back', back: true as const },
      ],
      'claude-a-wrapper',
    );

    should(words.options?.find(option => option.label.includes(' and the other '))?.description).containEql(
      'on claude-a-wrapper',
    );
    // "Leave it here" stands, and says which login it leaves the ferret on: the one that did not start
    should(words.options?.find(option => option.label === 'Leave it here')?.description).containEql(
      'claude-b-wrapper, which did not start',
    );
    should(words.details?.join(' ')).not.containEql('claude-b-wrapper');
  });

  it('should say in the way to resolve the login the ferret STANDS on, not the login of the limit, when the login it left is full', () => {
    const drawn: MoveProposal = { ...proposal, from: 'claude-b-wrapper', to: 'claude-c-wrapper' };
    const words = proposalWords(
      drawn,
      'Willow',
      'claude-a-wrapper hit its limit',
      undefined,
      0,
      'claude-b-wrapper did not start',
      undefined,
      [
        { wrapper: 'claude-c-wrapper', room: '40% left', best: true as const },
        { wrapper: 'claude-a-wrapper', room: 'full', mark: 'put it back', back: true as const, full: true as const },
      ],
      'claude-a-wrapper',
    );

    should(words.howToResolve).containEql('to keep it on claude-b-wrapper');
    should(words.howToResolve).not.containEql('claude-a-wrapper');
  });

  it('should say the LOGIN that ended, not the one the ferret stands on, and put it back instead of leaving it', () => {
    const drawn: MoveProposal = {
      ...proposal,
      trigger: 'login_ended',
      episode: 'e3',
      from: 'claude-b-wrapper',
      to: 'claude-c-wrapper',
    };
    const words = proposalWords(
      drawn,
      'Willow',
      'claude-a-wrapper ended',
      undefined,
      2,
      undefined,
      undefined,
      [
        { wrapper: 'claude-c-wrapper', room: '40% left', best: true as const },
        { wrapper: 'claude-a-wrapper', room: 'the login it left', mark: 'put it back', back: true as const },
      ],
      'claude-a-wrapper',
    );

    should(words.title).equal('Move claude-a-wrapper ferrets to claude-c-wrapper?');
    should(words.why).startWith('claude-a-wrapper ended');
    should(words.howToResolve).not.containEql('Leave it here');
  });

  it('should say "put it back" where the list has the login the ferret came from, and "leave it here" where it has none and no best', () => {
    const rows = (...choices: { wrapper: string; room: string; back?: true; mark?: string }[]) =>
      proposalWords(
        proposal,
        'Willow',
        'claude-a-wrapper hit its usage limit',
        undefined,
        0,
        undefined,
        undefined,
        choices,
      );

    const back = rows({ wrapper: 'claude-a-wrapper', room: '5% left', back: true });
    const none = rows({ wrapper: 'claude-b-wrapper', room: '40% left', mark: 'just failed' });

    should(back.recommendation).equal('Pick a login, put it back, or leave it.');
    should(back.howToResolve).containEql('put it back');
    should(none.recommendation).equal('Pick a login, or leave it here.');
    should(none.howToResolve).containEql(LEAVE_HERE);
  });

  it('should say first that the login did not start, once, and name the other ferret in the singular', () => {
    const failed = proposalWords(
      proposal,
      'Willow',
      'claude-a-wrapper hit its usage limit',
      undefined,
      1,
      'claude-b-wrapper did not start.',
      undefined,
      logins,
    );
    const earlier = proposalWords(
      proposal,
      'Willow',
      'claude-a-wrapper hit its usage limit',
      undefined,
      1,
      'Your earlier Yes ran out after 20 minutes.',
      undefined,
      logins,
    );

    should(failed.why).equal('claude-b-wrapper did not start.');
    should(failed.details?.join('\n')).not.containEql('did not start');
    should(earlier.why).not.containEql('did not start');
    should(earlier.details?.[0]).startWith('Your earlier Yes');
    should(failed.options?.some(option => option.label === 'claude-b-wrapper and the other ferret')).equal(true);
    should(pickOf('claude-b-wrapper and the other ferret')).deepEqual({ login: 'claude-b-wrapper', all: true });
    should(pickOf('claude-b-wrapper and the other 3 ferrets')).deepEqual({ login: 'claude-b-wrapper', all: true });
  });

  it('should say of a proposed move of a verdict that it needs approval, also on a card with logins', () => {
    const verdict = proposalWords(
      { ...proposal, trigger: 'verdict' },
      'Willow',
      'claude-a-wrapper is not working',
      undefined,
      0,
      undefined,
      undefined,
      logins,
    );

    should(verdict.details?.join('\n')).containEql('needs your approval, even between logins marked allowed');
  });

  it('should not give, on the card after a failure, the reason of the question before it (a number that was too old)', () => {
    const failed = proposalWords(
      proposal,
      'Willow',
      'claude-a-wrapper hit its usage limit',
      'no fresh usage reading',
      1,
      'claude-b-wrapper did not start.',
      undefined,
      logins,
    );
    const first = proposalWords(
      proposal,
      'Willow',
      'claude-a-wrapper hit its usage limit',
      'no fresh usage reading',
      1,
      undefined,
      undefined,
      logins,
    );

    should(failed.details?.join('\n')).not.containEql('no fresh usage reading');
    should(first.details?.join('\n')).containEql(
      'The new login has no fresh usage reading, so the Warden needs your approval.',
    );
    should(failed.details?.join('\n')).containEql('taken out of automatic moves');
  });
});
