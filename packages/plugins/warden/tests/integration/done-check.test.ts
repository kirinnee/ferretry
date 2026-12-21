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
 * whose task is in Review with a document linked takes the same path. Every refusal leaves the ferret exactly as it was,
 * and every race between the question and the stop (a reply, a relaunch, a new helper, an unread notice, an incomplete
 * roster) is a stop that does not happen.
 */

const TICK = 60_000;
const START = '2026-12-20T20:00:00.000Z';
const IDLE_SINCE = '2026-12-20T19:50:00.000Z';
const CREATED = { seq: 1, type: 'created', laneId: 'review', at: '2026-12-19T10:00:00.000Z', actor: { kind: 'owner' } };

interface Options {
  readonly pr?: 'merged' | 'open' | 'none' | 'ready';
  /** With a ready PR: whether Git shows the ferret's work pushed (`clean`), or a commit ahead of its upstream. */
  readonly work?: 'clean' | 'ahead';
  readonly reviewer?: boolean;
  /** It ran `fy signal done`. */
  readonly signalled?: boolean;
  /** Board cannot say what its task is. */
  readonly noTask?: boolean;
  readonly mode?: 'auto' | 'interactive';
  readonly held?: boolean;
  readonly helper?: boolean;
  readonly working?: { readonly until: string };
  readonly config?: unknown;
  /** The task was sent back by a person after the PR merged. */
  readonly sentBack?: boolean;
}

function world(options: Options = {}) {
  const fake = fakeKernel({ config: wardenConfig(options.config ?? { enabled: true }), start: START });
  const ferrets = new FakeFerrets();
  const roster = { complete: true };
  Object.assign(ferrets, { rosterComplete: async () => roster.complete });
  const summary = (stateAt: string) => ({
    id: ferretId('f1'),
    mode: options.mode ?? 'auto',
    state: 'idle' as const,
    stateAt: stateAt as never,
    parent: ferretId('boss'),
    ...(options.reviewer === true ? { purpose: 'review' as const } : {}),
    ...(options.signalled === true ? { finishedAt: '2026-12-20T19:45:00.000Z' as never } : {}),
    ...(options.working === undefined ? {} : { working: options.working as never }),
  });
  ferrets.add({ id: ferretId('boss'), mode: 'auto', state: 'working' });
  ferrets.add(summary(IDLE_SINCE));
  // The runner handle Ferrets' conditional stop is judged on (attach makes the ferret working: it is idle again at once).
  const attach = async (): Promise<void> => {
    await ferrets.attach(ferretId('f1'), ferrets.launchOf(ferretId('f1')) as never);
    ferrets.setState(ferretId('f1'), 'idle');
  };
  ferrets.setPrompt(ferretId('f1'), { turnState: 'your-turn', turnStateAt: IDLE_SINCE });
  if (options.work !== undefined) {
    // Its own managed checkout, as Ferrets lists it with Git's live state.
    const folder = '/work/project';
    ferrets.setManagedWorktrees([
      {
        path: folder,
        branch: 'work',
        repositoryRoot: '/repo',
        commonDirectory: '/repo/.git',
        relativeCwd: '',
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
  const passive = { answer: 'absent' as 'absent' | 'read' | 'unread' };
  Object.assign(conversation, { passiveRead: async () => passive.answer });
  const prs =
    options.pr === 'none'
      ? []
      : [
          options.pr === 'ready'
            ? {
                number: 77,
                state: 'open',
                draft: false,
                checks: 'passing',
                checksRevision: 'b'.repeat(40),
                polledAt: START,
              }
            : options.pr === 'open'
              ? { number: 77, state: 'open' }
              : { number: 77, state: 'merged', mergedAt: '2026-12-20T10:00:00.000Z' },
        ];
  const history =
    options.sentBack === true
      ? [
          CREATED,
          {
            seq: 2,
            type: 'moved',
            from: 'review',
            to: 'plan',
            backward: true,
            at: '2026-12-20T11:00:00.000Z',
            actor: { kind: 'owner' },
          },
        ]
      : [CREATED];
  const board = {
    focusOf: async () =>
      options.noTask === true
        ? undefined
        : {
            card: {
              id: 'F11',
              laneId: options.sentBack === true ? 'plan' : 'review',
              history,
              links: { prs, docs: options.reviewer === true ? ['https://example.test/review.md'] : [] },
            },
            laneSet: {
              lanes: [
                { id: 'review', category: 'review' },
                { id: 'plan', category: 'active' },
              ],
            },
          },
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
    typedTo: async (ferret: string) => (await conversation.sends(ferretId(ferret))).sends.map(send => send.message),
    state: async () => {
      const read = await fake.kernel.state.read(WARDEN_STATE);
      return (read as { value?: Record<string, unknown> }).value ?? {};
    },
  };
}

const TOLD = 'looked done (its PR #77 is merged) and is stopped; its work is saved';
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
    should(told[0]).containEql('fy resume f1');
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
    ['a task sent back after the merge', { sentBack: true }],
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
  it('should be asked once and stopped, and its lead told once, when its one PR is ready, green and its work pushed', async () => {
    // Arrange
    const w = world({ pr: 'ready', work: 'clean' });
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

  it('should be left alone while a commit of its work is not pushed', async () => {
    // Arrange
    const w = world({ pr: 'ready', work: 'ahead' });
    await w.attach();

    // Act
    await w.pass(60 * 60);

    // Assert
    should(await questions(w)).eql([]);
    should(w.ferrets.stops).eql([]);
  });

  it('should be left alone when Ferrets cannot say where its work stands', async () => {
    // Arrange
    const w = world({ pr: 'ready' });
    await w.attach();

    // Act
    await w.pass(60 * 60);

    // Assert
    should(await questions(w)).eql([]);
    should(w.ferrets.stops).eql([]);
  });
});

describe('a reviewer that never stops', () => {
  it('should be asked, then stopped, when its task is in Review with a document linked and it idles; the lead told once', async () => {
    // Arrange
    const w = world({ reviewer: true, pr: 'none' });
    await w.attach();

    // Act
    await w.pass(8 * 60);
    const stoppedEarly = [...w.ferrets.stops];
    await w.pass(40 * 60);

    // Assert: there is no direct stop: the question comes first
    should(await questions(w)).have.length(1);
    should(stoppedEarly).eql([]);
    should(w.ferrets.stops).have.length(1);
    should(w.ferrets.stops[0]?.reason).containEql('its task is in Review with a document linked');
    should(
      (await w.typedTo('boss')).filter(text => text.includes('its task is in Review with a document linked')),
    ).have.length(1);
  });

  it('should be asked, then stopped, though the PR it reviews is open', async () => {
    // Arrange
    const w = world({ reviewer: true, pr: 'open' });
    await w.attach();

    // Act
    await w.pass(60 * 60);

    // Assert
    should(await questions(w)).have.length(1);
    should(w.ferrets.stops).have.length(1);
  });

  it('should be stopped with no question once it said it is done and idled, and its lead told once, across a restart', async () => {
    // Arrange: even with no task Board can read
    const w = world({ reviewer: true, signalled: true, noTask: true });
    await w.attach();

    // Act
    await w.pass(8 * 60);
    w.restart();
    await w.pass(40 * 60);

    // Assert
    should(await questions(w)).eql([]);
    should(w.ferrets.stops).have.length(1);
    should(w.ferrets.stops[0]?.reason).containEql('its review is in: it said it is done');
    should((await w.typedTo('boss')).filter(text => text.includes('its review is in: it said it is done'))).have.length(
      1,
    );
  });

  const left: readonly (readonly [string, Parameters<typeof world>[0]])[] = [
    ['a held screen', { held: true }],
    ['an interactive session', { mode: 'interactive' }],
    ['a live helper', { helper: true }],
    ['the owner switching the Warden off', { config: { enabled: false } }],
    ['the owner not letting it stop', { config: { enabled: true, mayActAlone: { kill: false } } }],
  ];
  for (const [name, extra] of left) {
    it(`should be left alone with ${name} though it said it is done`, async () => {
      // Arrange
      const w = world({ reviewer: true, signalled: true, noTask: true, ...extra });
      await w.attach();

      // Act
      await w.pass(60 * 60);

      // Assert
      should(await questions(w)).eql([]);
      should(w.ferrets.stops).eql([]);
      should(await w.typedTo('boss')).eql([]);
    });
  }

  it('should be left alone when a ferret that is not a reviewer said it is done', async () => {
    // Arrange
    const w = world({ signalled: true, noTask: true });
    await w.attach();

    // Act
    await w.pass(60 * 60);

    // Assert
    should(w.ferrets.stops).eql([]);
  });
});

describe('the races between the question and the stop', () => {
  /** A world asked once (the question is out, ten minutes still to wait). */
  const askedWorld = async (options: Options = {}) => {
    const w = world(options);
    await w.attach();
    await w.pass(8 * 60);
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
