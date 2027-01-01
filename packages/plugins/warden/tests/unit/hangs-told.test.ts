import { describe, it } from 'bun:test';
import should from 'should';
import {
  ChatLeads,
  HangsTold,
  WardenLeadTeller,
  hangIsOver,
  unflaggedHangs,
  type HangSigns,
  parseLeadToldMemory,
  type LeadOwnerNotice,
  type LeadRequest,
  type WardenAnomaly,
} from '../../daemon/lib/index.ts';
import { at, session } from './sweep-harness.ts';

/** One hang is one letter, whoever found it and whatever the Warden does to the ferret afterwards. */

const marks = () => {
  let stored: Readonly<Record<string, readonly string[]>> = {};
  const stands = new Map<string, boolean | 'unread'>();
  const turns = new Map<string, string>();
  let now = Date.parse('2026-12-18T18:00:00.000Z');
  /** The ferrets whose item the owner put away, or whose board cannot be read. */
  const away = new Map<string, 'closed' | 'unread'>();
  const ports = {
    itemOpen: async (ferret: string): Promise<boolean> => {
      if (away.get(ferret) === 'unread') throw new Error('not read');
      return !away.has(ferret);
    },
    memory: {
      read: async () => stored,
      write: async (told: typeof stored) => {
        stored = told;
      },
    },
    signs: async (ferret: string): Promise<HangSigns> => {
      const known = stands.get(ferret) ?? true;
      if (known === 'unread') throw new Error('not read');
      return { onLadder: false, runs: known, atRest: false, turn: turns.get(ferret) };
    },
    nowIso: () => new Date(now).toISOString(),
  };
  const pass = (minutes: number): void => {
    now += minutes * 60_000;
  };
  return {
    told: new HangsTold(ports),
    again: () => new HangsTold(ports),
    stands,
    turns,
    stored: () => stored,
    pass,
    away,
  };
};

describe('the mark of a hang that was told', () => {
  it('should stand until the hang is over, also over a restart and while that cannot be read', async () => {
    const m = marks();
    should(await m.told.told('kid')).be.false();
    await Promise.all([m.told.mark('kid'), m.told.mark('other'), m.told.mark('kid')]);
    await m.told.look();
    should(await m.again().told('kid')).be.true();
    m.stands.set('kid', 'unread');
    await m.told.look();
    should(await m.told.told('kid')).be.true();
    m.stands.set('kid', false);
    await m.told.look();
    should([await m.told.told('kid'), await m.told.told('other')]).eql([false, true]);
  });

  it('should alert the owner once for one hang, over a restart, a later word and an item put away, and anew for a new hang', async () => {
    const m = marks();
    const item = async (told = m.told, made = true): Promise<boolean> =>
      await told.item(
        'kid',
        async buzzes => buzzes,
        () => made,
      );
    await m.told.mark('kid');
    should([await item(m.told, false), await item()]).eql([true, true]);
    await m.told.mark('kid', 'seen');
    m.pass(60);
    should([await item(), await item(m.again()), await m.again().told('kid')]).eql([false, false, true]);
    m.stands.set('kid', false);
    await m.told.look();
    m.stands.set('kid', true);
    await m.told.mark('kid');
    should(await item()).be.true();
    await should(
      m.told.item(
        'kid',
        async () => await Promise.reject(new Error('disk full')),
        () => true,
      ),
    ).be.rejected();
    should(await item()).be.false();
  });

  it('should not alert for the item that takes the place of the sweep’s own, which did, also over a restart', async () => {
    for (const order of [['seen'], ['seen', 'told'], ['told', 'seen']] as const) {
      const m = marks();
      for (const by of order) await m.told.mark('kid', by);
      const again = m.again();
      await again.mark('kid');
      should(
        await again.item(
          'kid',
          async buzzes => buzzes,
          () => true,
        ),
      ).be.false();
      should(await again.told('kid')).be.true();
    }
  });

  it('should be one alert for ten ferrets that hang together, and one more for an item that comes after ten minutes', async () => {
    const m = marks();
    const kids = Array.from({ length: 10 }, (_, each) => `kid${String(each)}`);
    for (const kid of [...kids, 'late', 'later']) await m.told.mark(kid);
    const item = async (kid: string): Promise<boolean> =>
      await m.told.item(
        kid,
        async buzzes => buzzes,
        () => true,
      );
    should((await Promise.all(kids.map(item))).filter(Boolean)).have.length(1);
    m.pass(10);
    should(await item('late')).be.false();
    m.pass(1);
    should(await item('later')).be.true();
    // The owner put that one away, or nobody knows: the next one that hangs is heard, however soon it comes.
    for (const [kid, how] of [
      ['after', 'closed'],
      ['last', 'unread'],
    ] as const) {
      await m.told.mark(kid);
      for (const before of ['later', 'after']) m.away.set(before, how);
      should(await item(kid)).be.true();
    }
    // One that stood there quietly is not louder later on.
    m.pass(60);
    should(await item('late')).be.false();
  });

  it('should end only on life seen since, an end or another start, and never because nobody looked', () => {
    const mark = { at: at(-9), launch: '%1', wroteAt: at(-30), command: 'pid:7', clock: '' };
    const still: HangSigns = { onLadder: false, runs: true, atRest: false, launch: '%1', wroteAt: at(-30), turn: 'a' };
    const over = (now: Partial<HangSigns>, turnBefore?: string, of = mark): boolean =>
      hangIsOver(of, { ...still, ...now }, turnBefore);
    should([over({}), over({}, 'a')]).eql([false, false]);
    should(over({ launch: undefined, wroteAt: undefined, countedAt: undefined, turn: undefined }, 'a')).be.false();
    should(over({ countedAt: at(-20) })).be.false();
    should([over({ runs: false }), over({ atRest: true }), over({ launch: '%2' })]).eql([true, true, true]);
    // Frozen with no command under it and its clock standing still: a counter that rises is life.
    should(over({ countedAt: at(-1) }, undefined, { ...mark, command: '' })).be.true();
    should([over({ wroteAt: at(-29) }), over({ turn: 'b' }, 'a')]).eql([true, true]);
    // A command that ran already when it was marked is no life, whenever it is seen again; another one is.
    const runs = (command: string | undefined, seen: number) => over({ commandAt: at(seen), command });
    should([runs('pid:7', -1), runs('pid:8', -20)]).eql([false, false]);
    should(runs('pid:8', -1)).be.true();
    // That it ended after it was marked is no life either, nor is a clock that runs on: a thought can hang too. Tokens and words are.
    should([runs(undefined, -1), over({ commandAt: at(-3), countedAt: at(-2) })]).eql([false, false]);
    should([over({ commandAt: at(-3), tokensAt: at(-2) }), over({ commandAt: at(-3), wroteAt: at(-2) })]).eql([
      true,
      true,
    ]);
    // With none under it then, any command seen since is one.
    should(over({ commandAt: at(-1) }, undefined, { ...mark, command: '' })).be.true();
    // Under that same command the harness's clock goes on by itself; only tokens are life.
    should(over({ command: 'pid:7', commandAt: at(-1), countedAt: at(-1) })).be.false();
    should(over({ command: 'pid:7', commandAt: at(-1), countedAt: at(-1), tokensAt: at(-1) })).be.true();
    // A long thought: that clock ran as it was marked, so it is no life, with and without a restart between; tokens and words are.
    const thinks = { ...mark, command: '', clock: 'runs' };
    should([over({ countedAt: at(-1) }, undefined, thinks), over({ tokensAt: at(-1) }, undefined, thinks)]).eql([
      false,
      true,
    ]);
    should(over({ wroteAt: at(-1) }, undefined, thinks)).be.true();
    // What could not be read when it was marked is compared with the instant of the mark.
    const blind = { ...mark, launch: '', wroteAt: '' };
    should([over({}, undefined, blind), over({ wroteAt: at(-1) }, undefined, blind)]).eql([false, true]);
    // The ladder's own case stands whatever its key moved, also while the Warden stopped the ferret.
    should([over({ onLadder: true, atRest: true }), over({ onLadder: true, runs: false })]).eql([false, false]);
  });

  it('should keep that the clock ran as it was marked, and only with no command under it', async () => {
    const now = '2026-12-18T18:00:00.000Z';
    const clockOf = async (signs: Partial<HangSigns>): Promise<string | undefined> => {
      let stored: Readonly<Record<string, readonly string[]>> = {};
      const told = new HangsTold({
        memory: {
          read: async () => stored,
          write: async next => {
            stored = next;
          },
        },
        signs: async () => ({ onLadder: false, runs: true, atRest: false, ...signs }),
        itemOpen: async () => false,
        nowIso: () => now,
      });
      await told.mark('kid', 'seen');
      await told.mark('kid');
      should(stored.kid?.[1]).equal('told');
      return stored.kid?.[6];
    };
    should(await clockOf({ countedAt: '2026-12-18T17:59:30.000Z' })).equal('runs');
    should(await clockOf({ countedAt: '2026-12-18T17:50:00.000Z' })).equal('');
    should(await clockOf({ countedAt: now, command: 'pid:7' })).equal('');
    should(await clockOf({})).equal('');
  });

  it('should go with another turn, which has a name only as long as Ferretry runs', async () => {
    const m = marks();
    m.turns.set('kid', 'a');
    await m.told.mark('kid');
    await m.told.look();
    should(await m.told.stands('kid')).be.true();
    m.turns.set('kid', 'named anew after a restart');
    const after = m.again();
    await after.look();
    should(await after.stands('kid')).be.true();
    m.turns.set('kid', 'b');
    await after.look();
    should(await after.stands('kid')).be.false();
  });

  it('should tell the sweep’s own item from a word somebody has, and be dropped when nobody got it', async () => {
    const m = marks();
    await m.told.mark('kid', 'seen');
    should([await m.told.stands('kid'), await m.told.told('kid')]).eql([true, false]);
    await m.told.mark('kid');
    await m.told.mark('kid', 'seen');
    should([await m.told.stands('kid'), await m.told.told('kid')]).eql([true, true]);
    await m.told.drop('kid');
    should(await m.told.stands('kid')).be.false();
  });

  it('should name the owner’s items of a hang that has no flag now, but for what the ladder tells', () => {
    const notified = {
      'kid|warden:ask:agent_frozen': at(-9),
      'other|warden:ask:agent_frozen': at(-9),
      'kid|warden:ask:unattended_question': at(-9),
    };
    const flag = { sessionId: 'other', kind: 'agent_frozen' } as WardenAnomaly;
    const named = (state: object): readonly string[] =>
      unflaggedHangs({ notified, ...state }, [flag], Date.parse(at(0))).map(each => each.subject);
    should(named({})).eql(['kid|warden:ask:agent_frozen']);
    const row = { at: at(-9), launch: 'L', phase: 'pressed', episode: at(-9), told: true };
    should(named({ recoveryEpisodes: { kid: row } })).eql([]);
    should(unflaggedHangs({}, [], 0)).eql([]);
  });
});

describe('the teller and a hang that was told', () => {
  const rig = (led = true, note: () => 'created' | 'rejected' = () => 'created') => {
    const m = marks();
    let stored: unknown;
    let writeFails = false;
    const given: string[] = [];
    const latest: { notice: LeadOwnerNotice; message: string }[] = [];
    const base = session({ id: 'kid', status: 'running' as never, mode: 'auto' });
    const fleet = led
      ? [
          session({ id: 'boss', status: 'running' as never, mode: 'auto' }),
          { ...base, config: { ...base.config, parent: 'boss' } },
        ]
      : [base];
    const teller = new WardenLeadTeller({
      hangs: {
        told: async ferret => await m.told.told(ferret),
        mark: async ferret => await m.told.mark(ferret),
        drop: async ferret => await m.told.drop(ferret),
        latest: async (notice, message) => void latest.push({ notice, message }),
      },
      mask: async text => text,
      fleet: async () => fleet,
      nudge: async (_lead, message) => void given.push(message),
      noteOwner: async () => note(),
      memory: {
        read: async () => stored,
        write: async memory => {
          if (writeFails) throw new Error('disk full');
          stored = memory;
        },
      },
      journal: { record: () => undefined },
      nowMs: () => Date.parse('2026-12-18T18:00:00.000Z'),
    });
    const tell = async (causeKey: string, cause: object): Promise<string> =>
      await teller.tell({
        sessionId: 'kid',
        causeKey,
        cause: { kind: 'unanswered', stopped: false, ...cause },
      } as LeadRequest);
    return {
      m,
      teller,
      tell,
      given,
      latest,
      breaks: () => {
        writeFails = true;
      },
      stored: () => parseLeadToldMemory(stored),
    };
  };

  it('should send one letter for the sweep’s find, the Escape and a restart it may not do, and a new one for a new hang', async () => {
    const r = rig();
    should(await r.tell('frozen:1', { untouched: true })).equal('pending');
    await r.teller.reconcile();
    should(await r.tell('unanswered:1:words', { wordsUndelivered: true })).equal('already');
    should(await r.tell('unanswered:1:restart-refused', { restart: 'refused' })).equal('already');
    should(await r.tell('frozen:2', { untouched: true })).equal('already');
    await r.teller.reconcile();
    should(r.given).have.length(1);
    should(Object.keys(r.stored())).have.length(1);
    // The next step goes to the leads' posts; "did nothing to it" is never newer than that.
    should(r.latest.map(each => each.message.includes('pressed Escape'))).eql([true, false]);
    should(r.latest).have.length(2);
    // Whoever gets none of it read by a lead in its time: the same item as for the first step, with its alert, and it says why it is theirs.
    for (const { notice } of r.latest) {
      should(notice.ping).be.true();
      should(notice.why).containEql('no lead has helped it');
      should(notice.why).not.containEql('no live autonomous lead');
    }

    r.m.stands.set('kid', false);
    await r.m.told.look();
    should(await r.tell('frozen:3', { untouched: true })).equal('pending');
    await r.teller.reconcile();
    should(r.given).have.length(2);
  });

  it('should say once that the ferret is stopped, and how to start it again, also after the letter about the hang', async () => {
    for (const cause of [{ stopped: true }, { restart: 'stopped', restartWhy: 'the login is gone' }]) {
      const r = rig();
      await r.tell('frozen:1', { untouched: true });
      await r.teller.reconcile();
      should(await r.tell('unanswered:1:stopped', cause)).equal('pending');
      await r.teller.reconcile();
      should(await r.tell('unanswered:1:stopped', cause)).equal('already');
      await r.teller.reconcile();
      should(r.given).have.length(2);
      should(r.given[1]).match(/stopped/u);
      should(r.given[1]).containEql('fy resume kid');
    }
  });

  it('should tell the next step when the owner’s agenda refused the first', async () => {
    let refuses = true;
    const r = rig(false, () => (refuses ? 'rejected' : 'created'));
    await r.tell('frozen:1', { untouched: true });
    await r.teller.reconcile();
    should(await r.m.told.stands('kid')).be.false();
    refuses = false;
    should(await r.tell('unanswered:1:words', { wordsUndelivered: true })).equal('pending');
    await r.teller.reconcile();
    should(await r.m.told.told('kid')).be.true();
  });

  it('should send the words of the latest step when the letter still waits', async () => {
    const r = rig();
    await r.tell('frozen:1', { untouched: true });
    await r.tell('unanswered:1:words', { wordsUndelivered: true });
    await r.teller.reconcile();
    should(r.given).have.length(1);
    should(r.given[0]).containEql('The Warden pressed Escape');
  });

  it('should be asked again when the latest step could not be kept, and leave a loop its own reports', async () => {
    const r = rig();
    await r.tell('frozen:1', { untouched: true });
    should(await r.tell('nudge:1', { loop: true, nudgeUnproven: true })).equal('pending');
    r.breaks();
    should(await r.tell('unanswered:1:words', { wordsUndelivered: true })).equal('unsent');
  });
});

describe('the words of the latest step at the leads', () => {
  const MIN = 60_000;
  const rig = () => {
    let stored: Readonly<Record<string, readonly string[]>> = {};
    const view = (id: string, parent?: string) => {
      const base = session({ id, status: 'running' as never, mode: 'interactive' });
      return { ...base, config: { ...base.config, ...(parent === undefined ? {} : { parent }) } };
    };
    const w = { now: 1_000_000, sent: [] as string[], hung: [] as string[], takes: true };
    const leads = new ChatLeads({
      offline: async () => false,
      wardenOn: async () => true,
      fleet: async () => [view('top'), view('chat', 'top'), view('kid', 'chat'), view('other', 'chat')],
      rosterWhole: async () => true,
      held: () => false,
      send: async (lead, message) => {
        w.sent.push(`${lead}: ${message}`);
        return w.takes ? 'took' : 'no';
      },
      passive: async () => undefined,
      owner: async () => true,
      ownerHang: async notice => (w.hung.push(notice.subject), true),
      stillHangs: async () => true,
      leadSent: async () => undefined,
      mask: async text => text,
      memory: {
        read: async () => stored,
        write: async posts => {
          stored = posts;
        },
      },
      log: () => undefined,
      token: () => 'token',
      nowMs: () => w.now,
    });
    const minutes = async (count: number): Promise<void> => {
      for (let each = 0; each < count; each += 1) {
        w.now += MIN;
        await leads.look();
      }
    };
    return Object.assign(w, { leads, minutes });
  };
  const hang = (subject: string) => ({ sessionId: 'kid', sourceRef: 'r', subject, why: 'w' });

  it('should be read by the next lead and the owner, and never be typed to the lead that has the first', async () => {
    const w = rig();
    await w.leads.take({ lead: 'chat', message: 'kid: nothing done', id: 'a', hang: hang('first') });
    await w.leads.take({ lead: 'chat', message: 'other waits', id: 'b' });
    await w.minutes(1);
    await w.leads.latest(hang('second'), 'kid: Escape pressed');
    await w.minutes(30);
    should(w.sent.filter(each => each.startsWith('chat: '))).have.length(1);
    should(w.sent.filter(each => each.startsWith('top: '))).eql(['top: kid: Escape pressed']);
    should(w.hung).eql(['second']);
  });

  it('should take the place of the first before it was typed, and change no message Mailbox may know', async () => {
    const early = rig();
    await early.leads.take({ lead: 'chat', message: 'kid: nothing done', hang: hang('first') });
    await early.leads.latest(hang('second'), 'kid: Escape pressed');
    await early.minutes(1);
    should(early.sent).eql(['chat: kid: Escape pressed']);

    const tried = rig();
    tried.takes = false;
    await tried.leads.take({ lead: 'chat', message: 'kid: nothing done', hang: hang('first') });
    await tried.minutes(1);
    await tried.leads.latest(hang('second'), 'kid: Escape pressed');
    await tried.minutes(13);
    should([...new Set(tried.sent)]).eql(['chat: kid: nothing done', 'top: kid: Escape pressed']);
  });
});
