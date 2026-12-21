import { describe, it } from 'bun:test';
import should from 'should';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import type { CiCheckTiming } from '@ferretry/plugin-pulls/contract';
import { fakeCiRuns, type FakeCiAnswer } from '@ferretry/plugin-pulls/contract/testing';
import { fakeRuntimes } from '@ferretry/plugin-runtimes/contract/testing';
import { fakeTerminals } from '@ferretry/plugin-terminals/contract/testing';
import { createWardenSubsystem } from '../../daemon/subsystem.ts';
import { daemonNotices, wardenAsks } from '../support/asks.ts';
import { PROJECT } from '../support/board.ts';
import { check } from '../support/ci.ts';
import { fakeKernel, wardenConfig } from '../support/kernel.ts';

/**
 * The CI waits through the real subsystem: a check hung at twice its usual time is told to the ferret's lead once (across a
 * restart too), a queued check is noted and nobody is told, a base broken by a check is told once to the top lead, and
 * none of it ever reaches the owner or types into the ferret that holds the pull request.
 */

const MIN = 60_000;
const START = '2026-12-21T20:00:00.000Z';
const SHA = 'a'.repeat(40);

const passes = [1, 2, 3, 4, 5].map(job =>
  check('integration', 'passed', { runMs: 10 * MIN, jobId: job, end: '2026-12-21T19:00:00.000Z' }),
);
const hung = check('integration', 'running', { runMs: 25 * MIN, jobId: 9 });
const queued = check('integration', 'queued', { queuedMs: 20 * MIN, jobId: 9 });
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
  /** The lead's screen is one a person holds. */
  readonly held?: boolean;
}

function world(options: Options) {
  const fake = fakeKernel({ config: wardenConfig({ enabled: true }), start: START });
  const ferrets = new FakeFerrets();
  Object.assign(ferrets, { rosterComplete: async () => true });
  ferrets.add({ id: ferretId('boss'), mode: 'auto', state: 'working' });
  ferrets.add({
    id: ferretId('worker'),
    mode: 'auto',
    state: 'working',
    ...(options.top === true ? {} : { parent: ferretId('boss') }),
  });
  ferrets.setPrompt(ferretId('boss'), { turnState: 'working' });
  ferrets.setPrompt(ferretId('worker'), { turnState: 'working' });
  const conversation = fakeConversation({ now: () => new Date(fake.clock.nowMs()).toISOString() as never });
  const { asks } = wardenAsks();
  const ci = fakeCiRuns(options.answers);
  const board = {
    cardsPage: async () => ({
      cards: [
        {
          id: 'F1',
          projectId: PROJECT,
          owner: 'boss',
          assignee: 'worker',
          links: { prs: (options.prs ?? [7]).map(link), docs: [] },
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
      ...(options.pulls === false ? {} : { pulls: () => ci.port as never }),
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
  const answers: FakeCiAnswer[] = [{ target: { pr: 7 }, answer: read([...passes, hung]) }];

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
    should(told[0]).containEql('The check "integration" on https://github.com/o/r/pull/7');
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
    const w = world({ answers: [{ target: { pr: 7 }, answer: read([...quick, queued]) }] });

    await w.pass(40 * 60);

    should(w.asked.length).be.above(0);
    should(await notices(w, 'boss')).eql([]);
    should(await notices(w, 'worker')).eql([]);
    should(await w.owner()).eql([]);
  });
});

describe('a broken base', () => {
  const failing = [check('unit', 'failed')];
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
    should(told[0]).containEql('The base is broken by the check "unit"');
    should(told[0]).containEql('fails on 5 open pull requests of o/r and on their base main');
    should(await w.owner()).eql([]);
  });
});
