import { describe, it } from 'bun:test';
import should from 'should';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import type { CiCheckTiming } from '@ferretry/plugin-pulls/contract';
import { fakeCiRuns, type FakeCiAnswer } from '@ferretry/plugin-pulls/contract/testing';
import { fakeRuntimes } from '@ferretry/plugin-runtimes/contract/testing';
import { fakeTerminals } from '@ferretry/plugin-terminals/contract/testing';
import { StateMachineMembers } from '../../daemon/adapters/index.ts';
import { CI_WAITS_REF } from '../../daemon/lib/ci-waits.ts';
import { createWardenSubsystem } from '../../daemon/subsystem.ts';
import { daemonNotices, wardenAsks } from '../support/asks.ts';
import { PROJECT } from '../support/board.ts';
import { at, check, clock } from '../support/ci.ts';
import { fakeKernel, wardenConfig } from '../support/kernel.ts';

/**
 * The CI waits through the real subsystem: a check hung at twice its usual time is told to the ferret's lead once (across a
 * restart too), a pull request that conflicts with its base has its builder typed to merge it, a queued check is noted and nobody is told, a base broken by a check is told once to the top lead, and
 * none of it ever reaches the owner or types into the ferret that holds the pull request.
 */

const MIN = 60_000;
const START = '2026-12-21T20:00:00.000Z';
const SHA = 'a'.repeat(40);

const passes = [1, 2, 3, 4, 5].map(job =>
  check('integration', 'passed', { runMs: 10 * MIN, jobId: job, end: at(10 * MIN) }),
);
const hung = check('integration', 'running', { createdAt: at(0), start: at(0), live: true, jobId: 9 });
const queued = check('integration', 'queued', { createdAt: at(0), jobId: 9 });
const quick = passes.map(each => ({ ...each, queuedMs: 5_000 }));

const link = (number: number) => ({
  url: `https://github.com/o/r/pull/${number}`,
  number,
  repo: 'o/r',
  state: 'open',
  baseRefName: 'main',
});

interface Options {
  readonly answers: readonly FakeCiAnswer[];
  readonly prs?: readonly number[];
  readonly top?: boolean;
  readonly pulls?: boolean;
  /** After this many reads of the base branch it answers green (a fix landed meanwhile). */
  readonly baseGreenAfter?: number;
  /** After this many reads of a pull request it answers clean (the conflict was resolved meanwhile). */
  readonly prCleanAfter?: number;
  /** The Nth read of the pull request answers `unknown` (a read cut short at delivery). */
  readonly prUnknownAt?: number;
  /** The lead's screen is one a person holds. */
  readonly held?: boolean;
  /** The ferret holding the pull request has stopped. */
  readonly ended?: boolean;
  /** The Mailbox types a send to the worker and then answers `send_unconfirmed`, as the real one does when nothing proved it landed. */
  readonly unconfirmed?: boolean;
  /** The Warden's next write after a notice reaches the lead is lost (an interrupt): Mailbox holds the receipt, Warden's memory does not. */
  readonly loseReceiptWrite?: boolean;
  /** The lead has a lead of its own (`chief`), who takes over when it stops. */
  readonly chief?: boolean;
}

function world(options: Options) {
  const fake = fakeKernel({ config: wardenConfig({ enabled: true }), start: START });
  const ferrets = new FakeFerrets();
  Object.assign(ferrets, { rosterComplete: async () => true });
  if (options.chief === true) ferrets.add({ id: ferretId('chief'), mode: 'auto', state: 'working' });
  ferrets.add({
    id: ferretId('boss'),
    mode: 'auto',
    state: 'working',
    ...(options.chief === true ? { parent: ferretId('chief') } : {}),
  });
  ferrets.add({
    id: ferretId('worker'),
    mode: 'auto',
    state: options.ended === true ? 'stopped' : 'working',
    ...(options.top === true ? {} : { parent: ferretId('boss') }),
  });
  ferrets.setPrompt(ferretId('boss'), { turnState: 'working' });
  ferrets.setPrompt(ferretId('worker'), { turnState: 'working' });
  const plain = fakeConversation({ now: () => new Date(fake.clock.nowMs()).toISOString() as never });
  let lose = false;
  const stateUpdate = fake.kernel.state.update.bind(fake.kernel.state);
  Object.assign(fake.kernel.state, {
    update: async (...args: Parameters<typeof stateUpdate>) => {
      if (!lose) return await stateUpdate(...args);
      lose = false;
      return { ok: false as const, error: { sentence: 'interrupted' } };
    },
  });
  const sending: typeof plain =
    options.loseReceiptWrite === true
      ? {
          ...plain,
          send: async (ferret, caller, request) => {
            const answer = await plain.send(ferret, caller, request);
            if (answer.ok && answer.value.fate === 'delivered' && ferret !== ferretId('worker')) lose = true;
            return answer;
          },
        }
      : plain;
  const conversation: typeof plain =
    options.unconfirmed === true
      ? {
          ...sending,
          send: async (ferret, caller, request) => {
            const answer = await sending.send(ferret, caller, request);
            return ferret === ferretId('worker') && answer.ok
              ? { ok: false, error: { code: 'send_unconfirmed', message: `not proven (send ${request.sendId})` } }
              : answer;
          },
        }
      : sending;
  const { asks } = wardenAsks();
  const ci = fakeCiRuns(options.answers);
  let baseReads = 0;
  let prReads = 0;
  const ciPort = {
    ciRuns: async (...args: Parameters<typeof ci.port.ciRuns>) => {
      const answer = await ci.port.ciRuns(...args);
      if ('pr' in args[2]) {
        prReads += 1;
        if (prReads === options.prUnknownAt) return { kind: 'unknown' as const, why: 'paused' };
        return options.prCleanAfter !== undefined && prReads > options.prCleanAfter
          ? { kind: 'read' as const, sha: SHA, checks: [], pull: { mergeState: 'clean' as const, seen: false } }
          : answer;
      }
      if (!('branch' in args[2])) return answer;
      baseReads += 1;
      return options.baseGreenAfter !== undefined && baseReads > options.baseGreenAfter
        ? { kind: 'read' as const, sha: 'b'.repeat(40), checks: [check('unit', 'passed')] }
        : answer;
    },
  };
  let open = [...(options.prs ?? [7])];
  const board = {
    cardsPage: async () => ({
      cards: [
        {
          id: 'F1',
          projectId: PROJECT,
          owner: 'boss',
          assignee: 'worker',
          links: { prs: open.map(link), docs: [] },
        },
      ],
      nextCursor: null,
    }),
  };
  let disarm: (() => void) | undefined;
  const boot = () => {
    const subsystem = createWardenSubsystem({
      kernel: fake.kernel,
      accounts: () => ({ ownerHold: () => options.held === true }) as never,
      ferrets,
      conversation,
      asks,
      usage: () => undefined,
      board: () => board as never,
      ...(options.pulls === false ? {} : { pulls: () => ciPort as never }),
      runtimes: () => fakeRuntimes(),
      terminals: () => fakeTerminals([], {}),
      monotonicMs: () => fake.kernel.clock.nowMs(),
    });
    disarm = subsystem.arm();
  };
  boot();
  const settle = async (): Promise<void> => {
    for (let turn = 0; turn < 4; turn += 1) await new Promise(resolve => setTimeout(resolve, 2));
  };
  return {
    pass: async (seconds: number): Promise<void> => {
      for (let elapsed = 0; elapsed < seconds * 1000; elapsed += 30_000) {
        await fake.clock.advance(30_000);
        await settle();
      }
    },
    restart: () => {
      disarm?.();
      boot();
    },
    /** The pull requests the board's open cards link now (the others were merged or closed). */
    setPrs: (next: readonly number[]) => {
      open = [...next];
    },
    /** The Warden's CI memory is gone (a wiped state file): the Mailbox's own ledger is not. */
    forgetCiMemory: async () => {
      await new StateMachineMembers(fake.kernel.state, CI_WAITS_REF).write({});
    },
    /** The ferret holding the pull request stops. */
    stopWorker: () => ferrets.setState(ferretId('worker'), 'stopped'),
    /** The ferret holding the pull request is resumed. */
    resumeWorker: () => ferrets.setState(ferretId('worker'), 'working'),
    /** The lead stops. */
    stopBoss: () => ferrets.setState(ferretId('boss'), 'stopped'),
    typedTo: async (ferret: string) => (await conversation.sends(ferretId(ferret))).sends.map(send => send.message),
    /** What reached the owner's list about CI (the test ferrets sit still, so other notices stand there too). */
    owner: async () => (await daemonNotices(asks)).filter(notice => notice.key.includes('ci_wait')),
    asked: ci.asked,
  };
}

const read = (checks: CiCheckTiming[], sha = SHA): FakeCiAnswer['answer'] => ({ kind: 'read', sha, checks });
const notices = async (w: ReturnType<typeof world>, ferret: string) =>
  (await w.typedTo(ferret)).filter(text => text.includes('Warden notice'));

describe('a check that hung', () => {
  const answers: FakeCiAnswer[] = [{ target: { pr: 7 }, answer: read([...passes, hung, clock(25 * MIN)]) }];

  it('should be told to the lead once, across a restart, and never to the ferret or the owner', async () => {
    // Arrange
    const w = world({ answers });

    // Act
    await w.pass(10 * 60);
    w.restart();
    await w.pass(30 * 60);

    // Assert
    const told = await notices(w, 'boss');
    should(told).have.length(1);
    should(told[0]).containEql('A check on https://github.com/o/r/pull/7');
    should(told[0]).containEql('From GitHub: check "integration"');
    should(told[0]).containEql('twice its usual 10 min');
    should(await notices(w, 'worker')).eql([]);
    should(await w.owner()).eql([]);
  });

  it('should tell nobody, and nothing reaches the owner, when no ferret leads the one holding the pull request', async () => {
    const w = world({ answers, top: true });

    await w.pass(40 * 60);

    should(await notices(w, 'boss')).eql([]);
    should(await notices(w, 'worker')).eql([]);
    should(await w.owner()).eql([]);
  });

  it('should type nothing into a lead whose screen a person holds, and put nothing on the owner list', async () => {
    const w = world({ answers, held: true });

    await w.pass(40 * 60);

    should(await notices(w, 'boss')).eql([]);
    should(await w.owner()).eql([]);
  });

  it('should judge nothing while Pulls is off', async () => {
    const w = world({ answers, pulls: false });

    await w.pass(40 * 60);

    should(await notices(w, 'boss')).eql([]);
    should(w.asked).eql([]);
  });
});

describe('a check that waits in a queue', () => {
  it('should be left alone: no nudge to the ferret, no word to the lead, nothing for the owner', async () => {
    const w = world({ answers: [{ target: { pr: 7 }, answer: read([...quick, queued, clock(20 * MIN)]) }] });

    await w.pass(40 * 60);

    should(w.asked.length).be.above(0);
    should(await notices(w, 'boss')).eql([]);
    should(await notices(w, 'worker')).eql([]);
    should(await w.owner()).eql([]);
  });
});

describe('a broken base', () => {
  const failing = [check('unit', 'failed', { end: at(5 * MIN) })];
  const prs = [7, 8, 9, 10, 11];
  const answers: FakeCiAnswer[] = [
    ...prs.map(pr => ({ target: { pr }, answer: read(failing) })),
    { target: { branch: 'main' }, answer: read(failing, 'b'.repeat(40)) },
  ];

  it('should be told to the top lead once when five pull requests fail the same check as the base, across a restart', async () => {
    const w = world({ answers, prs });

    await w.pass(10 * 60);
    w.restart();
    await w.pass(30 * 60);

    const told = await notices(w, 'boss');
    should(told).have.length(1);
    should(told[0]).containEql('The base of o/r looks broken by a failing check since');
    should(told[0]).containEql('From GitHub: check "unit" on base "main"');
    should(await w.owner()).eql([]);
  });

  it('should be dropped, and told to no one, when the base is green again by the time it would be delivered', async () => {
    const w = world({ answers, prs, baseGreenAfter: 1 });

    await w.pass(40 * 60);

    should(await notices(w, 'boss')).eql([]);
    should(await w.owner()).eql([]);
  });
});

describe('a conflict that stops CI', () => {
  const answers: FakeCiAnswer[] = [
    {
      target: { pr: 7 },
      answer: { kind: 'read', sha: SHA, checks: [], pull: { mergeState: 'dirty', base: 'main', seen: false } },
    },
  ];
  const mine = async (w: ReturnType<typeof world>, ferret: string) =>
    (await w.typedTo(ferret)).filter(text => /conflicts? with its base/u.test(text));

  it('should have the builder told to merge the base within one sweep, once, across a restart, and the lead left out of it', async () => {
    const w = world({ answers });

    await w.pass(3 * 60);
    const early = await mine(w, 'worker');
    w.restart();
    await w.pass(30 * 60);

    should(early).have.length(1);
    should(await mine(w, 'worker')).have.length(1);
    should(await mine(w, 'boss')).eql([]);
    should(await w.owner()).eql([]);
  });

  it('should type nothing into a screen a person holds, and tell nobody else', async () => {
    const w = world({ answers, held: true });

    await w.pass(30 * 60);

    should(await mine(w, 'worker')).eql([]);
    should(await mine(w, 'boss')).eql([]);
    should(await w.owner()).eql([]);
  });

  it('should tell the lead, once, when the builder is stopped', async () => {
    const w = world({ answers, ended: true });

    await w.pass(10 * 60);
    w.restart();
    await w.pass(20 * 60);

    should(await mine(w, 'worker')).eql([]);
    should(await mine(w, 'boss')).have.length(1);
  });

  it('should drop the lead notice, and tell nobody, when the conflict is gone by the time it would be delivered', async () => {
    const w = world({ answers, ended: true, prCleanAfter: 1 });

    await w.pass(30 * 60);

    should(await mine(w, 'worker')).eql([]);
    should(await mine(w, 'boss')).eql([]);
    should(await w.owner()).eql([]);
  });

  it('should tell the lead again when its first report was dropped at delivery by a read that did not answer', async () => {
    const w = world({ answers, ended: true, prUnknownAt: 2 });

    await w.pass(30 * 60);
    w.restart();
    await w.pass(30 * 60);

    should(await mine(w, 'worker')).eql([]);
    should(await mine(w, 'boss')).have.length(1);
    should(await w.owner()).eql([]);
  });

  it('should not type a builder that resumed, nor call the report undelivered, when Mailbox holds the receipt the Warden lost', async () => {
    const w = world({ answers, ended: true, loseReceiptWrite: true, prUnknownAt: 3 });

    await w.pass(3 * 60);
    w.restart();
    w.resumeWorker();
    await w.pass(30 * 60);

    should(await mine(w, 'boss')).have.length(1);
    should(await mine(w, 'worker')).eql([]);
    should(await w.owner()).eql([]);
  });

  it('should send the next lead nothing, when the first lead holds the receipt the Warden lost and the next read does not answer', async () => {
    const w = world({ answers, ended: true, loseReceiptWrite: true, chief: true, prUnknownAt: 3 });

    await w.pass(3 * 60);
    w.stopBoss();
    w.restart();
    await w.pass(30 * 60);

    should(await mine(w, 'boss')).have.length(1);
    should(await mine(w, 'chief')).eql([]);
    should(await w.owner()).eql([]);
  });

  it('should not type a builder that resumed an episode its lead was told, when the Warden forgot it was told (r11)', async () => {
    const w = world({ answers, ended: true });

    await w.pass(3 * 60);
    await w.forgetCiMemory();
    w.resumeWorker();
    await w.pass(30 * 60);

    should(await mine(w, 'boss')).have.length(1);
    should(await mine(w, 'worker')).eql([]);
    should(await w.owner()).eql([]);
  });

  it('should not tell the next lead an episode the first lead was told, when the Warden forgot it was told (r11)', async () => {
    const w = world({ answers, ended: true, chief: true });

    await w.pass(3 * 60);
    await w.forgetCiMemory();
    w.stopBoss();
    await w.pass(30 * 60);

    should(await mine(w, 'boss')).have.length(1);
    should(await mine(w, 'chief')).eql([]);
    should(await w.owner()).eql([]);
  });

  it('should end the episode when the pull request leaves the board, and say nothing more of it', async () => {
    const w = world({ answers, ended: true });

    await w.pass(3 * 60);
    w.setPrs([]);
    await w.pass(30 * 60);

    should(await mine(w, 'boss')).have.length(1);
    should(await mine(w, 'worker')).eql([]);
    should(await w.owner()).eql([]);
  });

  it('should send the lead nothing after a send_unconfirmed to the builder: that copy may still land, and a second one is worse', async () => {
    const w = world({ answers, unconfirmed: true });

    await w.pass(3 * 60);
    w.stopWorker();
    await w.pass(30 * 60);

    should(await mine(w, 'worker')).have.length(1);
    should(await mine(w, 'boss')).eql([]);
    should(await w.owner()).eql([]);
  });
});
