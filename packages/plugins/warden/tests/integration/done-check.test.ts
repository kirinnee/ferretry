import { describe, it } from 'bun:test';
import should from 'should';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import { fakeRuntimes } from '@ferretry/plugin-runtimes/contract/testing';
import { fakeTerminals } from '@ferretry/plugin-terminals/contract/testing';
import { WARDEN_STATE } from '../../contract/index.ts';
import { DONE_ASK_MESSAGE } from '../../daemon/lib/index.ts';
import { createWardenSubsystem } from '../../daemon/subsystem.ts';
import { wardenAsks } from '../support/asks.ts';
import { fakeKernel, wardenConfig } from '../support/kernel.ts';

/**
 * The done check through the real subsystem. A ferret idle at its prompt whose task shows it finished is asked once, and
 * stopped ten minutes later (inside fifteen) through Ferrets' conditional stop, and its lead hears of it once. A reviewer
 * whose task sits in a working lane takes the same path, and is stopped within ten minutes of going idle (asked at
 * five minutes idle, stopped five minutes after the question). Every refusal leaves the ferret exactly as it was,
 * and every race between the question and the stop (a reply, a relaunch, a new helper, an unread notice, an incomplete
 * roster) is a stop that does not happen.
 */

const TICK = 60_000;
const START = '2026-12-20T20:00:00.000Z';
const IDLE_SINCE = '2026-12-20T19:50:00.000Z';
const HEAD = 'd43ab8943405d590fd7b2f618f77a28ddb559392';
const CREATED = { seq: 1, type: 'created', laneId: 'new', at: '2026-12-19T10:00:00.000Z', actor: { kind: 'owner' } };

interface Options {
  readonly pr?: 'merged' | 'open' | 'none';
  /** The card's spec is at version 2 and its PR was linked under version 1: the PR is history, not evidence. */
  readonly replaced?: boolean;
  readonly reviewer?: boolean;
  /** A builder's checkout is on another commit than GitHub's head. */
  readonly checkoutMoved?: boolean;
  /** What its composer holds: nothing (the default), or words somebody typed and did not send. */
  readonly composer?: 'empty' | 'typed';
  /** Its own managed checkout: clean and level with its upstream, or a commit ahead. */
  readonly work?: 'clean' | 'ahead';
  /** The ferret stands in a subfolder of its checkout (the fork was taken from there), not at its root. */
  readonly nested?: boolean;
  /**
   * What a reviewer sent its lead: its verdict at GitHub's head (default), a progress update only, a verdict for an older head, a
   * verdict the lead's transcript took only after it went idle (`after-idle`: no origin cited, observed six minutes after idle;
   * `queued`: Claude's queue receipt, originated before idle and observed six minutes after it), or nothing.
   */
  readonly report?: 'sent' | 'none' | 'progress' | 'old-head' | 'after-idle' | 'queued';
  /** When its idle turn began; the default is ten minutes before the clock starts. */
  readonly idleAt?: string;
  /**
   * When its CURRENT launch began, as its cause record says: the default is before its verdict. `none` is a record with no line.
   */
  readonly launchAt?: string | 'none';
  readonly mode?: 'auto' | 'interactive';
  readonly held?: boolean;
  readonly helper?: boolean;
  readonly working?: { readonly until: string };
  readonly config?: unknown;
}

function world(options: Options = {}) {
  const fake = fakeKernel({ config: wardenConfig(options.config ?? { enabled: true }), start: START });
  const ferrets = new FakeFerrets();
  const roster = { complete: true };
  Object.assign(ferrets, { rosterComplete: async () => roster.complete });
  const idleAt = options.idleAt ?? IDLE_SINCE;
  const summary = (stateAt: string) => ({
    id: ferretId('f1'),
    createdAt: '2026-12-20T18:00:00.000Z' as never,
    mode: options.mode ?? 'auto',
    state: 'idle' as const,
    stateAt: stateAt as never,
    parent: ferretId('boss'),
    ...(options.nested === true ? { folder: '/work/project/packages/app' } : {}),
    ...(options.reviewer === true ? { purpose: 'review' as const } : {}),
    ...(options.working === undefined ? {} : { working: options.working as never }),
  });
  ferrets.add({ id: ferretId('boss'), mode: 'auto', state: 'working' });
  ferrets.add(summary(idleAt));
  // Its cause record: the launch it is in began at `launchAt` (the verdict below was sent at 19:48).
  ferrets.setCauses(ferretId('f1'), {
    kind: 'read',
    causes:
      options.launchAt === 'none'
        ? []
        : [
            {
              at: (options.launchAt ?? '2026-12-20T18:00:00.000Z') as never,
              act: 'start',
              actor: { kind: 'owner' },
              bootId: 'boot-1',
            },
          ],
  });
  // The runner handle Ferrets' conditional stop is judged on (attach makes the ferret working: it is idle again at once).
  const attach = async (): Promise<void> => {
    await ferrets.attach(ferretId('f1'), ferrets.launchOf(ferretId('f1')) as never);
    ferrets.setState(ferretId('f1'), 'idle');
  };
  ferrets.setPrompt(ferretId('f1'), { turnState: 'your-turn', turnStateAt: idleAt });
  // Its pane, as the fresh composer read sees it.
  Object.assign(ferrets, {
    harness: async () => ({
      observe: async () => ({
        ok: true,
        value: {
          alive: true,
          dead: false,
          promptReady: true,
          activeWork: false,
          ...(options.composer === 'typed' ? { draft: 'half a thought' } : {}),
        },
      }),
    }),
  });
  if (options.work !== undefined) {
    // Its own managed checkout, as Ferrets lists it with Git's live state.
    const folder = '/work/project';
    ferrets.setManagedWorktrees([
      {
        path: folder,
        branch: 'work',
        repositoryRoot: '/repo',
        commonDirectory: '/repo/.git',
        relativeCwd: options.nested === true ? 'packages/app' : '',
        createdAt: START,
        initialHead: 'c'.repeat(40),
        branchPreexisted: false,
      },
    ]);
    const quiet = {
      staged: false,
      unstaged: false,
      untracked: false,
      ignored: false,
      conflicted: false,
      dirtySubmodule: false,
      truncated: false,
    };
    Object.assign(ferrets, {
      repoWorktrees: async () => ({
        commonDirectory: '/repo/.git',
        total: 1,
        truncated: false,
        worktrees: [
          {
            path: folder,
            main: false,
            bare: false,
            tracked: 'managed',
            live: {
              detached: false,
              head: options.checkoutMoved === true ? 'c'.repeat(40) : HEAD,
              upstream: 'origin/work',
              ahead: options.work === 'ahead' ? 1 : 0,
              status: quiet,
              undetermined: [],
            },
            ferrets: [{ id: 'f1', active: true, activity: 'idle' }],
          },
        ],
      }),
    });
  }
  ferrets.setPrompt(ferretId('boss'), { turnState: 'working' });
  if (options.helper === true)
    ferrets.add({ id: ferretId('h1'), mode: 'auto', state: 'working', parent: ferretId('f1') });
  const conversation = fakeConversation({ now: () => new Date(fake.clock.nowMs()).toISOString() as never });
  if (options.report !== 'none') {
    const words: Record<string, string> = {
      progress: 'Still running external tests. No verdict yet.',
      'old-head': '77 r1: READY @dff3977b80',
    };
    const message = words[options.report ?? 'sent'] ?? '77 r1: READY @d43ab89434';
    // Mailbox's ledger of the lead holds the reviewer's own message to it (the fake records no sender, so it is added here).
    const sends = conversation.sends.bind(conversation);
    Object.assign(conversation, {
      sends: async (ferret: string, cursor?: string) => {
        const listed = await sends(ferret as never, cursor as never);
        return ferret === 'boss'
          ? {
              ...listed,
              sends: [
                ...listed.sends,
                {
                  v: 1,
                  sendId: 'verdict',
                  from: 'f1',
                  senderKind: 'agent',
                  fate: 'delivered',
                  acceptedAt: '2026-12-20T19:48:00.000Z',
                  acceptedTurn: 0,
                  path: 'direct',
                  message,
                  attachmentIds: [],
                  evidence: {
                    key: 'k',
                    harness: 'claude-code',
                    kind: 'chat.user',
                    proof: 'normal-user-record',
                    observedAt:
                      options.report === 'after-idle' || options.report === 'queued'
                        ? '2026-12-20T19:56:00.000Z'
                        : '2026-12-20T19:48:05.000Z',
                    ...(options.report === 'queued' ? { originatedAt: '2026-12-20T19:48:05.000Z' } : {}),
                    shapeVersion: 1,
                    matchedTurn: 1,
                    tier: 'exact-text',
                  },
                },
              ],
            }
          : listed;
      },
    });
  }
  const passive = { answer: 'absent' as 'absent' | 'read' | 'unread' };
  Object.assign(conversation, { passiveRead: async () => passive.answer });
  const prs =
    options.pr === 'none'
      ? []
      : [
          options.pr === 'open'
            ? { number: 77, state: 'open', repo: 'o/r', headRefName: 'work/x', specVersion: 1 }
            : { number: 77, state: 'merged', mergedAt: '2026-12-20T10:00:00.000Z', specVersion: 1 },
        ];
  const history = [CREATED];
  const board = {
    focusOf: async () => ({
      card: {
        id: 'F11',
        projectId: 'proj-1',
        lane: options.reviewer === true ? 'doing' : 'built',
        history,
        work: options.replaced === true ? { spec: { version: 2 } } : { spec: { version: 1 } },
        links: { prs, docs: [] },
      },
    }),
  };
  const github = {
    head: HEAD as string,
    answers: true,
    draft: false as boolean | undefined,
    ci: 'passing' as 'passing' | 'failing' | undefined,
  };
  const { asks } = wardenAsks();
  const hold = { held: options.held ?? false };
  let disarm: (() => void) | undefined;
  let launched: (id: string) => void;
  const boot = () => {
    const subsystem = createWardenSubsystem({
      kernel: fake.kernel,
      accounts: () => ({ ownerHold: () => hold.held }) as never,
      ferrets,
      conversation,
      asks,
      usage: () => undefined,
      board: () => board as never,
      pulls: () =>
        ({
          branchPulls: async () =>
            github.answers
              ? [
                  {
                    branch: 'work/x',
                    outcome: 'pull' as const,
                    pull: {
                      number: 77,
                      state: 'open' as const,
                      createdAt: '2026-12-20T09:00:00.000Z',
                      headSha: github.head,
                      ...(github.draft === undefined ? {} : { draft: github.draft }),
                      ...(github.ci === undefined ? {} : { ci: github.ci }),
                      url: 'https://github.com/o/r/pull/77',
                    },
                  },
                ]
              : [{ branch: 'work/x', outcome: 'unknown' as const, code: 'github' as never }],
        }) as never,
      runtimes: () => fakeRuntimes(),
      terminals: () => fakeTerminals([], {}),
      monotonicMs: () => fake.kernel.clock.nowMs(),
    });
    disarm = subsystem.arm();
    launched = id => subsystem.launched(id);
  };
  boot();
  const settle = async (): Promise<void> => {
    for (let turn = 0; turn < 4; turn += 1) await new Promise(resolve => setTimeout(resolve, 2));
  };
  return {
    ...fake,
    ferrets,
    hold,
    github,
    roster,
    passive,
    /** The ferret is on a runner handle (needed for every stop). */
    attach,
    launched: (id: string) => launched(id),
    /** Lets `seconds` pass in whole ticks, each one settled before the next. */
    pass: async (seconds: number): Promise<void> => {
      for (let elapsed = 0; elapsed < seconds * 1000; elapsed += TICK) {
        await fake.clock.advance(TICK);
        await settle();
      }
    },
    /** A daemon restart: every in-memory fact is gone, the state files stay. */
    restart: () => {
      disarm?.();
      boot();
    },
    /** A reply: the ferret worked and went idle again, later than the question. */
    replied: () =>
      ferrets.setPrompt(ferretId('f1'), {
        turnState: 'your-turn',
        turnStateAt: new Date(fake.clock.nowMs() - 60_000).toISOString(),
      }),
    // What the Warden typed: the reviewer's own verdict (put in the lead's ledger above) is not its words.
    typedTo: async (ferret: string) =>
      (await conversation.sends(ferretId(ferret))).sends
        .filter(send => send.sendId !== 'verdict')
        .map(send => send.message),
    state: async () => {
      const read = await fake.kernel.state.read(WARDEN_STATE);
      return (read as { value?: Record<string, unknown> }).value ?? {};
    },
  };
}

/**
 * What the lead is told of a ferret that looked done and was stopped: the stop ladder's one question (a finished stop is told ONCE,
 * needs no answer, and never climbs to the owner), which names the ferret, why it was stopped, and how to start it again.
 */
const TOLD = 'looked done and did not answer, so the Warden stopped it';
const questions = async (w: ReturnType<typeof world>) =>
  (await w.typedTo('f1')).filter(text => text === DONE_ASK_MESSAGE);

describe('a ferret that finished and never said so', () => {
  it('should be asked once and stopped within fifteen minutes of a merged PR, and its lead told once', async () => {
    // Arrange
    const w = world();
    await w.attach();

    // Act
    await w.pass(8 * 60);
    const asked = await questions(w);
    const stoppedEarly = [...w.ferrets.stops];
    await w.pass(10 * 60);
    await w.pass(30 * 60);

    // Assert
    should(asked).have.length(1);
    should(stoppedEarly).eql([]);
    should(await questions(w)).have.length(1);
    should(w.ferrets.stops).eql([
      { ferret: 'f1', how: 'polite', reason: 'done: its PR #77 is merged, no reply in 10 min' },
    ]);
    const told = (await w.typedTo('boss')).filter(text => text.includes(TOLD));
    should(told).have.length(1);
    should(told[0]).containEql('its PR #77 is merged');
    should(told[0]).containEql('fy resume f1');
    should(told[0]).containEql('Finished work, told once: no answer is needed.');
  });

  it('should not ask or stop a builder whose only PR was merged under a replaced spec', async () => {
    // Arrange
    const w = world({ replaced: true });
    await w.attach();

    // Act
    await w.pass(60 * 60);

    // Assert
    should(await questions(w)).have.length(0);
    should(w.ferrets.stops).eql([]);
  });

  it('should not ask or stop a reviewer whose verdict is for an open PR of a replaced spec', async () => {
    // Arrange
    const w = world({ reviewer: true, pr: 'open', replaced: true });
    await w.attach();

    // Act
    await w.pass(60 * 60);

    // Assert
    should(await questions(w)).have.length(0);
    should(w.ferrets.stops).eql([]);
  });

  it('should not ask a second time, and still stop, across a restart between the question and the stop', async () => {
    // Arrange
    const w = world();
    await w.attach();
    await w.pass(8 * 60);

    // Act
    w.restart();
    await w.pass(20 * 60);

    // Assert
    should(await questions(w)).have.length(1);
    should(w.ferrets.stops).have.length(1);
    should((await w.typedTo('boss')).filter(text => text.includes(TOLD))).have.length(1);
  });

  const never: readonly (readonly [string, Options])[] = [
    ['a PR that is still open', { pr: 'open' }],
    ['a task with no PR that is not closed', { pr: 'none' }],
    ['a ferret the owner started', { mode: 'interactive' }],
    ['a screen a person holds', { held: true }],
    ['a lead with a live helper', { helper: true }],
    ['declared long work', { working: { until: '2026-12-21T20:00:00.000Z' } }],
    ['the Warden switched off', { config: { enabled: false } }],
    ['stopping not allowed alone', { config: { enabled: true, mayActAlone: { kill: false } } }],
  ];
  for (const [name, options] of never) {
    it(`should leave it untouched with ${name}`, async () => {
      // Arrange
      const w = world(options);
      await w.attach();

      // Act
      await w.pass(60 * 60);

      // Assert
      should(await questions(w)).eql([]);
      should(w.ferrets.stops).eql([]);
      should((await w.typedTo('boss')).filter(text => text.includes(TOLD))).eql([]);
    });
  }
});

describe('a builder that waits for its merge', () => {
  it('should be asked once and stopped, and its lead told once, when its one PR is open, not a draft and green at its head, its work pushed and its READY verdict delivered', async () => {
    // Arrange
    const w = world({ pr: 'open', work: 'clean' });
    await w.attach();

    // Act
    await w.pass(60 * 60);

    // Assert
    should(await questions(w)).have.length(1);
    should(w.ferrets.stops).eql([
      { ferret: 'f1', how: 'polite', reason: 'done: its PR #77 is ready and waits for its merge, no reply in 10 min' },
    ]);
    should(
      (await w.typedTo('boss')).filter(text => text.includes('its PR #77 is ready and waits for its merge')),
    ).have.length(1);
  });

  it('should be stopped for a READY verdict the lead’s transcript took only after it went idle: delivery time is not read', async () => {
    for (const report of ['after-idle', 'queued'] as const) {
      // Arrange
      const w = world({ pr: 'open', work: 'clean', report });
      await w.attach();

      // Act
      await w.pass(60 * 60);

      // Assert
      should(await questions(w)).have.length(1);
      should(w.ferrets.stops).have.length(1);
    }
  });

  it('should never be stopped once it answered, "still working" on a server run, whatever it does after', async () => {
    // Arrange
    const w = world({ pr: 'open', work: 'clean' });
    await w.attach();
    await w.pass(8 * 60);

    // Act: it replied (a turn ended later), then sat idle for hours
    w.replied();
    await w.pass(3 * 60 * 60);

    // Assert
    should(await questions(w)).have.length(1);
    should(w.ferrets.stops).eql([]);
  });

  const left: readonly (readonly [string, Options])[] = [
    ['a commit of its work not pushed', { work: 'ahead' }],
    ['no checkout of its own to prove pushed', {}],
    ['its checkout on another commit than GitHub’s head', { work: 'clean', checkoutMoved: true }],
    ['no report to its lead: it may be finishing a test', { work: 'clean', report: 'none' }],
    ['a progress update only: "no verdict yet" is not done', { work: 'clean', report: 'progress' }],
    ['a verdict for an older head', { work: 'clean', report: 'old-head' }],
    [
      'a relaunch after its verdict with no new verdict of the new launch',
      { work: 'clean', launchAt: '2026-12-20T19:49:00.000Z' },
    ],
    ['words typed in its composer and not sent', { work: 'clean', composer: 'typed' }],
    ['a held screen', { work: 'clean', held: true }],
  ];
  for (const [name, extra] of left) {
    it(`should be left alone with ${name}`, async () => {
      // Arrange
      const w = world({ pr: 'open', ...extra });
      await w.attach();

      // Act
      await w.pass(60 * 60);

      // Assert
      should(w.ferrets.stops).eql([]);
      should(await w.typedTo('boss')).eql([]);
    });
  }

  const github: readonly (readonly [string, (w: ReturnType<typeof world>) => void])[] = [
    [
      'GitHub saying its PR is a draft',
      w => {
        w.github.draft = true;
      },
    ],
    [
      'GitHub not saying whether its PR is a draft',
      w => {
        w.github.draft = undefined;
      },
    ],
    [
      'GitHub saying its checks fail',
      w => {
        w.github.ci = 'failing';
      },
    ],
    [
      'GitHub’s checks not read in full (a page could not be read)',
      w => {
        w.github.ci = undefined;
      },
    ],
    [
      'GitHub that cannot be asked',
      w => {
        w.github.answers = false;
      },
    ],
  ];
  for (const [name, change] of github) {
    it(`should be left alone with ${name}, whether from the first look or after the question`, async () => {
      // Arrange: asked while everything held
      const early = world({ pr: 'open', work: 'clean' });
      await early.attach();
      change(early);
      await early.pass(60 * 60);
      const late = world({ pr: 'open', work: 'clean' });
      await late.attach();
      await late.pass(8 * 60);
      should(await questions(late)).have.length(1);

      // Act: GitHub changes after the question
      change(late);
      await late.pass(40 * 60);

      // Assert
      should(await questions(early)).eql([]);
      should(early.ferrets.stops).eql([]);
      should(late.ferrets.stops).eql([]);
    });
  }

  it('should not stop it when somebody else advanced the PR on GitHub after the question', async () => {
    // Arrange
    const w = world({ pr: 'open', work: 'clean' });
    await w.attach();
    await w.pass(8 * 60);

    // Act
    w.github.head = 'e'.repeat(40);
    await w.pass(40 * 60);

    // Assert
    should(w.ferrets.stops).eql([]);
  });
});

describe('a reviewer that never stops', () => {
  it('should be asked, then stopped, when its task is in a working lane, its PR is open and it idles; the lead told once', async () => {
    // Arrange
    const w = world({ reviewer: true, pr: 'open' });
    await w.attach();

    // Act: it has idled ten minutes when the clock starts: asked at once, with five minutes to answer
    await w.pass(3 * 60);
    const stoppedEarly = [...w.ferrets.stops];
    await w.pass(40 * 60);

    // Assert: there is no direct stop: the question comes first
    should(await questions(w)).have.length(1);
    should(stoppedEarly).eql([]);
    should(w.ferrets.stops).have.length(1);
    should(w.ferrets.stops[0]?.reason).containEql('it sent its lead a verdict for the PR’s current head');
    should(
      (await w.typedTo('boss')).filter(text => text.includes('it sent its lead a verdict for the PR’s current head')),
    ).have.length(1);
  });

  it('should be stopped with its own checkout clean and level with its upstream', async () => {
    // Arrange
    const w = world({ reviewer: true, pr: 'open', work: 'clean' });
    await w.attach();

    // Act
    await w.pass(60 * 60);

    // Assert
    should(await questions(w)).have.length(1);
    should(w.ferrets.stops).have.length(1);
  });

  it('should be stopped from a subfolder of its checkout, because the live Git read still covers it', async () => {
    // Arrange
    const w = world({ reviewer: true, pr: 'open', work: 'clean', nested: true });
    await w.attach();

    // Act
    await w.pass(60 * 60);

    // Assert
    should(w.ferrets.stops).have.length(1);
  });

  it('should be stopped for a verdict the lead’s transcript took only after it went idle: delivery time is not read', async () => {
    for (const report of ['after-idle', 'queued'] as const) {
      // Arrange
      const w = world({ reviewer: true, pr: 'open', report });
      await w.attach();

      // Act
      await w.pass(60 * 60);

      // Assert
      should(await questions(w)).have.length(1);
      should(w.ferrets.stops).have.length(1);
    }
  });

  it('should be asked at five minutes idle and stopped five minutes after, ten minutes after it went idle at the latest', async () => {
    // Arrange: it goes idle as the clock starts
    const w = world({ reviewer: true, pr: 'open', idleAt: START });
    await w.attach();

    // Act
    await w.pass(4 * 60);
    const early = { questions: (await questions(w)).length, stops: w.ferrets.stops.length };
    await w.pass(6 * 60);

    // Assert
    should(early).eql({ questions: 0, stops: 0 });
    should(await questions(w)).have.length(1);
    should(w.ferrets.stops).have.length(1);
    should(w.ferrets.stops[0]?.reason).containEql('no reply in 5 min');
  });

  it('should be left alone after a relaunch with no verdict of the new launch: the old launch’s verdict is not its own', async () => {
    // Arrange: it relaunched at 19:49, after its 19:48 verdict, and went idle at 19:50 without sending one
    const w = world({ reviewer: true, pr: 'open', launchAt: '2026-12-20T19:49:00.000Z' });
    await w.attach();

    // Act
    await w.pass(60 * 60);

    // Assert
    should(await questions(w)).eql([]);
    should(w.ferrets.stops).eql([]);
  });

  it('should be left alone with a cause record that cannot say when its launch began', async () => {
    for (const launchAt of ['none'] as const) {
      // Arrange
      const w = world({ reviewer: true, pr: 'open', launchAt });
      await w.attach();

      // Act
      await w.pass(60 * 60);

      // Assert
      should(await questions(w)).eql([]);
      should(w.ferrets.stops).eql([]);
    }
  });

  const left: readonly (readonly [string, Parameters<typeof world>[0]])[] = [
    ['a checkout with a commit not pushed, the ferret standing in a subfolder of it', { work: 'ahead', nested: true }],
    ['no report sent to its lead: nothing shows its review is in', { report: 'none' }],
    ['a progress update only to its lead: "no verdict yet" is not a finished review', { report: 'progress' }],
    ['a verdict for an older head of its PR', { report: 'old-head' }],
    ['no PR to review', { pr: 'none' }],
    ['a PR that is already merged', { pr: 'merged' }],
    ['a checkout with a commit not pushed', { work: 'ahead' }],
    ['words typed in its composer and not sent', { composer: 'typed' }],
    ['a held screen', { held: true }],
    ['an interactive session', { mode: 'interactive' }],
    ['a live helper', { helper: true }],
    ['the owner switching the Warden off', { config: { enabled: false } }],
    ['the owner not letting it stop', { config: { enabled: true, mayActAlone: { kill: false } } }],
  ];
  for (const [name, extra] of left) {
    it(`should be left alone with ${name}`, async () => {
      // Arrange
      const w = world({ reviewer: true, pr: 'open', ...extra });
      await w.attach();

      // Act
      await w.pass(60 * 60);

      // Assert
      should(await questions(w)).eql([]);
      should(w.ferrets.stops).eql([]);
      should(await w.typedTo('boss')).eql([]);
    });
  }
});

describe('the races between the question and the stop', () => {
  /** A world asked once (the question is out, its reply window still to wait: ten minutes, a reviewer's five). */
  const askedWorld = async (options: Options = {}) => {
    const w = world(options);
    await w.attach();
    await w.pass(options.reviewer === true ? 3 * 60 : 8 * 60);
    should(await questions(w)).have.length(1);
    return w;
  };

  it('should not stop a ferret that replied', async () => {
    // Arrange
    const w = await askedWorld();

    // Act
    w.replied();
    w.restart();
    await w.pass(40 * 60);

    // Assert
    should(w.ferrets.stops).eql([]);
    should(await questions(w)).have.length(1);
  });

  it('should refuse a reply written to the prompt only after the conditional stop enters its queue', async () => {
    const w = await askedWorld();
    const stop = w.ferrets.stop.bind(w.ferrets);
    w.ferrets.stop = async (id, how, reason, only) => {
      w.replied();
      await stop(id, how, reason, only);
    };
    await w.pass(20 * 60);
    w.restart();
    await w.pass(20 * 60);
    should(w.ferrets.stops).eql([]);
    should(await questions(w)).have.length(1);
  });

  it('should refuse a turn that begins after the stop’s own facts read its prompt, and while that read is being used', async () => {
    const w = await askedWorld();
    const stop = w.ferrets.stop.bind(w.ferrets);
    const prompt = w.ferrets.prompt.bind(w.ferrets);
    w.ferrets.stop = async (id, how, reason, only) => {
      let reads = 0;
      w.ferrets.prompt = async ferret => {
        const answer = await prompt(ferret);
        // The old idle turn was answered; the ferret takes a new one before the next read
        if (++reads === 1) w.replied();
        return answer;
      };
      await stop(id, how, reason, only);
    };
    await w.pass(20 * 60);
    should(w.ferrets.stops).eql([]);
  });

  it('should keep the same question when a delayed sweep launch counter catches up', async () => {
    const w = await askedWorld();
    w.launched('f1');
    await w.pass(8 * 60);
    should(await questions(w)).have.length(1);
    await w.pass(20 * 60);
    should(w.ferrets.stops).have.length(1);
  });

  it('should not claim a stop or tell the lead when the target ended before its conditional stop entered the queue', async () => {
    const w = await askedWorld();
    const stop = w.ferrets.stop.bind(w.ferrets);
    w.ferrets.stop = async (id, how, reason, only) => {
      w.ferrets.setState(id, 'stopped');
      await stop(id, how, reason, only);
    };
    await w.pass(20 * 60);
    w.restart();
    await w.pass(10 * 60);
    should(w.ferrets.stops).eql([]);
    should((await w.typedTo('boss')).filter(text => text.includes(TOLD))).eql([]);
  });

  it('should not stop a ferret that was launched again on the old question: the new launch is asked, and waited for, itself', async () => {
    // Arrange
    const w = await askedWorld();

    // Act: a relaunch is a new pane, and the ferret is idle there past the old question's ten minutes
    w.ferrets.relaunch(ferretId('f1'));
    await w.attach();
    await w.pass(9 * 60);
    const stoppedOnTheOldQuestion = [...w.ferrets.stops];
    const asked = await questions(w);
    await w.pass(20 * 60);

    // Assert
    should(stoppedOnTheOldQuestion).eql([]);
    should(asked).have.length(2);
    should(w.ferrets.stops).have.length(1);
  });

  it('should not ask again or stop a reviewer relaunched after its question: its old verdict is not the new launch’s', async () => {
    // Arrange
    const w = await askedWorld({ reviewer: true, pr: 'open' });

    // Act: a revive, after the verdict, and the new launch idles without a verdict of its own
    w.ferrets.setCauses(ferretId('f1'), {
      kind: 'read',
      causes: [
        { at: '2026-12-20T18:00:00.000Z' as never, act: 'start', actor: { kind: 'owner' }, bootId: 'boot-1' },
        {
          at: new Date(w.clock.nowMs()).toISOString() as never,
          act: 'revive',
          actor: { kind: 'warden' },
          bootId: 'boot-1',
        },
      ],
    });
    w.ferrets.relaunch(ferretId('f1'));
    await w.attach();
    await w.pass(40 * 60);

    // Assert
    should(await questions(w)).have.length(1);
    should(w.ferrets.stops).eql([]);
  });

  it('should not stop a reviewer whose PR got a push after the question: the verdict names the old head', async () => {
    // Arrange
    const w = await askedWorld({ reviewer: true, pr: 'open' });

    // Act
    w.github.head = 'dff3977b80e766cae03b4ee0c44127c737505b20';
    await w.pass(40 * 60);

    // Assert
    should(w.ferrets.stops).eql([]);
  });

  it('should not stop a reviewer when GitHub cannot be asked at the stop', async () => {
    // Arrange
    const w = await askedWorld({ reviewer: true, pr: 'open' });

    // Act
    w.github.answers = false;
    await w.pass(40 * 60);

    // Assert
    should(w.ferrets.stops).eql([]);
  });

  it('should not stop a lead that started a helper', async () => {
    // Arrange
    const w = await askedWorld();

    // Act
    w.ferrets.add({ id: ferretId('h1'), mode: 'auto', state: 'working', parent: ferretId('f1') });
    await w.pass(40 * 60);

    // Assert
    should(w.ferrets.stops).eql([]);
  });

  it('should not stop a ferret with an unread notice', async () => {
    // Arrange
    const w = await askedWorld();

    // Act
    w.passive.answer = 'unread';
    await w.pass(40 * 60);

    // Assert
    should(w.ferrets.stops).eql([]);
  });

  it('should not stop on a roster that is not complete, and stop once it is', async () => {
    // Arrange
    const w = await askedWorld();

    // Act
    w.roster.complete = false;
    await w.pass(20 * 60);
    const whileIncomplete = [...w.ferrets.stops];
    w.roster.complete = true;
    await w.pass(20 * 60);

    // Assert
    should(whileIncomplete).eql([]);
    should(w.ferrets.stops).have.length(1);
  });

  it('should not stop a ferret a person took hold of after the question', async () => {
    // Arrange
    const w = await askedWorld();

    // Act
    w.hold.held = true;
    await w.pass(40 * 60);

    // Assert
    should(w.ferrets.stops).eql([]);
  });
});
