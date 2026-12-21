import { describe, it } from 'bun:test';
import should from 'should';
import {
  DONE_ASK_MESSAGE,
  DONE_IDLE_MS,
  DONE_REPLY_MS,
  DONE_REVIEW_REPLY_MS,
  DONE_REVIEW_WITHIN_MS,
  DONE_TICK_MS,
  DONE_STOP_ATTEMPTS,
  buildLeadReport,
  causeDetail,
  decideDone,
  decodeMemory,
  doneStopDueMs,
  doneStopReason,
  doneVerdict,
  encodeMemory,
  idleLongEnough,
  leadMessage,
  leadOwnerNotice,
  verdictOf,
  type DoneReport,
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

const MOVED = 'b'.repeat(40);
const READY_HEAD = 'a'.repeat(40);
const LIVE_PULL = { number: 12, state: 'open', headSha: READY_HEAD, draft: false, ci: 'passing' } as const;

/**
 * A builder whose one PR is open, GitHub says now that it is open, NOT a draft and green at READY_HEAD, its checkout on READY_HEAD,
 * pushed, its task in Review, and which delivered a READY verdict for PR 12 at that head two minutes before its turn ended.
 */
const waiting = (overrides: Partial<DoneFerret> = {}, pr: Partial<DoneTask['prs'][number]> = {}): DoneFerret =>
  ferret({
    work: 'pushed',
    workHead: READY_HEAD,
    pull: LIVE_PULL,
    reports: [sent('12 r1: READY @aaaaaaaaaa')],
    launchStartMs: IDLE - 60 * 60_000,
    task: task({ prs: [{ number: 12, state: 'open', ...pr }] }),
    ...overrides,
  });

/** GitHub's head of the reviewed PR, and the verdict line for it that the fleet's convention writes. */
const HEAD = 'd43ab8943405d590fd7b2f618f77a28ddb559392';
const IDLE = Date.parse(IDLE_SINCE);
/** A message of the ferret's that originated two minutes before it went idle, unless said otherwise. */
const sent = (text: string, originatedAtMs = IDLE - 2 * 60_000): DoneReport => ({ text, originatedAtMs });

const reviewer = (overrides: Partial<DoneFerret> = {}): DoneFerret =>
  ferret({
    reviewer: true,
    // Its verdict for PR 13 at the head GitHub names, originated two minutes before its turn ended, in a launch that began an
    // hour before.
    reports: [sent('13 r1: READY @d43ab89434\nhttps://github.com/o/r/pull/13')],
    launchStartMs: IDLE - 60 * 60_000,
    pull: { number: 13, state: 'open', headSha: HEAD },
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
  replyMs: DONE_REPLY_MS,
  ...overrides,
});

describe('doneVerdict: the task evidence', () => {
  it('should find a ferret idle at its prompt whose PR merged', () => {
    // Assert
    should(doneVerdict(ferret(), NOW)).eql({
      suspect: { key: 'F1:pr:12', text: 'its PR #12 is merged', replyMs: DONE_REPLY_MS },
    });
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
    should(verdict).have.property('suspect', {
      key: 'F1:pr:13',
      text: 'its PR #13 is merged',
      replyMs: DONE_REPLY_MS,
    });
  });

  it('should find a ferret whose task is closed', () => {
    // Act
    const verdict = doneVerdict(ferret({ task: task({ category: 'closed', prs: [] }) }), NOW);

    // Assert
    should(verdict).eql({
      suspect: { key: 'F1:closed', text: 'its task is closed', replyMs: DONE_REPLY_MS },
    });
  });

  it('should find a reviewer whose task is in Review with a document linked', () => {
    // Assert
    should(doneVerdict(reviewer(), NOW)).eql({
      suspect: {
        key: `F2:review:13:${HEAD}`,
        text: 'its review of PR #13 is in: its task is in Review with a document linked',
        // Case 6: asked at five minutes idle, stopped within ten.
        replyMs: DONE_REVIEW_REPLY_MS,
      },
    });
  });

  it('should find a reviewer whose own checkout is clean and level, or that has none', () => {
    // Assert
    for (const work of ['pushed', 'none'] as const)
      should(doneVerdict(reviewer({ work }), NOW)).have.property('suspect');
  });

  it('should refuse a reviewer that sent its lead nothing, or only a progress update: a document alone shows no finished review', () => {
    // Assert
    for (const reports of [
      undefined,
      [],
      [sent('Still running external tests. No verdict yet.')],
      [sent('13 r1: still running tests, no verdict yet')],
      [sent('verdict follows: READY @d43ab89434')],
      [sent('13: READY')],
    ])
      should(doneVerdict(reviewer({ reports }), NOW)).have.property('refuse');
  });

  it('should find a reviewer that delivered a verdict line for its PR at the current head, READY or NOT READY, in any of the fleet’s spellings', () => {
    // Assert
    for (const text of [
      '13 r4: NOT READY @d43ab89434',
      '13: READY @d43ab89434',
      'PR 13 round 2: READY @D43AB89434.',
      '#13 r4: NOT READY @d43ab8943405d590fd7b2f618f77a28ddb559392',
      'Findings below.\n\n1. a bug\n13 r4: NOT READY @d43ab89434\nhttps://github.com/o/r/pull/13',
    ])
      should(doneVerdict(reviewer({ reports: [sent(text)] }), NOW)).have.property('suspect');
  });

  it('should refuse a verdict for another PR, another head or no head: only THIS PR at its CURRENT head is a verdict', () => {
    // Assert
    for (const text of [
      '14 r4: READY @d43ab89434',
      '130: READY @d43ab89434',
      '13 r4: READY @dff3977b80',
      '13 r4: READY @d43ab8',
      '13 r4: READY @',
      '13 r4: READY d43ab89434',
    ])
      should(doneVerdict(reviewer({ reports: [sent(text)] }), NOW)).have.property('refuse');
  });

  it('should judge the LAST verdict for the PR: a verdict at an older head, sent after the current one, leaves it unfinished', () => {
    // Assert
    should(
      doneVerdict(
        reviewer({
          reports: [sent('13: READY @d43ab89434', IDLE - 5 * 60_000), sent('13: READY @dff3977b80', IDLE - 2 * 60_000)],
        }),
        NOW,
      ),
    ).have.property('refuse');
    should(
      doneVerdict(
        reviewer({
          reports: [sent('13: READY @dff3977b80', IDLE - 5 * 60_000), sent('13: READY @d43ab89434', IDLE - 2 * 60_000)],
        }),
        NOW,
      ),
    ).have.property('suspect');
  });

  it('should count a verdict that ORIGINATED in the current launch, whenever it was delivered', () => {
    // Assert
    const start = IDLE - 60 * 60_000;
    const text = '13: READY @d43ab89434';
    const at = (originatedAtMs: number): DoneReport => ({ text, originatedAtMs });
    // The launch began at `start`: a message from it counts at its first instant, before the idle turn, at it and long after.
    for (const report of [at(start), at(start + 1), at(IDLE - 1), at(IDLE), at(IDLE + 30_000), at(IDLE + 6 * 60_000)])
      should(doneVerdict(reviewer({ reports: [report], launchStartMs: start }), NOW)).have.property('suspect');
    // One that originated before the launch began is the previous launch's.
    for (const report of [at(start - 1), at(start - 60 * 60_000), at(0)])
      should(doneVerdict(reviewer({ reports: [report], launchStartMs: start }), NOW)).have.property('refuse');
  });

  it('should leave a relaunched reviewer alone until it sends a verdict of its own launch', () => {
    // Assert: the launch began after the verdict, and the ferret idled since without a new one
    const old = sent('13: READY @d43ab89434', IDLE - 30 * 60_000);
    should(doneVerdict(reviewer({ reports: [old], launchStartMs: IDLE - 20 * 60_000 }), NOW)).have.property('refuse');
    // Its own launch's verdict, sent after the relaunch, counts
    should(
      doneVerdict(
        reviewer({
          reports: [old, sent('13: READY @d43ab89434', IDLE - 10 * 60_000)],
          launchStartMs: IDLE - 20 * 60_000,
        }),
        NOW,
      ),
    ).have.property('suspect');
  });

  it('should refuse a reviewer whose launch start or reports are not known', () => {
    // Assert
    should(doneVerdict(reviewer({ launchStartMs: undefined }), NOW)).have.property('refuse');
    should(doneVerdict(reviewer({ reports: undefined }), NOW)).have.property('refuse');
    should(verdictOf({ reports: [sent('13: READY @d43ab89434')], launchStartMs: undefined }, 13, HEAD)).be.undefined();
    should(verdictOf({ reports: undefined, launchStartMs: 0 }, 13, HEAD)).be.undefined();
    should(verdictOf({ reports: [sent('13: READY @d43ab89434')], launchStartMs: 0 }, 13, HEAD)).equal('READY');
  });

  it('should refuse a reviewer when GitHub did not say, just now, that its one PR is open at a head', () => {
    // Assert
    for (const pull of [
      undefined,
      { number: 14, state: 'open' as const, headSha: HEAD },
      { number: 13, state: 'closed' as const, headSha: HEAD },
      { number: 13, state: 'merged' as const, headSha: HEAD },
    ])
      should(doneVerdict(reviewer({ pull }), NOW)).have.property('refuse');
  });

  it('should name the head in the key: a push after the verdict is another fact', () => {
    // Act
    const key = (headSha: string) => {
      const verdict = doneVerdict(reviewer({ pull: { number: 13, state: 'open', headSha } }), NOW);
      return 'suspect' in verdict ? verdict.suspect.key : undefined;
    };

    // Assert
    should(key(HEAD)).equal(`F2:review:13:${HEAD}`);
    should(key('dff3977b80e766cae03b4ee0c44127c737505b20')).be.undefined();
  });

  it('should find a builder whose one open PR is ready, green at its head and pushed, with its task in Review and a READY verdict of its launch', () => {
    // Assert: the head it passed at is in the key
    should(doneVerdict(waiting(), NOW)).eql({
      suspect: {
        key: `F1:ready:12:${READY_HEAD}`,
        text: 'its PR #12 is ready and waits for its merge',
        replyMs: DONE_REPLY_MS,
      },
    });
  });

  const readyPr = { number: 12, state: 'open' } as const;
  const refusedWaiting: readonly (readonly [string, DoneFerret])[] = [
    ['a ready PR with a checkout that has nothing of its own', waiting({ work: 'none', workHead: undefined })],
    [
      'a ready PR with work that is not pushed or could not be read',
      waiting({ work: 'unproven', workHead: undefined }),
    ],
    ['a ready PR whose checkout is on another commit than GitHub names', waiting({ workHead: MOVED })],
    ['a ready PR whose checkout names no commit', waiting({ workHead: undefined })],
    ['a ready PR GitHub was not asked about, or did not answer for', waiting({ pull: undefined })],
    ['a ready PR whose head moved on GitHub since the verdict', waiting({ pull: { ...LIVE_PULL, headSha: MOVED } })],
    ['a PR GitHub says is another PR', waiting({ pull: { ...LIVE_PULL, number: 13 } })],
    ['a PR GitHub says is closed', waiting({ pull: { ...LIVE_PULL, state: 'closed' } })],
    ['a PR GitHub says is merged', waiting({ pull: { ...LIVE_PULL, state: 'merged' } })],
    ['a PR GitHub says is a draft, just now', waiting({ pull: { ...LIVE_PULL, draft: true } })],
    ['a PR whose draft state GitHub did not say', waiting({ pull: { ...LIVE_PULL, draft: undefined } })],
    ['a PR whose checks GitHub does not say pass', waiting({ pull: { ...LIVE_PULL, ci: 'running' } })],
    [
      'a PR whose checks GitHub did not name (a page could not be read)',
      waiting({ pull: { ...LIVE_PULL, ci: undefined } }),
    ],
    ['a builder that sent its lead nothing', waiting({ reports: [] })],
    ['a builder whose lead’s ledger could not be read', waiting({ reports: undefined })],
    [
      'a builder that only sent a progress update',
      waiting({ reports: [sent('Still running external tests. No verdict yet.')] }),
    ],
    [
      'a builder that says NOT READY: it is not waiting for a merge',
      waiting({ reports: [sent('12 r2: NOT READY @aaaaaaaaaa')] }),
    ],
    ['a builder whose verdict names an older head', waiting({ reports: [sent('12: READY @bbbbbbbbbb')] })],
    ['a builder whose verdict names another PR', waiting({ reports: [sent('13: READY @aaaaaaaaaa')] })],
    ['a builder whose verdict is of an earlier launch', waiting({ launchStartMs: IDLE - 60_000 })],
    ['a builder whose launch could not be dated', waiting({ launchStartMs: undefined })],
    ['a ready PR on a task that is not in Review', waiting({ task: task({ category: 'active', prs: [readyPr] }) })],
    ['two open PRs', waiting({ task: task({ prs: [readyPr, { number: 13, state: 'open' }] }) })],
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
      reviewer({ workHead: READY_HEAD, task: task({ id: 'F2', docLinked: false, prs: [readyPr] }) }),
    ],
  ];
  for (const [name, facts] of refusedWaiting)
    it(`should refuse ${name}`, () => {
      // Assert
      should(doneVerdict(facts, NOW)).have.property('refuse');
    });

  it('should count a builder’s READY verdict that originated in its launch, however late it was delivered', () => {
    // Assert
    for (const originatedAtMs of [IDLE - 60_000, IDLE + 30_000, IDLE + 6 * 60_000])
      should(doneVerdict(waiting({ reports: [{ text: '12: READY @aaaaaaaaaa', originatedAtMs }] }), NOW)).have.property(
        'suspect',
      );
  });

  it('should say a push after the question is another fact: the head is in the key', () => {
    // Arrange
    const asked = episode({ key: `F1:ready:12:${READY_HEAD}` });

    // Assert
    should(decideDone(waiting(), asked, NOW, MAY)).containDeep({ do: 'stop' });
    should(
      decideDone(
        waiting({ workHead: MOVED, pull: { ...LIVE_PULL, headSha: MOVED }, reports: [sent('12: READY @bbbbbbbbbb')] }),
        asked,
        NOW,
        MAY,
      ),
    ).eql({ do: 'none' });
  });

  it('should ask a builder that waits for its merge, once, the same way, and nothing when its work is not pushed', () => {
    // Assert
    should(decideDone(waiting(), undefined, NOW, MAY)).containDeep({
      do: 'ask',
      episode: { phase: 'asking', key: `F1:ready:12:${READY_HEAD}` },
    });
    should(decideDone(waiting({ work: 'unproven', workHead: undefined }), undefined, NOW, MAY)).eql({ do: 'none' });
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
      [
        { number: 13, state: 'open' },
        { number: 14, state: 'open' },
      ],
    ] as const)
      should(doneVerdict(withPrs(prs), NOW)).have.property('refuse');
  });

  it('should refuse a reviewer whose own checkout is dirty, ahead of its upstream or could not be read', () => {
    // Assert
    should(doneVerdict(reviewer({ work: 'unproven' }), NOW)).have.property('refuse');
  });

  const refused: readonly (readonly [string, DoneFerret])[] = [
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

  it('should ask a reviewer in Review with a document linked the same way', () => {
    // Assert
    should(decideDone(reviewer(), undefined, NOW, MAY)).containDeep({
      do: 'ask',
      episode: { key: `F2:review:13:${HEAD}` },
    });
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

  it('should ask a reviewer at five minutes idle and stop it one look short of ten minutes from idle, or five minutes after the question if that is sooner', () => {
    // Arrange: it went idle exactly five minutes ago
    const idleAt = NOW - DONE_IDLE_MS;
    const idle = reviewer({
      idleSince: iso(idleAt),
      launchStartMs: idleAt - 60 * 60_000,
      reports: [sent('13: READY @d43ab89434', idleAt - 60_000)],
    });

    // Act
    const asked = decideDone(idle, undefined, NOW, MAY);
    // The question is delivered at NOW: the episode is then waiting on its reply
    const episode = asked.do === 'ask' ? { ...asked.episode, phase: 'asked' as const } : undefined;
    const dueAt = idleAt + DONE_REVIEW_WITHIN_MS - DONE_TICK_MS;
    const justBefore = decideDone(idle, episode, dueAt - 1, MAY);
    const atTheEnd = decideDone(idle, episode, dueAt, MAY);
    // Asked late (delivered at nine minutes idle): the ten minutes are already gone, so it keeps its whole reply window
    const late = episode === undefined ? undefined : { ...episode, at: idleAt + 9 * 60_000 };

    // Assert
    should(asked.do).equal('ask');
    should(episode?.replyMs).equal(DONE_REVIEW_REPLY_MS);
    should(justBefore).eql({ do: 'none' });
    should(atTheEnd.do).equal('stop');
    should(late === undefined ? undefined : doneStopDueMs(late)).equal(idleAt + 9 * 60_000 + DONE_REVIEW_REPLY_MS);
    should(episode === undefined ? undefined : doneStopDueMs({ ...episode, idleAt: idleAt - 60 * 60_000 })).equal(
      NOW + DONE_REVIEW_REPLY_MS,
    );
  });

  it('should stop a reviewer within ten minutes of going idle at a one-minute tick, idle 0, 30 or 59 seconds after a tick', () => {
    for (const offsetMs of [0, 30_000, 59_000]) {
      // Arrange: ticks at NOW + k minutes; it goes idle offsetMs after the first
      const idleAt = NOW + offsetMs;
      const idle = reviewer({
        idleSince: iso(idleAt),
        launchStartMs: idleAt - 60 * 60_000,
        reports: [sent('13: READY @d43ab89434', idleAt - 60_000)],
      });

      // Act: look at every tick, delivering the question at the tick that asks
      let episode: DoneEpisode | undefined;
      let stoppedAt: number | undefined;
      for (let tick = 0; tick <= 20 && stoppedAt === undefined; tick++) {
        const now = NOW + tick * DONE_TICK_MS;
        const step = decideDone(idle, episode, now, MAY);
        if (step.do === 'ask') episode = { ...step.episode, phase: 'asked', at: now };
        if (step.do === 'stop') stoppedAt = now;
      }

      // Assert
      should(episode).not.be.undefined();
      should(stoppedAt).be.a.Number();
      should((stoppedAt ?? Infinity) - idleAt).belowOrEqual(DONE_REVIEW_WITHIN_MS);
    }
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
    // A row kept before the window was recorded had the longer one; one whose window does not read is unreadable.
    should(memory.f1?.replyMs).equal(DONE_REPLY_MS);
    should(decodeMemory({ f1: ['pane-1', 'pane-1', 'k', 'asked', '1', '1', '0', 't', '300000'] }).f1?.replyMs).equal(
      DONE_REVIEW_REPLY_MS,
    );
    for (const bad of ['x', '0', '-5'])
      should(decodeMemory({ f1: ['pane-1', 'pane-1', 'k', 'asked', '1', '1', '0', 't', bad] }).f1?.phase).equal(
        'answered',
      );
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
    should(doneStopReason(episode({ replyMs: DONE_REVIEW_REPLY_MS }))).equal(
      'done: its PR #12 is merged, no reply in 5 min',
    );
    should(DONE_ASK_MESSAGE).equal(
      'Are you done? If yes, run fy signal done "<result>"; if not, say what you are waiting on. If you are still waiting on a test run or job, reply "still working".',
    );
  });
});
