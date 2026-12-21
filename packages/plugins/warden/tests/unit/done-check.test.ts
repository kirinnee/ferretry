import { describe, it } from 'bun:test';
import should from 'should';
import {
  DONE_ASK_MESSAGE,
  DONE_IDLE_MS,
  DONE_PR_READ_MS,
  DONE_REPORT_MS,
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
  reportedLastTurn,
  type DoneEpisode,
  type DoneFerret,
  type DoneMay,
  type DoneTask,
} from '../../daemon/lib/index.ts';

const NOW = Date.parse('2026-12-20T20:00:00.000Z');
const iso = (ms: number): string => new Date(ms).toISOString();
/** A ferret that has idled a quarter of an hour. */
const IDLE_SINCE = iso(NOW - 15 * 60_000);
const MAY: DoneMay = { ask: true, stop: true };

const task = (overrides: Partial<DoneTask> = {}): DoneTask => ({
  id: 'F1',
  category: 'review',
  prs: [{ number: 12, state: 'merged', mergedAtMs: NOW - 60 * 60_000 }],
  docLinked: false,
  complete: true,
  ...overrides,
});

const ferret = (overrides: Partial<DoneFerret> = {}): DoneFerret => ({
  sessionId: 'f1',
  name: 'builder',
  launch: 'pane-1',
  handle: 'pane-1',
  state: 'idle',
  mode: 'auto',
  reviewer: false,
  waiting: false,
  finished: false,
  work: 'pushed',
  idleSince: IDLE_SINCE,
  liveHelpers: 0,
  pending: 'none',
  held: undefined,
  task: task(),
  ...overrides,
});

const HEAD = 'a'.repeat(40);
const MOVED = 'b'.repeat(40);

const LIVE_PULL = { number: 12, state: 'open', headSha: HEAD, ci: 'passing' } as const;

/**
 * A builder whose one PR is open and ready (Board read it a minute ago), GitHub says now it is open and green at HEAD, its
 * checkout on HEAD, pushed, its task in Review, and it reported to its lead two minutes before its turn ended.
 */
const waiting = (overrides: Partial<DoneFerret> = {}, pr: Partial<DoneTask['prs'][number]> = {}): DoneFerret =>
  ferret({
    work: 'pushed',
    workHead: HEAD,
    pull: LIVE_PULL,
    reportedAtMs: Date.parse(IDLE_SINCE) - 2 * 60_000,
    task: task({
      prs: [{ number: 12, state: 'open', draft: false, polledAtMs: NOW - 60_000, ...pr }],
    }),
    ...overrides,
  });

const reviewer = (overrides: Partial<DoneFerret> = {}): DoneFerret =>
  ferret({
    reviewer: true,
    // Its verdict, delivered to its lead two minutes before its turn ended.
    reportedAtMs: Date.parse(IDLE_SINCE) - 2 * 60_000,
    task: task({ id: 'F2', prs: [{ number: 13, state: 'open' }], docLinked: true }),
    ...overrides,
  });

const episode = (overrides: Partial<DoneEpisode> = {}): DoneEpisode => ({
  launch: 'pane-1',
  handle: 'pane-1',
  key: 'F1:pr:12',
  phase: 'asked',
  idleAt: Date.parse(IDLE_SINCE),
  at: NOW - 11 * 60_000,
  attempts: 0,
  text: 'its PR #12 is merged',
  ...overrides,
});

describe('doneVerdict: the task evidence', () => {
  it('should find a ferret idle at its prompt whose PR merged', () => {
    // Assert
    should(doneVerdict(ferret(), NOW)).eql({ suspect: { key: 'F1:pr:12', text: 'its PR #12 is merged' } });
  });

  it('should name the newest of several merges', () => {
    // Act
    const verdict = doneVerdict(
      ferret({
        task: task({
          prs: [
            { number: 12, state: 'merged', mergedAtMs: NOW - 90 * 60_000 },
            { number: 13, state: 'merged', mergedAtMs: NOW - 30 * 60_000 },
          ],
        }),
      }),
      NOW,
    );

    // Assert
    should(verdict).have.property('suspect', { key: 'F1:pr:13', text: 'its PR #13 is merged' });
  });

  it('should find a ferret whose task is closed', () => {
    // Act
    const verdict = doneVerdict(ferret({ task: task({ category: 'closed', prs: [] }) }), NOW);

    // Assert
    should(verdict).eql({ suspect: { key: 'F1:closed', text: 'its task is closed' } });
  });

  it('should find a reviewer whose task is in Review with a document linked', () => {
    // Assert
    should(doneVerdict(reviewer(), NOW)).eql({
      suspect: {
        key: 'F2:review',
        text: 'its review is in: its task is in Review with a document linked',
      },
    });
  });

  it('should find a reviewer whose own checkout is clean and level, or that has none', () => {
    // Assert
    for (const work of ['pushed', 'none'] as const)
      should(doneVerdict(reviewer({ work }), NOW)).have.property('suspect');
  });

  it('should refuse a reviewer that reported nothing to its lead in its last turn: a document alone shows no finished review', () => {
    // Arrange
    const idle = Date.parse(IDLE_SINCE);

    // Assert
    for (const reportedAtMs of [undefined, idle - DONE_REPORT_MS - 1, idle + 61_000])
      should(doneVerdict(reviewer({ reportedAtMs }), NOW)).have.property('refuse');
    for (const reportedAtMs of [idle - DONE_REPORT_MS, idle - 1, idle + 60_000])
      should(doneVerdict(reviewer({ reportedAtMs }), NOW)).have.property('suspect');
  });

  it('should say a report counts only against a known idle turn', () => {
    // Assert
    should(reportedLastTurn({ idleSince: undefined, reportedAtMs: NOW })).be.false();
    should(reportedLastTurn({ idleSince: IDLE_SINCE, reportedAtMs: undefined })).be.false();
  });

  it('should refuse a reviewer whose PR is unknown, closed or merged, absent, or one of several that is not open', () => {
    // Assert
    const withPrs = (prs: DoneTask['prs']) => reviewer({ task: task({ id: 'F2', docLinked: true, prs }) });
    for (const prs of [
      [{ number: 13, state: 'unknown' }],
      [{ number: 13, state: 'closed' }],
      [{ number: 13, state: 'merged', mergedAtMs: NOW - 1000 }],
      [],
      [
        { number: 13, state: 'open' },
        { number: 9, state: 'closed' },
      ],
    ] as const)
      should(doneVerdict(withPrs(prs), NOW)).have.property('refuse');
  });

  it('should refuse a reviewer whose own checkout is dirty, ahead of its upstream or could not be read', () => {
    // Assert
    should(doneVerdict(reviewer({ work: 'unproven' }), NOW)).have.property('refuse');
  });

  it('should find a builder whose one open PR is ready, green at its head and pushed, with its task in Review', () => {
    // Assert: the head it passed at is in the key
    should(doneVerdict(waiting(), NOW)).eql({
      suspect: { key: `F1:ready:12:${HEAD}`, text: 'its PR #12 is ready and waits for its merge' },
    });
  });

  it('should find a ready PR at the very edge of how old Board’s reading may be', () => {
    // Assert
    should(doneVerdict(waiting({}, { polledAtMs: NOW - DONE_PR_READ_MS }), NOW)).have.property('suspect');
  });

  const readyPr = { number: 12, state: 'open', draft: false, polledAtMs: NOW - 60_000 } as const;
  const refused: readonly (readonly [string, DoneFerret])[] = [
    ['a ready PR with a checkout that has nothing of its own', waiting({ work: 'none', workHead: undefined })],
    [
      'a ready PR with work that is not pushed, or could not be read',
      waiting({ work: 'unproven', workHead: undefined }),
    ],
    ['a ready PR whose checkout is on another commit than the checks passed at', waiting({ workHead: MOVED })],
    ['a ready PR whose checkout names no commit', waiting({ workHead: undefined })],
    ['a ready PR GitHub was not asked about, or did not answer for', waiting({ pull: undefined })],
    ['a ready PR whose head moved on GitHub since the checkout', waiting({ pull: { ...LIVE_PULL, headSha: MOVED } })],
    ['a PR GitHub says is another PR', waiting({ pull: { ...LIVE_PULL, number: 13 } })],
    ['a PR GitHub says is closed', waiting({ pull: { ...LIVE_PULL, state: 'closed' } })],
    ['a PR GitHub says is merged', waiting({ pull: { ...LIVE_PULL, state: 'merged' } })],
    ['a PR whose checks GitHub does not say pass', waiting({ pull: { ...LIVE_PULL, ci: 'running' } })],
    ['a PR whose checks GitHub did not name', waiting({ pull: { ...LIVE_PULL, ci: undefined } })],
    ['a builder that reported nothing to its lead in its last turn', waiting({ reportedAtMs: undefined })],
    [
      'a builder whose last report was sent before its last turn',
      waiting({ reportedAtMs: Date.parse(IDLE_SINCE) - DONE_REPORT_MS - 1 }),
    ],
    ['a checkout that names the head but is not proved pushed', waiting({ work: 'unproven' })],
    ['a draft PR', waiting({}, { draft: true })],
    ['a PR whose draft state is not known', waiting({}, { draft: undefined })],
    ['a PR Board never read', waiting({}, { polledAtMs: undefined })],
    ['a PR Board read too long ago', waiting({}, { polledAtMs: NOW - DONE_PR_READ_MS - 1 })],
    ['a ready PR on a task that is not in Review', waiting({ task: task({ category: 'active', prs: [readyPr] }) })],
    ['two open PRs', waiting({ task: task({ prs: [readyPr, { ...readyPr, number: 13 }] }) })],
    ['a ready PR beside a closed one', waiting({ task: task({ prs: [readyPr, { number: 9, state: 'closed' }] }) })],
    [
      'a ready PR beside one of unknown state',
      waiting({ task: task({ prs: [readyPr, { number: 9, state: 'unknown' }] }) }),
    ],
    [
      'a ready PR on a task whose history was not read in full',
      waiting({ task: task({ complete: false, prs: [readyPr] }) }),
    ],
    [
      'a reviewer whose task links a ready PR and no review',
      reviewer({ workHead: HEAD, task: task({ id: 'F2', docLinked: false, prs: [readyPr] }) }),
    ],
    [
      'a merge from before the task was last sent back',
      ferret({ task: task({ sentBackAtMs: NOW - 30 * 60_000, category: 'active' }) }),
    ],
    [
      'a merge at the very instant the task was sent back',
      ferret({ task: task({ sentBackAtMs: NOW - 60 * 60_000, category: 'active' }) }),
    ],
    ['a merge with no date', ferret({ task: task({ prs: [{ number: 12, state: 'merged' }], category: 'active' }) })],
    [
      'an open PR beside a merge',
      ferret({
        task: task({
          prs: [
            { number: 12, state: 'merged', mergedAtMs: NOW - 1000 },
            { number: 14, state: 'open' },
          ],
        }),
      }),
    ],
    ['a PR whose state is not known', ferret({ task: task({ prs: [{ number: 12, state: 'unknown' }] }) })],
    [
      'a closed PR, which cannot be proved still closed',
      ferret({ task: task({ category: 'closed', prs: [{ number: 9, state: 'closed' }] }) }),
    ],
    [
      'a closed PR beside a merge',
      ferret({
        task: task({
          prs: [
            { number: 9, state: 'closed' },
            { number: 12, state: 'merged', mergedAtMs: NOW - 1000 },
          ],
        }),
      }),
    ],
    ['a lane that is not known', ferret({ task: task({ category: undefined }) })],
    ['a task whose history was not read in full', ferret({ task: task({ complete: false }) })],
    ['a task that is still open with no PR', ferret({ task: task({ category: 'active', prs: [] }) })],
    ['a reviewer in Review with no document linked', reviewer({ task: task({ id: 'F2', prs: [], docLinked: false }) })],
    [
      'a reviewer whose task cannot be read in full',
      reviewer({ task: task({ id: 'F2', docLinked: true, prs: [], complete: false }) }),
    ],
    [
      'a reviewer whose task is in Active with a document linked',
      reviewer({ task: task({ id: 'F2', category: 'active', prs: [{ number: 13, state: 'open' }], docLinked: true }) }),
    ],
    [
      'a ferret that is not a reviewer, in Review with a document linked',
      ferret({ task: task({ id: 'F2', prs: [{ number: 13, state: 'open' }], docLinked: true }) }),
    ],
    ['no task', ferret({ task: undefined })],
  ];
  for (const [name, subject] of refused) {
    it(`should refuse ${name}`, () => {
      // Assert
      should(doneVerdict(subject, NOW)).have.property('refuse');
    });
  }
});

describe('doneVerdict: the ferret', () => {
  const refused: readonly (readonly [string, DoneFerret])[] = [
    ['working', ferret({ state: 'working' })],
    ['starting', ferret({ state: 'starting' })],
    ['stopped', ferret({ state: 'stopped' })],
    ['an owner-started (interactive) ferret', ferret({ mode: 'interactive' })],
    ['a declared wait', ferret({ waiting: true })],
    ['a ferret that said it is done', ferret({ finished: true })],
    ['long work that has not ended', ferret({ workingUntil: iso(NOW + 60_000) })],
    ['long work whose end cannot be read', ferret({ workingUntil: 'soon' })],
    ['a prompt that is not provably idle', ferret({ idleSince: undefined })],
    ['idle for less than the threshold', ferret({ idleSince: iso(NOW - DONE_IDLE_MS + 1000) })],
    ['a launch that could not be told', ferret({ handle: undefined })],
    ['a lead with a live helper', ferret({ liveHelpers: 1 })],
    ['an unread or queued message', ferret({ pending: 'some' })],
    ['a message that could not be read', ferret({ pending: 'unknown' })],
    ['a held screen', ferret({ held: 'someone has a terminal of it open' })],
  ];
  for (const [name, subject] of refused) {
    it(`should refuse ${name}`, () => {
      // Assert
      should(doneVerdict(subject, NOW)).have.property('refuse');
    });
  }

  it('should let long work that has ended through', () => {
    // Assert
    should(doneVerdict(ferret({ workingUntil: iso(NOW - 1000) }), NOW)).have.property('suspect');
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

describe('decideDone: no episode', () => {
  it('should ask once a ferret that looks done, with the question written down first on the launch it saw', () => {
    // Act
    const step = decideDone(ferret(), undefined, NOW, MAY);

    // Assert
    should(step).containDeep({
      do: 'ask',
      episode: { phase: 'asking', launch: 'pane-1', handle: 'pane-1', key: 'F1:pr:12', idleAt: Date.parse(IDLE_SINCE) },
    });
  });

  it('should ask a builder that waits for its merge, once, the same way', () => {
    // Assert
    should(decideDone(waiting(), undefined, NOW, MAY)).containDeep({
      do: 'ask',
      episode: { phase: 'asking', key: `F1:ready:12:${HEAD}` },
    });
  });

  it('should ask a builder nothing when its work is not pushed', () => {
    // Assert
    should(decideDone(waiting({ work: 'unproven', workHead: undefined }), undefined, NOW, MAY)).eql({ do: 'none' });
  });

  it('should stop a builder asked about one head only while it is still on that head, never after a push', () => {
    // Arrange
    const asked = episode({ key: `F1:ready:12:${HEAD}` });

    // Assert
    should(decideDone(waiting(), asked, NOW, MAY)).containDeep({ do: 'stop' });
    should(decideDone(waiting({ workHead: MOVED, pull: { ...LIVE_PULL, headSha: MOVED } }), asked, NOW, MAY)).eql({
      do: 'none',
    });
    should(decideDone(waiting({ work: 'unproven', workHead: undefined }), asked, NOW, MAY)).eql({ do: 'none' });
  });

  it('should ask a reviewer in Review with a document linked the same way', () => {
    // Assert
    should(decideDone(reviewer(), undefined, NOW, MAY)).containDeep({ do: 'ask', episode: { key: 'F2:review' } });
  });

  it('should do nothing for a ferret that does not look done, and for one that is gone', () => {
    // Assert
    should(decideDone(ferret({ mode: 'interactive' }), undefined, NOW, MAY)).eql({ do: 'none' });
    should(decideDone(undefined, undefined, NOW, MAY)).eql({ do: 'none' });
  });

  it('should not ask where the owner does not let the Warden follow the question with a stop, or nudge', () => {
    // Assert
    should(decideDone(ferret(), undefined, NOW, { ask: true, stop: false })).eql({ do: 'none' });
    should(decideDone(ferret(), undefined, NOW, { ask: false, stop: true })).eql({ do: 'none' });
  });
});

describe('decideDone: an episode', () => {
  it('should stop an asked ferret that was silent for ten minutes on the same idle turn', () => {
    // Assert
    should(decideDone(ferret(), episode(), NOW, MAY)).containDeep({ do: 'stop', episode: { phase: 'stopping' } });
  });

  it('should wait out the ten minutes, and wait where the stop is not allowed', () => {
    // Assert
    should(decideDone(ferret(), episode({ at: NOW - DONE_REPLY_MS + 1000 }), NOW, MAY)).eql({ do: 'none' });
    should(decideDone(ferret(), episode(), NOW, { ask: true, stop: false })).eql({ do: 'none' });
  });

  it('should read any activity after the question as a reply: a later idle turn, working, or a prompt that cannot be read', () => {
    // Act
    const replied = decideDone(ferret({ idleSince: iso(NOW - 2 * 60_000) }), episode(), NOW, MAY);
    const working = decideDone(ferret({ state: 'working', idleSince: undefined }), episode(), NOW, MAY);
    const unknown = decideDone(ferret({ idleSince: undefined }), episode(), NOW, MAY);

    // Assert
    for (const step of [replied, working, unknown])
      should(step).containDeep({ do: 'keep', episode: { phase: 'answered' } });
    should(decideDone(ferret({ idleSince: iso(NOW - 2 * 60_000) }), episode({ phase: 'answered' }), NOW, MAY)).eql({
      do: 'none',
    });
  });

  it('should hold an asked ferret that stopped looking done in the meantime, and keep the episode', () => {
    // Assert
    should(decideDone(ferret({ held: 'someone has a terminal of it open' }), episode(), NOW, MAY)).eql({ do: 'none' });
    should(decideDone(ferret({ task: task({ category: 'active', prs: [] }) }), episode(), NOW, MAY)).eql({
      do: 'none',
    });
    // …nor on another task fact than the one it was asked for
    should(decideDone(ferret(), episode({ key: 'F1:closed' }), NOW, MAY)).eql({ do: 'none' });
  });

  it('should give up stopping after the attempts are spent', () => {
    // Assert
    should(decideDone(ferret(), episode({ attempts: DONE_STOP_ATTEMPTS }), NOW, MAY)).containDeep({
      do: 'keep',
      episode: { phase: 'answered' },
    });
  });

  it('should read a crash between writing the question and its receipt as answered: never a second question, never a stop', () => {
    // Assert
    should(decideDone(ferret(), episode({ phase: 'asking' }), NOW, MAY)).containDeep({
      do: 'keep',
      episode: { phase: 'answered' },
    });
  });

  it('should settle a stop that was intended and did not land: the question stands again', () => {
    // Assert
    should(decideDone(ferret(), episode({ phase: 'stopping', attempts: 1 }), NOW, MAY)).containDeep({
      do: 'keep',
      episode: { phase: 'asked', attempts: 1 },
    });
  });

  it('should tell the lead of a ferret the check was stopping when it has ended, and close any other episode when it ends', () => {
    // Arrange
    const stopped = ferret({ state: 'stopped' });

    // Assert
    should(decideDone(stopped, episode({ phase: 'stopping' }), NOW, MAY)).containDeep({ do: 'tell', unproven: true });
    should(decideDone(undefined, episode({ phase: 'stopped' }), NOW, MAY)).eql({
      do: 'tell',
      episode: episode({ phase: 'stopped' }),
    });
    should(decideDone(stopped, episode({ phase: 'asked' }), NOW, MAY)).eql({ do: 'forget' });
    should(decideDone(undefined, episode({ phase: 'told' }), NOW, MAY)).eql({ do: 'forget' });
  });

  it('should drop an episode of another launch or another runner handle, and not ask or stop again while a stopped one shows live', () => {
    // Assert
    should(decideDone(ferret({ launch: 'pane-2' }), episode(), NOW, MAY)).eql({ do: 'forget' });
    should(decideDone(ferret({ handle: 'pane-2' }), episode(), NOW, MAY)).eql({ do: 'forget' });
    should(decideDone(ferret(), episode({ phase: 'stopped' }), NOW, MAY)).containDeep({ do: 'tell' });
    should(decideDone(ferret(), episode({ phase: 'told' }), NOW, MAY)).eql({ do: 'none' });
  });
});

describe('the durable memory', () => {
  it('should retain unreadable identities and unknown handles instead of treating them as a new launch', () => {
    const corrupt = decodeMemory({ f1: ['broken'] }).f1;
    should(decideDone(ferret(), corrupt, NOW, MAY)).eql({ do: 'none' });
    should(decideDone(ferret({ handle: undefined }), episode(), NOW, MAY)).eql({ do: 'none' });
    should(decideDone(ferret(), episode({ handle: '' }), NOW, MAY)).eql({ do: 'none' });
    should(decideDone(undefined, corrupt, NOW, MAY)).eql({ do: 'forget' });
  });

  it('should migrate old counter-based receipts to answered on their recorded runner handle', () => {
    const memory = decodeMemory({ f1: ['L2', 'pane-1', 'F1:pr:12', 'asked', String(NOW), String(NOW), '0', 'done'] });
    should(memory.f1).containDeep({ launch: 'pane-1', handle: 'pane-1', phase: 'answered' });
    should(decideDone(ferret(), memory.f1, NOW + DONE_REPLY_MS, MAY)).eql({ do: 'none' });
  });
  it('should read back what it wrote', () => {
    // Arrange
    const memory = { f1: episode(), f2: episode({ phase: 'told', text: 'its task is closed' }) };

    // Assert
    should(decodeMemory(encodeMemory(memory))).eql(memory);
  });

  it('should keep a row it cannot read as answered, so the ferret is never asked again', () => {
    // Act
    const read = decodeMemory({ f1: ['L1'], f2: ['L1', 'h', 'k', 'asked', 'x', '1', '0', 't'], f3: 'bad' as never });

    // Assert
    should(Object.values(read).map(entry => entry.phase)).eql(['answered', 'answered', 'answered']);
  });
});

describe('what the lead is told', () => {
  const who = { id: 'f1', name: 'builder' };

  it('should say a finished ferret looked done and is stopped with its work saved, with how to start it again', () => {
    // Act
    const report = buildLeadReport(who, { kind: 'finished', fact: 'its PR #12 is merged' });

    // Assert
    should(report.happened).equal('builder looked done (its PR #12 is merged) and is stopped; its work is saved.');
    should(leadMessage(report)).containEql('fy resume f1');
    should(leadOwnerNotice(report).subject).containEql('looked done');
  });

  it('should tell one occurrence of a cause from another by its own detail', () => {
    // Assert
    should(causeDetail({ kind: 'finished', fact: 'its task is closed' })).equal('its task is closed');
    should(causeDetail({ kind: 'unanswered', stopped: true })).equal(true);
    should(causeDetail({ kind: 'died', dying: 'x', outcome: { status: 'revived' } })).eql({ status: 'revived' });
    should(causeDetail({ kind: 'cannot_move', from: 'a', because: 'b', why: { code: 'no_login', tried: 'c' } })).eql({
      code: 'no_login',
      tried: 'c',
    });
    should(causeDetail({ kind: 'stop_unfinished', why: { code: 'held', reason: 'r' } })).eql({
      code: 'held',
      reason: 'r',
    });
  });

  it('should word the stop reason and the question as the design says', () => {
    // Assert
    should(doneStopReason(episode())).equal('done: its PR #12 is merged, no reply in 10 min');
    should(DONE_ASK_MESSAGE).equal(
      'Are you done? If yes, run fy signal done "<result>"; if not, say what you are waiting on. If you are still waiting on a test run or job, reply "still working".',
    );
  });
});
