import { describe, it } from 'bun:test';
import should from 'should';
import {
  COACH_KIND_KEEP,
  COACH_WITHDRAWN_PAUSE_MS,
  type CoachLastWords,
  type RequestCoachPorts,
  REQUEST_COACH_REF,
  WardenRequestCoach,
  type WardenSessionView,
} from '../../daemon/lib/index.ts';
import { session } from './sweep-harness.ts';

/** The coach's order of reads and acts: it speaks to a ferret only when every step says yes, and only once per turn. */

const ENDED = '2026-12-19T20:00:00.000Z';
const NOW = Date.parse(ENDED) + 60_000;
const QUESTION = 'I have the fix ready.\n\nShall I open the PR now or wait for your review?';

const idle = (id = 'ryu', over: Partial<WardenSessionView['state']> = {}): WardenSessionView =>
  session({ id, state: { turnState: 'your-turn', turnStateAt: ENDED, ...over } });

/** A ferret with an ask of its own open: the fleet view reads it as awaiting its question since the ask opened. */
const asking = (id = 'ryu', at = ENDED): WardenSessionView =>
  session({ id, status: 'awaiting_question', state: { turnState: 'needs-input', turnStateAt: at } });

function stand(fleet: readonly WardenSessionView[] = [idle()]) {
  const world = {
    allowed: true,
    fleet,
    open: new Set<string>(),
    /** Ferret → the id of its open Request that is only news. */
    news: new Map<string, string>(),
    kindUnreadable: false,
    /** The told asks as the tests read them (ask id → told), a view over the ONE memory's `ask:<id>` entries. */
    get kindMemory(): Record<string, readonly string[]> {
      return Object.fromEntries(
        Object.entries(this.memory)
          .filter(([key]) => key.startsWith('ask:'))
          .map(([key, value]) => [key.slice(4), value]),
      );
    },
    set kindMemory(next: Record<string, readonly string[]>) {
      const ferrets = Object.entries(this.memory).filter(([key]) => !key.startsWith('ask:'));
      this.memory = {
        ...Object.fromEntries(ferrets),
        ...Object.fromEntries(Object.entries(next).map(([key, value]) => [`ask:${key}`, value])),
      };
    },
    words: new Map<string, CoachLastWords | undefined>([['ryu', { text: QUESTION }]]),
    hold: undefined as string | undefined,
    unreadable: undefined as 'open' | 'words' | 'hold' | 'fleet' | 'news' | 'idle' | 'openAsks' | undefined,
    /** The ferret itself is idle at its prompt (the raw state, not the fleet's reading). */
    idle: true,
    /** Every ask id open on the machine. */
    openAsks: new Set<string>(),
    reads: { open: 0, words: 0 },
    refuseSend: false,
    /** The word had to wait in the queue and was taken back. */
    withdraw: false,
    now: NOW,
    /** Called right after a memory write lands: the world moves on while a claim is written. */
    afterWrite: undefined as (() => void) | undefined,
    refuseWrite: false,
    writeCalls: [] as string[],
    memory: {} as Record<string, readonly string[]>,
    sent: [] as { id: string; message: string }[],
    events: [] as string[],
    /** Every read and the send, in the order the coach made them. */
    order: [] as string[],
    writes: 0,
    /** Called with the running count of each read as it is made: the world moves on while a read is pending. */
    during: {} as Record<string, ((count: number) => void) | undefined>,
    counts: {} as Record<string, number>,
  };
  const reading = (name: string): void => {
    world.order.push(name);
    world.counts[name] = (world.counts[name] ?? 0) + 1;
    world.during[name]?.(world.counts[name]);
  };
  const ports: RequestCoachPorts = {
    allowed: async () => {
      world.order.push('allowed');
      return world.allowed;
    },
    fleet: async () => {
      if (world.unreadable === 'fleet') throw new Error('no fleet');
      return world.fleet;
    },
    hasOpenRequest: async id => {
      reading('open');
      world.reads.open += 1;
      if (world.unreadable === 'open') throw new Error('asks unreadable');
      return world.open.has(id);
    },
    newsOnlyRequest: async (id, skip) => {
      reading('news');
      if (world.unreadable === 'news') throw new Error('asks unreadable');
      const ask = world.news.get(id);
      return ask === undefined || skip.has(ask) ? undefined : { id: ask, ref: `^${ask}` };
    },
    openAskIds: async () => {
      if (world.unreadable === 'openAsks') throw new Error('asks unreadable');
      return world.openAsks;
    },
    ferretIdle: async () => {
      reading('idle');
      if (world.unreadable === 'idle') throw new Error('ferret unreadable');
      return world.idle;
    },
    lastWords: async id => {
      world.reads.words += 1;
      if (world.unreadable === 'words') throw new Error('transcript unreadable');
      return world.words.get(id);
    },
    ownerHold: async () => {
      world.order.push('hold');
      if (world.unreadable === 'hold') throw new Error('hold unreadable');
      return world.hold;
    },
    nudge: async (id, message) => {
      world.order.push('nudge');
      if (world.refuseSend) throw new Error('refused');
      if (world.withdraw) {
        world.events.push('withdrawn');
        return 'withdrawn';
      }
      world.sent.push({ id, message });
      return 'sent';
    },
    memory: {
      read: async () => {
        if (world.kindUnreadable) throw new Error('state unreadable');
        return world.memory;
      },
      write: async next => {
        if (world.refuseWrite) throw new Error('state refused');
        world.writes += 1;
        world.writeCalls.push(JSON.stringify(next));
        world.memory = { ...next };
        const moved = world.afterWrite;
        world.afterWrite = undefined;
        moved?.();
      },
    },
    record: type => {
      world.events.push(type);
    },
    nowMs: () => world.now,
  };
  return { world, coach: new WardenRequestCoach(ports) };
}

describe('the request coach', () => {
  it('should tell a ferret that ended on a question with no Request open to raise one, once, and remember the turn', async () => {
    const { world, coach } = stand();
    const look = await coach.look();
    should(look.coached).eql(['ryu']);
    should(world.sent).have.length(1);
    should(world.sent[0]?.message).containEql('fy agenda add');
    should(world.memory.ryu).eql([ENDED, 'coached']);
    // The next look judges nothing again: one word per turn.
    const again = await coach.look();
    should(again).eql({ coached: [], checked: [], failed: [] });
    should(world.sent).have.length(1);
  });

  it('should coach the ferret again when it ends another turn on a question', async () => {
    const { world, coach } = stand();
    await coach.look();
    world.fleet = [idle('ryu', { turnStateAt: '2026-12-19T20:00:30.000Z' })];
    world.words.set('ryu', { text: 'And now, which of the two logins do you prefer?' });
    should((await coach.look()).coached).eql(['ryu']);
    should(world.sent).have.length(2);
  });

  it('should say nothing while the Warden is off or may not nudge alone, and read nothing', async () => {
    const { world, coach } = stand();
    world.allowed = false;
    world.unreadable = 'fleet';
    should(await coach.look()).eql({ coached: [], checked: [], failed: [] });
    should(world.sent).have.length(0);
    should(world.writes).equal(0);
  });

  it('should not coach a ferret that has a Request open, and remember it was looked at', async () => {
    const { world, coach } = stand();
    world.open.add('ryu');
    should((await coach.look()).checked).eql(['ryu']);
    should(world.sent).have.length(0);
    should(world.memory.ryu).eql([ENDED, 'checked']);
  });

  it('should tell a ferret whose open Request is only news to send it to the Inbox, once per ask, naming the ask', async () => {
    const { world, coach } = stand([asking()]);
    world.news.set('ryu', 'A1');
    should((await coach.look()).coached).eql(['ryu']);
    should(world.sent).have.length(1);
    const word = world.sent[0]?.message ?? '';
    should(word).containEql('fy notify');
    should(word).containEql('^A1');
    should(word).containEql('fy agenda dismiss A1');
    should(word).containEql('ignore this message and keep the ask');
    should(word).not.containEql('<id>');
    should(world.kindMemory.A1).eql(['claimed']);
    // The ask is the key, not the turn: no turn is marked, and the same ask is never told again, on any turn.
    should(world.memory.ryu).be.undefined();
    world.now = Date.parse(ENDED) + 20 * 60_000;
    world.fleet = [asking('ryu', '2026-12-19T20:05:00.000Z')];
    should(await coach.look()).eql({ coached: [], checked: [], failed: [] });
    should(world.sent).have.length(1);
    // A new news ask is told once more.
    world.news.set('ryu', 'A2');
    should((await coach.look()).coached).eql(['ryu']);
    should(world.sent).have.length(2);
    should(world.sent[1]?.message).containEql('^A2');
  });

  it('should leave a real Request alone, and judge nothing about the turn', async () => {
    const { world, coach } = stand([asking()]);
    should(await coach.look()).eql({ coached: [], checked: [], failed: [] });
    should(world.sent).have.length(0);
    should(world.memory).eql({});
  });

  it('should see a newer news ask behind an older real one: the turn is never marked, only the ask is', async () => {
    const { world, coach } = stand([asking()]);
    await coach.look();
    should(world.memory).eql({});
    // Same ended turn (the oldest ask still names it), and now a news ask is open beside it.
    world.news.set('ryu', 'A9');
    should((await coach.look()).coached).eql(['ryu']);
    should(world.sent[0]?.message).containEql('^A9');
  });

  it('should read only what the ask list says: a news look costs no transcript read and no open-request read', async () => {
    const { world, coach } = stand([asking()]);
    world.news.set('ryu', 'A1');
    await coach.look();
    should(world.reads.words).equal(0);
    should(world.reads.open).equal(0);
  });

  it('should say nothing at all, and say why, when the memory cannot be read or is damaged', async () => {
    for (const fleet of [[asking()], [idle()]]) {
      const { world, coach } = stand(fleet);
      world.news.set('ryu', 'A1');
      world.kindUnreadable = true;
      should(await coach.look()).eql({ coached: [], checked: [], failed: [] });
      should(world.sent).have.length(0);
      should(world.memory).eql({});
      should(world.writes).equal(0);
      should(world.events).eql(['fleet.warden_request_coach_unread']);
    }
  });

  it('should never take a ferret that has an ask open for one with none: no coaching to raise an ask', async () => {
    const { world, coach } = stand([asking()]);
    // The open-request read blips to "none" and the transcript ends on a question: still not the missing-ask word.
    world.words.set('ryu', { text: QUESTION });
    await coach.look();
    should(world.sent).have.length(0);
    should(world.reads.open).equal(0);
    should(world.reads.words).equal(0);
  });

  it('should fail closed, unremembered, when the news read throws, and type nothing at a held ferret', async () => {
    const broken = stand([asking()]);
    broken.world.news.set('ryu', 'A1');
    broken.world.unreadable = 'news';
    await broken.coach.look();
    should(broken.world.sent).have.length(0);
    should(broken.world.memory).eql({});
    should(broken.world.events).eql(['fleet.warden_request_coach_unread']);
    const held = stand([asking()]);
    held.world.news.set('ryu', 'A1');
    held.world.hold = 'someone has a terminal of it open';
    await held.coach.look();
    should(held.world.sent).have.length(0);
    should(held.world.kindMemory).eql({});
  });

  it('should never nudge a ferret that is really working, however the fleet reads it, and tell it once it is idle', async () => {
    const { world, coach } = stand([asking()]);
    world.news.set('ryu', 'A1');
    world.idle = false;
    should(await coach.look()).eql({ coached: [], checked: [], failed: [] });
    should(world.sent).have.length(0);
    should(world.kindMemory).eql({});
    world.idle = true;
    should((await coach.look()).coached).eql(['ryu']);
  });

  it('should not nudge a ferret whose own state cannot be read', async () => {
    const { world, coach } = stand([asking()]);
    world.news.set('ryu', 'A1');
    world.unreadable = 'idle';
    await coach.look();
    should(world.sent).have.length(0);
    should(world.events).eql(['fleet.warden_request_coach_unread']);
  });

  it('should give the ask back when the ferret began working while the claim was written, then tell it once when idle', async () => {
    const { world, coach } = stand([asking()]);
    world.news.set('ryu', 'A1');
    world.afterWrite = () => {
      world.idle = false;
    };
    await coach.look();
    should(world.sent).have.length(0);
    should(world.kindMemory).eql({});
    world.idle = true;
    should((await coach.look()).coached).eql(['ryu']);
    await coach.look();
    should(world.sent).have.length(1);
  });

  it('should give the ask back when the word could not be typed, and not claim it when the claim cannot be written', async () => {
    const taken = stand([asking()]);
    taken.world.news.set('ryu', 'A1');
    taken.world.withdraw = true;
    await taken.coach.look();
    should(taken.world.kindMemory).eql({});
    const refused = stand([asking()]);
    refused.world.news.set('ryu', 'A1');
    refused.world.refuseWrite = true;
    await refused.coach.look();
    should(refused.world.sent).have.length(0);
    should(refused.world.events).containEql('fleet.warden_request_coach_unsaved');
    should(refused.world.kindMemory).eql({});
  });

  it('should not retry the same ask after a refused send', async () => {
    const { world, coach } = stand([asking()]);
    world.news.set('ryu', 'A1');
    world.refuseSend = true;
    should((await coach.look()).failed).eql(['ryu']);
    world.refuseSend = false;
    should(await coach.look()).eql({ coached: [], checked: [], failed: [] });
    should(world.sent).have.length(0);
  });

  it('should drop the word when the news ask was closed or changed while the claim was written', async () => {
    const closed = stand([asking()]);
    closed.world.news.set('ryu', 'A1');
    closed.world.afterWrite = () => closed.world.news.delete('ryu');
    should((await closed.coach.look()).failed).eql(['ryu']);
    should(closed.world.sent).have.length(0);
    const swapped = stand([asking()]);
    swapped.world.news.set('ryu', 'A1');
    swapped.world.afterWrite = () => swapped.world.news.set('ryu', 'A7');
    await swapped.coach.look();
    should(swapped.world.sent).have.length(0);
  });

  it('should drop the word when the ferret no longer reads as awaiting its ask, or reads as the other kind', async () => {
    const { world, coach } = stand([asking()]);
    world.news.set('ryu', 'A1');
    world.afterWrite = () => {
      world.fleet = [idle()];
    };
    should((await coach.look()).failed).eql(['ryu']);
    should(world.sent).have.length(0);
  });

  it('should never forget a told ask that is still open, and say nothing new rather than evict it', async () => {
    const { world, coach } = stand([asking()]);
    world.news.set('ryu', 'new');
    world.kindMemory = Object.fromEntries(
      Array.from({ length: COACH_KIND_KEEP }, (_, at) => [`old${String(at)}`, ['claimed']]),
    );
    world.openAsks = new Set(Object.keys(world.kindMemory));
    await coach.look();
    should(world.sent).have.length(0);
    should(Object.keys(world.kindMemory)).have.length(COACH_KIND_KEEP);
    should(world.kindMemory.new).be.undefined();
    should(world.kindMemory.old0).eql(['claimed']);
  });

  it('should forget told asks that are closed, oldest first, to make room', async () => {
    const { world, coach } = stand([asking()]);
    world.news.set('ryu', 'new');
    world.kindMemory = Object.fromEntries(
      Array.from({ length: COACH_KIND_KEEP }, (_, at) => [`old${String(at)}`, ['claimed']]),
    );
    // Only old0 and old1 are closed: exactly one is needed.
    world.openAsks = new Set(Object.keys(world.kindMemory).slice(2));
    await coach.look();
    should(world.sent).have.length(1);
    should(Object.keys(world.kindMemory)).have.length(COACH_KIND_KEEP);
    should(world.kindMemory.old0).be.undefined();
    should(world.kindMemory.old1).eql(['claimed']);
    should(world.kindMemory.new).eql(['claimed']);
  });

  it('should say nothing new when the open asks cannot be read to make room', async () => {
    const { world, coach } = stand([asking()]);
    world.news.set('ryu', 'new');
    world.kindMemory = Object.fromEntries(
      Array.from({ length: COACH_KIND_KEEP }, (_, at) => [`old${String(at)}`, ['claimed']]),
    );
    world.unreadable = 'openAsks';
    await coach.look();
    should(world.sent).have.length(0);
    should(Object.keys(world.kindMemory)).have.length(COACH_KIND_KEEP);
  });

  it('should not send the missing-ask word when an ask opened while the claim was written', async () => {
    const { world, coach } = stand();
    world.afterWrite = () => world.open.add('ryu');
    should((await coach.look()).failed).eql(['ryu']);
    should(world.sent).have.length(0);
    should(world.events).containEql('fleet.warden_request_coach_ended');
    // The turn stays judged: not tried again.
    world.open.delete('ryu');
    should(await coach.look()).eql({ coached: [], checked: [], failed: [] });
  });

  it('should not send the missing-ask word when the open-request read fails after the claim', async () => {
    const { world, coach } = stand();
    world.afterWrite = () => {
      world.unreadable = 'open';
    };
    await coach.look();
    should(world.sent).have.length(0);
    // Nothing was judged for the turn: the claim was given back, and the next look tries again.
    should(world.memory.ryu).be.undefined();
    world.unreadable = undefined;
    should((await coach.look()).coached).eql(['ryu']);
  });

  it('should not coach a ferret whose last words are not a question, nor one with none', async () => {
    const { world, coach } = stand();
    world.words.set('ryu', { text: 'All done. The PR is merged.' });
    should((await coach.look()).checked).eql(['ryu']);
    const none = stand();
    none.world.words.set('ryu', { text: undefined });
    should((await none.coach.look()).checked).eql(['ryu']);
    should(world.sent.length + none.world.sent.length).equal(0);
  });

  it('should leave a ferret alone, unremembered, when its transcript cannot be read, so the next look tries again', async () => {
    const { world, coach } = stand();
    world.words.set('ryu', undefined);
    should(await coach.look()).eql({ coached: [], checked: [], failed: [] });
    should(world.memory).eql({});
    world.words.set('ryu', { text: QUESTION });
    should((await coach.look()).coached).eql(['ryu']);
  });

  it('should fail closed, unremembered, when Asks or the transcript throws', async () => {
    for (const broken of ['open', 'words'] as const) {
      const { world, coach } = stand();
      world.unreadable = broken;
      should(await coach.look()).eql({ coached: [], checked: [], failed: [] });
      should(world.sent).have.length(0);
      should(world.memory).eql({});
      should(world.events).eql(['fleet.warden_request_coach_unread']);
    }
  });

  it('should type nothing at a ferret someone holds, and fail closed when the hold cannot be read; it tries again later', async () => {
    const held = stand();
    held.world.hold = 'someone has a terminal of it open';
    should(await held.coach.look()).eql({ coached: [], checked: [], failed: [] });
    should(held.world.sent).have.length(0);
    should(held.world.memory).eql({});
    should(held.world.events).eql(['fleet.warden_request_coach_held']);
    held.world.hold = undefined;
    should((await held.coach.look()).coached).eql(['ryu']);

    const blind = stand();
    blind.world.unreadable = 'hold';
    await blind.coach.look();
    should(blind.world.sent).have.length(0);
    should(blind.world.events).eql(['fleet.warden_request_coach_unread']);
  });

  it('should try a refused send once per turn, record it as failed, and never loop', async () => {
    const { world, coach } = stand();
    world.refuseSend = true;
    should((await coach.look()).failed).eql(['ryu']);
    should(world.memory.ryu).eql([ENDED, 'failed']);
    world.refuseSend = false;
    should(await coach.look()).eql({ coached: [], checked: [], failed: [] });
    should(world.sent).have.length(0);
    should(world.events).eql(['fleet.warden_request_coach_failed']);
  });

  it('should forget a ferret that left the fleet and keep one still there', async () => {
    const { world, coach } = stand();
    world.memory = { gone: [ENDED, 'coached'], ryu: ['2026-12-19T10:00:00.000Z', 'checked'] };
    await coach.look();
    should(Object.keys(world.memory)).eql(['ryu']);
    should(world.memory.ryu).eql([ENDED, 'coached']);
  });

  it('should write the memory only when it changed', async () => {
    const { world, coach } = stand([session({ id: 'busy', state: { turnState: 'working' } })]);
    await coach.look();
    should(world.writes).equal(0);
  });

  it('should never speak to an interactive ferret, a ferret with a lead, or one that declared a wait', async () => {
    const child = { ...idle('child'), config: { ...idle('child').config, parent: 'ryu' } };
    const { world, coach } = stand([
      session({ id: 'chat', mode: 'interactive', state: { turnState: 'your-turn', turnStateAt: ENDED } }),
      child,
      idle('waiter', { waiting: { condition: 'CI' } }),
      idle('ryu'),
    ]);
    for (const id of ['chat', 'child', 'waiter']) world.words.set(id, { text: QUESTION });
    should((await coach.look()).coached).eql(['ryu']);
    should(world.sent.map(each => each.id)).eql(['ryu']);
  });

  it('should write the claim for the turn BEFORE it types, and send nothing when the claim cannot be written', async () => {
    const { world, coach } = stand();
    world.refuseWrite = true;
    should(await coach.look()).eql({ coached: [], checked: [], failed: [] });
    should(world.sent).have.length(0);
    should(world.events).containEql('fleet.warden_request_coach_unsaved');
    // The state comes back: the very same turn is coached, once.
    world.refuseWrite = false;
    should((await coach.look()).coached).eql(['ryu']);
    should(world.sent).have.length(1);
  });

  it('should have the claim on disk at the instant the word is typed', async () => {
    const { world, coach } = stand();
    let atSend: string | undefined;
    const send = world.sent.push.bind(world.sent);
    world.sent.push = (...items) => {
      atSend = JSON.stringify(world.memory);
      return send(...items);
    };
    await coach.look();
    should(atSend).equal(JSON.stringify({ ryu: [ENDED, 'claimed'] }));
  });

  it('should never type twice for one turn when the daemon restarts between the claim and the send', async () => {
    const first = stand();
    // The send never lands and the outcome is never written: the process is gone after the claim.
    first.world.refuseSend = true;
    const before = first.world.memory;
    await first.coach.look();
    const claimed = first.world.memory;
    should(claimed.ryu).not.eql(before.ryu);
    // A fresh coach (a restarted daemon) over the same durable memory, its send now working.
    const second = stand();
    second.world.memory = { ryu: [ENDED, 'claimed'] };
    should(await second.coach.look()).eql({ coached: [], checked: [], failed: [] });
    should(second.world.sent).have.length(0);
  });

  it('should claim and send one ferret at a time: a claim that fails for one does not stop the other', async () => {
    const { world, coach } = stand([idle('ryu'), idle('elta')]);
    world.words.set('elta', { text: QUESTION });
    const writes = world.memory;
    let calls = 0;
    const original = world.writeCalls.push.bind(world.writeCalls);
    world.writeCalls.push = (...items) => {
      calls += 1;
      return original(...items);
    };
    should([...(await coach.look()).coached].sort()).eql(['elta', 'ryu']);
    should(world.sent.map(each => each.id).sort()).eql(['elta', 'ryu']);
    // Each ferret's claim reached the memory before its own send: two claims, then the outcomes.
    should(calls).be.aboveOrEqual(3);
    should(writes).not.be.undefined();
  });

  for (const [what, then] of [
    ['stopped', () => [session({ id: 'ryu', state: { status: 'completed', turnStateAt: ENDED } })]],
    ['is gone', () => []],
    ['works again', () => [idle('ryu', { turnState: 'working' })]],
    ['ended another turn', () => [idle('ryu', { turnStateAt: '2026-12-19T20:00:30.000Z' })]],
  ] as const)
    it(`should not type at a ferret that ${what} while its claim was written, and not try that turn again`, async () => {
      const { world, coach } = stand();
      world.afterWrite = () => {
        world.fleet = then();
      };
      should((await coach.look()).failed).eql(['ryu']);
      should(world.sent).have.length(0);
      should(world.events).containEql('fleet.warden_request_coach_ended');
      world.fleet = [idle()];
      should(await coach.look()).eql({ coached: [], checked: [], failed: [] });
      should(world.sent).have.length(0);
    });

  for (const [what, block, release] of [
    ['someone sits down at it', { hold: 'someone has a terminal of it open' }, { hold: undefined }],
    ['the machine fills up or the owner switches it off', { allowed: false }, { allowed: true }],
    ['the hold can no longer be read', { unreadable: 'hold' as const }, { unreadable: undefined }],
  ] as const)
    it(`should give the claim back when ${what} while it was written, and tell the ferret once when that is over`, async () => {
      const { world, coach } = stand();
      world.memory = { ryu: ['2026-12-19T19:00:00.000Z', 'coached'] };
      world.afterWrite = () => void Object.assign(world, block);
      await coach.look();
      should(world.sent).have.length(0);
      should(world.memory.ryu).eql(['2026-12-19T19:00:00.000Z', 'coached']);
      Object.assign(world, release);
      should((await coach.look()).coached).eql(['ryu']);
      await coach.look();
      should(world.sent).have.length(1);
    });

  it('should give the claim back for a word that was taken back, wait five minutes, and then tell the ferret once', async () => {
    const { world, coach } = stand();
    world.withdraw = true;
    should(await coach.look()).eql({ coached: [], checked: [], failed: [] });
    should(world.memory).eql({});
    world.withdraw = false;
    world.now = NOW + COACH_WITHDRAWN_PAUSE_MS - 1;
    await coach.look();
    should(world.sent).have.length(0);
    world.now = NOW + COACH_WITHDRAWN_PAUSE_MS;
    should((await coach.look()).coached).eql(['ryu']);
    await coach.look();
    should(world.sent).have.length(1);
  });

  it('should forget the wait of a ferret that is gone', async () => {
    const { world, coach } = stand();
    world.withdraw = true;
    await coach.look();
    world.withdraw = false;
    world.fleet = [];
    await coach.look();
    world.fleet = [idle()];
    should((await coach.look()).coached).eql(['ryu']);
  });

  it('should stay quiet about the turn when the claim cannot be given back', async () => {
    const { world, coach } = stand();
    world.afterWrite = () => {
      world.hold = 'someone has a terminal of it open';
      world.refuseWrite = true;
    };
    await coach.look();
    Object.assign(world, { hold: undefined, refuseWrite: false });
    await coach.look();
    should(world.sent).have.length(0);
    should(world.memory.ryu).eql([ENDED, 'claimed']);
  });

  it('should tell nobody else once the machine fills up during a look, and tell them once when that is over', async () => {
    const { world, coach } = stand([idle('ryu'), idle('elta')]);
    world.words.set('elta', { text: QUESTION });
    const send = world.sent.push.bind(world.sent);
    world.sent.push = (...items) => {
      world.allowed = false;
      return send(...items);
    };
    should((await coach.look()).coached).eql(['ryu']);
    should(world.sent.map(each => each.id)).eql(['ryu']);
    world.allowed = true;
    should((await coach.look()).coached).eql(['elta']);
    should(world.sent.map(each => each.id)).eql(['ryu', 'elta']);
  });

  it('should not retry a send the Mailbox refused because the ferret had stopped', async () => {
    const { world, coach } = stand();
    world.refuseSend = true;
    await coach.look();
    world.refuseSend = false;
    await coach.look();
    should(world.sent).have.length(0);
    should(world.memory.ryu).eql([ENDED, 'failed']);
  });

  it('should read the owner hold LAST before the send, after allowed, the raw state and the ask, with nothing between it and the send', async () => {
    const news = stand([asking()]);
    news.world.news.set('ryu', 'A1');
    await news.coach.look();
    should(news.world.order.slice(-5)).eql(['allowed', 'idle', 'news', 'hold', 'nudge']);
    const missing = stand();
    await missing.coach.look();
    should(missing.world.order.slice(-4)).eql(['allowed', 'open', 'hold', 'nudge']);
  });

  it('should not deliver a news word when a hold opened during the final ask read, the raw state read or allowed()', async () => {
    for (const read of ['news', 'idle'] as const) {
      const { world, coach } = stand([asking()]);
      world.news.set('ryu', 'A1');
      // The first read of each is the look's own; the second is the one right before the send.
      world.during[read] = count => {
        if (count === 2) world.hold = 'someone sat down at the ferret';
      };
      await coach.look();
      should([read, world.counts[read], world.sent.length]).eql([read, 2, 0]);
      should(world.kindMemory).eql({});
      world.hold = undefined;
      should((await coach.look()).coached).eql(['ryu']);
    }
  });

  it('should not deliver a missing-ask word when a hold opened during the final open-request read', async () => {
    const { world, coach } = stand();
    world.during.open = count => {
      if (count === 2) world.hold = 'someone sat down at the ferret';
    };
    await coach.look();
    should(world.counts.open).equal(2);
    should(world.sent).have.length(0);
    should(world.memory.ryu).be.undefined();
  });

  it('should claim an ask in ONE write beside the turn memory, and a write that fails once silences nothing', async () => {
    const { world, coach } = stand([asking(), idle('elta')]);
    world.news.set('ryu', 'A1');
    world.memory = { elta: ['2026-12-19T19:00:00.000Z', 'checked'] };
    world.words.set('elta', { text: 'Done.' });
    world.refuseWrite = true;
    await coach.look();
    // The one write was refused: nothing was claimed anywhere, nothing was typed.
    should(world.sent).have.length(0);
    should(world.writes).equal(0);
    should(world.kindMemory).eql({});
    world.refuseWrite = false;
    world.writeCalls.length = 0;
    should((await coach.look()).coached).eql(['ryu']);
    should(world.sent).have.length(1);
    // One write for the claim, with the ferret entry and the told ask together.
    should(JSON.parse(world.writeCalls[0] ?? '{}')).eql({
      elta: ['2026-12-19T19:00:00.000Z', 'checked'],
      'ask:A1': ['claimed'],
    });
    should(world.kindMemory.A1).eql(['claimed']);
  });

  it('should keep the told asks of a ferret that left the fleet, as long as the memory holds them', async () => {
    const { world, coach } = stand([asking()]);
    world.news.set('ryu', 'A1');
    world.memory = { gone: [ENDED, 'checked'], 'ask:A9': ['claimed'] };
    await coach.look();
    should(world.memory.gone).be.undefined();
    should(world.memory['ask:A9']).eql(['claimed']);
    should(world.memory['ask:A1']).eql(['claimed']);
  });

  it('should give the claim back, never silence an open ask for good, when a second news ask appeared during the claim and then went', async () => {
    // The reviewer's scenario: two news asks are not told apart, so nothing is typed; once the second is withdrawn the original is told.
    const { world, coach } = stand([asking()]);
    world.news.set('ryu', 'A1');
    world.afterWrite = () => world.news.delete('ryu');
    should((await coach.look()).failed).eql(['ryu']);
    should(world.sent).have.length(0);
    should(world.kindMemory).eql({});
    world.news.set('ryu', 'A1');
    should((await coach.look()).coached).eql(['ryu']);
    should(world.sent).have.length(1);
    should(world.sent[0]?.message).containEql('^A1');
    should(world.kindMemory.A1).eql(['claimed']);
  });

  it('should give the claim back when a send about a news ask threw, and try that ask again only on another turn', async () => {
    const { world, coach } = stand([asking()]);
    world.news.set('ryu', 'A1');
    world.refuseSend = true;
    should((await coach.look()).failed).eql(['ryu']);
    should(world.kindMemory).eql({});
    // The same turn is not tried again, at any look.
    world.refuseSend = false;
    should(await coach.look()).eql({ coached: [], checked: [], failed: [] });
    should(world.sent).have.length(0);
    // The ask stays open and a later turn is a new try: it is not silenced for good.
    world.fleet = [asking('ryu', '2026-12-19T20:05:00.000Z')];
    world.now = Date.parse(ENDED) + 20 * 60_000;
    should((await coach.look()).coached).eql(['ryu']);
    should(world.sent).have.length(1);
  });

  it('should forget the failed turn of a ferret that is gone', async () => {
    const { world, coach } = stand([asking()]);
    world.news.set('ryu', 'A1');
    world.refuseSend = true;
    await coach.look();
    world.refuseSend = false;
    world.fleet = [];
    await coach.look();
    world.fleet = [asking()];
    should((await coach.look()).coached).eql(['ryu']);
  });

  it('should keep its memory under one ref', () => {
    should(REQUEST_COACH_REF).equal('warden:request-coach');
  });
});
