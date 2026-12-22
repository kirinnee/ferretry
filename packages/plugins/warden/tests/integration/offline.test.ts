import { describe, it } from 'bun:test';
import should from 'should';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import type { FetchPort } from '@ferretry/kernel/contract';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import { fakeRuntimes } from '@ferretry/plugin-runtimes/contract/testing';
import { fakeTerminals } from '@ferretry/plugin-terminals/contract/testing';
import type { LivenessSample } from '@ferretry/plugin-terminals/contract';
import { WARDEN_OUTAGES, WARDEN_PICKUPS, WARDEN_STATE, type Outage } from '../../contract/index.ts';
import { REFLEX_NUDGE_MESSAGE, STOP_CHECK_GRACE_MS } from '../../daemon/lib/index.ts';
import { findAll } from '../../daemon/ask-reads.ts';
import { createWardenSubsystem } from '../../daemon/subsystem.ts';
import { wardenAsks } from '../support/asks.ts';
import { fakeKernel, wardenConfig } from '../support/kernel.ts';

/**
 * Feature 190 through the real subsystem, over fakes: the network is a fetch the test switches per host, the fleet is
 * eight autonomous ferrets silent behind frozen screens, and the clock only moves when the test moves it.
 */

const TICK = 30_000;
const STUCK = ['f1', 'f2', 'f3', 'f4', 'f5', 'f6', 'f7', 'f8'] as const;
type Host = 'api.anthropic.com' | 'api.openai.com';
type Net = 'up' | 'refused' | 'hang';

function world(options: { readonly config?: unknown; readonly extra?: boolean } = {}) {
  const config = wardenConfig(options.config ?? { enabled: true });
  const fake = fakeKernel({ config, start: '2026-12-20T18:00:00.000Z' });
  const net: Record<Host, Net> = { 'api.anthropic.com': 'up', 'api.openai.com': 'up' };
  const requests: string[] = [];
  const fetch: FetchPort = {
    request: async (url, init) => {
      const host = new URL(String(url)).host as Host;
      requests.push(host);
      if (net[host] === 'up') return new Response('', { status: 401 });
      if (net[host] === 'refused') throw Object.assign(new Error('Unable to connect'), { code: 'ConnectionRefused' });
      return await new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
      });
    },
  };
  const ferrets = new FakeFerrets();
  const conversation = fakeConversation();
  const modelWrote = (ferret: string, at: string): void =>
    conversation.setEvents(ferretId(ferret), [
      { kind: 'message', role: 'assistant', text: 'working', timestamp: at as never },
    ]);
  const samples: Record<string, LivenessSample> = {};
  const everyone = [
    ...STUCK,
    ...(options.extra === true
      ? ['person', 'ended', 'busy', 'done', 'held', 'waiting', 'question', 'owner-held', 'unreadable', 'long-work']
      : []),
  ];
  for (const id of everyone) {
    ferrets.add({
      id: ferretId(id),
      mode: id === 'person' ? 'interactive' : 'auto',
      state: id === 'ended' ? 'stopped' : 'working',
      ...(id === 'done' ? { finishedAt: '2026-12-20T17:30:00.000Z' as never } : {}),
    });
    ferrets.setPrompt(ferretId(id), { turnState: 'working' });
    modelWrote(id, '2026-12-20T17:00:00.000Z');
    samples[id] = { paneHash: `frozen-${id}`, subprocessAlive: false };
  }
  // The real ladder binds every act to a live launch; merely adding a working summary gives the fake no pane handle.
  ferrets.handle = async id =>
    (await ferrets.get(id))?.state === 'stopped' ? undefined : (ferrets.launchOf(id) as never);
  const pressed: string[] = [];
  const idle = new Set<string>();
  const held = new Set<string>();
  const ownerHeld = new Set<string>();
  const unreadable = new Set<string>();
  const stalled = new Set<string>();
  const question = conversation.question;
  conversation.question = async id => (stalled.has(id) ? await new Promise<never>(() => {}) : await question(id));
  const sent: string[] = [];
  const send = conversation.send;
  conversation.send = async (id, caller, request) => {
    if (request.message === 'continue') sent.push(id);
    return await send(id, caller, request);
  };
  // Escape now goes through the launch-bound harness, including its last-moment confirmation, rather than Conversation.
  const harnessFerrets = Object.assign(ferrets, {
    harness: async (ferret: string) => ({
      observe: async () => {
        if (unreadable.has(ferret)) throw new Error('unreadable');
        return {
          ok: true,
          value: { alive: true, dead: false, activeWork: !idle.has(ferret), promptReady: idle.has(ferret) },
        };
      },
      form: {
        keyOnly: async (_key: string, only: { launch: string; confirm: () => Promise<boolean> }) => {
          if (only.launch !== ferrets.launchOf(ferretId(ferret)) || !(await only.confirm()))
            return { ok: false, error: { refused: 'confirmation_declined', reason: 'withheld' } };
          pressed.push(ferret);
          return { ok: true, value: undefined };
        },
      },
    }),
  });
  const hold = { held: false };
  const { asks } = wardenAsks();
  const terminals = fakeTerminals([], { samples });
  terminals.paneWatchers = async id => ({ kind: 'read', watchers: held.has(id) ? 1 : 0 });
  const boot = () =>
    createWardenSubsystem({
      kernel: { ...fake.kernel, fetch } as typeof fake.kernel,
      accounts: () => ({ ownerHold: (id: string) => hold.held || ownerHeld.has(id) }) as never,
      ferrets,
      conversation,
      asks,
      usage: () => undefined,
      board: () => undefined,
      runtimes: () => fakeRuntimes(),
      terminals: () => terminals,
      monotonicMs: () => fake.kernel.clock.nowMs(),
    });
  let subsystem = boot();
  let disarm: (() => void) | undefined = subsystem.arm();
  const settle = async (): Promise<void> => {
    for (let turn = 0; turn < 12; turn += 1) await new Promise(resolve => setTimeout(resolve, 2));
  };
  const typedTo = async (ferret: string): Promise<string[]> =>
    (await conversation.sends(ferretId(ferret))).sends.map(send => send.message);
  const state = async (): Promise<Record<string, unknown>> =>
    ((await fake.kernel.state.read(WARDEN_STATE)) as { value?: Record<string, unknown> }).value ?? {};
  const outages = async (): Promise<readonly { since: number; until?: number }[]> =>
    ((await fake.kernel.state.read(WARDEN_OUTAGES)) as { value?: { outages: never[] } }).value?.outages ?? [];
  const pickups = async (): Promise<readonly Outage[]> =>
    ((await fake.kernel.state.read(WARDEN_PICKUPS)) as { value?: { outages: Outage[] } }).value?.outages ?? [];
  return {
    ...fake,
    ferrets: harnessFerrets,
    conversation,
    idle,
    held,
    ownerHeld,
    unreadable,
    stalled,
    sent,
    net,
    requests,
    pressed,
    hold,
    config,
    modelWrote,
    typedTo,
    state,
    outages,
    pickups,
    subsystem: () => subsystem,
    /** Lets `seconds` pass in whole ticks, each one settled before the next. */
    pass: async (seconds: number, step: number = TICK): Promise<void> => {
      for (let elapsed = 0; elapsed < seconds * 1000; elapsed += step) {
        await fake.clock.advance(step);
        await settle();
      }
    },
    settle,
    /** The network is cut: both hosts refuse. Nothing else says so: every act asks right before it acts. */
    cut: (): void => {
      net['api.anthropic.com'] = 'refused';
      net['api.openai.com'] = 'refused';
    },
    restore: (): void => {
      net['api.anthropic.com'] = 'up';
      net['api.openai.com'] = 'up';
    },
    disarm: (): void => {
      disarm?.();
      disarm = undefined;
    },
    /** A daemon restart: the monitor and every in-memory fact are gone, the state files stay. */
    restart: (): void => {
      disarm?.();
      subsystem = boot();
      disarm = subsystem.arm();
    },
    notices: async (): Promise<number> => (await findAll(asks, { state: ['open'] })).length,
  };
}

const nudged = async (w: ReturnType<typeof world>, id: string): Promise<boolean> =>
  (await w.typedTo(id)).includes(REFLEX_NUDGE_MESSAGE);

describe('the acts, through the wiring: what each reply of the two hosts does', () => {
  it('should act as today when one host answers although the other is refused', async () => {
    const w = world();
    w.net['api.anthropic.com'] = 'refused';
    await w.pass(10 * 60);
    should(await nudged(w, 'f3')).be.true();
    should(await w.outages()).eql([]);
  });

  it('should act as today when both hosts only time out (unknown)', async () => {
    const w = world();
    w.net['api.anthropic.com'] = 'hang';
    w.net['api.openai.com'] = 'hang';
    await w.pass(10 * 60, 5_000);
    should(await nudged(w, 'f3')).be.true();
    should(await w.outages()).eql([]);
  });

  it('should act as today when one host times out and the other is refused (unknown)', async () => {
    const w = world();
    w.net['api.anthropic.com'] = 'hang';
    w.net['api.openai.com'] = 'refused';
    await w.pass(10 * 60, 5_000);
    should(await nudged(w, 'f3')).be.true();
  });

  it('should ask each host at most once per 30 s however many ferrets are due at the same tick', async () => {
    const w = world();
    await w.pass(10 * 60);
    // Eight ferrets, one test per 30 s tick at most: never sixteen probes in one tick.
    should(w.requests.length).be.lessThanOrEqual(2 * 20 + 2);
  });
});

describe('eight stuck ferrets while both hosts are refused', () => {
  it('should do NOTHING while it lasts: no word, no Escape, no stop, no notice, no budget, no intent', async () => {
    const w = world();
    await w.pass(60);
    const quiet = await w.state();
    w.cut();
    await w.pass(20 * 60);
    for (const id of STUCK) should(await w.typedTo(id)).eql([]);
    should(w.pressed).eql([]);
    should(w.ferrets.stops).eql([]);
    should(await w.notices()).equal(0);
    const state = await w.state();
    should(state.interrupted ?? {}).eql({});
    should(state.actions ?? []).eql(quiet.actions ?? []);
    // The ledger is history only: one open outage.
    should((await w.outages()).map(o => o.until)).eql([undefined]);
  });

  it('should then run the ordinary ladder, its silence counted from the end of the outage, with no special word', async () => {
    const w = world();
    await w.pass(60);
    w.cut();
    await w.pass(20 * 60);
    w.restore();
    await w.pass(30);
    const [outage] = await w.outages();
    should(outage?.until).be.a.Number();
    // The first silence window after the end of the outage: nothing is typed, pressed or stopped.
    await w.pass(3 * 60);
    for (const id of STUCK) should(await w.typedTo(id)).eql([]);
    should(w.pressed).eql([]);
    // Then the ordinary nudge follows, once, and no "continue".
    await w.pass(10 * 60);
    for (const id of STUCK) {
      const typed = await w.typedTo(id);
      should(typed.filter(text => text === REFLEX_NUDGE_MESSAGE)).have.length(1);
      should(typed).not.containEql('continue');
    }
  });

  it('should skip a due act on a ferret that fell silent after the network went, then act when it is back', async () => {
    const w = world();
    w.cut();
    await w.pass(20 * 60);
    should(w.pressed).eql([]);
    w.restore();
    await w.pass(30 * 60);
    should(w.pressed.length).be.greaterThan(0);
  });
});

describe('the stop check while the internet is down', () => {
  const followedUp = (w: ReturnType<typeof world>): boolean =>
    w.logged.some(line => line.startsWith('fleet.warden_stop_check'));

  it('should not look at a failed stop while both hosts are refused, and look at it once the network is back', async () => {
    const w = world();
    w.ferrets.failStops(ferretId('f1'), 1);
    w.cut();
    w.subsystem().stopping('f1', 'stop', w.ferrets.launchOf(ferretId('f1')));
    await w.ferrets.stop(ferretId('f1'), 'polite', 'stopped by owner').catch(() => undefined);
    // Small steps: a probe that is in the air must not see its own deadline pass in one big jump of the fake clock.
    await w.pass(STOP_CHECK_GRACE_MS / 1000 + 60, 5_000);
    const attempted = w.ferrets.stops.length;
    await w.pass(120, 5_000);
    should(w.ferrets.stops).have.length(attempted);
    should(followedUp(w)).be.false();
    w.restore();
    for (let step = 0; step < 12 && !followedUp(w); step += 1) {
      await w.clock.advance(5_000);
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    should(followedUp(w)).be.true();
  });
});

describe('a daemon stopped while the test is in the air', () => {
  it('should write no outage after it is disarmed', async () => {
    const w = world();
    w.cut();
    w.disarm();
    await w.pass(10 * 60);
    should(await w.outages()).eql([]);
  });
});

describe('the fleet-wide pick-up after a ten-minute cut', () => {
  it('should pick up eight cut turns exactly once, leads first, and never double-nudge with the ladder after restart', async () => {
    const w = world({ extra: true });
    await w.pass(30);
    w.cut();
    await w.pass(30);
    for (const id of [
      ...STUCK,
      'person',
      'ended',
      'held',
      'waiting',
      'question',
      'owner-held',
      'unreadable',
      'long-work',
    ]) {
      if (id !== 'ended') w.ferrets.setState(ferretId(id), 'idle');
      w.ferrets.setPrompt(ferretId(id), { turnState: 'your-turn', turnStateAt: String(w.kernel.clock.now()) });
      w.idle.add(id);
    }
    // The child sorts before its lead by id: only the common wave planner may put the lead first.
    const f1 = await w.ferrets.get(ferretId('f1'));
    w.ferrets.add({ ...f1, id: ferretId('f1'), parent: ferretId('f8') });
    w.held.add('held');
    w.ownerHeld.add('owner-held');
    w.unreadable.add('unreadable');
    w.conversation.askQuestion(ferretId('question'), 'q1');
    const waiting = await w.ferrets.get(ferretId('waiting'));
    w.ferrets.add({
      ...waiting,
      id: ferretId('waiting'),
      waiting: { since: w.kernel.clock.now(), condition: 'owner decision' },
    });
    const longWork = await w.ferrets.get(ferretId('long-work'));
    w.ferrets.add({
      ...longWork,
      id: ferretId('long-work'),
      working: { since: w.kernel.clock.now(), until: '2026-12-20T23:00:00.000Z' as never },
    });
    await w.pass(9 * 60 + 30);
    for (const id of STUCK) should(await w.typedTo(id)).eql([]);
    should(w.pressed).eql([]);
    w.restore();
    await w.pass(30);
    should(w.sent.length).be.lessThanOrEqual(3);
    const firstNotes = (await w.state()).recoveryNotes as Record<string, unknown>;
    for (const id of w.sent) should(firstNotes[id]).containEql({ message: 'continue', tries: 1, closed: true });
    w.restart();
    await w.pass(120);
    should(w.sent).have.length(8);
    should(w.sent.indexOf('f8')).be.lessThan(w.sent.indexOf('f1'));
    for (const id of STUCK) should(await w.typedTo(id)).eql(['continue']);
    for (const id of [
      'person',
      'ended',
      'busy',
      'held',
      'waiting',
      'question',
      'owner-held',
      'unreadable',
      'long-work',
    ])
      should(await w.typedTo(id)).eql([]);
    await w.pass(12 * 60);
    for (const id of STUCK) should(await w.typedTo(id)).eql(['continue']);
    w.disarm();
  });

  it('should send nothing when the owner has nudging off', async () => {
    const w = world({ config: { enabled: true, mayActAlone: { nudge: false } } });
    w.cut();
    await w.pass(30);
    w.ferrets.setState(ferretId('f1'), 'idle');
    w.ferrets.setPrompt(ferretId('f1'), { turnState: 'your-turn', turnStateAt: String(w.kernel.clock.now()) });
    w.idle.add('f1');
    await w.pass(10 * 60);
    w.restore();
    await w.pass(12 * 60);
    should(w.sent).eql([]);
    should((await w.outages())[0]?.until).be.a.Number();
    should((await w.pickups())[0]).not.have.property('pickedUp');
    w.disarm();
  });

  it('should leave the ordinary silence floor for a working turn that never ended', async () => {
    const w = world();
    w.cut();
    await w.pass(30);
    w.ferrets.setPrompt(ferretId('f1'), { turnState: 'working', turnStateAt: String(w.kernel.clock.now()) });
    await w.pass(10 * 60);
    w.restore();
    await w.pass(9 * 60);
    should(await w.typedTo('f1')).eql([REFLEX_NUDGE_MESSAGE]);
    w.disarm();
  });

  it('should bound an unreadable ferret and still release the other cut ferrets', async () => {
    const w = world();
    w.cut();
    await w.pass(30);
    for (const id of ['f1', 'f2']) {
      w.ferrets.setState(ferretId(id), 'idle');
      w.ferrets.setPrompt(ferretId(id), { turnState: 'your-turn', turnStateAt: String(w.kernel.clock.now()) });
      w.idle.add(id);
    }
    w.stalled.add('f1');
    await w.pass(10 * 60);
    w.restore();
    // Let the read bound fire without jumping over the following healthy read's own deadline.
    await w.pass(180, 5_000);
    should(await w.typedTo('f1')).eql([]);
    should(await w.typedTo('f2')).eql(['continue']);
    w.disarm();
  });

  it('should reconcile the same mailbox id after a restart between send and ledger mark without another send', async () => {
    const w = world();
    w.cut();
    await w.pass(30);
    w.ferrets.setState(ferretId('f1'), 'idle');
    w.ferrets.setPrompt(ferretId('f1'), { turnState: 'your-turn', turnStateAt: String(w.kernel.clock.now()) });
    w.idle.add('f1');
    await w.pass(10 * 60);
    const update = w.kernel.state.update;
    let failMark = true;
    w.kernel.state.update = async (file, change, name) =>
      await update(
        file,
        async current => {
          const next = await change(current);
          if (file === WARDEN_PICKUPS && failMark && JSON.stringify(next).includes('pickedUp'))
            throw new Error('daemon stopped after mailbox accepted');
          return next;
        },
        name,
      );
    w.restore();
    await w.pass(30);
    should(await w.typedTo('f1')).eql(['continue']);
    should((await w.pickups())[0]).not.have.property('pickedUp');
    failMark = false;
    w.restart();
    await w.pass(60);
    should(await w.typedTo('f1')).eql(['continue']);
    should(w.sent).eql(['f1']);
    should((await w.pickups())[0])
      .have.property('pickedUp')
      .eql(['f1']);
    w.disarm();
  });
});

describe('pickup reads the verdict, not the network history', () => {
  it('picks up a closed memory cut even when every network history read and write is lost', async () => {
    const w = world();
    const read = w.kernel.state.read;
    const update = w.kernel.state.update;
    w.kernel.state.read = async (file, name) => {
      if (file === WARDEN_OUTAGES) throw new Error('history unavailable');
      return await read(file, name);
    };
    w.kernel.state.update = async (file, change, name) => {
      if (file === WARDEN_OUTAGES) throw new Error('history write lost');
      return await update(file, change, name);
    };
    w.cut();
    await w.pass(30);
    w.ferrets.setState(ferretId('f1'), 'idle');
    w.ferrets.setPrompt(ferretId('f1'), { turnState: 'your-turn', turnStateAt: String(w.kernel.clock.now()) });
    w.idle.add('f1');
    await w.pass(10 * 60);
    should(w.sent).eql([]);
    w.restore();
    await w.pass(60);
    w.disarm();
    should(await w.typedTo('f1')).eql(['continue']);
    should((await w.pickups())[0]?.pickedUp).eql(['f1']);
  });

  it('never starts from a closed history row when the verdict has seen no outage', async () => {
    const w = world();
    const now = w.kernel.clock.nowMs();
    await w.kernel.state.write(WARDEN_OUTAGES, { format: 1, outages: [{ since: now - 600_000, until: now }] });
    w.ferrets.setState(ferretId('f1'), 'idle');
    w.ferrets.setPrompt(ferretId('f1'), { turnState: 'your-turn', turnStateAt: String(w.kernel.clock.now()) });
    w.idle.add('f1');
    await w.pass(60);
    w.disarm();
    should(await w.typedTo('f1')).eql([]);
    should(await w.pickups()).eql([]);
  });

  it('loses an uncopied cut on a restart during the outage and leaves that old ended turn to ordinary recovery', async () => {
    const w = world();
    w.cut();
    await w.pass(30);
    w.ferrets.setState(ferretId('f1'), 'idle');
    w.ferrets.setPrompt(ferretId('f1'), { turnState: 'your-turn', turnStateAt: String(w.kernel.clock.now()) });
    w.idle.add('f1');
    await w.pass(180);
    w.restart();
    await w.pass(120);
    w.restore();
    await w.pass(90);
    w.disarm();
    should(await w.typedTo('f1')).eql([]);
  });
});
