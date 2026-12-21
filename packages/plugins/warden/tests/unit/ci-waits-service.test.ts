import { describe, it } from 'bun:test';
import should from 'should';
import type { CiCheckTiming, CiRunsRead, CiRunsTarget } from '@ferretry/plugin-pulls/contract';
import { MAX_TOLD, ciSendId, encodeCiMemory, type Sample } from '../../daemon/lib/ci-waits.ts';
import { CI_MAX_PULLS, WardenCiWaits, type CiPull, type CiWaitsPorts } from '../../daemon/lib/ci-waits-service.ts';
import type { LeadOutcome, LeadRequest } from '../../daemon/lib/lead-teller.ts';
import type { WardenSessionView } from '../../daemon/lib/types.ts';
import { session } from './sweep-harness.ts';
import { at, check, clock } from '../support/ci.ts';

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
  runs.map((run, i) => ({ id: `${i}.1`, run, queued: run, ended: i * 1000 }));
/** Five good integration runs of ten minutes and a quarter-minute queue. */
const USUAL = { 'h|o/r|integration': samples(10 * MIN, 10 * MIN, 10 * MIN, 10 * MIN, 10 * MIN) };
const QUEUE = {
  'h|o/r|integration': [1, 2, 3, 4, 5].map(i => ({ id: `${i}.1`, run: 10 * MIN, queued: 15_000, ended: i * 1000 })),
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
  /** The board was only part read: a pull request missing from it is not over. */
  readonly partial?: boolean;
  readonly reads?: Readonly<Record<string, CiRunsRead | 'throws'>>;
  readonly memory?: Readonly<Record<string, readonly string[]>>;
  readonly enabled?: boolean;
  readonly outcome?: LeadOutcome;
  readonly mayNudge?: boolean;
  readonly typing?: 'sent' | 'held' | 'refused' | 'unsure';
  /** What the builder's Mailbox says of an earlier send of the episode: true / 'throws', or false; absent: the port is not wired. */
  readonly builderTold?: boolean | 'throws';
  /** What the Mailbox of the leads above the builder says of an earlier send of the episode: by lead id (true / 'throws'), or false; absent: the port is not wired. */
  readonly leadTold?: Readonly<Record<string, boolean | 'throws'>>;
  /** The teller could not take an ended episode's rows out (one is still being delivered). */
  readonly endFails?: boolean | 'throws';
  readonly readFails?: boolean;
  readonly writeFails?: boolean;
}

/** A look over fakes for every port. `reads` is keyed `pr:<n>` and `branch:<name>`. */
function world(options: Options = {}) {
  let stored: Readonly<Record<string, readonly string[]>> = options.memory ?? {};
  const told: LeadRequest[] = [];
  const journal: { type: string; data: Readonly<Record<string, unknown>> }[] = [];
  const asked: string[] = [];
  /** The episodes the teller was told are over. */
  const ended: string[] = [];
  /** The leads whose Mailbox was asked, in order. */
  const leadAsked: string[] = [];
  /** The cause keys of lead reports the teller dropped at delivery. */
  const dropped = new Set<string>();
  let replaced: Readonly<Record<string, CiRunsRead | 'throws'>> | undefined;
  const typed: { id: string; message: string; sendId: string }[] = [];
  /** What the memory held at the instant a notice was handed to a recipient, builder or lead. */
  const storedWhenSent: (readonly string[])[] = [];
  const ports: CiWaitsPorts = {
    config: async () => ({ enabled: options.enabled ?? true, mayNudge: options.mayNudge ?? true }),
    fresh: async () => ('fleet' in options ? options.fleet : [view('boss'), view('worker', { parent: 'boss' })]),
    pulls: async () => {
      const listed = 'pulls' in options ? options.pulls : [pull(7, 'worker')];
      return listed === undefined ? undefined : { pulls: listed, complete: options.partial !== true };
    },
    ciRuns: async (_pull: CiPull, target: CiRunsTarget) => {
      const key = 'pr' in target ? `pr:${target.pr}` : `branch:${'branch' in target ? target.branch : ''}`;
      asked.push(key);
      const answer = (replaced ?? options.reads)?.[key] ?? UNKNOWN;
      if (answer === 'throws') throw new Error('network');
      return answer;
    },
    lead: async request => {
      told.push(request);
      storedWhenSent.push(stored.told ?? []);
      return options.outcome ?? 'pending';
    },
    reopen: async (_sessionId, causeKey) => dropped.delete(causeKey),
    end: async causeKey => {
      ended.push(causeKey);
      if (options.endFails === 'throws') throw new Error('unreadable');
      return options.endFails !== true;
    },
    builder: async (id, message, sendId) => {
      typed.push({ id, message, sendId });
      storedWhenSent.push(stored.told ?? []);
      return options.typing ?? 'sent';
    },
    ...(options.builderTold === undefined
      ? {}
      : {
          builderTold: async () => {
            if (options.builderTold === 'throws') throw new Error('unreadable');
            return options.builderTold === true;
          },
        }),
    ...(options.leadTold === undefined
      ? {}
      : {
          leadTold: async (lead: string) => {
            leadAsked.push(lead);
            const answer = options.leadTold?.[lead] ?? false;
            if (answer === 'throws') throw new Error('unreadable');
            return answer;
          },
        }),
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
    drop: (causeKey: string) => dropped.add(causeKey),
    setReads: (reads: Readonly<Record<string, CiRunsRead | 'throws'>>) => {
      replaced = reads;
    },
    storedWhenSent,
    ended,
    leadAsked,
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
      causeKey: `hung|o/r#7|${SHA}|integration`,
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
      reads: { 'pr:7': read([running(), clock(25 * MIN)], 'c'.repeat(40)) },
    });

    await other.look();

    should(other.told).have.length(1);
    should(other.told[0]?.causeKey).containEql('c'.repeat(40));
    should(other.stored().told).eql([`hung|o/r#7|${'c'.repeat(40)}|integration`]);
  });

  it('should forget an episode that is over, and tell it again if the head hangs again', async () => {
    const first = world({ memory: encodeCiMemory({ history: USUAL, told: [] }), reads: HUNG });
    await first.look();
    const done = world({
      memory: first.stored(),
      reads: { 'pr:7': read([running(), clock(MIN)]) },
    });
    await done.look();
    const again = world({ memory: done.stored(), reads: HUNG });

    await again.look();

    should(done.stored().told).eql([]);
    should(again.told).have.length(1);
  });

  it('should write a word down only after it was recorded: a telling that was not recorded is tried again', async () => {
    const refused = world({ memory: encodeCiMemory({ history: USUAL, told: [] }), reads: HUNG, outcome: 'unsent' });
    await refused.look();
    const retry = world({ memory: refused.stored(), reads: HUNG, outcome: 'pending' });

    await retry.look();

    should(refused.stored().told).eql([]);
    should(refused.types()).eql([]);
    should(retry.told).have.length(1);
    should(retry.stored().told).eql([`hung|o/r#7|${SHA}|integration`]);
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
    should(w.told[0]?.cause).eql({
      kind: 'ci_wait',
      why: { code: 'base_broken', check: 'unit', repo: 'o/r', base: 'main', since: at(5 * MIN) },
    });
    should(w.told[0]?.still).eql({
      kind: 'base',
      project: 'p',
      repo: { owner: 'o', name: 'r' },
      base: 'main',
      sha: BASE_SHA,
      check: 'unit',
    });
    should(w.stored().told).eql([`base|o/r|main|${BASE_SHA}|unit`]);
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

  it('should skip a pull request whose base the board does not know, and forget the episode once the base is green', async () => {
    const unknownBase = world({
      fleet,
      pulls: pulls.map(each => ({ ...each, base: undefined })) as unknown as CiPull[],
      reads: reads(read([check('unit', 'failed')], BASE_SHA)),
    });
    const broken = world({ fleet, pulls, reads: reads(read([check('unit', 'failed')], BASE_SHA)) });
    await broken.look();
    const fixed = world({
      fleet,
      pulls,
      memory: broken.stored(),
      reads: reads(read([check('unit', 'passed')], BASE_SHA)),
    });

    await unknownBase.look();
    await fixed.look();

    should(unknownBase.told).eql([]);
    should(fixed.told).eql([]);
    should(fixed.stored().told).eql([]);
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
    should(first.stored().told).eql([`base|o/r|main|${BASE_SHA}|unit`]);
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

  it('should end an episode only when that check is GREEN on a complete read: unread, failing, running, missing or on a newer head all keep it', async () => {
    const broken = world({ fleet, pulls, reads: reads(read([check('unit', 'failed')], BASE_SHA)) });
    await broken.look();
    const key = `base|o/r|main|${BASE_SHA}|unit`;
    const quiet = Object.fromEntries(five.map(n => [`pr:${n}`, read([check('lint', 'passed')])]));
    const silent = world({ fleet, pulls, memory: broken.stored(), reads: { ...quiet, 'branch:main': UNKNOWN } });
    await silent.look();
    const stillRed = world({
      fleet,
      pulls,
      memory: silent.stored(),
      reads: { ...quiet, 'branch:main': read([check('unit', 'failed')], BASE_SHA) },
    });
    await stillRed.look();
    const moved = world({
      fleet,
      pulls,
      memory: stillRed.stored(),
      reads: { ...quiet, 'branch:main': read([check('unit', 'failed')], 'c'.repeat(40)) },
    });
    await moved.look();
    const again = world({
      fleet,
      pulls,
      memory: broken.stored(),
      reads: { ...quiet, 'branch:main': read([check('unit', 'running'), check('lint', 'passed')], BASE_SHA) },
    });
    await again.look();
    const missing = world({
      fleet,
      pulls,
      memory: broken.stored(),
      reads: { ...quiet, 'branch:main': read([check('lint', 'passed')], BASE_SHA) },
    });
    await missing.look();
    const fixed = world({
      fleet,
      pulls,
      memory: broken.stored(),
      reads: { ...quiet, 'branch:main': read([check('unit', 'passed')], 'c'.repeat(40)) },
    });
    await fixed.look();
    const green = world({
      fleet,
      pulls,
      memory: broken.stored(),
      reads: { ...quiet, 'branch:main': read([check('unit', 'passed')], BASE_SHA) },
    });
    await green.look();

    should(silent.stored().told).eql([key]);
    should(stillRed.stored().told).eql([key]);
    should(moved.stored().told).eql([key]);
    should(again.stored().told).eql([key]);
    should(missing.stored().told).eql([key]);
    should(fixed.stored().told).eql([]);
    should(green.stored().told).eql([]);
    should(green.told).eql([]);
  });

  it('should keep the episode of a base whose pull requests are not read this look', async () => {
    const key = `base|o/r|elsewhere|${BASE_SHA}|unit`;
    const w = world({
      fleet,
      pulls,
      memory: encodeCiMemory({ history: {}, told: [key] }),
      reads: reads(read([check('unit', 'passed')], BASE_SHA)),
    });

    await w.look();

    should(w.stored().told).eql([key]);
  });

  it('should try again when the telling was not recorded', async () => {
    const refused = world({ fleet, pulls, reads: reads(read([check('unit', 'failed')], BASE_SHA)), outcome: 'unsent' });

    await refused.look();

    should(refused.told).have.length(1);
    should(refused.stored().told ?? []).eql([]);
  });
});

describe('what is not read is not judged', () => {
  const memory = encodeCiMemory({ history: USUAL, told: [] });

  it('should do nothing while the Warden is off, the roster is incomplete, the board or the memory cannot be read', async () => {
    const worlds = [
      world({ memory, reads: HUNG, enabled: false }),
      world({ memory, reads: HUNG, fleet: undefined }),
      world({ memory, reads: HUNG, pulls: undefined }),
      world({ memory, reads: HUNG, readFails: true }),
    ];

    for (const each of worlds) await each.look();

    for (const each of worlds) should(each.told).eql([]);
    should(worlds[3]?.types()).eql(['fleet.warden_ci_wait_failed']);
    should(worlds[3]?.asked).eql([]);
  });

  it('should skip a pull request whose checks did not answer, or whose read threw, and keep its told episode', async () => {
    const kept = `hung|o/r#7|${SHA}|integration`;
    const w = world({
      pulls: [pull(7, 'worker'), pull(8, 'worker')],
      memory: encodeCiMemory({ history: USUAL, told: [kept] }),
      reads: { 'pr:7': UNKNOWN, 'pr:8': 'throws' },
    });

    await w.look();

    should(w.told).eql([]);
    should(w.stored().told).eql([kept]);
  });

  it('should keep an episode of a pull request it did not look at this time, and end one that left the board', async () => {
    const elsewhere = `hung|o/r#99|${SHA}|integration`;
    const memory = encodeCiMemory({ history: USUAL, told: [elsewhere] });
    const cut = world({ memory, pulls: [pull(7, 'worker'), pull(99, 'someone')], reads: { 'pr:7': read([]) } });
    const partial = world({ memory, partial: true, reads: { 'pr:7': read([]) } });
    const gone = world({ memory, reads: { 'pr:7': read([]) } });

    for (const each of [cut, partial, gone]) await each.look();

    should(cut.stored().told).eql([elsewhere]);
    should(partial.stored().told).eql([elsewhere]);
    should(gone.stored().told).eql([]);
    should(gone.ended).eql([elsewhere]);
    should(cut.ended).eql([]);
  });

  it('should keep an ended episode until the teller has taken its rows out, and ask again next look', async () => {
    const elsewhere = `hung|o/r#99|${SHA}|integration`;
    const memory = encodeCiMemory({ history: USUAL, told: [elsewhere] });
    const stuck = world({ memory, reads: { 'pr:7': read([]) }, endFails: true });
    const broken = world({ memory, reads: { 'pr:7': read([]) }, endFails: 'throws' });

    await stuck.look();
    await broken.look();

    should(stuck.stored().told).eql([elsewhere]);
    should(stuck.ended).eql([elsewhere]);
    should(broken.stored().told).eql([elsewhere]);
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
  const KEY = `conflict|o/r#7|${SHA}`;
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
    const held = world({ reads: conflicting(), typing: 'held' });
    const refused = world({ reads: conflicting(), typing: 'refused' });

    await held.look();
    await held.look();
    await refused.look();

    should(held.typed).have.length(2);
    should(held.stored().told ?? []).eql([]);
    should(refused.stored().told ?? []).eql([]);
  });

  it('should type nothing when the owner does not let the Warden nudge alone', async () => {
    const w = world({ reads: conflicting(), mayNudge: false });

    await w.look();

    should(w.typed).eql([]);
    should(w.told).eql([]);
  });

  it('should write the episode down BEFORE it is typed or told, so a restart never tells a second recipient', async () => {
    const builder = world({ reads: conflicting() });
    const lead = world({ fleet: stopped, reads: conflicting() });

    await builder.look();
    await lead.look();

    should(builder.storedWhenSent).eql([[KEY]]);
    should(lead.storedWhenSent).eql([[KEY]]);
  });

  it('should send nothing when the episode cannot be written down, to the builder or to its lead', async () => {
    const builder = world({ reads: conflicting(), writeFails: true });
    const lead = world({ fleet: stopped, reads: conflicting(), writeFails: true });

    await builder.look();
    await lead.look();

    should(builder.typed).eql([]);
    should(lead.told).eql([]);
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

  it('should not tell the lead of a conflict the builder was typed when the told list forgot it (r10: evicted), nor when Mailbox cannot be read', async () => {
    for (const builderTold of [true, 'throws'] as const) {
      const w = world({ fleet: stopped, reads: conflicting(), memory: {}, builderTold });

      await w.look();

      should(w.told).eql([]);
      should(w.typed).eql([]);
      should(w.types()).containEql('fleet.warden_ci_unconfirmed');
      should(w.stored().told).eql([KEY]);
    }
  });

  it('should tell the lead of a stopped builder once Mailbox proves the builder was never typed this episode', async () => {
    const w = world({ fleet: stopped, reads: conflicting(), builderTold: false });

    await w.look();

    should(w.told).have.length(1);
  });

  it('should not type a builder again when its notice may still land and could not be taken back, and say so', async () => {
    const w = world({ reads: conflicting(), typing: 'unsure' });

    await w.look();
    await w.look();

    should(w.typed).have.length(1);
    should(w.stored().told).eql([KEY]);
    should(w.types()).eql(['fleet.warden_ci_unconfirmed']);
  });

  it('should end an episode only when GitHub says it is clean or CI began: an answer that is unknown keeps it', async () => {
    const memory = encodeCiMemory({ history: {}, told: [KEY] });
    const after = async (reads: Record<string, CiRunsRead>) => {
      const w = world({ memory, reads });
      await w.look();
      return w.stored().told;
    };

    should(await after(conflicting({ mergeState: 'unknown' }))).eql([KEY]);
    should(await after({ 'pr:7': read([]) })).eql([KEY]);
    should(await after(conflicting({ mergeState: 'unknown' }, [], 'c'.repeat(40)))).eql([KEY]);
    should(await after(conflicting({ mergeState: 'clean' }))).eql([]);
    should(await after(conflicting({ seen: true }))).eql([]);
    should(await after(conflicting({}, [], 'c'.repeat(40)))).eql([`conflict|o/r#7|${'c'.repeat(40)}`]);
  });

  it('should keep an episode while the pull request is not read, and when GitHub did not answer', async () => {
    const memory = encodeCiMemory({ history: {}, told: [KEY] });
    const silent = world({ memory, reads: { 'pr:7': UNKNOWN } });

    await silent.look();

    should(silent.stored().told).eql([KEY]);
  });

  it('should tell the lead, and type nobody, when the builder has stopped, with what must still be true when it is delivered', async () => {
    const w = world({ fleet: stopped, reads: conflicting() });

    await w.look();
    await w.look();

    should(w.typed).eql([]);
    should(w.told).have.length(1);
    should(w.told[0]).eql({
      sessionId: 'worker',
      causeKey: KEY,
      still: {
        kind: 'conflict',
        project: 'p',
        repo: { owner: 'o', name: 'r' },
        pr: 7,
        sha: SHA,
        holder: 'worker',
        base: 'main',
      },
      sendId: ciSendId(KEY),
      cause: { kind: 'ci_wait', why: { code: 'conflict', pr: 'https://github.com/o/r/pull/7', base: 'main' } },
    });
  });

  it('should tell the lead again, of the CURRENT conflict, when its report was dropped at delivery: told means delivered', async () => {
    // Retargeted to a second conflicting base on the same head before the drain.
    const retargeted = world({ fleet: stopped, reads: conflicting() });
    await retargeted.look();
    retargeted.drop(KEY);
    retargeted.setReads(conflicting({ base: 'develop' }));
    await retargeted.look();
    await retargeted.look();

    should(retargeted.told.map(request => request.still)).containDeep([{ base: 'main' }, { base: 'develop' }]);
    should(retargeted.told).have.length(2);
    should(retargeted.stored().told).eql([KEY]);
  });

  it('should tell the lead again when the drop was an unknown read at delivery, even after a restart', async () => {
    const first = world({ fleet: stopped, reads: conflicting() });
    await first.look();
    first.drop(KEY);
    const afterRestart = world({ fleet: stopped, reads: conflicting(), memory: first.stored() });
    afterRestart.drop(KEY);

    await afterRestart.look();

    should(afterRestart.told).have.length(1);
  });

  it('should type the builder that resumed before the drain, instead of the lead whose report was dropped', async () => {
    const w = world({ fleet: stopped, reads: conflicting() });
    await w.look();
    w.drop(KEY);
    const resumed = world({ reads: conflicting(), memory: w.stored() });
    resumed.drop(KEY);

    await resumed.look();
    await resumed.look();

    should(resumed.told).eql([]);
    should(resumed.typed).have.length(1);
  });

  it('should keep an episode told while its report waits or was delivered: only a dropped report is told again', async () => {
    const w = world({ fleet: stopped, reads: conflicting() });

    await w.look();
    await w.look();
    await w.look();

    should(w.told).have.length(1);
  });

  it('should tell one episode under ONE id, whichever route tells it: the builder typed, or the lead after the builder stopped', async () => {
    const typedOne = world({ reads: conflicting() });
    const toldOne = world({ fleet: stopped, reads: conflicting() });

    await typedOne.look();
    await toldOne.look();

    should(typedOne.typed[0]?.sendId).equal(ciSendId(KEY));
    should(toldOne.told[0]?.sendId).equal(ciSendId(KEY));
    // Another head is another episode, so another id.
    const moved = world({ fleet: stopped, reads: conflicting({}, [], 'b'.repeat(40)) });
    await moved.look();
    should(moved.told[0]?.sendId).not.equal(ciSendId(KEY));
  });

  it("should word a stopped builder's conflict without a base the answer does not name, and retry a telling that was not recorded", async () => {
    const w = world({
      fleet: stopped,
      reads: { 'pr:7': answer({ mergeState: 'dirty', seen: false }) },
      outcome: 'unsent',
    });

    await w.look();

    should(w.told[0]?.cause).eql({ kind: 'ci_wait', why: { code: 'conflict', pr: 'https://github.com/o/r/pull/7' } });
    should(w.stored().told ?? []).eql([]);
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

describe('a told episode lives as long as its episode (r11)', () => {
  const full = (count = MAX_TOLD): string[] => Array.from({ length: count }, (_, i) => `hung|o/r#${1000 + i}|${SHA}|x`);
  /** Pull requests of a ferret nobody watches: their episodes are open, and never read, so never over. */
  const unwatched = (count = MAX_TOLD): CiPull[] => Array.from({ length: count }, (_, i) => pull(1000 + i, 'nobody'));
  const conflicting = (sha = SHA): CiRunsRead => ({
    kind: 'read',
    sha,
    checks: [],
    pull: { mergeState: 'dirty', base: 'main', seen: false },
  });
  const stopped = [view('boss'), view('worker', { parent: 'boss', status: 'stopped' })];

  it('should refuse a NEW conflict when the open episodes fill the memory, say so once a look, and forget none', async () => {
    const w = world({
      pulls: [pull(7, 'worker'), pull(8, 'worker'), ...unwatched()],
      memory: encodeCiMemory({ history: {}, told: full() }),
      reads: { 'pr:7': conflicting(), 'pr:8': conflicting() },
    });

    await w.look();

    should(w.typed).eql([]);
    should(w.told).eql([]);
    should(w.stored().told).eql(full());
    should(w.journal.filter(entry => entry.type === 'fleet.warden_ci_refused')).have.length(1);
    should(w.journal[0]?.data).eql({ kind: 'conflict', open: MAX_TOLD });
  });

  it('should refuse a NEW hung check, and a NEW broken base, the same way', async () => {
    const hungWorld = world({
      pulls: [pull(7, 'worker'), ...unwatched()],
      memory: encodeCiMemory({ history: USUAL, told: full() }),
      reads: { 'pr:7': read([running(), clock(25 * MIN)]) },
    });
    const five = [7, 8, 9, 10, 11];
    const baseWorld = world({
      fleet: [view('top'), view('lead', { parent: 'top' }), view('builder', { parent: 'lead' })],
      pulls: [...five.map(number => pull(number, 'builder')), ...unwatched()],
      memory: encodeCiMemory({ history: {}, told: full() }),
      reads: {
        ...Object.fromEntries(five.map(number => [`pr:${number}`, read([check('unit', 'failed')])])),
        'branch:main': read([check('unit', 'failed')], BASE_SHA),
      },
    });

    await hungWorld.look();
    await baseWorld.look();

    should(hungWorld.told).eql([]);
    should(baseWorld.told).eql([]);
    should(hungWorld.journal.map(entry => entry.data.kind)).eql(['hung']);
    should(baseWorld.journal.map(entry => entry.data.kind)).eql(['base_broken']);
    should(hungWorld.stored().told).eql(full());
    should(baseWorld.stored().told).eql(full());
  });

  it('should tell a new episode once one has ended, and never before', async () => {
    const memory = encodeCiMemory({ history: {}, told: full(MAX_TOLD - 1) });
    const room = world({
      pulls: [pull(7, 'worker'), ...unwatched(MAX_TOLD - 1)],
      memory,
      reads: { 'pr:7': conflicting() },
    });

    await room.look();

    should(room.typed).have.length(1);
    should(room.stored().told).have.length(MAX_TOLD);
  });

  it('should keep a hung check told while its ferret is stopped, and read nothing of its checks', async () => {
    const key = `hung|o/r#7|${SHA}|integration`;
    const w = world({
      fleet: stopped,
      memory: encodeCiMemory({ history: USUAL, told: [key, `queued|o/r#7|${SHA}|lint`] }),
      reads: { 'pr:7': read([]) },
    });

    await w.look();

    should(w.stored().told).eql([key, `queued|o/r#7|${SHA}|lint`]);
    should(w.ended).eql([]);
  });

  it('should end a queued wait without asking the teller: nothing was told to a lead', async () => {
    const key = `queued|o/r#7|${SHA}|lint`;
    const w = world({ memory: encodeCiMemory({ history: USUAL, told: [key] }), reads: { 'pr:7': read([]) } });

    await w.look();

    should(w.stored().told).eql([]);
    should(w.ended).eql([]);
  });

  it('should end an episode of a base through any pull request of its repository once the check is green there', async () => {
    const key = `base|o/r|main|${BASE_SHA}|unit`;
    const memory = encodeCiMemory({ history: {}, told: [key] });
    const green = world({
      memory,
      reads: { 'pr:7': read([]), 'branch:main': read([check('unit', 'passed')], 'c'.repeat(40)) },
    });
    const red = world({
      memory,
      reads: { 'pr:7': read([]), 'branch:main': read([check('unit', 'failed')], BASE_SHA) },
    });
    const silent = world({ memory, reads: { 'pr:7': read([]), 'branch:main': UNKNOWN } });
    const nobody = world({
      memory,
      pulls: [pull(7, 'worker', { repo: { owner: 'x', name: 'y' } })],
      reads: { 'pr:7': read([]) },
    });

    for (const each of [green, red, silent, nobody]) await each.look();

    should(green.stored().told).eql([]);
    should(green.ended).eql([key]);
    should(red.stored().told).eql([key]);
    should(silent.stored().told).eql([key]);
    should(nobody.stored().told).eql([key]);
    should(nobody.asked).eql(['pr:7']);
  });

  it('should not type a builder that resumed an episode any lead above it may hold, and ask every one of them', async () => {
    const fleet = [view('chief'), view('boss', { parent: 'chief' }), view('worker', { parent: 'boss' })];
    const told = world({ fleet, reads: { 'pr:7': conflicting() }, leadTold: { chief: true } });
    const unreadable = world({ fleet, reads: { 'pr:7': conflicting() }, leadTold: { boss: 'throws' } });
    const never = world({ fleet, reads: { 'pr:7': conflicting() }, leadTold: {} });

    for (const each of [told, unreadable, never]) await each.look();

    should(told.typed).eql([]);
    should(told.leadAsked).eql(['boss', 'chief']);
    should(told.types()).eql(['fleet.warden_ci_unconfirmed']);
    should(told.stored().told).eql([`conflict|o/r#7|${SHA}`]);
    should(unreadable.typed).eql([]);
    should(never.typed).have.length(1);
    should(never.leadAsked).eql(['boss', 'chief']);
  });

  it('should not tell the next lead an episode ANY lead above the stopped builder may hold', async () => {
    const fleet = [
      view('chief'),
      view('boss', { parent: 'chief', status: 'stopped' }),
      view('worker', { parent: 'boss', status: 'stopped' }),
    ];
    const held = world({ fleet, reads: { 'pr:7': conflicting() }, leadTold: { boss: true } });
    const open = world({ fleet, reads: { 'pr:7': conflicting() }, leadTold: {} });

    await held.look();
    await open.look();

    should(held.told).eql([]);
    should(held.types()).eql(['fleet.warden_ci_unconfirmed']);
    should(open.told).have.length(1);
    should(open.told[0]?.sessionId).equal('worker');
  });

  it('should walk a line with a loop or a very long line only so far', async () => {
    const loop = [view('a', { parent: 'b' }), view('b', { parent: 'a' }), view('worker', { parent: 'a' })];
    const ids = Array.from({ length: 30 }, (_, i) => `l${i}`);
    const long = [
      ...ids.map((id, i) => view(id, i === ids.length - 1 ? {} : { parent: ids[i + 1] as string })),
      view('worker', { parent: 'l0' }),
    ];
    const looping = world({ fleet: loop, reads: { 'pr:7': conflicting() }, leadTold: {} });
    const tall = world({ fleet: long, reads: { 'pr:7': conflicting() }, leadTold: {} });

    await looping.look();
    await tall.look();

    should(looping.leadAsked).eql(['a', 'b']);
    should(tall.leadAsked).have.length(16);
  });
});
