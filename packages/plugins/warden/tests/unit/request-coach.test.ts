import { NETWORKS, offlineGate } from '../support/offline.ts';
import { OfflineRefusedError } from '../../daemon/lib/offline-guard.ts';
import { describe, it } from 'bun:test';
import should from 'should';
import {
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

function stand(fleet: readonly WardenSessionView[] = [idle()]) {
  const world = {
    allowed: true,
    fleet,
    open: new Set<string>(),
    words: new Map<string, CoachLastWords | undefined>([['ryu', { text: QUESTION }]]),
    hold: undefined as string | undefined,
    unreadable: undefined as 'open' | 'words' | 'hold' | 'fleet' | undefined,
    refuseSend: false,
    /** The send is refused at the call because the internet went (an OfflineRefusedError). */
    refuseOffline: false,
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
    writes: 0,
  };
  const ports: RequestCoachPorts = {
    allowed: async () => world.allowed,
    fleet: async () => {
      if (world.unreadable === 'fleet') throw new Error('no fleet');
      return world.fleet;
    },
    hasOpenRequest: async id => {
      if (world.unreadable === 'open') throw new Error('asks unreadable');
      return world.open.has(id);
    },
    lastWords: async id => {
      if (world.unreadable === 'words') throw new Error('transcript unreadable');
      return world.words.get(id);
    },
    ownerHold: async () => {
      if (world.unreadable === 'hold') throw new Error('hold unreadable');
      return world.hold;
    },
    nudge: async (id, message) => {
      if (world.refuseOffline) throw new OfflineRefusedError();
      if (world.refuseSend) throw new Error('refused');
      if (world.withdraw) {
        world.events.push('withdrawn');
        return 'withdrawn';
      }
      world.sent.push({ id, message });
      return 'sent';
    },
    memory: {
      read: async () => world.memory,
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
  return { world, ports, coach: new WardenRequestCoach(ports) };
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

  it('should name the notice, not the item, while the Agenda plugin is off, asked at each word', async () => {
    const { world, ports } = stand();
    let on = false;
    const coach = new WardenRequestCoach({ ...ports, agendaOn: () => on });
    await coach.look();
    should(world.sent[0]?.message).containEql('fy notify');
    should(world.sent[0]?.message).not.containEql('fy agenda');
    on = true;
    world.fleet = [idle('ryu', { turnStateAt: '2026-12-19T20:00:30.000Z' })];
    await coach.look();
    should(world.sent[1]?.message).containEql('fy agenda add');
  });

  it('should still say the word, for an agenda that is on, when the look-up of the plugins fails', async () => {
    const { world, ports } = stand();
    const failing = (): boolean => {
      throw new Error('no plugins');
    };
    const look = await new WardenRequestCoach({ ...ports, agendaOn: failing }).look();
    should(look.coached).eql(['ryu']);
    should(world.sent[0]?.message).containEql('fy agenda add');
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

  it('should give the turn back, not mark it failed, when the send was refused at the call because the internet went', async () => {
    const { world, coach } = stand();
    world.refuseOffline = true;
    should((await coach.look()).failed).eql([]);
    should(world.memory.ryu).be.undefined();
    world.refuseOffline = false;
    should((await coach.look()).coached).eql(['ryu']);
    should(world.sent).have.length(1);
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

  it('should keep its memory under one ref', () => {
    should(REQUEST_COACH_REF).equal('warden:request-coach');
  });
});

for (const network of NETWORKS)
  it('offline coach: ' + network, async () => {
    const h = stand();
    Object.assign(h.ports, { offlineNow: offlineGate(network) });
    await h.coach.look();
    should(h.world.sent.length).equal(network === 'refused' ? 0 : 1);
    if (network === 'refused') {
      should(h.world.memory).eql({});
      should(h.world.writes).equal(0);
    }
  });

it('gives a claim back without spending the coach attempt if the link fails during the claim write', async () => {
  const h = stand();
  let down = false;
  Object.assign(h.ports, { offlineNow: async () => down });
  h.world.afterWrite = () => {
    down = true;
  };
  await h.coach.look();
  should(h.world.sent).eql([]);
  should(h.world.memory).eql({});
  down = false;
  await h.coach.look();
  should(h.world.sent).have.length(1);
});

for (const endTurn of [false, true])
  it('r1-5 silently returns an unused coach claim before branching on recheck: ' + endTurn, async () => {
    const h = stand();
    let down = false;
    Object.assign(h.ports, { offlineNow: async () => down });
    h.world.afterWrite = () => {
      down = true;
      if (endTurn) h.world.fleet = [];
    };
    await h.coach.look();
    should(h.world.memory).eql({});
    should(h.world.events).eql([]);
    should(h.world.sent).eql([]);
  });

it('r1-5 a final offline refusal is neither a failed send nor a held send', async () => {
  const h = stand();
  h.ports.nudge = async () => 'offline';
  should(await h.coach.look()).eql({ coached: [], checked: [], failed: [] });
  should(h.world.memory).eql({});
  should(h.world.events).eql([]);
});
it('r1-5 a failed give-back during an outage stays silent', async () => {
  const h = stand();
  let down = false;
  Object.assign(h.ports, { offlineNow: async () => down });
  h.world.afterWrite = () => {
    down = true;
    h.world.refuseWrite = true;
  };
  await h.coach.look();
  should(h.world.events).eql([]);
  should(h.world.sent).eql([]);
});

it('r1-5 an explicit offline outcome keeps even a failed give-back silent', async () => {
  const h = stand();
  h.ports.nudge = async () => {
    h.world.refuseWrite = true;
    return 'offline';
  };
  await h.coach.look();
  should(h.world.events).eql([]);
  should(h.world.sent).eql([]);
});

it('an unused coach claim is released on a later look after a transient give-back write failure during an outage', async () => {
  const h = stand();
  let down = false;
  Object.assign(h.ports, { offlineNow: async () => down });
  h.world.afterWrite = () => {
    down = true;
    h.world.refuseWrite = true;
  };
  await h.coach.look();
  should(h.world.events).eql([]);
  should(h.world.sent).eql([]);
  down = false;
  h.world.refuseWrite = false;
  await h.coach.look();
  should(h.world.sent).have.length(1);
});

it('puts back the earlier turn it replaced, and judges nothing while the release still cannot be written', async () => {
  const h = stand();
  const earlier = ['2026-12-19T19:00:00.000Z', 'coached'];
  h.world.memory = { ryu: earlier };
  let down = false;
  Object.assign(h.ports, { offlineNow: async () => down });
  h.world.afterWrite = () => {
    down = true;
    h.world.refuseWrite = true;
  };
  await h.coach.look();
  should(h.world.memory.ryu).eql([ENDED, 'claimed']);
  // The link is back but the state still refuses: the claim is not read as spent, and nothing is typed or said.
  down = false;
  await h.coach.look();
  should(h.world.sent).eql([]);
  should(h.world.events).eql([]);
  h.world.refuseWrite = false;
  should((await h.coach.look()).coached).eql(['ryu']);
  should(h.world.sent).have.length(1);
});

it('does not undo a turn that was judged after the claim it gave back', async () => {
  const h = stand();
  let down = false;
  Object.assign(h.ports, { offlineNow: async () => down });
  h.world.afterWrite = () => {
    down = true;
    h.world.refuseWrite = true;
  };
  await h.coach.look();
  h.world.refuseWrite = false;
  h.world.memory = { ryu: [ENDED, 'coached'] };
  down = false;
  await h.coach.look();
  should(h.world.sent).eql([]);
  should(h.world.memory.ryu).eql([ENDED, 'coached']);
});
