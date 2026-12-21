/**
 * ONE EPISODE, AT MOST ONE NOTICE — every reproduction of 4057's review rounds r6–r12, end to end through the REAL CI look
 * (`WardenCiWaits`), the REAL lead teller (`WardenLeadTeller.tellEpisode`) and the REAL builder sender, over a Mailbox that
 * keeps its episode contract (`MailboxCaller`'s `episode`: claimed before anything is committed, refused to ANY ferret after).
 *
 * Each scenario counts the messages the Mailbox committed per episode, across every ferret. With the claim switched off
 * (`new Mailbox(false)`, the Mailbox before this change) each of the duplicate scenarios tells twice: that is the red run.
 */
import { describe, it } from 'bun:test';
import should from 'should';
import type { CiRunsRead } from '@ferretry/plugin-pulls/contract';
import { builderSender } from '../../daemon/ci-waits.ts';
import { ciEpisode, encodeCiMemory, MAX_TOLD, type Sample } from '../../daemon/lib/ci-waits.ts';
import { WardenCiWaits, type CiPull } from '../../daemon/lib/ci-waits-service.ts';
import { parseLeadToldMemory, WardenLeadTeller, type LeadToldMemory } from '../../daemon/lib/lead-teller.ts';
import type { WardenSessionView } from '../../daemon/lib/types.ts';
import { asGithub, check, clock } from '../support/ci.ts';
import { session } from './sweep-harness.ts';

const MIN = 60_000;
const SHA = 'a'.repeat(40);
const CONFLICT = `conflict|id:42#7|${SHA}`;
const HUNG_KEY = `hung|id:42#7|${SHA}|integration`;

/** What the Mailbox does with the NEXT send it accepts for an episode (then it goes back to `commit`). */
type Fate =
  | 'commit' // committed and answered
  | 'queue' // committed as a waiting queue entry (a hold on the screen), answered `queued`
  | 'commit-error' // committed, then answered with an error (r10 #2)
  | 'claim-crash' // the claim is written, then the daemon dies before the send commits (a lost notice)
  | 'unconfirmed' // typed, not proven: an uncertain refusal, the claim stays
  | 'refuse-proven'; // refused before anything was committed, nothing of it held: the claim is given back

/** The Mailbox's own contract, as far as an episode goes (`packages/core/mailbox/daemon/mailbox-api.ts`). */
class Mailbox {
  /** Every message committed: to whom, under which id and episode. */
  readonly committed: { ferret: string; sendId: string; episode?: string; queued: boolean }[] = [];
  readonly claims = new Map<string, string>();
  readonly cancels: string[] = [];
  next: Fate = 'commit';

  /** `claims: false` is the Mailbox before the episode claim: each ferret's ledger is its only dedupe. */
  constructor(private readonly claiming = true) {}

  count(episode: string): number {
    return this.committed.filter(each => each.episode === episode).length;
  }

  readonly port = {
    send: async (
      ferret: string,
      caller: { readonly kind: string; readonly episode?: string },
      request: { readonly message: string; readonly sendId?: string },
    ) => {
      const sendId = request.sendId ?? 'minted';
      // A repeat of the same ferret and send id answers the first send.
      if (this.committed.some(each => each.ferret === ferret && each.sendId === sendId))
        return { ok: true as const, value: { ferret, disposition: 'delivered', sendId, fate: 'delivered' } };
      const episode = caller.episode;
      if (this.claiming && episode !== undefined) {
        if (this.claims.has(episode)) return { ok: false as const, error: { code: 'episode_told', message: 'told' } };
        this.claims.set(episode, ferret);
      }
      const fate = this.next;
      this.next = 'commit';
      if (fate === 'claim-crash') throw new Error('the daemon died');
      if (fate === 'refuse-proven') {
        if (episode !== undefined) this.claims.delete(episode);
        return { ok: false as const, error: { code: 'send_refused', message: 'not now' } };
      }
      this.committed.push({ ferret, sendId, queued: fate === 'queue', ...(episode === undefined ? {} : { episode }) });
      if (fate === 'commit-error') return { ok: false as const, error: { code: 'session_send_failed', message: 'x' } };
      if (fate === 'unconfirmed') return { ok: false as const, error: { code: 'send_unconfirmed', message: 'x' } };
      return {
        ok: true as const,
        value: { ferret, disposition: fate === 'queue' ? 'queued' : 'delivered', sendId, fate: 'accepted' },
      };
    },
    cancelQueued: async (_ferret: string, id: string) => {
      this.cancels.push(id);
      return { ok: false as const, error: { code: 'not_found', message: 'x' } };
    },
  };
}

const view = (id: string, parent?: string, status: 'running' | 'stopped' = 'running'): WardenSessionView => {
  const base = session({ id, status });
  return { ...base, config: { ...base.config, ...(parent === undefined ? {} : { parent }) } };
};

const samples = (run: number): readonly Sample[] =>
  [1, 2, 3, 4, 5].map(i => ({ id: `past-${i}.1`, run, queued: run, ended: i * 1000 }));

const pull = (number: number, holder = 'worker'): CiPull => ({
  holder,
  project: 'p',
  repo: { owner: 'o', name: 'r' },
  number,
  url: `https://github.com/o/r/pull/${number}`,
  base: 'main',
});

const dirty = (base = 'main'): CiRunsRead => ({
  kind: 'read',
  sha: SHA,
  checks: [],
  pull: { mergeState: 'dirty', base, seen: false },
});

/**
 * One machine: a fleet, a board, GitHub's answers, the Warden's two memories (each of which can be lost) and the Mailbox. `look`
 * builds the Warden afresh each time, as a restart does.
 */
function machine(mailbox = new Mailbox()) {
  const state = {
    fleet: [view('chief'), view('boss', 'chief'), view('worker', 'boss')],
    pulls: [pull(7)],
    reads: { 'pr:7': dirty() } as Record<string, CiRunsRead>,
    ciMemory: {} as Readonly<Record<string, readonly string[]>>,
    leadMemory: undefined as unknown,
    nowMs: Date.parse('2026-12-21T18:00:00.000Z'),
    held: false,
    /** Runs once, right after the first GitHub read of a look: the world changes while the look is under way. */
    duringLook: undefined as (() => void) | undefined,
    beforeLead: undefined as (() => void) | undefined,
  };
  const teller = () =>
    new WardenLeadTeller({
      fleet: async () => state.fleet,
      nudge: async () => {
        throw new Error('no CI notice goes through the outbox');
      },
      episodeNudge: async (lead, message, sendId, episode) => {
        const sent = await mailbox.port
          .send(lead, { kind: 'warden', episode }, { message, sendId })
          .catch(() => undefined);
        if (sent === undefined) return 'later';
        if (sent.ok) return 'sent';
        return sent.error.code === 'episode_told' ? 'told' : 'later';
      },
      mask: async text => text,
      noteOwner: async () => {
        throw new Error('a CI notice never reaches the owner');
      },
      memory: {
        read: async () => state.leadMemory,
        write: async (memory: LeadToldMemory) => {
          state.leadMemory = memory;
        },
      },
      journal: { record: () => undefined },
      nowMs: () => state.nowMs,
    });
  const look = async (): Promise<void> => {
    const lead = teller();
    await new WardenCiWaits({
      config: async () => ({ enabled: true, mayNudge: true }),
      fresh: async () => state.fleet,
      pulls: async () => ({ pulls: state.pulls, complete: true }),
      ciRuns: async (_pull, target) => {
        const answer = state.reads[
          'pr' in target ? `pr:${target.pr}` : 'branch' in target ? `branch:${target.branch}` : 'sha'
        ] ?? { kind: 'unknown', why: 'x' };
        const change = state.duringLook;
        state.duringLook = undefined;
        change?.();
        return asGithub(target, answer);
      },
      lead: async request => {
        const change = state.beforeLead;
        state.beforeLead = undefined;
        change?.();
        return await lead.tellEpisode(request);
      },
      builder: builderSender(mailbox.port as never, async () => (state.held ? 'a person' : undefined)),
      memory: {
        read: async () => state.ciMemory,
        write: async next => {
          state.ciMemory = next;
        },
      },
      journal: { record: () => undefined },
    }).look();
    // Whatever drain runs between looks delivers nothing of a CI episode.
    await lead.reconcile();
  };
  const set = (id: string, status: 'running' | 'stopped'): void => {
    state.fleet = state.fleet.map(each =>
      each.config.id === id ? { ...each, state: { ...each.state, status } } : each,
    ) as WardenSessionView[];
  };
  return {
    mailbox,
    state,
    look,
    stop: (id: string) => set(id, 'stopped'),
    resume: (id: string) => set(id, 'running'),
    /** A restart that lost the Warden's own memories, or a look that evicted them: nothing of correctness lives there. */
    loseMemory: () => {
      state.ciMemory = {};
      state.leadMemory = undefined;
    },
  };
}

describe('one episode is told at most once, to anyone, by the Mailbox (4057 r6–r12)', () => {
  it('r9, r10 #1: a builder typed, the Warden loses its memory, the builder stops: its lead is not told', async () => {
    const m = machine();
    await m.look();
    m.loseMemory();
    m.stop('worker');

    await m.look();
    await m.look();

    should(m.mailbox.committed.map(each => each.ferret)).eql(['worker']);
    should(m.mailbox.count(ciEpisode(CONFLICT))).equal(1);
  });

  it('r6 #3, r10 #2: a send that committed and then answered an error spends the episode: no other recipient is told', async () => {
    for (const fate of ['commit-error', 'unconfirmed'] as const) {
      const m = machine();
      m.mailbox.next = fate;
      await m.look();
      m.stop('worker');
      await m.look();
      m.stop('boss');
      await m.look();

      should(m.mailbox.count(ciEpisode(CONFLICT))).equal(1);
    }
  });

  it('r10 #2: a lead report that committed and answered an error is never told to the next lead when that lead stops', async () => {
    const m = machine();
    m.stop('worker');
    m.mailbox.next = 'commit-error';
    await m.look();
    m.stop('boss');
    m.loseMemory();

    await m.look();

    should(m.mailbox.committed.map(each => each.ferret)).eql(['boss']);
  });

  it('r10 #3, r11 #1: the lead is told, 200 other episodes evict the cache, the builder resumes: it is not typed', async () => {
    const m = machine();
    m.stop('worker');
    await m.look();
    m.state.ciMemory = encodeCiMemory({
      history: {},
      told: Array.from({ length: MAX_TOLD }, (_, i) => `queued|id:42#${1000 + i}|${SHA}|x`),
    });
    m.resume('worker');

    await m.look();

    should(m.mailbox.committed.map(each => each.ferret)).eql(['boss']);
  });

  it('r11 #2: a day later, the told lead stops and its ancestor is live: the ancestor is not told', async () => {
    const m = machine();
    m.stop('worker');
    await m.look();
    m.state.nowMs += 25 * 60 * MIN;
    m.stop('boss');
    m.loseMemory();

    await m.look();

    should(m.mailbox.committed.map(each => each.ferret)).eql(['boss']);
  });

  it('r12 #1: a hung check told, the median moves, the same run hangs again after the lead stopped: the ancestor is not told', async () => {
    const m = machine();
    const running = check('integration', 'running', { createdAt: clock(0).start, start: clock(0).start, live: true });
    m.state.reads = { 'pr:7': { kind: 'read', sha: SHA, checks: [running, clock(30 * MIN)] } };
    m.state.ciMemory = encodeCiMemory({ history: { 'h|o/r|integration': samples(10 * MIN) }, told: [] });
    await m.look();
    // The median rises to an hour: no verdict at 30 minutes, and nothing "ends" the episode.
    m.state.ciMemory = encodeCiMemory({ history: { 'h|o/r|integration': samples(60 * MIN) }, told: [] });
    await m.look();
    m.stop('boss');
    m.state.reads = { 'pr:7': { kind: 'read', sha: SHA, checks: [running, clock(125 * MIN)] } };

    await m.look();

    should(m.mailbox.committed.map(each => each.ferret)).eql(['boss']);
    should(m.mailbox.count(ciEpisode(HUNG_KEY))).equal(1);
  });

  it('r12 #2: a pull request that left the board is never reported later: nothing waits in an outbox', async () => {
    const m = machine();
    m.stop('worker');
    m.state.leadMemory = undefined;
    m.state.pulls = [];

    await m.look();
    await m.look();

    should(m.mailbox.committed).eql([]);
    should(Object.keys(parseLeadToldMemory(m.state.leadMemory))).eql([]);
  });

  it('r6 #2, r7: a builder notice that waits behind a hold is never taken back, and never sent again', async () => {
    const m = machine();
    m.mailbox.next = 'queue';
    await m.look();

    await m.look();
    m.loseMemory();
    await m.look();

    should(m.mailbox.committed).have.length(1);
    should(m.mailbox.committed[0]?.queued).be.true();
    should(m.mailbox.cancels).eql([]);
  });

  it('r8 #1: a retarget of the same head after the lead was told tells nothing more', async () => {
    const m = machine();
    m.stop('worker');
    await m.look();
    m.state.reads = { 'pr:7': dirty('release/2') };
    m.loseMemory();

    await m.look();

    should(m.mailbox.committed).have.length(1);
  });

  it('a crash between the claim and the commit loses the notice, and never doubles it (declared)', async () => {
    const m = machine();
    m.mailbox.next = 'claim-crash';
    await m.look();
    m.stop('worker');

    await m.look();

    should(m.mailbox.committed).eql([]);
  });

  it('a refusal the Mailbox proves committed nothing gives the episode back: the next recipient is told, once', async () => {
    const m = machine();
    m.mailbox.next = 'refuse-proven';
    await m.look();
    m.stop('worker');

    await m.look();
    await m.look();

    should(m.mailbox.committed.map(each => each.ferret)).eql(['boss']);
  });

  it('r13: one pull request reached under two spellings of its repository is one episode: one notice', async () => {
    const m = machine();
    m.state.fleet = [
      view('lead-a'),
      view('lead-b'),
      view('worker', 'lead-a', 'stopped'),
      view('other', 'lead-b', 'stopped'),
    ];
    m.state.pulls = [
      pull(7),
      { ...pull(7, 'other'), repo: { owner: 'O', name: 'R' }, url: 'https://github.com/O/R/pull/7' },
    ];

    await m.look();

    should(m.mailbox.committed).have.length(1);
    should(m.mailbox.committed[0]?.episode).equal(ciEpisode(CONFLICT));
  });

  it('r14: a conflict fixed while the look runs is never reported, and spends nothing', async () => {
    const m = machine();
    m.stop('worker');
    m.state.duringLook = () => {
      m.state.reads = {
        'pr:7': {
          kind: 'read',
          sha: 'c'.repeat(40),
          checks: [],
          pull: { mergeState: 'clean', base: 'main', seen: false },
        },
      };
    };

    await m.look();

    should(m.mailbox.committed).eql([]);
    should(m.mailbox.claims.size).equal(0);
  });

  it('r14: a pull request taken off the board while the look runs is never reported', async () => {
    const m = machine();
    m.stop('worker');
    m.state.duringLook = () => {
      m.state.pulls = [];
    };

    await m.look();

    should(m.mailbox.committed).eql([]);
  });

  it('a screen a person holds sends nothing and spends nothing: the next look tells the builder', async () => {
    const m = machine();
    m.state.held = true;
    await m.look();
    m.state.held = false;

    await m.look();

    should(m.mailbox.committed.map(each => each.ferret)).eql(['worker']);
  });
});

describe('a lead report about a run, a base or a holder that changed during the look is never sent (r15)', () => {
  it('should not commit a hung notice when the original attempt finished and a rerun just started', async () => {
    const m = machine();
    m.state.ciMemory = encodeCiMemory({ history: { 'h|o/r|integration': samples(10 * MIN) }, told: [] });
    m.state.reads['pr:7'] = {
      kind: 'read',
      sha: SHA,
      checks: [check('integration', 'running', { start: clock(0).start, live: true }), clock(25 * MIN)],
    };
    m.state.duringLook = () => {
      m.state.reads['pr:7'] = {
        kind: 'read',
        sha: SHA,
        checks: [check('integration', 'running', { attempt: 2, runs: 2, start: clock(25 * MIN).end }), clock(26 * MIN)],
      };
    };
    await m.look();
    should(m.mailbox.count(ciEpisode(HUNG_KEY))).equal(0);
  });

  it('should not commit a broken-base notice after all three qualifying PRs leave the board', async () => {
    const m = machine();
    m.state.pulls = [7, 8, 9].map(id => pull(id));
    const baseSha = 'b'.repeat(40);
    const failed = (sha: string): CiRunsRead => ({ kind: 'read', sha, checks: [check('unit', 'failed')] });
    m.state.reads = { 'pr:7': failed(SHA), 'pr:8': failed(SHA), 'pr:9': failed(SHA), 'branch:main': failed(baseSha) };
    m.state.duringLook = () => {
      m.state.pulls = [];
    };
    await m.look();
    should(m.mailbox.count(ciEpisode(`base|id:42|main|${baseSha}|unit`))).equal(0);
  });

  it('should not commit a conflict report about the former holder after the PR is reassigned to a running builder', async () => {
    const m = machine();
    m.stop('worker');
    m.state.fleet.push(view('new-builder', 'chief'));
    m.state.duringLook = () => {
      m.state.pulls = [pull(7, 'new-builder')];
    };
    await m.look();
    should(m.mailbox.count(ciEpisode(CONFLICT))).equal(0);
  });
});

describe('the last re-read also checks the base, the recipient and the holder (r16)', () => {
  const failed = (sha: string, base?: string): CiRunsRead => ({
    kind: 'read',
    sha,
    checks: [check('unit', 'failed')],
    ...(base === undefined ? {} : { pull: { mergeState: 'clean' as const, base, seen: true } }),
  });
  const BASE_SHA = 'b'.repeat(40);

  it('should not report a base broken after its failing pull requests were retargeted to another base during the look', async () => {
    const m = machine();
    m.state.pulls = [7, 8, 9].map(id => pull(id));
    m.state.reads = { 'pr:7': failed(SHA), 'pr:8': failed(SHA), 'pr:9': failed(SHA), 'branch:main': failed(BASE_SHA) };
    m.state.duringLook = () => {
      m.state.pulls = [7, 8, 9].map(id => ({ ...pull(id), base: 'release/2' }));
      m.state.reads = {
        'pr:7': failed(SHA, 'release/2'),
        'pr:8': failed(SHA, 'release/2'),
        'pr:9': failed(SHA, 'release/2'),
        'branch:main': failed(BASE_SHA),
      };
    };

    await m.look();

    should(m.mailbox.count(ciEpisode(`base|id:42|main|${BASE_SHA}|unit`))).equal(0);
  });

  it('should tell the top lead of the pull requests that still fail, never one whose only pull request left the board', async () => {
    const m = machine();
    m.state.fleet = [view('a-lead'), view('z-lead'), view('a-worker', 'a-lead'), view('z-worker', 'z-lead')];
    m.state.pulls = [pull(6, 'a-worker'), pull(7, 'z-worker'), pull(8, 'z-worker'), pull(9, 'z-worker')];
    m.state.reads = {
      'pr:6': failed(SHA),
      'pr:7': failed(SHA),
      'pr:8': failed(SHA),
      'pr:9': failed(SHA),
      'branch:main': failed(BASE_SHA),
    };
    m.state.duringLook = () => {
      m.state.pulls = [pull(7, 'z-worker'), pull(8, 'z-worker'), pull(9, 'z-worker')];
    };

    await m.look();
    await m.look();

    should(m.mailbox.committed.map(each => each.ferret)).eql(['z-lead']);
  });

  it('should not report a hung check after its holder stopped during the look', async () => {
    const m = machine();
    m.state.ciMemory = encodeCiMemory({ history: { 'h|o/r|integration': samples(10 * MIN) }, told: [] });
    m.state.reads = {
      'pr:7': {
        kind: 'read',
        sha: SHA,
        checks: [check('integration', 'running', { start: clock(0).start, live: true }), clock(25 * MIN)],
      },
    };
    m.state.duringLook = () => m.stop('worker');

    await m.look();

    should(m.mailbox.count(ciEpisode(HUNG_KEY))).equal(0);
  });
});

describe('a lead report is built again, whole, before it is sent, and anything changed sends nothing (the class)', () => {
  const BASE_SHA = 'b'.repeat(40);

  it('should not tell a conflict when the stopped builder was moved under another lead during the look', async () => {
    const m = machine();
    m.stop('worker');
    m.state.fleet.push(view('other-lead', 'chief'));
    m.state.duringLook = () => {
      m.state.fleet = m.state.fleet.map(each =>
        each.config.id === 'worker' ? { ...each, config: { ...each.config, parent: 'other-lead' } } : each,
      ) as WardenSessionView[];
    };

    await m.look();

    should(m.mailbox.count(ciEpisode(CONFLICT))).equal(0);
  });

  it('should not report a hung check after its pull request was retargeted to another base during the look', async () => {
    const m = machine();
    m.state.ciMemory = encodeCiMemory({ history: { 'h|o/r|integration': samples(10 * MIN) }, told: [] });
    m.state.reads = {
      'pr:7': {
        kind: 'read',
        sha: SHA,
        checks: [check('integration', 'running', { start: clock(0).start, live: true }), clock(25 * MIN)],
      },
    };
    m.state.duringLook = () => {
      m.state.pulls = [{ ...pull(7), base: 'release/2' }];
    };

    await m.look();

    should(m.mailbox.count(ciEpisode(HUNG_KEY))).equal(0);
  });

  it('should not report a broken base when its failing check was re-run on the same base head during the look', async () => {
    const m = machine();
    m.state.pulls = [7, 8, 9].map(id => pull(id));
    const failedPr: CiRunsRead = { kind: 'read', sha: SHA, checks: [check('unit', 'failed')] };
    const onBase = (runId: number): CiRunsRead => ({
      kind: 'read',
      sha: BASE_SHA,
      checks: [check('unit', 'failed', { runId, end: clock(runId * MIN).end })],
    });
    // The look reads run 1 on the base; every later read (the one just before the send) sees run 2.
    let baseReads = 0;
    m.state.reads = { 'pr:7': failedPr, 'pr:8': failedPr, 'pr:9': failedPr };
    Object.defineProperty(m.state.reads, 'branch:main', {
      enumerable: true,
      get: () => {
        baseReads += 1;
        return onBase(baseReads === 1 ? 1 : 2);
      },
    });

    await m.look();

    should(m.mailbox.count(ciEpisode(`base|id:42|main|${BASE_SHA}|unit`))).equal(0);
  });

  it('should still tell, once, a report nothing changed under (the control)', async () => {
    const m = machine();
    m.stop('worker');

    await m.look();
    await m.look();

    should(m.mailbox.committed.map(each => each.ferret)).eql(['boss']);
  });
});

describe('the rebuilt report also holds GitHub’s answer for each pull request and the usual time read afresh (r17)', () => {
  const BASE_SHA = 'b'.repeat(40);
  const open = { mergeState: 'clean' as const, base: 'main', open: true, seen: true };
  const running: CiRunsRead = {
    kind: 'read',
    sha: SHA,
    checks: [check('integration', 'running', { start: clock(0).start, live: true }), clock(25 * MIN)],
    pull: open,
  };
  const failed = (sha: string, runId: number, pr: object | undefined = open): CiRunsRead => ({
    kind: 'read',
    sha,
    checks: [check('unit', 'failed', { runId })],
    ...(pr === undefined ? {} : { pull: pr as typeof open }),
  });

  it('should not report a hung check whose pull request GitHub retargeted while the board still names the old base', async () => {
    const m = machine();
    m.state.ciMemory = encodeCiMemory({ history: { 'h|o/r|integration': samples(10 * MIN) }, told: [] });
    m.state.reads = { 'pr:7': running };
    m.state.duringLook = () => {
      m.state.reads['pr:7'] = { ...running, pull: { ...open, base: 'release/2' } };
    };

    await m.look();

    should(m.mailbox.count(ciEpisode(HUNG_KEY))).equal(0);
  });

  it('should not report a broken base after one of its failing pull requests got a new head and run', async () => {
    const m = machine();
    m.state.pulls = [7, 8, 9].map(id => pull(id));
    m.state.reads = {
      'pr:7': failed(SHA, 7),
      'pr:8': failed(SHA, 8),
      'pr:9': failed(SHA, 9),
      'branch:main': failed(BASE_SHA, 10, undefined),
    };
    m.state.duringLook = () => {
      m.state.reads['pr:7'] = failed('c'.repeat(40), 70);
    };

    await m.look();

    should(m.mailbox.count(ciEpisode(`base|id:42|main|${BASE_SHA}|unit`))).equal(0);
  });

  it('should not report a hung check after a newer run elsewhere in the repository moved its usual time', async () => {
    const history = samples(10 * MIN).map((sample, index) => (index < 3 ? sample : { ...sample, run: 60 * MIN }));
    const finished: CiRunsRead = {
      kind: 'read',
      sha: SHA,
      checks: [
        check('integration', 'passed', {
          runId: 100,
          start: clock(0).start,
          end: clock(60 * MIN).end,
          runMs: 60 * MIN,
        }),
      ],
    };
    const build = () => {
      const m = machine();
      m.state.pulls = [pull(6), pull(7)];
      m.state.ciMemory = encodeCiMemory({ history: { 'h|o/r|integration': history }, told: [] });
      m.state.reads = { 'pr:6': { kind: 'read', sha: SHA, checks: [] }, 'pr:7': running };
      return m;
    };
    // The control: with that run seen from the start, the check is not hung.
    const control = build();
    control.state.reads['pr:6'] = finished;
    await control.look();
    should(control.mailbox.count(ciEpisode(HUNG_KEY))).equal(0);

    const m = build();
    m.state.duringLook = () => {
      m.state.reads['pr:6'] = finished;
    };
    await m.look();

    should(m.mailbox.count(ciEpisode(HUNG_KEY))).equal(0);
  });

  it('should not count a pull request GitHub closed while the board still links it', async () => {
    const m = machine();
    m.state.pulls = [7, 8, 9].map(id => pull(id));
    m.state.reads = {
      'pr:7': failed(SHA, 7),
      'pr:8': failed(SHA, 8),
      'pr:9': failed(SHA, 9),
      'branch:main': failed(BASE_SHA, 10, undefined),
    };
    m.state.duringLook = () => {
      m.state.reads['pr:7'] = failed(SHA, 7, { ...open, open: false });
    };

    await m.look();

    should(m.mailbox.count(ciEpisode(`base|id:42|main|${BASE_SHA}|unit`))).equal(0);
  });

  it('should judge nothing of a pull request GitHub already calls closed', async () => {
    const m = machine();
    m.stop('worker');
    m.state.reads = {
      'pr:7': { kind: 'read', sha: SHA, checks: [], pull: { ...open, mergeState: 'dirty', seen: false, open: false } },
    };

    await m.look();

    should(m.mailbox.committed).eql([]);
  });
});

describe('the rebuilt report also holds which pull requests fail and the runs the usual time comes from (r18)', () => {
  const BASE_SHA = 'b'.repeat(40);
  const open = { mergeState: 'clean' as const, base: 'main', open: true, seen: true };

  it('should drop a broken-base report when another PR joins its failing set on the same run', async () => {
    const m = machine();
    const sha = (id: number) => id.toString(16).repeat(40);
    const read = (id: number, status: 'failed' | 'running'): CiRunsRead => ({
      kind: 'read',
      sha: sha(id),
      checks: [
        check('unit', status, {
          runId: id,
          start: clock(0).start,
          ...(status === 'failed' ? { end: clock(5 * MIN).end } : { live: true }),
        }),
      ],
      pull: open,
    });
    m.state.pulls = [7, 8, 9, 10].map(id => pull(id));
    m.state.reads = {
      'pr:7': read(7, 'failed'),
      'pr:8': read(8, 'failed'),
      'pr:9': read(9, 'failed'),
      'pr:10': read(10, 'running'),
      'branch:main': { kind: 'read', sha: BASE_SHA, checks: [check('unit', 'failed')] },
    };
    m.state.beforeLead = () => {
      m.state.reads['pr:10'] = read(10, 'failed');
    };

    await m.look();

    should(m.mailbox.count(ciEpisode(`base|id:42|main|${BASE_SHA}|unit`))).equal(0);
  });

  it('should drop a hung report when its required fifth passing sample comes from a different head and run', async () => {
    const m = machine();
    const passing = (sha: string, runId: number): CiRunsRead => ({
      kind: 'read',
      sha,
      checks: [
        check('integration', 'passed', {
          runId,
          start: clock(0).start,
          end: clock(10 * MIN).end,
          runMs: 10 * MIN,
        }),
      ],
      pull: open,
    });
    m.state.pulls = [pull(6), pull(7)];
    m.state.ciMemory = encodeCiMemory({ history: { 'h|o/r|integration': samples(10 * MIN).slice(0, 4) }, told: [] });
    m.state.reads = {
      'pr:6': passing('c'.repeat(40), 60),
      'pr:7': {
        kind: 'read',
        sha: SHA,
        checks: [check('integration', 'running', { start: clock(0).start, live: true }), clock(25 * MIN)],
        pull: open,
      },
    };
    m.state.beforeLead = () => {
      m.state.reads['pr:6'] = passing('d'.repeat(40), 61);
    };

    await m.look();

    should(m.mailbox.count(ciEpisode(HUNG_KEY))).equal(0);
  });
});

describe('the message itself is compared, byte for byte, before it is sent', () => {
  it('should not send a report whose words changed while every fact behind it stayed (the pull request link)', async () => {
    const m = machine();
    m.state.ciMemory = encodeCiMemory({ history: { 'h|o/r|integration': samples(10 * MIN) }, told: [] });
    m.state.reads = {
      'pr:7': {
        kind: 'read',
        sha: SHA,
        checks: [check('integration', 'running', { start: clock(0).start, live: true }), clock(25 * MIN)],
      },
    };
    m.state.duringLook = () => {
      m.state.pulls = [{ ...pull(7), url: 'https://github.com/O/R/pull/7' }];
    };

    await m.look();

    should(m.mailbox.count(ciEpisode(HUNG_KEY))).equal(0);
  });
});

describe('a past run GitHub corrects, and a repository renamed (r19)', () => {
  it('should drop a hung report when a run its usual time came from is reported again with another end', async () => {
    const passing = (duration: number): CiRunsRead => ({
      kind: 'read',
      sha: 'b'.repeat(40),
      checks: [
        check('integration', 'passed', {
          runId: 100,
          start: clock(0).start,
          end: clock(duration).end,
          runMs: duration,
        }),
      ],
    });
    const build = (cachedDuration: number) => {
      const m = machine();
      const history = samples(10 * MIN)
        .slice(0, 4)
        .map((sample, index) => (index < 2 ? sample : { ...sample, run: 60 * MIN }));
      m.state.ciMemory = encodeCiMemory({
        history: {
          'h|o/r|integration': [
            ...history,
            { id: '100.1', run: cachedDuration, queued: 0, ended: Date.parse(clock(cachedDuration).end ?? '') },
          ],
        },
        told: [],
      });
      m.state.pulls = [pull(6), pull(7)];
      m.state.reads = {
        'pr:6': passing(10 * MIN),
        'pr:7': {
          kind: 'read',
          sha: SHA,
          checks: [check('integration', 'running', { runId: 101, start: clock(0).start, live: true }), clock(25 * MIN)],
        },
      };
      return m;
    };
    // The control: with the corrected run read from the start, nothing is hung.
    const control = build(60 * MIN);
    control.state.reads['pr:6'] = passing(60 * MIN);
    await control.look();
    should(control.mailbox.committed).have.length(0);

    const m = build(10 * MIN);
    m.state.beforeLead = () => {
      m.state.reads['pr:6'] = passing(60 * MIN);
    };
    await m.look();

    should(m.mailbox.count(ciEpisode(HUNG_KEY))).equal(0);
  });

  it('should tell one conflict of one pull request and head once, after its repository was renamed', async () => {
    const m = machine();
    const read = dirty();
    const withId: CiRunsRead =
      read.kind === 'read' && read.pull !== undefined ? { ...read, pull: { ...read.pull, repoId: 42 } } : read;
    m.state.reads = { 'pr:7': withId };
    await m.look();
    should(m.mailbox.committed.map(row => row.ferret)).eql(['worker']);

    m.stop('worker');
    m.state.pulls = [{ ...pull(7), repo: { owner: 'o', name: 'renamed' }, url: 'https://github.com/o/renamed/pull/7' }];
    await m.look();

    should(m.mailbox.committed.map(row => row.ferret)).eql(['worker']);
  });
});

describe('one key per fact, and no sample of a run GitHub no longer calls a pass (r20)', () => {
  it('should drop a hung report when a run its usual time came from is no longer a pass', async () => {
    const sample = (status: 'passed' | 'failed'): CiRunsRead => ({
      kind: 'read',
      sha: 'b'.repeat(40),
      checks: [
        check('integration', status, { runId: 100, start: clock(0).start, end: clock(10 * MIN).end, runMs: 10 * MIN }),
      ],
    });
    const m = machine();
    m.state.ciMemory = encodeCiMemory({
      history: {
        'h|o/r|integration': [
          ...samples(10 * MIN).slice(0, 4),
          { id: '100.1', run: 10 * MIN, queued: 0, ended: Date.parse(clock(10 * MIN).end ?? '') },
        ],
      },
      told: [],
    });
    m.state.pulls = [pull(6), pull(7)];
    m.state.reads = {
      'pr:6': sample('passed'),
      'pr:7': {
        kind: 'read',
        sha: SHA,
        checks: [check('integration', 'running', { runId: 101, start: clock(0).start, live: true }), clock(25 * MIN)],
      },
    };
    m.state.beforeLead = () => {
      m.state.reads['pr:6'] = sample('failed');
    };

    await m.look();

    should(m.mailbox.committed).eql([]);
  });

  it('should judge nothing of an answer that names no repository id, so one conflict is never under two keys', async () => {
    const m = machine();
    const read = dirty();
    if (read.kind !== 'read' || read.pull === undefined) throw new Error('fixture');
    m.state.reads['pr:7'] = { ...read, pull: { ...read.pull, repoId: undefined } };
    await m.look();
    should(m.mailbox.committed).eql([]);

    m.stop('worker');
    m.state.reads['pr:7'] = { ...read, pull: { ...read.pull, repoId: 42 } };
    await m.look();
    await m.look();

    should(m.mailbox.committed.map(row => [row.ferret, row.episode])).eql([['boss', ciEpisode(CONFLICT)]]);
  });
});
