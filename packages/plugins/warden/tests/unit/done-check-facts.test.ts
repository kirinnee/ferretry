import { describe, it } from 'bun:test';
import should from 'should';
import {
  doneFacts,
  doneLast,
  doneFresh,
  composerEmptyOf,
  doneTaskOf,
  liveHelpersOf,
  livePushed,
  pullOf,
  launchStartOf,
  reportsOf,
  workOf,
  type DoneFactsDeps,
} from '../../daemon/done-check.ts';
import type { WardenFocusTask, WardenSessionView } from '../../daemon/lib/index.ts';
import { session } from './sweep-harness.ts';

const view = (id: string, parent?: string, status: 'running' | 'stopped' = 'running'): WardenSessionView => {
  const base = session({ id, status, state: { turnState: 'your-turn', turnStateAt: '2026-12-20T19:40:00.000Z' } });
  return {
    ...base,
    config: {
      ...base.config,
      createdAt: '2026-12-20T18:00:00.000Z',
      teammate: `name-${id}`,
      ...(parent === undefined ? {} : { parent }),
    },
  };
};

const CREATED_AT = '2026-12-20T18:00:00.000Z';

const created = { seq: 1, type: 'created', laneId: 'new', at: '2026-12-19T10:00:00.000Z' };

const focus = (overrides: Record<string, unknown> = {}, history: readonly unknown[] = [created]): WardenFocusTask =>
  ({
    task: {
      id: 'F7',
      lane: 'doing',
      work: {},
      history,
      links: {
        prs: [{ number: 12, state: 'merged', mergedAt: '2026-12-20T10:00:00.000Z' }],
        docs: ['https://example.test/review.md'],
      },
    },
    ...overrides,
  }) as unknown as WardenFocusTask;

describe('liveHelpersOf', () => {
  it('should count live ferrets started under it, however deep, and not the stopped ones', () => {
    // Arrange
    const fleet = [
      view('lead'),
      view('a', 'lead'),
      view('b', 'a'),
      view('c', 'a', 'stopped'),
      view('d', 'c'),
      view('other'),
    ];

    // Assert
    should(liveHelpersOf('lead', fleet)).equal(3);
    should(liveHelpersOf('b', fleet)).equal(0);
    should(liveHelpersOf('other', fleet)).equal(0);
  });

  it('should end on a loop in the records', () => {
    // Assert
    should(liveHelpersOf('x', [view('x', 'y'), view('y', 'x')])).equal(1);
  });
});

describe('doneTaskOf', () => {
  it('should read the lane category and each PR with its merge date', () => {
    // Act
    const task = doneTaskOf(focus());

    // Assert
    should(task).eql({
      id: 'F7',
      category: 'active',
      prs: [
        {
          number: 12,
          state: 'merged',
          mergedAtMs: Date.parse('2026-12-20T10:00:00.000Z'),
          repo: undefined,
          branch: undefined,
        },
      ],
      projectId: undefined,
    });
  });

  /** Spec version 2 stands; the task's older links were made under version 1 (a link with no version reads as 1). */
  const replaced = (prs: readonly Record<string, unknown>[]): WardenFocusTask =>
    focus({ task: { ...focus().task, work: { spec: { version: 2 } }, links: { prs, docs: [] } } });

  it('should read none of a replaced spec’s PRs: a merged version-1 PR on a version-2 card qualifies no builder', () => {
    // Act
    const task = doneTaskOf(
      replaced([{ number: 12, state: 'merged', mergedAt: '2026-12-20T10:00:00.000Z', specVersion: 1 }]),
    );

    // Assert
    should(task.prs).eql([]);
  });

  it('should read none of a replaced spec’s open PR: a version-1 PR with no version stored qualifies no reviewer', () => {
    // Act
    const task = doneTaskOf(replaced([{ number: 12, state: 'open', repo: 'org/repo', headRefName: 'work/x' }]));

    // Assert
    should(task.prs).eql([]);
  });

  it('should read the PRs linked under the spec that stands, and only those', () => {
    // Act
    const task = doneTaskOf(
      replaced([
        { number: 12, state: 'merged', mergedAt: '2026-12-20T10:00:00.000Z', specVersion: 1 },
        { number: 13, state: 'open', specVersion: 2, repo: 'org/repo', headRefName: 'work/y' },
      ]),
    );

    // Assert
    should(task.prs.map(pr => pr.number)).eql([13]);
  });

  it('should read none of a PR linked again whose branch no poll has confirmed (it speaks for nothing yet)', () => {
    // Act
    const task = doneTaskOf(
      replaced([{ number: 13, state: 'open', specVersion: 2, reassociatedAt: '2026-12-20T11:00:00.000Z' }]),
    );

    // Assert
    should(task.prs).eql([]);
  });
});

const LIVE = {
  head: 'a'.repeat(40),
  detached: false,
  upstream: 'origin/work',
  ahead: 0,
  status: {
    staged: false,
    unstaged: false,
    untracked: false,
    ignored: false,
    conflicted: false,
    dirtySubmodule: false,
    truncated: false,
  },
  undetermined: [],
};

describe('livePushed', () => {
  it('should say pushed for a clean checkout with an upstream and nothing ahead, ignored files aside', () => {
    // Assert
    should(livePushed(LIVE)).be.true();
    should(livePushed({ ...LIVE, status: { ...LIVE.status, ignored: true } })).be.true();
  });

  const unpushed: readonly (readonly [string, Record<string, unknown>])[] = [
    ['a commit ahead', { ahead: 1 }],
    ['an ahead count Git did not give', { ahead: undefined }],
    ['no upstream', { upstream: undefined }],
    ['no status', { status: undefined }],
    ['a staged change', { status: { ...LIVE.status, staged: true } }],
    ['an unstaged change', { status: { ...LIVE.status, unstaged: true } }],
    ['an untracked file', { status: { ...LIVE.status, untracked: true } }],
    ['a conflict', { status: { ...LIVE.status, conflicted: true } }],
    ['a dirty submodule', { status: { ...LIVE.status, dirtySubmodule: true } }],
    ['a status cut short', { status: { ...LIVE.status, truncated: true } }],
    ['a fact Git could not establish', { undetermined: ['upstream could not be resolved'] }],
  ];
  for (const [name, change] of unpushed)
    it(`should say not pushed for ${name}`, () => {
      // Assert
      should(livePushed({ ...LIVE, ...change } as never)).be.false();
    });
});

describe('workOf', () => {
  const managed = { path: '/w/f1', commonDirectory: '/repo/.git', relativeCwd: '' };
  const listing = (rows: unknown[], truncated = false) => ({
    commonDirectory: '/repo/.git',
    worktrees: rows,
    total: rows.length,
    truncated,
  });
  const row = (overrides: Record<string, unknown> = {}) => ({
    path: '/w/f1',
    live: LIVE,
    ferrets: [{ id: 'f1' }],
    ...overrides,
  });
  const base = (overrides: Record<string, unknown> = {}) => ({
    workFolder: async () => ({ folder: '/w/f1' }),
    managedWorktrees: async () => [managed],
    repoWorktrees: async () => listing([row()]),
    ...overrides,
  });
  const ask = async (ferrets: Record<string, unknown>) =>
    await workOf({ ferrets } as unknown as DoneFactsDeps, 'f1' as never);

  it('should say pushed when its own managed checkout lists it, clean and level with its upstream', async () => {
    // Assert
    should(await ask(base())).eql({ work: 'pushed', workHead: 'a'.repeat(40) });
  });

  it('should find the checkout of a ferret standing below its root, and read Git for it', async () => {
    // Assert
    const nested = { workFolder: async () => ({ folder: '/w/f1/packages/app' }) };
    const below = { managedWorktrees: async () => [{ ...managed, relativeCwd: 'packages/app' }] };
    should(await ask(base({ ...nested, ...below }))).containDeep({ work: 'pushed' });
    should(
      await ask(
        base({ ...nested, ...below, repoWorktrees: async () => listing([row({ live: { ...LIVE, ahead: 1 } })]) }),
      ),
    ).eql({ work: 'unproven' });
    should(await ask(base({ ...nested }))).eql({ work: 'none' });
  });

  it('should say it has no checkout of its own when the registry holds none for its folder, or only a removed one', async () => {
    // Assert
    should(await ask(base({ managedWorktrees: async () => [] }))).eql({ work: 'none' });
    should(await ask(base({ workFolder: async () => ({ folder: '/elsewhere' }) }))).eql({ work: 'none' });
    should(
      await ask(base({ managedWorktrees: async () => [{ ...managed, removedAt: '2026-12-20T00:00:00.000Z' }] })),
    ).eql({ work: 'none' });
  });

  const unproven: readonly (readonly [string, Record<string, unknown>])[] = [
    ['no managed registry', { managedWorktrees: undefined }],
    ['no repository listing', { repoWorktrees: undefined }],
    ['no work folder', { workFolder: async () => undefined }],
    ['two registry rows for one folder', { managedWorktrees: async () => [managed, managed] }],
    ['a listing cut short', { repoWorktrees: async () => listing([row()], true) }],
    ['no row for the checkout', { repoWorktrees: async () => listing([row({ path: '/w/other' })]) }],
    ['two rows for the checkout', { repoWorktrees: async () => listing([row(), row()]) }],
    [
      'a row that does not list this ferret in it',
      { repoWorktrees: async () => listing([row({ ferrets: [{ id: 'other' }] })]) },
    ],
    ['a row that does not say who stands in it', { repoWorktrees: async () => listing([row({ ferrets: undefined })]) }],
    ['a commit ahead', { repoWorktrees: async () => listing([row({ live: { ...LIVE, ahead: 2 } })]) }],
    [
      'a registry read that throws',
      {
        managedWorktrees: async () => {
          throw new Error('boom');
        },
      },
    ],
    [
      'a listing that throws',
      {
        repoWorktrees: async () => {
          throw new Error('git failed');
        },
      },
    ],
  ];
  for (const [name, change] of unproven)
    it(`should say unproven for ${name}`, async () => {
      // Assert
      should(await ask(base(change))).eql({ work: 'unproven' });
    });
});

describe('composerEmptyOf', () => {
  const pane = (overrides: Record<string, unknown> = {}) => ({
    ok: true,
    value: { alive: true, dead: false, promptReady: true, activeWork: false, ...overrides },
  });
  const ask = async (observe: (() => Promise<unknown>) | undefined, harness = true) =>
    await composerEmptyOf(
      { ferrets: { harness: harness ? async () => ({ observe }) : undefined } } as unknown as DoneFactsDeps,
      'f1' as never,
    );

  it('should say empty only for a live pane at a ready prompt with nothing typed, nobody typing and no dialog', async () => {
    // Assert
    should(await ask(async () => pane())).be.true();
    should(await ask(async () => pane({ draft: '' }))).be.true();
  });

  const notEmpty: readonly (readonly [string, Record<string, unknown>])[] = [
    ['words typed and not sent', { draft: 'half a thought' }],
    ['a person typing', { typing: true }],
    ['a prompt that is not ready', { promptReady: false }],
    ['work in progress', { activeWork: true }],
    ['a pane that is gone', { alive: false }],
    ['a dead pane', { dead: true }],
    ['a startup parked submission', { startupParked: true }],
    ['a dialog the pane is parked on', { blockingPrompt: 'Do you trust this folder?' }],
  ];
  for (const [name, change] of notEmpty)
    it(`should say not empty for ${name}`, async () => {
      // Assert
      should(await ask(async () => pane(change))).be.false();
    });

  it('should say not empty when the pane cannot be read, the seam is missing or the read throws', async () => {
    // Assert
    should(await ask(async () => ({ ok: false, error: { refused: 'no_pane' } }))).be.false();
    should(await ask(undefined)).be.false();
    should(await ask(undefined, false)).be.false();
    should(
      await ask(async () => {
        throw new Error('pane read failed');
      }),
    ).be.false();
  });
});

describe('doneLast', () => {
  const last = (prompt: unknown) =>
    doneLast({ ferrets: { prompt: async () => prompt }, held: async () => 'held' } as unknown as DoneFactsDeps);

  it('should answer the idle turn only for a prompt that says so with nothing asked, and pass the hold on', async () => {
    const at = '2026-12-20T19:40:00.000Z';
    should(await last({ turnState: 'your-turn', turnStateAt: at }).idleSince('f1')).equal(at);
    for (const prompt of [
      undefined,
      {},
      { turnState: 'working', turnStateAt: at },
      { turnState: 'your-turn', turnStateAt: at, dialog: {} },
      { turnState: 'your-turn', turnStateAt: at, permissionRequest: {} },
      { turnState: 'your-turn', turnStateAt: at, prompt: {} },
    ])
      should(await last(prompt).idleSince('f1')).be.undefined();
    should(await last({}).held('f1')).equal('held');
  });

  it('should answer whether the composer is empty from a fresh read of the pane', async () => {
    // Arrange
    const reading = (draft?: string) =>
      doneLast({
        ferrets: {
          prompt: async () => ({}),
          harness: async () => ({
            observe: async () => ({
              ok: true,
              value: { alive: true, dead: false, promptReady: true, activeWork: false, draft },
            }),
          }),
        },
        held: async () => undefined,
      } as unknown as DoneFactsDeps);

    // Assert
    should(await reading().composerEmpty('f1')).be.true();
    should(await reading('words').composerEmpty('f1')).be.false();
  });
});

describe('doneFacts', () => {
  const found = { state: 'idle', mode: 'auto', purpose: 'review' } as Record<string, unknown>;

  const deps = (
    overrides: {
      readonly found?: Record<string, unknown> | undefined;
      readonly prompt?: Record<string, unknown> | undefined;
      readonly handle?: string | undefined;
      readonly queue?: () => Promise<{ messages: unknown[] }>;
      readonly sends?: () => Promise<{ sends: Record<string, unknown>[]; nextCursor: string | null }>;
      readonly lead?: Record<string, unknown>[];
      readonly passiveRead?: ((ferret: string, sendId: string) => Promise<string>) | null;
      readonly held?: () => Promise<string | undefined>;
      readonly focus?: () => Promise<WardenFocusTask | undefined>;
      readonly causes?: (() => Promise<unknown>) | null;
    } = {},
  ): DoneFactsDeps =>
    ({
      ferrets: {
        get: async () => ('found' in overrides ? overrides.found : found),
        prompt: async () =>
          'prompt' in overrides
            ? overrides.prompt
            : { turnState: 'your-turn', turnStateAt: '2026-12-20T19:40:00.000Z' },
        handle: async () => ('handle' in overrides ? overrides.handle : 'pane-1'),
        // Its cause record: the launch it is in began when it was created, unless a test says otherwise.
        ...(overrides.causes === null
          ? {}
          : {
              causes:
                overrides.causes ??
                (async () => ({
                  kind: 'read',
                  causes: [{ at: CREATED_AT, act: 'start', actor: { kind: 'owner' }, bootId: 'b' }],
                })),
            }),
      },
      conversation: {
        queue: overrides.queue ?? (async () => ({ messages: [] })),
        // The lead's own ledger is another read (the ferret's report to it); `overrides.sends` counts the ferret's alone.
        sends: async (ferret: string) =>
          ferret === 'lead'
            ? { sends: overrides.lead ?? [], nextCursor: null }
            : await (overrides.sends ?? (async () => ({ sends: [], nextCursor: null })))(),
        ...(overrides.passiveRead === null ? {} : { passiveRead: overrides.passiveRead ?? (async () => 'absent') }),
      },
      focusTask: overrides.focus ?? (async () => focus()),
      held: overrides.held ?? (async () => undefined),
    }) as unknown as DoneFactsDeps;

  const read = async (o: Parameters<typeof deps>[0] = {}, s = view('f1', 'lead')) =>
    await doneFacts(deps(o))(s, [s, view('lead')]);

  const delivered = (over: Record<string, unknown> = {}) => ({
    sendId: 's1',
    fate: 'delivered',
    acceptedAt: '2026-12-20T19:00:00.000Z',
    ...over,
  });

  it('should read a reviewer positively idle at its prompt with its task, no helpers and nothing pending', async () => {
    // Act
    const facts = await read();

    // Assert
    should(facts).containDeep({
      sessionId: 'f1',
      name: 'name-f1',
      launch: 'pane-1',
      handle: 'pane-1',
      state: 'idle',
      mode: 'auto',
      waiting: false,
      finished: false,
      work: 'unproven',
      idleSince: '2026-12-20T19:40:00.000Z',
      liveHelpers: 0,
      pending: 'none',
      task: { id: 'F7', category: 'active' },
    });
    should(facts?.held).be.undefined();
  });

  it('should carry what it sent its lead that was delivered, and when its launch began', async () => {
    // Act
    const reported = await read({
      lead: [
        {
          sendId: 'v',
          from: 'f1',
          senderKind: 'agent',
          fate: 'delivered',
          message: '13: READY @d43ab89434',
          acceptedAt: '2026-12-20T19:30:00.000Z',
          evidence: { originatedAt: '2026-12-20T19:30:05.000Z', observedAt: '2026-12-20T19:30:09.000Z' },
        },
      ],
    });
    const silent = await read();

    // Assert
    should(reported?.reports).eql([
      {
        text: '13: READY @d43ab89434',
        originatedAtMs: Date.parse('2026-12-20T19:30:00.000Z'),
      },
    ]);
    should(silent?.reports).eql([]);
    should(reported?.launchStartMs).equal(Date.parse(CREATED_AT));
  });

  it('should date the launch by its LAST cause, never by the session’s creation, and read nothing it cannot prove', async () => {
    // Arrange
    const cause = (act: string, at: string) => ({ at, act, actor: { kind: 'owner' }, bootId: 'b' });

    // Act
    const relaunched = await read({
      causes: async () => ({
        kind: 'read',
        causes: [
          cause('start', CREATED_AT),
          cause('stop', '2026-12-20T19:00:00.000Z'),
          cause('revive', '2026-12-20T19:10:00.000Z'),
        ],
      }),
    });
    const stoppedLast = await read({
      causes: async () => ({
        kind: 'read',
        causes: [cause('start', CREATED_AT), cause('stop', '2026-12-20T19:00:00.000Z')],
      }),
    });
    const throwing = await read({
      causes: async () => {
        throw new Error('down');
      },
    });
    const unbound = await read({ causes: null });

    // Assert
    should(relaunched?.launchStartMs).equal(Date.parse('2026-12-20T19:10:00.000Z'));
    should(stoppedLast?.launchStartMs).be.undefined();
    should(throwing?.launchStartMs).be.undefined();
    should(unbound?.launchStartMs).be.undefined();
  });

  it('should ask GitHub for a PR only for a builder in the Built lane, or a reviewer in a working lane, that sent its lead something', async () => {
    // Arrange
    const asked: unknown[][] = [];
    const sentOne = [
      {
        sendId: 'v',
        from: 'f1',
        senderKind: 'agent',
        fate: 'delivered',
        message: 'x',
        acceptedAt: '2026-12-20T19:30:00.000Z',
        evidence: { originatedAt: '2026-12-20T19:30:05.000Z' },
      },
    ];
    const withPr = (lane = 'built') =>
      ({
        ...focus(),
        task: {
          ...focus().task,
          lane,
          projectId: 'proj-1',
          links: {
            docs: [],
            prs: [{ number: 12, state: 'open', repo: 'org/repo', headRefName: 'work/x' }],
          },
        },
      }) as unknown as WardenFocusTask;
    const d = (over: Parameters<typeof deps>[0] = {}) => ({
      ...deps({ focus: async () => withPr(), ...over }),
      pulls: () =>
        ({
          branchPulls: async (...args: unknown[]) => {
            asked.push(args);
            return [
              {
                branch: 'work/x',
                outcome: 'pull',
                pull: { number: 12, state: 'open', headSha: 'c'.repeat(40), draft: false, ci: 'passing' },
              },
            ];
          },
        }) as never,
    });
    const s = view('f1', 'lead');

    // Act
    const silent = await doneFacts(d())(s, [s, view('lead')]);
    const reported = await doneFacts(d({ lead: sentOne }))(s, [s, view('lead')]);
    const builder = await doneFacts(
      d({ lead: sentOne, found: { ...found, purpose: undefined }, focus: async () => withPr() }),
    )(s, [s, view('lead')]);
    const reviewerUnstarted = await doneFacts(d({ lead: sentOne, focus: async () => withPr('new') }))(s, [
      s,
      view('lead'),
    ]);
    const notBuilt = await doneFacts(
      d({
        lead: sentOne,
        found: { ...found, purpose: undefined },
        focus: async () => withPr('doing'),
      }),
    )(s, [s, view('lead')]);

    // Assert
    const live = { number: 12, state: 'open', headSha: 'c'.repeat(40), draft: false, ci: 'passing' };
    should(silent?.pull).be.undefined();
    should(reported?.pull).eql(live);
    should(builder?.pull).eql(live);
    should(reviewerUnstarted?.pull).be.undefined();
    should(notBuilt?.pull).be.undefined();
    should(asked).have.length(2);
  });

  it('should not ask GitHub for, nor read a verdict on, a PR that only a replaced spec linked', async () => {
    // Arrange
    let asked = 0;
    const sentOne = [
      {
        sendId: 'v',
        from: 'f1',
        senderKind: 'agent',
        fate: 'delivered',
        message: 'x',
        acceptedAt: '2026-12-20T19:30:00.000Z',
        evidence: { originatedAt: '2026-12-20T19:30:05.000Z' },
      },
    ];
    const v2 = () =>
      ({
        ...focus(),
        task: {
          ...focus().task,
          projectId: 'proj-1',
          work: { spec: { version: 2 } },
          links: {
            docs: ['https://example.test/review.md'],
            prs: [{ number: 12, state: 'open', repo: 'org/repo', headRefName: 'work/x', specVersion: 1 }],
          },
        },
      }) as unknown as WardenFocusTask;
    const d = {
      ...deps({ focus: async () => v2(), lead: sentOne }),
      pulls: () =>
        ({
          branchPulls: async () => {
            asked += 1;
            return [
              { branch: 'work/x', outcome: 'pull', pull: { number: 12, state: 'open', headSha: 'c'.repeat(40) } },
            ];
          },
        }) as never,
    };
    const s = view('f1', 'lead');

    // Act
    const facts = await doneFacts(d)(s, [s, view('lead')]);

    // Assert
    should(facts?.pull).be.undefined();
    should(facts?.task?.prs).eql([]);
    should(asked).equal(0);
  });

  it('should carry where its own work stands, read live from Ferrets', async () => {
    // Arrange
    const d = deps();
    Object.assign(d.ferrets, {
      workFolder: async () => ({ folder: '/w/f1' }),
      managedWorktrees: async () => [{ path: '/w/f1', commonDirectory: '/repo/.git' }],
      repoWorktrees: async () => ({
        worktrees: [{ path: '/w/f1', live: LIVE, ferrets: [{ id: 'f1' }] }],
        truncated: false,
      }),
    });
    const s = view('f1', 'lead');

    // Act
    const facts = await doneFacts(d)(s, [s, view('lead')]);

    // Assert
    should(facts).containDeep({ work: 'pushed', workHead: 'a'.repeat(40) });
  });

  it('should carry a declared wait, declared long work and a done signal, and read a missing mode as interactive', async () => {
    // Act
    const facts = await read({
      found: {
        state: 'idle',
        waiting: { since: 'x' },
        working: { until: '2026-12-20T21:00:00.000Z' },
        finishedAt: '2026-12-20T19:00:00.000Z',
      },
    });

    // Assert
    should(facts).containDeep({
      mode: 'interactive',
      waiting: true,
      workingUntil: '2026-12-20T21:00:00.000Z',
      finished: true,
    });
  });

  it('should answer nothing when the ferret, its prompt or its launch cannot be read, and leave the handle unknown without one', async () => {
    // Assert
    should(await read({ found: undefined })).be.undefined();
    should(await read({ prompt: undefined })).be.undefined();
    should(await read({ handle: undefined })).be.undefined();
  });

  const notAtPrompt: readonly (readonly [string, Record<string, unknown>])[] = [
    ['an idle prompt without its own turn stamp', { turnState: 'your-turn' }],
    ['an empty prompt, which is how Ferrets answers when it cannot read', {}],
    ['a working turn', { turnState: 'working' }],
    ['a question open', { turnState: 'needs-input' }],
    ['a permission request', { turnState: 'your-turn', permissionRequest: { id: 'p' } }],
    ['a dialog', { turnState: 'your-turn', dialog: { id: 'd' } }],
    ['a prompt', { turnState: 'your-turn', prompt: 'Continue?' }],
  ];
  for (const [name, prompt] of notAtPrompt) {
    it(`should say it is not provably at its prompt with ${name}`, async () => {
      // Assert
      should(await read({ prompt })).not.have.property('idleSince');
    });
  }

  it('should use the observer turn stamp even while the roster still has the previous idle turn', async () => {
    const stamp = '2026-12-20T19:59:00.000Z';
    should((await read({ prompt: { turnState: 'your-turn', turnStateAt: stamp } }))?.idleSince).equal(stamp);
  });

  it('should say it is not at its prompt when Ferrets says working, or the fleet does not say when its turn ended', async () => {
    // Arrange
    const noStamp = { ...view('f1'), state: { status: 'running', turnState: 'your-turn' } } as WardenSessionView;
    const working = {
      ...view('f1'),
      state: { status: 'running', turnState: 'working', turnStateAt: 'x' },
    } as WardenSessionView;

    // Assert
    should((await read({}, noStamp))?.idleSince).equal('2026-12-20T19:40:00.000Z');
    should(await read({}, working)).not.have.property('idleSince');
    should(await read({ found: { ...found, state: 'working' } })).not.have.property('idleSince');
  });

  it('should say a message is pending for a queued one, a send not yet delivered, a draft typed and not sent or a held one', async () => {
    // Assert
    should((await read({ queue: async () => ({ messages: [{ id: 'm' }] }) }))?.pending).equal('some');
    for (const send of [
      { fate: 'accepted' },
      { fate: 'queued' },
      { fate: 'delivered', typedNotSent: true },
      { fate: 'delivered', held: true },
    ])
      should((await read({ sends: async () => ({ sends: [send], nextCursor: null }) }))?.pending).equal('some');
    should(
      (await read({ sends: async () => ({ sends: [delivered({ fate: 'cancelled' })], nextCursor: null }) }))?.pending,
    ).equal('none');
  });

  it('should say a message is pending when Mailbox says a delivered notice was not read, and none once every one was read or is no notice', async () => {
    // Arrange
    const sends = async () => ({
      sends: [delivered({ sendId: 'a' }), delivered({ sendId: 'b' }), delivered({ sendId: 'c' })],
      nextCursor: null,
    });

    // Assert
    should((await read({ sends, passiveRead: async (_f, id) => (id === 'b' ? 'unread' : 'read') }))?.pending).equal(
      'some',
    );
    should((await read({ sends, passiveRead: async (_f, id) => (id === 'c' ? 'absent' : 'read') }))?.pending).equal(
      'none',
    );
  });

  it('should refuse an unread passive notice even after it is more than a week old', async () => {
    // Arrange
    const sends = async () => ({ sends: [delivered({ acceptedAt: '2026-12-01T00:00:00.000Z' })], nextCursor: null });

    // Assert: unread receipts never expire
    should((await read({ sends, passiveRead: async () => 'unread' }))?.pending).equal('some');
  });

  it('should ask about a send whose time does not read: it is not known to be old', async () => {
    // Arrange
    const sends = async () => ({ sends: [delivered({ acceptedAt: 'garbled' })], nextCursor: null });

    // Assert
    should((await read({ sends, passiveRead: async () => 'unread' }))?.pending).equal('some');
  });

  it('should say a pending message is unknown when Mailbox cannot be asked: no passiveRead, a failing read, too many sends, or an unreadable ledger', async () => {
    // Arrange
    const one = async () => ({ sends: [delivered()], nextCursor: null });
    const many = async () => ({
      sends: Array.from({ length: 101 }, (_, i) => delivered({ sendId: `s${i}` })),
      nextCursor: null,
    });

    // Assert
    should((await read({ sends: one, passiveRead: null }))?.pending).equal('unknown');
    should((await read({ sends: one, passiveRead: async () => Promise.reject(new Error('down')) }))?.pending).equal(
      'unknown',
    );
    should((await read({ sends: many, passiveRead: async () => 'read' }))?.pending).equal('unknown');
    should((await read({ queue: async () => Promise.reject(new Error('down')) }))?.pending).equal('unknown');
    should((await read({ sends: async () => Promise.reject(new Error('down')) }))?.pending).equal('unknown');
  });

  it('should refuse an unavailable or invalid passive-read answer', async () => {
    const sends = async () => ({ sends: [delivered()], nextCursor: null });
    for (const status of [undefined, null, 'unknown', '']) {
      should((await read({ sends, passiveRead: async () => status as string }))?.pending).equal('unknown');
    }
  });

  it('should refuse a truncated ledger even when every page read looks empty', async () => {
    let pages = 0;
    const sends = async () => ({ sends: [], nextCursor: String(++pages) });
    should((await read({ sends }))?.pending).equal('unknown');
    should(pages).equal(64);
  });

  it('should read notices on later pages, and ignore ordinary sends when bounding passive probes', async () => {
    let pages = 0;
    const sends = async () =>
      ++pages === 1
        ? {
            sends: Array.from({ length: 101 }, () => delivered({ senderKind: 'agent', path: 'direct' })),
            nextCursor: 'next',
          }
        : {
            sends: [delivered({ senderKind: 'daemon', path: 'direct', acceptedAt: '2020-01-01T00:00:00.000Z' })],
            nextCursor: null,
          };
    const probed: string[] = [];
    should(
      (
        await read({
          sends,
          passiveRead: async (_f, id) => {
            probed.push(id);
            return 'unread';
          },
        })
      )?.pending,
    ).equal('some');
    should(probed).eql(['s1']);
    should(pages).equal(2);
    const ordinary = async () => ({
      sends: [delivered({ senderKind: 'daemon', path: 'turn-file' })],
      nextCursor: null,
    });
    should((await read({ sends: ordinary, passiveRead: null }))?.pending).equal('none');
  });

  it('should give the hold reason, and a reason of its own when the hold cannot be read', async () => {
    // Assert
    should((await read({ held: async () => 'someone has a terminal of it open' }))?.held).equal(
      'someone has a terminal of it open',
    );
    should((await read({ held: async () => Promise.reject(new Error('down')) }))?.held).equal(
      'whether a person holds it could not be read',
    );
  });

  it('should have no task when there is none or it cannot be read', async () => {
    // Assert
    should((await read({ focus: async () => undefined }))?.task).be.undefined();
    should((await read({ focus: async () => Promise.reject(new Error('down')) }))?.task).be.undefined();
  });
});

describe('doneFresh', () => {
  const fleet = [view('f1')];

  it('should answer the roster when Ferrets says it is complete before and after the read', async () => {
    // Assert
    should(await doneFresh({ rosterComplete: async () => true, fleet: async () => fleet })()).equal(fleet);
  });

  it('should answer nothing for a roster that is incomplete, that turned incomplete during the read, or that cannot be read', async () => {
    // Arrange
    let calls = 0;

    // Assert
    should(await doneFresh({ rosterComplete: async () => false, fleet: async () => fleet })()).be.undefined();
    should(await doneFresh({ rosterComplete: async () => calls++ === 0, fleet: async () => fleet })()).be.undefined();
    should(
      await doneFresh({ rosterComplete: async () => true, fleet: async () => Promise.reject(new Error('down')) })(),
    ).be.undefined();
    should(
      await doneFresh({ rosterComplete: async () => Promise.reject(new Error('down')), fleet: async () => fleet })(),
    ).be.undefined();
  });
});

describe('reportsOf', () => {
  const send = (overrides: Record<string, unknown> = {}) => ({
    sendId: 's1',
    from: 'f1',
    senderKind: 'agent',
    fate: 'delivered',
    message: '13: READY @d43ab89434',
    acceptedAt: '2026-12-20T19:40:00.000Z',
    evidence: { observedAt: '2026-12-20T19:41:00.000Z' },
    ...overrides,
  });
  const lead = (pages: readonly (readonly unknown[])[], seen: string[] = []) => ({
    sends: async (ferret: string, cursor?: string) => {
      seen.push(ferret);
      const at = cursor === undefined ? 0 : Number(cursor);
      return { sends: pages[at] ?? [], nextCursor: at + 1 < pages.length ? String(at + 1) : undefined };
    },
  });
  const ask = async (conversation: unknown, lead: string | null = 'boss') =>
    await reportsOf(conversation as DoneFactsDeps['conversation'], 'f1', lead ?? undefined);

  it('should carry the words and ORIGIN of every delivered message from the ferret in its lead’s ledger, over every page', async () => {
    // Arrange
    const seen: string[] = [];
    const pages = [
      [send()],
      [
        send({
          sendId: 's2',
          message: 'later',
          acceptedAt: '2026-12-20T19:50:00.000Z',
          evidence: { originatedAt: '2026-12-20T19:55:00.000Z', observedAt: '2026-12-20T19:56:00.000Z' },
        }),
      ],
    ];

    // Assert
    should(await ask(lead(pages, seen))).eql([
      {
        // No instant cited but its delivery: the acceptance is the origin, and the delivery is never read
        text: '13: READY @d43ab89434',
        originatedAtMs: Date.parse('2026-12-20T19:40:00.000Z'),
      },
      {
        // Accepted before the instant its record cites as its origin: the earlier is the origin
        text: 'later',
        originatedAtMs: Date.parse('2026-12-20T19:50:00.000Z'),
      },
    ]);
    should(seen).eql(['boss', 'boss']);
  });

  it('should carry nothing for another sender, an undelivered or non-agent send, and read none for a ferret with no lead', async () => {
    // Assert
    should(await ask(lead([[send()]]), null)).be.undefined();
    should(await ask(lead([[]]))).eql([]);
    should(await ask(lead([[send({ from: 'other' })]]))).eql([]);
    should(await ask(lead([[send({ fate: 'queued' })]]))).eql([]);
    should(await ask(lead([[send({ senderKind: 'daemon' })]]))).eql([]);
  });

  it('should take the earlier of the acceptance and the cited origin, and never the delivery', async () => {
    // Assert
    const origin = async (over: Record<string, unknown>) => (await ask(lead([[send(over)]])))?.[0]?.originatedAtMs;
    // Origin cited before the acceptance: the cited one
    should(
      await origin({ evidence: { originatedAt: '2026-12-20T19:39:00.000Z', observedAt: '2026-12-20T19:59:00.000Z' } }),
    ).equal(Date.parse('2026-12-20T19:39:00.000Z'));
    // Delivered long after, citing no origin, or one after the acceptance: the acceptance
    should(await origin({ evidence: { observedAt: '2026-12-20T19:59:00.000Z' } })).equal(
      Date.parse('2026-12-20T19:40:00.000Z'),
    );
    should(await origin({ evidence: { originatedAt: '2026-12-20T19:58:00.000Z' } })).equal(
      Date.parse('2026-12-20T19:40:00.000Z'),
    );
    // No delivery record at all: still a delivered send, and its acceptance is when the ferret sent it
    should(await origin({ evidence: undefined })).equal(Date.parse('2026-12-20T19:40:00.000Z'));
  });

  it('should read nothing when a delivered message cites an unreadable origin or acceptance, or the ledger cannot be read in full', async () => {
    // Assert
    should(
      await ask(lead([[send({ evidence: { originatedAt: 'not a time', observedAt: '2026-12-20T19:41:00.000Z' } })]])),
    ).be.undefined();
    should(await ask(lead([[send({ acceptedAt: 'not a time' })]]))).be.undefined();
    should(
      await ask({
        sends: async () => {
          throw new Error('boom');
        },
      }),
    ).be.undefined();
    should(await ask({ sends: async () => ({ sends: [send()], nextCursor: 'more' }) })).be.undefined();
  });
});

describe('launchStartOf', () => {
  const cause = (act: string, at = '2026-12-20T19:10:00.000Z') => ({ at, act, actor: { kind: 'owner' }, bootId: 'b' });
  const ask = (read: unknown) => launchStartOf(read as Parameters<typeof launchStartOf>[0]);

  it('should be the instant of the last cause when it is a start or a revive', () => {
    // Assert
    should(ask({ kind: 'read', causes: [cause('start')] })).equal(Date.parse('2026-12-20T19:10:00.000Z'));
    should(ask({ kind: 'read', causes: [cause('start', CREATED_AT), cause('revive')] })).equal(
      Date.parse('2026-12-20T19:10:00.000Z'),
    );
  });

  it('should read nothing when the record is not whole, holds no line, ends in a stop or cites an instant that does not read', () => {
    // Assert
    should(ask(undefined)).be.undefined();
    should(ask({ kind: 'read', causes: [] })).be.undefined();
    should(ask({ kind: 'read', causes: [cause('start'), cause('stop')] })).be.undefined();
    should(ask({ kind: 'read', causes: [cause('start', 'not a time')] })).be.undefined();
    should(ask({ kind: 'damaged', causes: [cause('start')], unreadable: 1 })).be.undefined();
    should(ask({ kind: 'absent' })).be.undefined();
    should(ask({ kind: 'unavailable' })).be.undefined();
  });
});

describe('pullOf', () => {
  const pr = { number: 12, state: 'open' as const, repo: 'org/repo', branch: 'work/x' };
  const task = (over: Record<string, unknown> = {}) =>
    ({ id: 'F7', projectId: 'proj-1', prs: [pr], ...over }) as unknown as Parameters<typeof pullOf>[1];
  const pulls = (answers: unknown, asked: unknown[][] = []) =>
    (() => ({
      branchPulls: async (...args: unknown[]) => {
        asked.push(args);
        return answers;
      },
    })) as unknown as Parameters<typeof pullOf>[0];
  const found = (over: Record<string, unknown> = {}) => ({
    branch: 'work/x',
    outcome: 'pull',
    pull: {
      number: 12,
      state: 'open',
      headSha: 'c'.repeat(40),
      draft: false,
      ci: 'passing',
      createdAt: 'x',
      url: 'x',
      ...over,
    },
  });

  it('should ask Pulls for the PR’s own branch and carry the answer: number, state, head, draft flag and CI word', async () => {
    // Arrange
    const asked: unknown[][] = [];

    // Assert
    should(await pullOf(pulls([found()], asked), task())).eql({
      number: 12,
      state: 'open',
      headSha: 'c'.repeat(40),
      draft: false,
      ci: 'passing',
    });
    should(asked).eql([['proj-1', { owner: 'org', name: 'repo' }, ['work/x']]]);
  });

  it('should carry what GitHub did not say as unknown: no draft flag, no CI word', async () => {
    // Assert
    should(await pullOf(pulls([found({ draft: undefined, ci: undefined })]), task())).eql({
      number: 12,
      state: 'open',
      headSha: 'c'.repeat(40),
      draft: undefined,
      ci: undefined,
    });
  });

  it('should name nothing unless the task has exactly one open PR with a project, repository and branch', async () => {
    // Arrange
    const ok = pulls([found()]);

    // Assert
    should(await pullOf(ok, task({ prs: [] }))).be.undefined();
    should(await pullOf(ok, task({ prs: [pr, { ...pr, number: 13 }] }))).be.undefined();
    should(await pullOf(ok, task({ prs: [{ ...pr, state: 'merged' }] }))).be.undefined();
    should(await pullOf(ok, task({ projectId: undefined }))).be.undefined();
    should(await pullOf(ok, task({ prs: [{ ...pr, repo: undefined }] }))).be.undefined();
    should(await pullOf(ok, task({ prs: [{ ...pr, repo: 'org' }] }))).be.undefined();
    should(await pullOf(ok, task({ prs: [{ ...pr, repo: 'a/b/c' }] }))).be.undefined();
    should(await pullOf(ok, task({ prs: [{ ...pr, repo: '/repo' }] }))).be.undefined();
    should(await pullOf(ok, task({ prs: [{ ...pr, repo: 'org/' }] }))).be.undefined();
    should(await pullOf(ok, task({ prs: [{ ...pr, branch: undefined }] }))).be.undefined();
  });

  it('should name nothing when Pulls is off, throws, or answers anything but this branch’s PR', async () => {
    // Assert
    should(await pullOf(undefined, task())).be.undefined();
    should(await pullOf(() => undefined, task())).be.undefined();
    should(
      await pullOf(
        (() => ({
          branchPulls: async () => {
            throw new Error('boom');
          },
        })) as unknown as Parameters<typeof pullOf>[0],
        task(),
      ),
    ).be.undefined();
    should(await pullOf(pulls([]), task())).be.undefined();
    should(await pullOf(pulls([found(), found()]), task())).be.undefined();
    should(await pullOf(pulls([{ branch: 'work/x', outcome: 'none' }]), task())).be.undefined();
    should(await pullOf(pulls([{ branch: 'work/x', outcome: 'unknown', code: 'paused' }]), task())).be.undefined();
    should(await pullOf(pulls([{ ...found(), branch: 'other' }]), task())).be.undefined();
  });
});
