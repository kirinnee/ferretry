import { describe, expect, it } from 'bun:test';
import { EMPTY_AUTO_MOVE_MEMORY, loginYesKey, type AutoMoveMemory } from '../../daemon/lib/auto-move.ts';
import { bestKnown, nothingToGoBy, restedLeft } from '../../daemon/lib/auto-move-rested.ts';
import { WardenAutoMoveService } from '../../daemon/lib/auto-move-service.ts';
import { workingNearSubjects } from '../../daemon/lib/auto-move-working.ts';
import type { FleetCredentialView } from '../../daemon/lib/foreign-pack.ts';
import { askedForANumber, proposalKey, proposalWords } from '../../daemon/lib/move-proposal.ts';
import { DEFAULT_WARDEN_CONFIG, type WardenConfig } from '../../daemon/lib/protocol.ts';
import type { WardenSessionView } from '../../daemon/lib/types.ts';
import { credential, facts, runtime, tool } from '../support/pack.ts';

const NOW = Date.parse('2026-11-01T12:00:00.000Z');
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const iso = (ms: number): string => new Date(ms).toISOString();

const CONFIG: WardenConfig = {
  ...DEFAULT_WARDEN_CONFIG,
  autoMove: { ...DEFAULT_WARDEN_CONFIG.autoMove, enabled: true, when: ['rate_limited', 'login_ended'] },
};

/** A login as Logins lists it: `read` minutes ago it had used that much of its 5-hour window, which resets in `resetsIn` hours. */
interface Login {
  readonly used?: number;
  readonly read?: number;
  readonly resetsIn?: number;
  readonly word?: 'ready' | 'refresh_due' | 'needs_sign_in';
  readonly more?: Partial<FleetCredentialView>;
}
const login = (id: string, { used, read = 0, resetsIn = 3, word = 'ready', more = {} }: Login): FleetCredentialView =>
  credential(`claude-${id}-login`, {
    allowAutoMove: true,
    status: { word },
    usage: {
      fiveHour: used === undefined ? {} : { usedPercent: used, resetsAt: iso(NOW + resetsIn * HOUR) },
      weekly: {},
      ...(used === undefined ? {} : { at: iso(NOW - read * MINUTE) }),
    },
    ...more,
  });
/** Its short token has ended: the last number, if there was one, is `read` minutes old. */
const rested = (more: Login = {}): Login => ({ word: 'refresh_due', read: 9 * 60, ...more });

const view = (id: string, how: 'at-limit' | 'resting' | 'working', on = 'a'): WardenSessionView =>
  ({
    config: { id, mode: 'auto', agent: `claude-${on}-wrapper`, harness: 'claude', model: 'exact-model' },
    state: {
      status: how === 'at-limit' ? 'rate_limited' : 'running',
      turnState: how === 'working' ? 'working' : 'your-turn',
    },
    hasLiveMonitor: true,
  }) as WardenSessionView;

function world(logins: Readonly<Record<string, Login>>, first: Readonly<Record<string, Login>> = {}) {
  let brings = first;
  let known = logins;
  let clock = NOW;
  const read = () =>
    facts({
      now: iso(clock),
      runtimes: Object.keys(known).map(id => runtime(`claude-${id}`)),
      credentials: Object.entries(known).map(([id, each]) => login(id, each)),
      tools: [tool('claude', true)],
    });
  const moves: string[] = [];
  const asked: string[] = [];
  /** The ferrets whose lead was told something. */
  const told: string[] = [];
  const reasons: string[] = [];
  /** The questions of the Warden: each stands until it is taken back or answered. */
  const questions: { id: string; key: string; details: string; state: 'open' | 'gone' | 'no' }[] = [];
  /** What the owner does in the very moment a question is taken back. */
  let onTakeBack: (() => void) | undefined;
  /** What of the owner's is open on the ferret. */
  let hold: string | undefined;
  const numbers: (readonly string[])[] = [];
  const agents = new Map<string, string>();
  let ledger: unknown;
  const service = new WardenAutoMoveService({
    lead: async request => {
      told.push(request.sessionId);
      reasons.push(JSON.stringify(request.cause));
      return 'pending';
    },
    facts: async () => read(),
    launchOf: async () => ({ model: 'exact-model' }),
    ownerHold: async () => hold,
    after: () => () => undefined,
    refreshNumbers: async ids => {
      numbers.push(ids);
      known = { ...known, ...brings };
    },
    blockingJobs: async () => [],
    stopsJobs: () => false,
    stopJobs: async () => ({ stopped: [], survivors: [] }),
    move: async (id, request) => {
      moves.push(request.agent.replace(/^claude-|-wrapper$/gu, ''));
      agents.set(id, request.agent);
    },
    propose: async (proposal, because, reading, _standing, _ranOut, why) => {
      asked.push(proposal.sessionId);
      const { details = [] } = proposalWords(proposal, 'A ferret', because, reading, undefined, undefined, why);
      const id = `ask-${String(questions.length + 1)}`;
      questions.push({ id, key: proposalKey(proposal) ?? '', details: details.join('\n'), state: 'open' });
      return 'raised';
    },
    withdraw: async (_ferret, _from, askId) => {
      onTakeBack?.();
      for (const question of questions) if (question.id === askId && question.state === 'open') question.state = 'gone';
    },
    resume: async () => undefined,
    agentOf: async id => agents.get(id) ?? 'claude-a-wrapper',
    ledger: {
      read: async () => ledger ?? EMPTY_AUTO_MOVE_MEMORY,
      write: async memory => {
        ledger = memory;
      },
    },
    notifyOwner: async () => undefined,
    emit: async () => undefined,
    journal: { record: () => undefined },
    failed: async () => undefined,
    approvals: async (_ferret, from, _since, askId) => {
      const known = questions.filter(question => question.state !== 'gone' && (askId ?? question.id) === question.id);
      const [one] = known;
      const rejected = one?.state === 'no';
      return {
        open: known.filter(question => question.state === 'open').length,
        rejected,
        ...(one === undefined
          ? {}
          : {
              approval: {
                askId: one.id,
                raiseKey: one.key,
                at: iso(NOW),
                from,
                trigger: 'rate_limited' as const,
                ...(askedForANumber(one.details) ? { reading: 'no fresh reading' } : {}),
                ...(rejected ? { rejected: true as const, rejectedAt: iso(NOW) } : {}),
              },
            }),
      };
    },
  });
  return {
    moves,
    asked,
    told,
    reasons,
    numbers,
    questions,
    /** The owner approved the one question of a login that ended: its Yes holds for every ferret there. */
    approvedFor: (from: string, to: string, signIn: number) => {
      const known = (ledger ?? EMPTY_AUTO_MOVE_MEMORY) as AutoMoveMemory;
      const key = loginYesKey(`claude-${from}-wrapper`, `e${String(signIn)}`);
      ledger = { ...known, loginYes: { [key]: { to: `claude-${to}-wrapper`, at: iso(NOW) } } };
    },
    movedBefore: (id: string, times: readonly number[]) => {
      const known = (ledger ?? EMPTY_AUTO_MOVE_MEMORY) as AutoMoveMemory;
      ledger = {
        ...known,
        sessions: { ...known.sessions, [id]: { ...known.sessions[id], moves: times.map(iso) } },
      };
    },
    holds: (words: string | undefined) => {
      hold = words;
    },
    says: (word: 'no', when: 'now' | 'as it is taken back') => {
      const say = () => {
        for (const question of questions) question.state = word;
      };
      if (when === 'now') say();
      else onTakeBack = say;
    },
    /** What the next ask for numbers finds out. */
    willBring: (now: Readonly<Record<string, Login>>) => {
      brings = now;
    },
    becomes: (now: Readonly<Record<string, Login>>) => {
      known = { ...known, ...now };
    },
    look: async (views: readonly WardenSessionView[], nowMs = NOW) => {
      clock = nowMs;
      return await service.run({ fleet: views, config: CONFIG, nowMs });
    },
    atBreak: async (id: string) => {
      const [subject] = workingNearSubjects([view(id, 'working')], CONFIG, read());
      if (subject === undefined) throw new Error('its login is not nearly full');
      return await service.moveWorking(subject, CONFIG, NOW);
    },
  };
}

const FULL: Login = { used: 100 };

describe('what a rested login can still take', () => {
  const left = (each: Login) => {
    const known = facts({ runtimes: [runtime('claude-b')], credentials: [login('b', each)] });
    return restedLeft(known.runtimes[0]!, known);
  };

  it('should be what its last number left, a window that has reset since counted as empty', () => {
    expect(left(rested({ used: 40 }))).toBe(60);
    expect(left(rested({ used: 100, resetsIn: -1 }))).toBe(100);
    expect(left(rested())).toBe('never-read');
  });

  it('should be nothing for a login that is full, has a fresh number, has ended, or whose number is only late', () => {
    expect(left(rested({ used: 100 }))).toBeUndefined();
    expect(left(rested({ used: 40, read: 0 }))).toBeUndefined();
    expect(left({ used: 40, read: 9 * 60 })).toBeUndefined();
    expect(left({ word: 'needs_sign_in' })).toBeUndefined();
    const ended = { signIn: 1, reason: 'time_limit', since: iso(NOW - HOUR) };
    expect(left(rested({ used: 40, more: { ended } }))).toBeUndefined();
  });

  it('should come after every fresh number, and before a login nobody ever read', () => {
    const known = facts({
      runtimes: ['b', 'c', 'd', 'e'].map(id => runtime(`claude-${id}`)),
      credentials: [
        login('b', rested()),
        login('c', rested({ used: 10 })),
        login('d', { used: 90 }),
        login('e', { used: 5, read: 60 }),
      ],
    });
    const best = (...ids: readonly string[]) =>
      bestKnown(
        known.runtimes.filter(each => ids.includes(each.name.slice(-1))),
        known,
      ).map(each => each.name.slice(-1));
    expect(best('b', 'c', 'd', 'e')).toEqual(['d']);
    expect(best('b', 'c', 'e')).toEqual(['c']);
    expect(best('b', 'e')).toEqual(['b']);
    expect(best('e')).toEqual([]);
    expect(known.runtimes.map(each => nothingToGoBy(each, known) !== undefined)).toEqual([false, false, false, true]);
  });
});

describe('moving a ferret to a rested login', () => {
  it('should move one at its limit by itself, by the last number, and ask nobody', async () => {
    const w = world({ a: FULL, b: rested({ used: 40 }), c: rested({ used: 10 }), d: rested() });
    const result = await w.look([view('s1', 'at-limit')]);
    expect([w.moves, w.asked, [...result.moved]]).toEqual([['c'], [], ['s1']]);
    // Logins was asked first: a number that comes goes before.
    expect(w.numbers).toHaveLength(1);
  });

  it('should take a fresh number first, also one that the ask just brought', async () => {
    const w = world({ a: FULL, b: rested({ used: 1 }), c: { used: 70, read: 20 } }, { c: { used: 70 } });
    await w.look([view('s1', 'at-limit')]);
    expect(w.moves).toEqual(['c']);
  });

  it('should move one at its limit to a login that was never read when nothing else is known, and share out several', async () => {
    const w = world({ a: FULL, b: rested(), c: rested(), d: rested({ used: 100 }) });
    await w.look([view('s1', 'at-limit'), view('s2', 'at-limit')]);
    expect([w.moves.toSorted(), w.asked]).toEqual([['b', 'c'], []]);
  });

  it('should not wait for the hour in which Logins is not asked again', async () => {
    const w = world({ a: FULL, b: { used: 100 }, c: { used: 40, read: 60 } });
    await w.look([view('s1', 'at-limit')]);
    expect([w.moves, w.numbers.length]).toEqual([[], 1]);
    const later = world({ a: FULL, b: rested({ used: 20 }), c: rested({ used: 30 }) });
    await later.look([view('s1', 'at-limit')]);
    await later.look([view('s2', 'at-limit')], NOW + 10 * MINUTE);
    expect([later.moves, later.asked, later.numbers.length]).toEqual([['b', 'c'], [], 1]);
  });

  it('should let one ferret try a rested login first, and send the others when it was renewed', async () => {
    const w = world({ a: FULL, b: rested({ used: 20 }) });
    await w.look([view('s1', 'at-limit'), view('s2', 'at-limit')]);
    await w.look([view('s2', 'at-limit')], NOW + 2 * MINUTE);
    expect([w.moves, w.asked]).toEqual([['b'], []]);
    w.becomes({ b: { used: 21, read: -4 } });
    await w.look([view('s2', 'at-limit')], NOW + 4 * MINUTE);
    expect([w.moves, w.asked]).toEqual([['b', 'b'], []]);
  });

  it('should send nobody else for an hour to one the first ferret could not work on', async () => {
    const w = world({ a: FULL, b: rested({ used: 20 }), c: rested({ used: 70 }) });
    await w.look([view('s1', 'at-limit')]);
    await w.look([view('s2', 'at-limit')], NOW + 10 * MINUTE);
    expect([w.moves, w.asked, w.told]).toEqual([['b', 'c'], [], []]);
    await w.look([view('s3', 'at-limit')], NOW + 30 * MINUTE);
    expect([w.moves, w.asked, w.told]).toEqual([['b', 'c'], [], ['s3']]);
    // Never "no other login is set up": both are named, with what became of them.
    for (const name of ['claude-b', 'claude-c'])
      expect(w.reasons[0]).toContain(
        `${name} (a ferret was moved there within the last hour, and its sign-in was not renewed)`,
      );
    await w.look([view('s3', 'at-limit')], NOW + 61 * MINUTE);
    expect([w.moves, w.asked]).toEqual([['b', 'c', 'b'], []]);
  });

  it('should tell nobody "no login" meanwhile, also where the owner said Yes for the whole login', async () => {
    const ended = { signIn: 1, reason: 'time_limit', since: iso(NOW - HOUR) };
    const w = world({
      a: { word: 'needs_sign_in', more: { ended, signInCounter: 1 } },
      b: rested({ used: 10, more: { allowAutoMove: undefined } }),
    });
    w.approvedFor('a', 'b', 1);
    await w.look([view('s1', 'resting'), view('s2', 'resting')]);
    expect([w.moves, w.asked, w.told]).toEqual([['b'], [], []]);
    w.becomes({ b: { used: 11, read: -4, more: { allowAutoMove: undefined } } });
    await w.look([view('s1', 'resting', 'b'), view('s2', 'resting')], NOW + 4 * MINUTE);
    expect([w.moves, w.asked, w.told]).toEqual([['b', 'b'], [], []]);
  });

  it('should not take the first ferret leaving it, or being stopped, for a sign that the login works', async () => {
    const w = world({ a: FULL, b: rested({ used: 20 }) });
    await w.look([view('s1', 'at-limit')]);
    // It was moved on by hand, or stopped: no ferret stands there now.
    await w.look([view('s2', 'at-limit')], NOW + 3 * MINUTE);
    await w.look([view('s2', 'at-limit')], NOW + 20 * MINUTE);
    expect([w.moves, w.asked]).toEqual([['b'], []]);
  });

  it('should send the others at once when it was renewed late, and not after the hour', async () => {
    const w = world({ a: FULL, b: rested({ used: 20 }) });
    await w.look([view('s1', 'at-limit')]);
    await w.look([view('s2', 'at-limit')], NOW + 10 * MINUTE);
    expect(w.moves).toEqual(['b']);
    w.becomes({ b: { used: 21, read: -12 } });
    await w.look([view('s2', 'at-limit')], NOW + 12 * MINUTE);
    expect([w.moves, w.asked]).toEqual([['b', 'b'], []]);
  });

  it('should let the others of a login that ended wait for that first one too', async () => {
    const ended = { signIn: 1, reason: 'time_limit', since: iso(NOW - HOUR) };
    const w = world({ a: { word: 'needs_sign_in', more: { ended, signInCounter: 1 } }, b: rested({ used: 10 }) });
    await w.look([view('s1', 'resting'), view('s2', 'resting')]);
    expect([w.moves, w.asked]).toEqual([['b'], []]);
    w.becomes({ b: { used: 11, read: -4 } });
    await w.look([view('s1', 'resting', 'b'), view('s2', 'resting')], NOW + 4 * MINUTE);
    expect([w.moves, w.asked]).toEqual([['b', 'b'], []]);
  });

  it('should let one that is not cut yet, at rest or at work, go by a last number only', async () => {
    for (const how of ['resting', 'working'] as const) {
      const go = async (logins: Readonly<Record<string, Login>>) => {
        const w = world({ a: { used: 99 }, ...logins });
        if (how === 'resting') await w.look([view('s1', 'resting')]);
        else await w.atBreak('s1');
        return [w.moves, w.asked];
      };
      expect(await go({ b: rested({ used: 60 }), c: rested({ used: 20 }) })).toEqual([['c'], []]);
      expect(await go({ b: rested({ used: 5 }), c: { used: 50 } })).toEqual([['c'], []]);
      expect(await go({ b: rested({ used: 96 }) })).toEqual([[], []]);
      expect(await go({ b: rested() })).toEqual([[], []]);
    }
  });

  it('should still ask between logins that are not both allowed', async () => {
    const w = world({ a: FULL, b: rested({ used: 10, more: { allowAutoMove: undefined } }) });
    await w.look([view('s1', 'at-limit')]);
    expect([w.moves, w.asked]).toEqual([[], ['s1']]);
  });

  it('should go on to the next one, never back, when the first answer there shows that login full too', async () => {
    const w = world({ a: FULL, b: rested({ used: 10 }), c: rested({ used: 30 }) });
    await w.look([view('s1', 'at-limit')]);
    // It renewed the sign-in, and its answer brought the true number.
    w.becomes({ b: FULL });
    await w.look([view('s1', 'at-limit', 'b')], NOW + 10 * MINUTE);
    expect([w.moves, w.asked]).toEqual([['b', 'c'], []]);
    w.becomes({ c: FULL });
    await w.look([view('s1', 'at-limit', 'c')], NOW + 20 * MINUTE);
    expect([w.moves, w.asked]).toEqual([['b', 'c'], []]);
  });

  it('should leave one whose new login could not be renewed in peace, and take it back when its own login has reset', async () => {
    const w = world({ a: FULL, b: rested({ used: 10 }) });
    await w.look([view('s1', 'at-limit')]);
    const ended = { signIn: 1, reason: 'refresh_expired', since: iso(NOW) };
    w.becomes({ b: { word: 'needs_sign_in', more: { ended, signInCounter: 1 } } });
    await w.look([view('s1', 'resting', 'b')], NOW + 2 * MINUTE);
    expect([w.moves, w.asked]).toEqual([['b'], []]);
    // Three hours later its first login's window has reset, and that login has rested too.
    w.becomes({ a: rested({ used: 100, read: 0 }) });
    await w.look([view('s1', 'resting', 'b')], NOW + 3 * HOUR + MINUTE);
    expect([w.moves, w.asked]).toEqual([['b', 'a'], []]);
  });

  it('should go on to the next login when the first one could not be renewed', async () => {
    const w = world({ a: FULL, b: rested({ used: 10 }), c: rested({ used: 30 }) });
    await w.look([view('s1', 'at-limit')]);
    const ended = { signIn: 1, reason: 'refresh_expired', since: iso(NOW) };
    w.becomes({ b: { word: 'needs_sign_in', more: { ended, signInCounter: 1 } } });
    await w.look([view('s1', 'resting', 'b')], NOW + 2 * MINUTE);
    expect([w.moves, w.asked]).toEqual([['b', 'c'], []]);
  });

  describe('when it was asked about for want of a number', () => {
    /** Its one other login is in use elsewhere: its number is late, and an ask brings none. */
    const asksFirst = async () => {
      const w = world({ a: FULL, b: { used: 10, read: 20 } });
      await w.look([view('s1', 'at-limit')]);
      expect([w.moves, w.questions.map(question => question.state)]).toEqual([[], ['open']]);
      return w;
    };

    it('should take the question back and move it as soon as a number is there, or the login has rested', async () => {
      for (const b of [{ used: 10 }, rested({ used: 10 })]) {
        const w = await asksFirst();
        w.becomes({ b });
        await w.look([view('s1', 'at-limit')], NOW + 1_000);
        expect([w.moves, w.questions.map(question => question.state)]).toEqual([['b'], ['gone']]);
      }
    });

    it('should ask for the numbers again after the hour, and move it by what they say', async () => {
      const w = await asksFirst();
      w.willBring({ b: { used: 10, read: -61 } });
      await w.look([view('s1', 'at-limit')], NOW + 30 * MINUTE);
      expect([w.moves, w.numbers.length]).toEqual([[], 1]);
      await w.look([view('s1', 'at-limit')], NOW + 61 * MINUTE);
      expect([w.moves, w.numbers.length]).toEqual([['b'], 2]);
      expect(w.questions.map(question => question.state)).toEqual(['gone']);
    });

    it('should let it stand while nothing can take the ferret, and never ask twice', async () => {
      const w = await asksFirst();
      await w.look([view('s1', 'at-limit')], NOW + 2 * MINUTE);
      w.becomes({ b: { used: 100 } });
      await w.look([view('s1', 'at-limit')], NOW + 4 * MINUTE);
      expect([w.moves, w.questions.map(question => question.state)]).toEqual([[], ['open']]);
    });

    it('should let it stand while a page waits for the owner, whose Approve still moves the ferret', async () => {
      const w = await asksFirst();
      w.becomes({ b: { used: 10 } });
      w.holds('it handed its browser to the owner, who has not given it back');
      await w.look([view('s1', 'at-limit')], NOW + 1_000);
      expect([w.moves, w.questions.map(question => question.state)]).toEqual([[], ['open']]);
      w.holds(undefined);
      await w.look([view('s1', 'at-limit')], NOW + 2_000);
      expect([w.moves, w.questions.map(question => question.state)]).toEqual([['b'], ['gone']]);
    });

    it('should let it stand while the moves of the hour are used up', async () => {
      const w = await asksFirst();
      w.movedBefore('s1', [NOW - 50 * MINUTE, NOW - 40 * MINUTE, NOW - 30 * MINUTE]);
      w.becomes({ b: { used: 10 } });
      await w.look([view('s1', 'at-limit')], NOW + 1_000);
      expect([w.moves, w.questions.map(question => question.state)]).toEqual([[], ['open']]);
      w.becomes({ b: { used: 10, read: -11 } });
      await w.look([view('s1', 'at-limit')], NOW + 11 * MINUTE);
      expect([w.moves, w.questions.map(question => question.state)]).toEqual([['b'], ['gone']]);
    });

    it('should keep the No of the owner, also one given in that very moment', async () => {
      for (const when of ['now', 'as it is taken back'] as const) {
        const w = await asksFirst();
        w.says('no', when);
        w.becomes({ b: { used: 10 } });
        await w.look([view('s1', 'at-limit')], NOW + 1_000);
        await w.look([view('s1', 'at-limit')], NOW + 2_000);
        expect([w.moves, w.questions.map(question => question.state)]).toEqual([[], ['no']]);
      }
    });

    it('should leave a question that was asked for another reason', async () => {
      const w = world({ a: FULL, b: { used: 10, more: { allowAutoMove: undefined } } });
      await w.look([view('s1', 'at-limit')]);
      w.becomes({ b: { used: 10 } });
      await w.look([view('s1', 'at-limit')], NOW + 1_000);
      expect([w.moves, w.questions.map(question => question.state)]).toEqual([[], ['open']]);
    });
  });

  it('should move one off a login that ended the same way', async () => {
    const ended = { signIn: 1, reason: 'time_limit', since: iso(NOW - HOUR) };
    const w = world({ a: { word: 'needs_sign_in', more: { ended, signInCounter: 1 } }, b: rested({ used: 10 }) });
    await w.look([view('s1', 'resting')]);
    expect([w.moves, w.asked]).toEqual([['b'], []]);
  });
});
