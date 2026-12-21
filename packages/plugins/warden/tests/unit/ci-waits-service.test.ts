import { describe, it } from 'bun:test';
import should from 'should';
import type { CiCheckTiming, CiRunsRead, CiRunsTarget } from '@ferretry/plugin-pulls/contract';
import { MAX_TOLD, ciEpisode, ciSendId, encodeCiMemory, type Sample } from '../../daemon/lib/ci-waits.ts';
import {
  CI_MAX_PULLS,
  WardenCiWaits,
  type CiPull,
  type CiWaitsPorts,
  type EpisodeSent,
} from '../../daemon/lib/ci-waits-service.ts';
import type { EpisodeOutcome, EpisodeRequest } from '../../daemon/lib/lead-teller.ts';
import type { WardenSessionView } from '../../daemon/lib/types.ts';
import { session } from './sweep-harness.ts';
import { asGithub, at, check, clock } from '../support/ci.ts';

const MIN = 60_000;
const SHA = 'a'.repeat(40);
const BASE_SHA = 'b'.repeat(40);

const view = (
  id: string,
  more: {
    parent?: string;
    mode?: 'auto' | 'interactive';
    status?: 'running' | 'stopped';
    label?: string;
    lineage?: true;
  } = {},
): WardenSessionView => {
  const base = session({ id, mode: more.mode ?? 'auto', status: more.status ?? 'running', label: more.label });
  return {
    ...base,
    config: {
      ...base.config,
      ...(more.parent === undefined ? {} : { parent: more.parent }),
      ...(more.lineage === true ? { wardenLineage: true } : {}),
    },
  };
};

const samples = (...runs: number[]): readonly Sample[] =>
  runs.map((run, i) => ({ id: `past-${i}.1`, run, queued: run, ended: i * 1000 }));
/** Five good integration runs of ten minutes and a quarter-minute queue. */
const USUAL = { 'h|o/r|integration': samples(10 * MIN, 10 * MIN, 10 * MIN, 10 * MIN, 10 * MIN) };
const QUEUE = {
  'h|o/r|integration': [1, 2, 3, 4, 5].map(i => ({
    id: `past-${i}.1`,
    run: 10 * MIN,
    queued: 15_000,
    ended: i * 1000,
  })),
};

const pull = (number: number, holder: string, more: Partial<CiPull> = {}): CiPull => ({
  holder,
  project: 'p',
  repo: { owner: 'o', name: 'r' },
  number,
  url: `https://github.com/o/r/pull/${number}`,
  base: 'main',
  ...more,
});

const read = (checks: CiCheckTiming[], sha = SHA): CiRunsRead => ({ kind: 'read', sha, checks });
const UNKNOWN: CiRunsRead = { kind: 'unknown', why: 'paused' };

interface Options {
  readonly fleet?: readonly WardenSessionView[] | undefined;
  readonly pulls?: readonly CiPull[] | undefined;
  /** The board was only part read. */
  readonly partial?: boolean;
  readonly reads?: Readonly<Record<string, CiRunsRead | 'throws'>>;
  readonly memory?: Readonly<Record<string, readonly string[]>>;
  readonly enabled?: boolean;
  /** What a lead send comes to, instead of the fake Mailbox's own answer. */
  readonly outcome?: EpisodeOutcome;
  readonly mayNudge?: boolean;
  /** What a builder send comes to, instead of the fake Mailbox's own answer. */
  readonly typing?: EpisodeSent;
  readonly readFails?: boolean;
  readonly writeFails?: boolean;
  /** The Mailbox's claims, shared between worlds (a restart keeps them). */
  readonly mailbox?: Set<string>;
  /** What GitHub answers from the SECOND read of a key on (the re-read just before a lead report is sent), by key. */
  readonly readsThen?: Readonly<Record<string, CiRunsRead>>;
  /** What the board links from its second read on (the re-read just before a lead report is sent). */
  readonly pullsThen?: readonly CiPull[];
}

/**
 * A look over fakes for every port. `reads` is keyed `pr:<n>` and `branch:<name>`. The Mailbox is FAITHFUL to its episode
 * contract: a second send of one episode, to any ferret, is `told` and reaches nobody.
 */
function world(options: Options = {}) {
  let stored: Readonly<Record<string, readonly string[]>> = options.memory ?? {};
  const told: EpisodeRequest[] = [];
  const journal: { type: string; data: Readonly<Record<string, unknown>> }[] = [];
  const asked: string[] = [];
  const claims = options.mailbox ?? new Set<string>();
  let replaced: Readonly<Record<string, CiRunsRead | 'throws'>> | undefined;
  let boardReads = 0;
  const readCount = new Map<string, number>();
  const typed: { id: string; message: string; sendId: string; episode: string }[] = [];
  const mailbox = (episode: string): 'sent' | 'told' => {
    if (claims.has(episode)) return 'told';
    claims.add(episode);
    return 'sent';
  };
  const ports: CiWaitsPorts = {
    config: async () => ({ enabled: options.enabled ?? true, mayNudge: options.mayNudge ?? true }),
    fresh: async () => ('fleet' in options ? options.fleet : [view('boss'), view('worker', { parent: 'boss' })]),
    pulls: async () => {
      boardReads += 1;
      const first = 'pulls' in options ? options.pulls : [pull(7, 'worker')];
      const listed = boardReads > 1 && options.pullsThen !== undefined ? options.pullsThen : first;
      return listed === undefined ? undefined : { pulls: listed, complete: options.partial !== true };
    },
    ciRuns: async (_pull: CiPull, target: CiRunsTarget) => {
      const key = 'pr' in target ? `pr:${target.pr}` : `branch:${'branch' in target ? target.branch : ''}`;
      asked.push(key);
      const seen = (readCount.get(key) ?? 0) + 1;
      readCount.set(key, seen);
      const later = seen > 1 ? options.readsThen?.[key] : undefined;
      const answer = later ?? (replaced ?? options.reads)?.[key] ?? UNKNOWN;
      if (answer === 'throws') throw new Error('network');
      return asGithub(target, answer);
    },
    lead: async full => {
      const { rebuild: _rebuild, ...request } = full;
      // As the teller does: the report is built again as the last step before it is sent, and sent only when the same.
      const fleetNow = 'fleet' in options ? (options.fleet ?? []) : [view('boss'), view('worker', { parent: 'boss' })];
      if (full.rebuild !== undefined) {
        const again = await full.rebuild(fleetNow).catch(() => undefined);
        const same =
          again !== undefined &&
          again.sessionId === request.sessionId &&
          again.episode === request.episode &&
          JSON.stringify(again.cause) === JSON.stringify(request.cause);
        if (!same) return 'later';
      }
      if (options.outcome !== undefined) {
        if (options.outcome === 'sent') told.push(request);
        return options.outcome;
      }
      const answer = mailbox(request.episode);
      if (answer === 'sent') told.push(request);
      return answer;
    },
    builder: async (id, message, sendId, episode) => {
      if (options.typing !== undefined) {
        if (options.typing === 'sent') typed.push({ id, message, sendId, episode });
        return options.typing;
      }
      const answer = mailbox(episode);
      if (answer === 'sent') typed.push({ id, message, sendId, episode });
      return answer;
    },
    memory: {
      read: async () => {
        if (options.readFails === true) throw new Error('damaged');
        return stored;
      },
      write: async next => {
        if (options.writeFails === true) throw new Error('disk full');
        stored = next;
      },
    },
    journal: { record: (type, data) => journal.push({ type, data }) },
  };
  return {
    look: async () => await new WardenCiWaits(ports).look(),
    told,
    typed,
    claims,
    setReads: (reads: Readonly<Record<string, CiRunsRead | 'throws'>>) => {
      replaced = reads;
    },
    /** Forget the Warden's memory (a restart that lost it, a cache evicted). */
    forget: () => {
      stored = {};
    },
    journal,
    asked,
    stored: () => stored,
    types: () => journal.map(entry => entry.type),
  };
}

const running = (more: Partial<CiCheckTiming> = {}) =>
  check('integration', 'running', { createdAt: at(0), start: at(0), live: true, ...more });
const HUNG = { 'pr:7': read([running(), clock(25 * MIN)]) };

describe('a check that hung', () => {
  it('should tell the lead of the ferret holding the pull request at twice its usual time', async () => {
    // Arrange
    const w = world({ memory: encodeCiMemory({ history: USUAL, told: [] }), reads: HUNG });

    // Act
    await w.look();

    // Assert
    should(w.told).have.length(1);
    should(w.told[0]).eql({
      sessionId: 'worker',
      episode: ciEpisode(`hung|id:42#7|${SHA}|integration`),
      cause: {
        kind: 'ci_wait',
        why: { code: 'hung', check: 'integration', pr: 'https://github.com/o/r/pull/7', runMin: 25, usualMin: 10 },
      },
    });
    should(w.types()).eql(['fleet.warden_ci_told']);
  });

  it('should not tell a check one minute short of twice its usual time, or one with too few past runs', async () => {
    const early = world({
      memory: encodeCiMemory({ history: USUAL, told: [] }),
      reads: { 'pr:7': read([running(), clock(20 * MIN - 1)]) },
    });
    const green = world({ reads: HUNG });

    await early.look();
    await green.look();

    should(early.told).eql([]);
    should(green.told).eql([]);
  });

  it('should never tell a check that never ends twice: it is one episode per head and check, across a restart', async () => {
    // Arrange
    const w = world({ memory: encodeCiMemory({ history: USUAL, told: [] }), reads: HUNG });

    // Act
    await w.look();
    await w.look(); // a restart is a new service over the same stored memory: look() builds a fresh one each time
    await w.look();

    // Assert
    should(w.told).have.length(1);
  });

  it('should tell again for a new head of the same pull request', async () => {
    const w = world({ memory: encodeCiMemory({ history: USUAL, told: [] }), reads: HUNG });
    await w.look();
    const other = world({
      memory: w.stored(),
      mailbox: w.claims,
      reads: { 'pr:7': read([running(), clock(25 * MIN)], 'c'.repeat(40)) },
    });

    await other.look();

    should(other.told).have.length(1);
    should(other.told[0]?.episode).containEql('c'.repeat(40));
    should(other.stored().told).containEql(`hung|id:42#7|${'c'.repeat(40)}|integration`);
  });

  it('should never tell one head and check hung twice, even once its median moved and the cache was lost (r12 #1)', async () => {
    const first = world({ memory: encodeCiMemory({ history: USUAL, told: [] }), reads: HUNG });
    await first.look();
    // The median rises to an hour: at 30 minutes the run is no longer hung, and the episode is not "ended" anywhere.
    const slower = { 'h|o/r|integration': samples(60 * MIN, 60 * MIN, 60 * MIN, 60 * MIN, 60 * MIN) };
    const calm = world({
      memory: encodeCiMemory({ history: slower, told: [] }),
      mailbox: first.claims,
      reads: { 'pr:7': read([running(), clock(30 * MIN)]) },
    });
    await calm.look();
    // The same run reaches twice the NEW median: the same episode, refused by the Mailbox, whoever leads now.
    const later = world({
      fleet: [view('chief'), view('boss', { parent: 'chief', status: 'stopped' }), view('worker', { parent: 'boss' })],
      memory: encodeCiMemory({ history: slower, told: [] }),
      mailbox: first.claims,
      reads: { 'pr:7': read([running(), clock(125 * MIN)]) },
    });

    await later.look();

    should(first.told).have.length(1);
    should(calm.told).eql([]);
    should(later.told).eql([]);
    should(later.stored().told).eql([`hung|id:42#7|${SHA}|integration`]);
  });

  it('should try again next look when nothing was sent (no receipt, a refusal), remembering nothing of it', async () => {
    const refused = world({ memory: encodeCiMemory({ history: USUAL, told: [] }), reads: HUNG, outcome: 'later' });
    await refused.look();
    const retry = world({ memory: refused.stored(), reads: HUNG });

    await retry.look();

    should(refused.stored().told).eql([]);
    should(refused.types()).eql([]);
    should(retry.told).have.length(1);
    should(retry.stored().told).eql([`hung|id:42#7|${SHA}|integration`]);
  });

  it('should say a wait with no lead to tell in Activity once, and never put it anywhere else', async () => {
    const w = world({
      fleet: [view('worker')],
      memory: encodeCiMemory({ history: USUAL, told: [] }),
      reads: HUNG,
    });

    await w.look();
    await w.look();

    should(w.told).eql([]);
    should(w.types()).eql(['fleet.warden_ci_no_lead']);
  });

  it('should leave the pull request of an interactive, Warden-made or unknown ferret alone, and read nothing for it', async () => {
    const fleet = [
      view('boss'),
      view('chat', { parent: 'boss', mode: 'interactive' }),
      view('warden', { parent: 'boss', label: 'fleet-warden' }),
      view('helper', { parent: 'boss', lineage: true }),
    ];
    const w = world({
      fleet,
      pulls: [pull(1, 'chat'), pull(3, 'warden'), pull(4, 'helper'), pull(5, 'nobody')],
      memory: encodeCiMemory({ history: USUAL, told: [] }),
      reads: HUNG,
    });

    await w.look();

    should(w.asked).eql([]);
    should(w.told).eql([]);
  });
});

describe('a check that waits in a queue', () => {
  const queued = { 'pr:7': read([check('integration', 'queued', { createdAt: at(0) }), clock(20 * MIN)]) };

  it('should not nudge: the wait is noted, once, and nobody is told', async () => {
    const w = world({ memory: encodeCiMemory({ history: QUEUE, told: [] }), reads: queued });

    await w.look();
    await w.look();

    should(w.told).eql([]);
    should(w.types()).eql(['fleet.warden_ci_queued']);
    should(w.journal[0]?.data).containEql({ check: 'integration', minutes: 20, usualMinutes: 1 });
  });

  it('should say nothing for a queue inside its usual wait or for a check with no past runs', async () => {
    const quick = world({
      memory: encodeCiMemory({ history: QUEUE, told: [] }),
      reads: { 'pr:7': read([check('integration', 'queued', { createdAt: at(0) }), clock(10_000)]) },
    });
    const fresh = world({ reads: queued });

    await quick.look();
    await fresh.look();

    should(quick.journal).eql([]);
    should(fresh.journal).eql([]);
  });
});

describe('a broken base', () => {
  const failing = (...names: string[]) => read(names.map(name => check(name, 'failed')));
  const five = [7, 8, 9, 10, 11];
  const reads = (base: CiRunsRead): Options['reads'] => ({
    ...Object.fromEntries(five.map(number => [`pr:${number}`, failing('unit', 'lint')])),
    'branch:main': base,
  });
  const pulls = five.map(number => pull(number, number % 2 === 0 ? 'builder-a' : 'builder-b'));
  const fleet = [
    view('top'),
    view('lead', { parent: 'top' }),
    view('builder-a', { parent: 'lead' }),
    view('builder-b', { parent: 'lead' }),
  ];

  it('should tell the top lead once when five pull requests fail the same check as the base', async () => {
    // Arrange
    const w = world({
      fleet,
      pulls,
      reads: reads(read([check('unit', 'failed', { runId: 2, end: at(5 * MIN) }), check('lint', 'passed')], BASE_SHA)),
    });

    // Act
    await w.look();
    await w.look();

    // Assert
    should(w.told).have.length(1);
    should(w.told[0]?.sessionId).equal('lead');
    should(w.told[0]?.episode).equal(ciEpisode(`base|id:42|main|${BASE_SHA}|unit`));
    should(w.told[0]?.cause).eql({
      kind: 'ci_wait',
      why: { code: 'base_broken', check: 'unit', repo: 'o/r', base: 'main', since: at(5 * MIN) },
    });
    should(w.stored().told).eql([`base|id:42|main|${BASE_SHA}|unit`]);
  });

  it('should tell nobody when the base itself is green, or when fewer than three pull requests fail', async () => {
    const green = world({
      fleet,
      pulls,
      reads: reads(read([check('unit', 'passed'), check('lint', 'passed')], BASE_SHA)),
    });
    const few = world({
      fleet,
      pulls: pulls.slice(0, 2),
      reads: reads(read([check('unit', 'failed')], BASE_SHA)),
    });

    await green.look();
    await few.look();

    should(green.told).eql([]);
    should(few.told).eql([]);
    should(few.asked).not.containEql('branch:main');
  });

  it('should read a skipped or cancelled copy as no failure at all', async () => {
    const skipped = world({
      fleet,
      pulls,
      reads: {
        ...Object.fromEntries(
          five.map(number => [`pr:${number}`, read([check('unit', 'skipped'), check('lint', 'cancelled')])]),
        ),
        'branch:main': read([check('unit', 'failed')], BASE_SHA),
      },
    });

    await skipped.look();

    should(skipped.asked).not.containEql('branch:main');
    should(skipped.told).eql([]);
  });

  it("should say nothing of a check name with more than one run: Pulls' pick of one of them is not a broken base", async () => {
    const ambiguous = world({
      fleet,
      pulls,
      reads: {
        ...Object.fromEntries(five.map(number => [`pr:${number}`, read([check('unit', 'failed', { runs: 2 })])])),
        'branch:main': read([check('unit', 'failed', { runs: 2, runId: 2, end: at(5 * MIN) })], BASE_SHA),
      },
    });

    await ambiguous.look();

    should(ambiguous.asked).not.containEql('branch:main');
    should(ambiguous.told).eql([]);
  });

  it('should judge nothing when the base did not answer, and say it again once it does', async () => {
    const down = world({ fleet, pulls, reads: reads(UNKNOWN) });
    await down.look();
    const up = world({ fleet, pulls, memory: down.stored(), reads: reads(read([check('unit', 'failed')], BASE_SHA)) });

    await up.look();

    should(down.told).eql([]);
    should(up.told).have.length(1);
  });

  it('should judge nothing when the read of the base throws', async () => {
    const w = world({
      fleet,
      pulls,
      reads: { ...reads(UNKNOWN), 'branch:main': 'throws' },
    });

    await w.look();

    should(w.told).eql([]);
    should(w.asked).containEql('branch:main');
  });

  it('should skip a pull request whose base the board does not know', async () => {
    const unknownBase = world({
      fleet,
      pulls: pulls.map(each => ({ ...each, base: undefined })) as unknown as CiPull[],
      reads: reads(read([check('unit', 'failed')], BASE_SHA)),
    });

    await unknownBase.look();

    should(unknownBase.told).eql([]);
    should(unknownBase.asked).not.containEql('branch:main');
  });

  it('should say a base with no lead above its pull requests in Activity once, and tell no one', async () => {
    const w = world({
      fleet: [view('x1'), view('x2'), view('x3')],
      pulls: [pull(7, 'x1'), pull(8, 'x2'), pull(9, 'x3')],
      reads: {
        ...Object.fromEntries([7, 8, 9].map(n => [`pr:${n}`, failing('unit')])),
        'branch:main': read([check('unit', 'failed')], BASE_SHA),
      },
    });

    await w.look();
    await w.look();

    should(w.told).eql([]);
    should(w.types()).eql(['fleet.warden_ci_no_lead']);
  });

  it('should key the episode by the base head and the check, never by a pull request: the same words after the pull requests change', async () => {
    const first = world({ fleet, pulls, reads: reads(read([check('unit', 'failed')], BASE_SHA)) });
    await first.look();
    const other = world({
      fleet,
      pulls: [...pulls.slice(1), pull(12, 'builder-a')],
      memory: first.stored(),
      reads: { ...reads(read([check('unit', 'failed')], BASE_SHA)), 'pr:12': failing('unit', 'lint') },
    });

    await other.look();

    should(first.told).have.length(1);
    should(other.told).eql([]);
    should(first.stored().told).eql([`base|id:42|main|${BASE_SHA}|unit`]);
  });

  it('should speak through the lowest id under the top lead, whichever pull requests there are', async () => {
    const lines = [
      view('top'),
      view('zed', { parent: 'top' }),
      view('amy', { parent: 'top' }),
      view('builder-a', { parent: 'zed' }),
    ];
    const w = world({
      fleet: lines,
      pulls: pulls.map(each => ({ ...each, holder: 'builder-a' })),
      reads: reads(read([check('unit', 'failed')], BASE_SHA)),
    });

    await w.look();

    should(w.told.map(each => each.sessionId)).eql(['amy']);
  });

  it('should tell the first top lead only, once, when the pull requests are under two', async () => {
    const two = [view('top-b'), view('top-a'), view('a1', { parent: 'top-a' }), view('b1', { parent: 'top-b' })];
    const w = world({
      fleet: two,
      pulls: [pull(7, 'b1'), pull(8, 'a1'), pull(9, 'b1'), pull(10, 'a1')],
      reads: {
        ...Object.fromEntries([7, 8, 9, 10].map(n => [`pr:${n}`, failing('unit')])),
        'branch:main': read([check('unit', 'failed')], BASE_SHA),
      },
    });

    await w.look();
    await w.look();

    should(w.told.map(each => each.sessionId)).eql(['a1']);
  });

  it('should never tell one base head and check twice, whatever comes between; a new base head is a new episode', async () => {
    const broken = world({ fleet, pulls, reads: reads(read([check('unit', 'failed')], BASE_SHA)) });
    await broken.look();
    const green = world({
      fleet,
      pulls,
      mailbox: broken.claims,
      reads: reads(read([check('unit', 'passed')], BASE_SHA)),
    });
    await green.look();
    // Red again on the same base head, with the cache lost: the Mailbox refuses the episode.
    const again = world({
      fleet,
      pulls,
      mailbox: broken.claims,
      reads: reads(read([check('unit', 'failed')], BASE_SHA)),
    });
    await again.look();
    const moved = world({
      fleet,
      pulls,
      mailbox: broken.claims,
      reads: reads(read([check('unit', 'failed')], 'c'.repeat(40))),
    });
    await moved.look();

    should(broken.told).have.length(1);
    should(green.told).eql([]);
    should(again.told).eql([]);
    should(again.stored().told).eql([`base|id:42|main|${BASE_SHA}|unit`]);
    should(moved.told).have.length(1);
  });

  it('should try again when nothing was sent', async () => {
    const refused = world({ fleet, pulls, reads: reads(read([check('unit', 'failed')], BASE_SHA)), outcome: 'later' });
    await refused.look();
    const retry = world({
      fleet,
      pulls,
      memory: refused.stored(),
      reads: reads(read([check('unit', 'failed')], BASE_SHA)),
    });

    await retry.look();

    should(refused.stored().told ?? []).eql([]);
    should(retry.told).have.length(1);
  });
});

describe('what is not read is not judged', () => {
  const memory = encodeCiMemory({ history: USUAL, told: [] });

  it('should do nothing while the Warden is off, the roster is incomplete or the board cannot be read; an unreadable memory is an empty cache', async () => {
    const worlds = [
      world({ memory, reads: HUNG, enabled: false }),
      world({ memory, reads: HUNG, fleet: undefined }),
      world({ memory, reads: HUNG, pulls: undefined }),
    ];
    const blind = world({ memory, reads: { 'pr:7': read([]) }, readFails: true });

    for (const each of [...worlds, blind]) await each.look();

    for (const each of worlds) should(each.told).eql([]);
    should(blind.asked).eql(['pr:7']);
    should(blind.types()).eql([]);
  });

  it('should skip a pull request whose checks did not answer, or whose read threw, and keep its told episode', async () => {
    const kept = `hung|id:42#7|${SHA}|integration`;
    const w = world({
      pulls: [pull(7, 'worker'), pull(8, 'worker')],
      memory: encodeCiMemory({ history: USUAL, told: [kept] }),
      reads: { 'pr:7': UNKNOWN, 'pr:8': 'throws' },
    });

    await w.look();

    should(w.told).eql([]);
    should(w.stored().told).eql([kept]);
  });

  it('should say a failure to write down, and not throw', async () => {
    const w = world({ memory: encodeCiMemory({ history: USUAL, told: [] }), reads: HUNG, writeFails: true });

    await w.look();

    should(w.types()).containEql('fleet.warden_ci_wait_failed');
  });

  it('should read at most so many pull requests in one look', async () => {
    const many = Array.from({ length: CI_MAX_PULLS + 5 }, (_, i) => pull(i + 1, 'worker'));
    const w = world({ pulls: many, reads: {} });

    await w.look();

    should(w.asked).have.length(CI_MAX_PULLS);
  });

  it('should read the pull requests of working ferrets first at the cap: those of stopped ones fill what is left', async () => {
    const stoppedFirst = [
      ...Array.from({ length: 20 }, (_, i) => pull(i + 1, 'gone')),
      ...Array.from({ length: 20 }, (_, i) => pull(i + 21, 'worker')),
    ];
    const w = world({
      pulls: stoppedFirst,
      fleet: [view('boss'), view('worker', { parent: 'boss' }), view('gone', { parent: 'boss', status: 'stopped' })],
      reads: {},
    });

    await w.look();

    should(w.asked).have.length(CI_MAX_PULLS);
    should(w.asked.filter(key => Number(key.slice(3)) > 20)).have.length(20);
    should(w.asked).containEql('pr:10');
    should(w.asked).not.containEql('pr:11');
  });

  it('should learn what a good run takes from the passes it reads, and judge a hang only once it knows', async () => {
    const pass = (n: number) => check('integration', 'passed', { runMs: 10 * MIN, jobId: n, end: at(10 * MIN) });
    const hung = running({ jobId: 6 });
    const four = world({ reads: { 'pr:7': read([pass(1), pass(2), pass(3), pass(4), hung, clock(30 * MIN)]) } });
    const five = world({
      reads: { 'pr:7': read([pass(1), pass(2), pass(3), pass(4), pass(5), hung, clock(30 * MIN)]) },
    });

    await four.look();
    await five.look();

    should(four.told).eql([]);
    should(five.told).have.length(1);
    should(Object.keys(five.stored())).containEql('h|o/r|integration');
  });
});

describe('a conflict that stops CI', () => {
  type Pull = NonNullable<Extract<CiRunsRead, { kind: 'read' }>['pull']>;
  const answer = (pullFacts: Pull, checks: CiCheckTiming[] = [], sha = SHA): CiRunsRead => ({
    kind: 'read',
    sha,
    checks,
    pull: pullFacts,
  });
  const conflicting = (
    more: Partial<Pull> = {},
    checks: CiCheckTiming[] = [],
    sha = SHA,
  ): Record<string, CiRunsRead> => ({
    'pr:7': answer({ mergeState: 'dirty', base: 'main', seen: false, ...more }, checks, sha),
  });
  const KEY = `conflict|id:42#7|${SHA}`;
  const stopped = [view('boss'), view('worker', { parent: 'boss', status: 'stopped' })];

  it('should type the builder to merge the base within one look, once, under a stable id, and tell nobody else', async () => {
    const w = world({ reads: conflicting() });

    await w.look();
    await w.look();

    should(w.typed).have.length(1);
    should(w.typed[0]?.id).equal('worker');
    should(w.typed[0]?.message).containEql(
      'may conflict with its base branch, and no CI run has been seen for its head',
    );
    should(w.typed[0]?.message).containEql('gh pr view https://github.com/o/r/pull/7');
    should(w.typed[0]?.sendId).match(/^warden-ci-[0-9a-f]{64}$/u);
    should(w.told).eql([]);
    should(w.stored().told).eql([KEY]);
    should(w.types()).eql(['fleet.warden_ci_told']);
  });

  it('should name no base branch and no fact that can go stale: a late or stale copy tells the builder to read its pull request itself (r7 A)', async () => {
    const stale = world({ pulls: [pull(7, 'worker', { base: 'stale-board-copy' })], reads: conflicting() });
    const none = world({ reads: { 'pr:7': answer({ mergeState: 'dirty', seen: false }) } });

    await stale.look();
    await none.look();

    for (const told of [stale, none]) {
      const message = told.typed[0]?.message ?? '';
      should(message).not.containEql('main');
      should(message).not.containEql('stale-board-copy');
      should(message).not.containEql('From GitHub');
      should(message).containEql('baseRefName');
      should(message).containEql('Only if it still conflicts');
      should(message).containEql('If it no longer conflicts, do nothing');
    }
    should(stale.typed[0]?.message).equal(none.typed[0]?.message);
  });

  it('should not call a conflict one when mergeability is clean or unknown, or when any CI run has been seen, queued ones too', async () => {
    const reads = [
      conflicting({ mergeState: 'clean' }),
      conflicting({ mergeState: 'unknown' }),
      conflicting({ seen: true }),
      { 'pr:7': read([]) },
    ];
    for (const each of reads) {
      const w = world({ reads: each });
      await w.look();
      should(w.typed).eql([]);
      should(w.told).eql([]);
    }
  });

  it('should try again, and write nothing down, while a person holds the ferret or the message is refused', async () => {
    const held = world({ reads: conflicting(), typing: 'later' });
    await held.look();
    const retry = world({ reads: conflicting(), memory: held.stored() });

    await retry.look();

    should(held.typed).eql([]);
    should(held.stored().told ?? []).eql([]);
    should(retry.typed).have.length(1);
  });

  it('should type nothing when the owner does not let the Warden nudge alone', async () => {
    const w = world({ reads: conflicting(), mayNudge: false });

    await w.look();

    should(w.typed).eql([]);
    should(w.told).eql([]);
  });

  it('should tell once even when nothing can be written down: the Mailbox keeps the second notice out, not the memory', async () => {
    const builder = world({ reads: conflicting(), writeFails: true });
    const lead = world({ fleet: stopped, reads: conflicting(), writeFails: true });

    for (const each of [builder, lead]) {
      await each.look();
      await each.look();
    }

    should(builder.typed).have.length(1);
    should(lead.told).have.length(1);
    should(builder.types()).containEql('fleet.warden_ci_wait_failed');
  });

  it('should not tell the lead of an episode the builder was typed, even after the builder stopped and the daemon restarted', async () => {
    const builder = world({ reads: conflicting() });
    await builder.look();
    const afterRestart = world({ fleet: stopped, reads: conflicting(), memory: builder.stored() });

    await afterRestart.look();

    should(builder.typed).have.length(1);
    should(afterRestart.told).eql([]);
    should(afterRestart.typed).eql([]);
  });

  it('should not tell the lead of a conflict the builder was typed when the cache forgot it (r10 #3)', async () => {
    const builder = world({ reads: conflicting() });
    await builder.look();
    const w = world({ fleet: stopped, reads: conflicting(), memory: {}, mailbox: builder.claims });

    await w.look();

    should(w.told).eql([]);
    should(w.typed).eql([]);
    should(w.stored().told).eql([KEY]);
  });

  it('should tell the lead of a stopped builder that was never typed this episode', async () => {
    const w = world({ fleet: stopped, reads: conflicting() });

    await w.look();

    should(w.told).have.length(1);
  });

  it('should keep an episode while the pull request is not read, and when GitHub did not answer', async () => {
    const memory = encodeCiMemory({ history: {}, told: [KEY] });
    const silent = world({ memory, reads: { 'pr:7': UNKNOWN } });

    await silent.look();

    should(silent.stored().told).eql([KEY]);
  });

  it('should tell the lead, and type nobody, when the builder has stopped', async () => {
    const w = world({ fleet: stopped, reads: conflicting() });

    await w.look();
    await w.look();

    should(w.typed).eql([]);
    should(w.told).have.length(1);
    should(w.told[0]).eql({
      sessionId: 'worker',
      episode: ciEpisode(KEY),
      cause: { kind: 'ci_wait', why: { code: 'conflict', pr: 'https://github.com/o/r/pull/7', base: 'main' } },
    });
  });

  it('should tell a head once, in the look that read it: a retarget of the same head tells nothing more (r8 #1)', async () => {
    const w = world({ fleet: stopped, reads: conflicting() });
    await w.look();
    w.setReads(conflicting({ base: 'develop' }));
    const lost = world({ fleet: stopped, reads: conflicting({ base: 'develop' }), mailbox: w.claims });

    await w.look();
    await lost.look();

    should(w.told).have.length(1);
    should(lost.told).eql([]);
  });

  it('should not type a builder that resumed an episode its lead was told, whatever the Warden remembers (r9, r11 #1)', async () => {
    const w = world({ fleet: stopped, reads: conflicting() });
    await w.look();
    const resumed = world({ reads: conflicting(), memory: {}, mailbox: w.claims });

    await resumed.look();
    await resumed.look();

    should(w.told).have.length(1);
    should(resumed.told).eql([]);
    should(resumed.typed).eql([]);
  });

  it('should keep an episode told while its report waits or was delivered: only a dropped report is told again', async () => {
    const w = world({ fleet: stopped, reads: conflicting() });

    await w.look();
    await w.look();
    await w.look();

    should(w.told).have.length(1);
  });

  it('should tell one episode under ONE Mailbox episode, whichever route tells it: the builder typed, or the lead after the builder stopped', async () => {
    const typedOne = world({ reads: conflicting() });
    const toldOne = world({ fleet: stopped, reads: conflicting() });

    await typedOne.look();
    await toldOne.look();

    should(typedOne.typed[0]?.sendId).equal(ciSendId(KEY));
    should(typedOne.typed[0]?.episode).equal(ciEpisode(KEY));
    should(toldOne.told[0]?.episode).equal(ciEpisode(KEY));
    // Another head is another episode.
    const moved = world({ fleet: stopped, reads: conflicting({}, [], 'b'.repeat(40)) });
    await moved.look();
    should(moved.told[0]?.episode).not.equal(ciEpisode(KEY));
  });

  it("should word a stopped builder's conflict without a base the answer does not name", async () => {
    const w = world({
      fleet: stopped,
      reads: { 'pr:7': answer({ mergeState: 'dirty', seen: false }) },
    });

    await w.look();

    should(w.told[0]?.cause).eql({ kind: 'ci_wait', why: { code: 'conflict', pr: 'https://github.com/o/r/pull/7' } });
  });

  it('should say a stopped builder with no lead in Activity once, and tell nobody', async () => {
    const w = world({ fleet: [view('worker', { status: 'stopped' })], reads: conflicting() });

    await w.look();
    await w.look();

    should(w.told).eql([]);
    should(w.typed).eql([]);
    should(w.types()).eql(['fleet.warden_ci_no_lead']);
  });

  it('should leave the checks of an ended ferret alone: its pull request is judged for the conflict only', async () => {
    const w = world({
      fleet: stopped,
      memory: encodeCiMemory({ history: USUAL, told: [] }),
      reads: HUNG,
    });

    await w.look();

    should(w.told).eql([]);
    should(w.journal).eql([]);
  });
});

describe('the told list is a cache, never what keeps a notice from doubling (r10 #3, r11)', () => {
  const others = (count: number): string[] =>
    Array.from({ length: count }, (_, i) => `queued|id:42#${1000 + i}|${SHA}|x`);
  const conflicting: CiRunsRead = {
    kind: 'read',
    sha: SHA,
    checks: [],
    pull: { mergeState: 'dirty', base: 'main', seen: false },
  };

  it('should keep at most MAX_TOLD entries, the newest last', async () => {
    const w = world({
      memory: encodeCiMemory({ history: {}, told: others(MAX_TOLD) }),
      reads: { 'pr:7': conflicting },
    });

    await w.look();

    should(w.typed).have.length(1);
    should(w.stored().told).have.length(MAX_TOLD);
    should(w.stored().told?.at(-1)).equal(`conflict|id:42#7|${SHA}`);
  });

  it('should tell nobody again an episode the cache evicted: the Mailbox answers told, to the builder and to every lead', async () => {
    const first = world({ reads: { 'pr:7': conflicting } });
    await first.look();
    const flooded = encodeCiMemory({ history: {}, told: others(MAX_TOLD) });
    const builder = world({ memory: flooded, mailbox: first.claims, reads: { 'pr:7': conflicting } });
    const ancestor = world({
      fleet: [
        view('chief'),
        view('boss', { parent: 'chief', status: 'stopped' }),
        view('worker', { parent: 'boss', status: 'stopped' }),
      ],
      memory: flooded,
      mailbox: first.claims,
      reads: { 'pr:7': conflicting },
    });

    await builder.look();
    await ancestor.look();

    should(first.typed).have.length(1);
    should(builder.typed).eql([]);
    should(ancestor.told).eql([]);
    should(builder.stored().told?.at(-1)).equal(`conflict|id:42#7|${SHA}`);
  });
});

describe('a lead report is read again as the last step before it is sent (r14)', () => {
  const dirty: CiRunsRead = {
    kind: 'read',
    sha: SHA,
    checks: [],
    pull: { mergeState: 'dirty', base: 'main', seen: false },
  };
  const stopped = [view('boss'), view('worker', { parent: 'boss', status: 'stopped' })];

  it('should send nothing of a conflict fixed, retargeted, moved on or unread during the look, and tell it once it stands again', async () => {
    const gone: CiRunsRead[] = [
      { kind: 'read', sha: SHA, checks: [], pull: { mergeState: 'clean', base: 'main', seen: false } },
      { kind: 'read', sha: SHA, checks: [], pull: { mergeState: 'dirty', base: 'release/2', seen: false } },
      { kind: 'read', sha: 'c'.repeat(40), checks: [], pull: { mergeState: 'dirty', base: 'main', seen: false } },
      UNKNOWN,
    ];
    for (const then of gone) {
      const w = world({ fleet: stopped, reads: { 'pr:7': dirty }, readsThen: { 'pr:7': then } });
      await w.look();
      should(w.told).eql([]);
      should(w.claims.size).equal(0);
      should(w.stored().told ?? []).eql([]);
    }
    const stands = world({ fleet: stopped, reads: { 'pr:7': dirty }, readsThen: { 'pr:7': dirty } });
    await stands.look();
    should(stands.told).have.length(1);
  });

  it('should send nothing of a pull request that left the board during the look (r12 #2 within one look)', async () => {
    const w = world({ fleet: stopped, reads: { 'pr:7': dirty }, pullsThen: [] });

    await w.look();

    should(w.told).eql([]);
  });

  it('should send nothing of a hung check that ended or moved on during the look', async () => {
    const memory = encodeCiMemory({ history: USUAL, told: [] });
    const ended = world({
      memory,
      reads: HUNG,
      readsThen: { 'pr:7': read([check('integration', 'passed'), clock(26 * MIN)]) },
    });
    const moved = world({
      memory,
      reads: HUNG,
      readsThen: { 'pr:7': read([running(), clock(26 * MIN)], 'c'.repeat(40)) },
    });

    await ended.look();
    await moved.look();

    should(ended.told).eql([]);
    should(moved.told).eql([]);
  });

  it('should send nothing of a broken base that went green or moved on during the look', async () => {
    const five = [7, 8, 9, 10, 11];
    const fleet = [view('top'), view('lead', { parent: 'top' }), view('builder', { parent: 'lead' })];
    const pulls = five.map(number => pull(number, 'builder'));
    const reads = {
      ...Object.fromEntries(five.map(number => [`pr:${number}`, read([check('unit', 'failed')])])),
      'branch:main': read([check('unit', 'failed')], BASE_SHA),
    };
    const green = world({
      fleet,
      pulls,
      reads,
      readsThen: { 'branch:main': read([check('unit', 'passed')], BASE_SHA) },
    });
    const moved = world({
      fleet,
      pulls,
      reads,
      readsThen: { 'branch:main': read([check('unit', 'failed')], 'c'.repeat(40)) },
    });

    await green.look();
    await moved.look();

    should(green.told).eql([]);
    should(moved.told).eql([]);
  });
});
