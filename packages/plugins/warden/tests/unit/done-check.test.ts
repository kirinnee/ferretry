import { describe, it } from 'bun:test';
import should from 'should';
import {
  DONE_ASK_MESSAGE,
  DONE_IDLE_MS,
  DONE_REPLY_MS,
  DONE_STOP_ATTEMPTS,
  buildLeadReport,
  causeDetail,
  decideDone,
  decodeMemory,
  doneStopReason,
  doneVerdict,
  encodeMemory,
  idleLongEnough,
  leadMessage,
  leadOwnerNotice,
  type DoneEpisode,
  type DoneFerret,
  type DoneMay,
} from '../../daemon/lib/index.ts';

const NOW = Date.parse('2026-12-19T20:00:00.000Z');
const iso = (ms: number): string => new Date(ms).toISOString();
/** A ferret that has idled a quarter of an hour. */
const IDLE_SINCE = iso(NOW - 15 * 60_000);
const MAY: DoneMay = { ask: true, stop: true };

const ferret = (overrides: Partial<DoneFerret> = {}): DoneFerret => ({
  sessionId: 'f1',
  name: 'builder',
  launch: 'L1',
  state: 'idle',
  mode: 'auto',
  reviewer: false,
  waiting: false,
  finished: false,
  idleSince: IDLE_SINCE,
  liveHelpers: 0,
  pending: 'none',
  held: undefined,
  task: { id: 'F1', category: 'review', prs: [{ number: 12, state: 'merged' }], reviewLinked: false },
  ...overrides,
});

const reviewer = (overrides: Partial<DoneFerret> = {}): DoneFerret =>
  ferret({
    reviewer: true,
    task: { id: 'F2', category: 'review', prs: [{ number: 13, state: 'open' }], reviewLinked: true },
    ...overrides,
  });

const episode = (overrides: Partial<DoneEpisode> = {}): DoneEpisode => ({
  kind: 'done',
  launch: 'L1',
  key: 'F1:pr:12',
  phase: 'asked',
  idleAt: Date.parse(IDLE_SINCE),
  at: NOW - 11 * 60_000,
  attempts: 0,
  text: 'its PR #12 is merged',
  ...overrides,
});

describe('doneVerdict', () => {
  it('should find a ferret idle at its prompt whose PR is merged', () => {
    // Act
    const verdict = doneVerdict(ferret(), NOW);

    // Assert
    should(verdict).eql({ suspect: { kind: 'done', key: 'F1:pr:12', text: 'its PR #12 is merged' } });
  });

  it('should find a ferret whose task is closed', () => {
    // Act
    const verdict = doneVerdict(ferret({ task: { id: 'F1', category: 'closed', prs: [], reviewLinked: false } }), NOW);

    // Assert
    should(verdict).eql({ suspect: { kind: 'done', key: 'F1:closed', text: 'its task is closed' } });
  });

  it('should find a reviewer whose task is in Review with the review linked, even while the PR it reviewed is open', () => {
    // Act
    const verdict = doneVerdict(reviewer(), NOW);

    // Assert
    should(verdict).eql({
      suspect: { kind: 'review', key: 'F2:review', text: 'its task is in Review with the review linked' },
    });
  });

  const refused: readonly (readonly [string, DoneFerret])[] = [
    ['working', ferret({ state: 'working' })],
    ['starting', ferret({ state: 'starting' })],
    ['stopped', ferret({ state: 'stopped' })],
    ['an owner-started (interactive) ferret', ferret({ mode: 'interactive' })],
    ['a declared wait', ferret({ waiting: true })],
    ['a ferret that said it is done', ferret({ finished: true })],
    ['long work that has not ended', ferret({ workingUntil: iso(NOW + 60_000) })],
    ['long work whose end cannot be read', ferret({ workingUntil: 'soon' })],
    ['not at its prompt', ferret({ idleSince: undefined })],
    ['idle for less than the threshold', ferret({ idleSince: iso(NOW - DONE_IDLE_MS + 1000) })],
    ['a lead with a live helper', ferret({ liveHelpers: 1 })],
    ['an unread or queued message', ferret({ pending: 'some' })],
    ['a message that could not be read', ferret({ pending: 'unknown' })],
    ['a held screen', ferret({ held: 'someone has a terminal of it open' })],
    ['no task', ferret({ task: undefined })],
    [
      'a task with an open PR',
      ferret({
        task: {
          id: 'F1',
          category: 'closed',
          prs: [
            { number: 12, state: 'merged' },
            { number: 14, state: 'open' },
          ],
          reviewLinked: false,
        },
      }),
    ],
    [
      'a task whose PR state is not known',
      ferret({ task: { id: 'F1', category: 'review', prs: [{ number: 12, state: 'unknown' }], reviewLinked: false } }),
    ],
    [
      'a task that is still open with no PR',
      ferret({ task: { id: 'F1', category: 'active', prs: [], reviewLinked: false } }),
    ],
    [
      'a task whose only PR was closed unmerged',
      ferret({ task: { id: 'F1', category: 'active', prs: [{ number: 9, state: 'closed' }], reviewLinked: false } }),
    ],
    [
      'a reviewer in Review with no review linked and an open PR',
      reviewer({ task: { id: 'F2', category: 'review', prs: [{ number: 13, state: 'open' }], reviewLinked: false } }),
    ],
    [
      'a ferret that is not a reviewer, in Review with a doc linked and an open PR',
      ferret({ task: { id: 'F2', category: 'review', prs: [{ number: 13, state: 'open' }], reviewLinked: true } }),
    ],
  ];
  for (const [name, subject] of refused) {
    it(`should refuse ${name}`, () => {
      // Act
      const verdict = doneVerdict(subject, NOW);

      // Assert
      should(verdict).have.property('refuse');
    });
  }

  it('should let long work that has ended through', () => {
    // Act
    const verdict = doneVerdict(ferret({ workingUntil: iso(NOW - 1000) }), NOW);

    // Assert
    should(verdict).have.property('suspect');
  });
});

describe('idleLongEnough', () => {
  it('should say no for an instant that is absent, unreadable or recent, and yes at the threshold', () => {
    // Assert
    should(idleLongEnough(undefined, NOW)).be.false();
    should(idleLongEnough('yesterday-ish', NOW)).be.false();
    should(idleLongEnough(iso(NOW - DONE_IDLE_MS + 1), NOW)).be.false();
    should(idleLongEnough(iso(NOW - DONE_IDLE_MS), NOW)).be.true();
  });
});

describe('decideDone', () => {
  it('should ask once a ferret that looks done and has no episode, and write the question down first', () => {
    // Act
    const step = decideDone(ferret(), undefined, NOW, MAY);

    // Assert
    should(step).containDeep({
      do: 'ask',
      episode: { kind: 'done', phase: 'asking', launch: 'L1', key: 'F1:pr:12', idleAt: Date.parse(IDLE_SINCE) },
    });
  });

  it('should stop a reviewer straight away, with no question', () => {
    // Act
    const step = decideDone(reviewer(), undefined, NOW, MAY);

    // Assert
    should(step).containDeep({ do: 'stop', episode: { kind: 'review', phase: 'stopping' } });
  });

  it('should do nothing for a ferret that does not look done, and for one that is gone with no episode', () => {
    // Assert
    should(decideDone(ferret({ mode: 'interactive' }), undefined, NOW, MAY)).eql({ do: 'none' });
    should(decideDone(undefined, undefined, NOW, MAY)).eql({ do: 'none' });
  });

  it('should neither ask nor stop where the owner does not let the Warden stop, and not ask where it may not nudge', () => {
    // Assert
    should(decideDone(ferret(), undefined, NOW, { ask: true, stop: false })).eql({ do: 'none' });
    should(decideDone(ferret(), undefined, NOW, { ask: false, stop: true })).eql({ do: 'none' });
    should(decideDone(reviewer(), undefined, NOW, { ask: true, stop: false })).eql({ do: 'none' });
  });

  it('should stop an asked ferret that was silent for ten minutes', () => {
    // Act
    const step = decideDone(ferret(), episode(), NOW, MAY);

    // Assert
    should(step).containDeep({ do: 'stop', episode: { phase: 'stopping' } });
  });

  it('should wait out the ten minutes, and wait where the stop is not allowed', () => {
    // Assert
    should(decideDone(ferret(), episode({ at: NOW - DONE_REPLY_MS + 1000 }), NOW, MAY)).eql({ do: 'none' });
    should(decideDone(ferret(), episode(), NOW, { ask: true, stop: false })).eql({ do: 'none' });
  });

  it('should read any activity after the question as a reply, and never ask or stop for that fact again', () => {
    // Act
    const replied = decideDone(ferret({ idleSince: iso(NOW - 2 * 60_000) }), episode(), NOW, MAY);
    const working = decideDone(ferret({ state: 'working', idleSince: undefined }), episode(), NOW, MAY);
    const later = decideDone(ferret({ idleSince: iso(NOW - 2 * 60_000) }), episode({ phase: 'answered' }), NOW, MAY);

    // Assert
    should(replied).containDeep({ do: 'keep', episode: { phase: 'answered' } });
    should(working).containDeep({ do: 'keep', episode: { phase: 'answered' } });
    should(later).eql({ do: 'none' });
  });

  it('should hold an asked ferret that stopped looking done in the meantime, and keep the episode', () => {
    // Act
    const step = decideDone(ferret({ held: 'someone has a terminal of it open' }), episode(), NOW, MAY);

    // Assert
    should(step).eql({ do: 'none' });
  });

  it('should give up stopping after the attempts are spent', () => {
    // Act
    const step = decideDone(ferret(), episode({ attempts: DONE_STOP_ATTEMPTS }), NOW, MAY);

    // Assert
    should(step).containDeep({ do: 'keep', episode: { phase: 'answered' } });
  });

  it('should read a crash between writing the question and its receipt as answered: never a second question, never a stop', () => {
    // Act
    const step = decideDone(ferret(), episode({ phase: 'asking' }), NOW, MAY);

    // Assert
    should(step).containDeep({ do: 'keep', episode: { phase: 'answered' } });
  });

  it('should settle a stop that was intended and did not land: a question stands again, a review starts over', () => {
    // Act
    const done = decideDone(ferret(), episode({ phase: 'stopping', attempts: 1 }), NOW, MAY);
    const review = decideDone(reviewer(), episode({ kind: 'review', phase: 'stopping' }), NOW, MAY);

    // Assert
    should(done).containDeep({ do: 'keep', episode: { phase: 'asked', attempts: 2 } });
    should(review).eql({ do: 'forget' });
  });

  it('should tell the lead of a ferret the check was stopping when it has ended, and close any other episode when it ends', () => {
    // Act
    const stopped = ferret({ state: 'stopped' });

    // Assert
    should(decideDone(stopped, episode({ phase: 'stopping' }), NOW, MAY)).containDeep({
      do: 'tell',
      episode: { phase: 'stopped' },
    });
    should(decideDone(undefined, episode({ phase: 'stopped' }), NOW, MAY)).containDeep({ do: 'tell' });
    should(decideDone(stopped, episode({ phase: 'asked' }), NOW, MAY)).eql({ do: 'forget' });
    should(decideDone(undefined, episode({ phase: 'told' }), NOW, MAY)).eql({ do: 'forget' });
  });

  it('should drop an episode of another launch, and not ask or stop again while a stopped one still shows live', () => {
    // Assert
    should(decideDone(ferret({ launch: 'L2' }), episode(), NOW, MAY)).eql({ do: 'forget' });
    should(decideDone(ferret(), episode({ phase: 'stopped' }), NOW, MAY)).containDeep({ do: 'tell' });
    should(decideDone(ferret(), episode({ phase: 'told' }), NOW, MAY)).eql({ do: 'none' });
  });
});

describe('the durable memory', () => {
  it('should read back what it wrote', () => {
    // Arrange
    const memory = { f1: episode(), f2: episode({ kind: 'review', phase: 'told', text: 'its task is in Review' }) };

    // Act
    const read = decodeMemory(encodeMemory(memory));

    // Assert
    should(read).eql(memory);
  });

  it('should keep a row it cannot read as answered, so the ferret is never asked again', () => {
    // Act
    const read = decodeMemory({
      f1: ['done', 'L1'],
      f2: ['done', 'L1', 'k', 'asked', 'x', '1', '0', 't'],
      f3: 'bad' as never,
    });

    // Assert
    should(Object.values(read).map(entry => entry.phase)).eql(['answered', 'answered', 'answered']);
  });
});

describe('what the lead is told', () => {
  const who = { id: 'f1', name: 'builder' };

  it('should say a finished ferret looked done and is stopped with its work saved, with how to start it again', () => {
    // Act
    const report = buildLeadReport(who, { kind: 'finished', review: false, fact: 'its PR #12 is merged' });
    const message = leadMessage(report);

    // Assert
    should(report.happened).equal('builder looked done (its PR #12 is merged) and is stopped; its work is saved.');
    should(message).containEql('fy resume f1');
    should(leadOwnerNotice(report).subject).containEql('looked done');
  });

  it('should say the review from a reviewer is in', () => {
    // Act
    const report = buildLeadReport(who, { kind: 'finished', review: true, fact: 'its task is in Review' });

    // Assert
    should(report.happened).containEql('The review from builder is in');
  });

  it('should tell one occurrence of a cause from another by its own detail', () => {
    // Assert
    should(causeDetail({ kind: 'finished', review: false, fact: 'its task is closed' })).equal('its task is closed');
    should(causeDetail({ kind: 'unanswered', stopped: true })).equal(true);
    should(causeDetail({ kind: 'died', dying: 'x', outcome: { status: 'revived' } })).eql({ status: 'revived' });
    should(causeDetail({ kind: 'cannot_move', from: 'a', because: 'b', why: { code: 'no_login', tried: 'c' } })).eql({
      code: 'no_login',
      tried: 'c',
    });
    should(causeDetail({ kind: 'move_rejected', from: 'a', because: 'b', why: { code: 'owner_declined' } })).eql({
      code: 'owner_declined',
    });
  });

  it('should word the stop reason and the question as the design says', () => {
    // Assert
    should(doneStopReason(episode())).equal('done: its PR #12 is merged, no reply in 10 min');
    should(doneStopReason(episode({ kind: 'review', text: 'its task is in Review' }))).containEql('review in');
    should(DONE_ASK_MESSAGE).equal(
      'Are you done? If yes, run fy signal done "<result>"; if not, say what you are waiting on.',
    );
  });
});
