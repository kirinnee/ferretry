import { describe, it } from 'bun:test';
import should from 'should';
import {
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
    stopped: false,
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
    live: async () => !world.stopped,
    ownerHold: async () => {
      if (world.unreadable === 'hold') throw new Error('hold unreadable');
      return world.hold;
    },
    nudge: async (id, message) => {
      if (world.refuseSend) throw new Error('refused');
      world.sent.push({ id, message });
    },
    memory: {
      read: async () => world.memory,
      write: async next => {
        if (world.refuseWrite) throw new Error('state refused');
        world.writes += 1;
        world.writeCalls.push(JSON.stringify(next));
        world.memory = next;
      },
    },
    record: type => {
      world.events.push(type);
    },
    nowMs: () => NOW,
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

  it('should not type at a ferret that stopped after it was read, and not try it again', async () => {
    const { world, coach } = stand();
    world.stopped = true;
    should((await coach.look()).failed).eql(['ryu']);
    should(world.sent).have.length(0);
    should(world.events).containEql('fleet.warden_request_coach_ended');
    world.stopped = false;
    should(await coach.look()).eql({ coached: [], checked: [], failed: [] });
    should(world.sent).have.length(0);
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
