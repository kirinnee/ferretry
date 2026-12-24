import { describe, it } from 'bun:test';
import should from 'should';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import type { FetchPort } from '@ferretry/kernel/contract';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import { fakeRuntimes } from '@ferretry/plugin-runtimes/contract/testing';
import { fakeTerminals } from '@ferretry/plugin-terminals/contract/testing';
import type { LivenessSample } from '@ferretry/plugin-terminals/contract';
import { WARDEN_OUTAGES, WARDEN_STATE } from '../../contract/index.ts';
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
    w.logged.some(line => line.startsWith('fleet.warden_stop_'));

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

function endTurns(w: ReturnType<typeof world>, ids: readonly string[]): void {
  for (const id of ids) {
    w.ferrets.setState(ferretId(id), 'idle');
    w.ferrets.setPrompt(ferretId(id), { turnState: 'your-turn', turnStateAt: String(w.kernel.clock.now()) });
    w.idle.add(id);
  }
}

describe('the fleet-wide pick-up after a ten-minute cut', () => {
  it('should pick up eight cut turns exactly once on the real ladder, leads first, and leave no row behind', async () => {
    const w = world({ extra: true });
    await w.pass(30);
    w.cut();
    await w.pass(30);
    endTurns(w, [...STUCK, 'person', 'held', 'waiting', 'question', 'owner-held', 'unreadable', 'long-work']);
    w.ferrets.setPrompt(ferretId('ended'), { turnState: 'your-turn', turnStateAt: String(w.kernel.clock.now()) });
    w.idle.add('ended');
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
    // A pick-up is settled: it leaves no recovery row behind to weaken the ordinary ladder.
    should((await w.state()).recoveryNotes ?? {}).eql({});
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
    endTurns(w, ['f1']);
    await w.pass(10 * 60);
    w.restore();
    await w.pass(12 * 60);
    should(w.sent).eql([]);
    should((await w.outages())[0]?.until).be.a.Number();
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
    endTurns(w, ['f1', 'f2']);
    w.stalled.add('f1');
    await w.pass(10 * 60);
    w.restore();
    // Let the read bound fire without jumping over the following healthy read's own deadline.
    await w.pass(180, 5_000);
    should(await w.typedTo('f1')).eql([]);
    should(await w.typedTo('f2')).eql(['continue']);
    w.disarm();
  });

  it('r3 E: a ferret picked up after the cut and frozen again in its NEXT working turn is still nudged by the ordinary ladder', async () => {
    const w = world();
    w.cut();
    await w.pass(30);
    endTurns(w, ['f1']);
    w.restore();
    await w.pass(60);
    should(await w.typedTo('f1')).eql(['continue']);
    // Its next turn: working again on the same launch, then silent behind a frozen screen.
    w.ferrets.setState(ferretId('f1'), 'working');
    w.ferrets.setPrompt(ferretId('f1'), { turnState: 'working', turnStateAt: String(w.kernel.clock.now()) });
    w.idle.delete('f1');
    w.modelWrote('f1', new Date(w.kernel.clock.nowMs()).toISOString());
    await w.pass(12 * 60);
    w.disarm();
    should(await w.typedTo('f1')).eql(['continue', REFLEX_NUDGE_MESSAGE]);
  });

  it('r3: a restarted daemon sends no pick-up and no second continue', async () => {
    const w = world();
    w.cut();
    await w.pass(30);
    endTurns(w, STUCK);
    w.restore();
    await w.pass(30);
    const first = [...w.sent];
    should(first.length).be.within(1, 3);
    w.restart();
    await w.pass(15 * 60);
    w.disarm();
    // Nobody got a second continue, and the ferrets not yet reached get no automatic one: the pick-up ended with the process.
    should(w.sent).eql(first);
  });

  it('r3: a cut closed while the daemon is down is no pick-up either', async () => {
    const w = world();
    w.cut();
    await w.pass(30);
    endTurns(w, ['f1']);
    await w.pass(180);
    w.restart();
    await w.pass(120);
    w.restore();
    await w.pass(90);
    w.disarm();
    should(await w.typedTo('f1')).eql([]);
  });

  it('should stop a wave when the shared verdict turns offline after the first send', async () => {
    const w = world();
    w.cut();
    await w.pass(30);
    endTurns(w, ['f1', 'f2', 'f3']);
    const send = w.conversation.send;
    w.conversation.send = async (...args) => {
      const answer = await send(...args);
      if (args[2].message === 'continue') {
        w.cut();
        await w.clock.advance(30_000);
      }
      return answer;
    };
    w.restore();
    await w.pass(30);
    w.disarm();
    should(w.sent).have.length(1);
  });

  it('should inherit ordinary nudge fail-open semantics for unknown connectivity after a proved close', async () => {
    const w = world();
    w.cut();
    await w.pass(30);
    endTurns(w, ['f1', 'f2', 'f3', 'f4']);
    w.restore();
    await w.pass(30);
    should(w.sent).have.length(3);
    w.net['api.anthropic.com'] = 'hang';
    w.net['api.openai.com'] = 'hang';
    await w.pass(90, 5_000);
    w.disarm();
    should(w.sent).have.length(4);
  });

  it('should not send twice for one unchanged ended turn across overlapping cuts', async () => {
    const w = world();
    w.cut();
    await w.pass(30);
    endTurns(w, ['f1']);
    w.restore();
    await w.pass(30);
    should(await w.typedTo('f1')).eql(['continue']);
    w.cut();
    await w.pass(30);
    should(await w.outages()).have.length(2);
    w.restore();
    await w.pass(30);
    w.disarm();
    should(await w.typedTo('f1')).eql(['continue']);
  });

  it('should retry a refused pick-up under the same stable id', async () => {
    const w = world();
    w.cut();
    await w.pass(30);
    endTurns(w, ['f1']);
    const send = w.conversation.send;
    const attempts: string[] = [];
    w.conversation.send = async (id, caller, request) => {
      if (request.message === 'continue') {
        attempts.push(request.sendId!);
        if (attempts.length === 1) return { ok: false, error: { code: 'send_refused', message: 'refused' } };
      }
      return await send(id, caller, request);
    };
    w.restore();
    await w.pass(30);
    should(await w.typedTo('f1')).eql([]);
    await w.pass(90);
    w.disarm();
    should(attempts).have.length(2);
    should(attempts[0]).equal(attempts[1]);
    should(await w.typedTo('f1')).eql(['continue']);
  });

  it('should still release later independent ferrets when one full wave is refused', async () => {
    const w = world();
    w.cut();
    await w.pass(30);
    endTurns(w, ['f1', 'f2', 'f3', 'f4']);
    const send = w.conversation.send;
    w.conversation.send = async (...args) => {
      if (args[0] !== 'f4' && args[2].message === 'continue')
        return { ok: false, error: { code: 'send_refused', message: 'refused' } };
      return await send(...args);
    };
    w.restore();
    await w.pass(11 * 60);
    w.disarm();
    should(await w.typedTo('f4')).eql(['continue']);
  });

  it('should bound stalled pending receipts without starving a healthy later ferret', async () => {
    const w = world();
    w.cut();
    await w.pass(30);
    endTurns(w, ['f1', 'f2', 'f3', 'f4']);
    const send = w.conversation.send;
    const receipt = w.conversation.sendRecord;
    const attempts: string[] = [];
    w.conversation.send = async (id, caller, request) => {
      if (request.message === 'continue' && id !== 'f4') {
        attempts.push(id);
        return { ok: false, error: { code: 'send_refused', message: 'refused before accepting' } };
      }
      return await send(id, caller, request);
    };
    w.conversation.sendRecord = async (id, sendId) =>
      id === 'f4' ? await receipt(id, sendId) : await new Promise<never>(() => {});
    w.restore();
    await w.pass(120, 5_000);
    w.disarm();
    should(attempts).eql(['f1', 'f2', 'f3']);
    should(await w.typedTo('f4')).eql(['continue']);
  });

  it('should not let a candidate that keeps losing its idle proof starve a later ferret', async () => {
    const w = world();
    w.cut();
    await w.pass(30);
    endTurns(w, ['f1', 'f2', 'f3', 'f4']);
    const prompt = w.ferrets.prompt.bind(w.ferrets);
    const reads = new Map<string, number>();
    w.ferrets.prompt = async (...args) => {
      const answer = await prompt(...args);
      if (args[0] !== 'f4' && new Error().stack?.includes('190-offline.feature.ts')) {
        const count = (reads.get(args[0]) ?? 0) + 1;
        reads.set(args[0], count);
        if (count % 2 === 0) return { ...answer, turnState: 'working' };
      }
      return answer;
    };
    w.restore();
    await w.pass(11 * 60);
    w.disarm();
    should(reads.get('f1')).be.greaterThan(10);
    should(await w.typedTo('f4')).eql(['continue']);
  });
});

describe('the last check before the Mailbox submit', () => {
  it('should withhold a watcher that takes the pane after the final hold read', async () => {
    const w = world();
    w.cut();
    await w.pass(30);
    endTurns(w, ['f1']);
    const prompt = w.ferrets.prompt.bind(w.ferrets);
    let pickupTurnReads = 0;
    w.ferrets.prompt = async (...args) => {
      const answer = await prompt(...args);
      if (args[0] === 'f1' && new Error().stack?.includes('190-offline.feature.ts') && ++pickupTurnReads === 2)
        w.held.add('f1');
      return answer;
    };
    w.restore();
    await w.pass(30);
    w.disarm();
    should(w.held.has('f1')).be.true();
    should(await w.typedTo('f1')).eql([]);
  });

  for (const late of ['hold', 'settings', 'turn', 'question', 'launch'] as const) {
    it(`should re-check ${late} immediately before ordinary ladder admission`, async () => {
      const w = world();
      await w.pass(30);
      w.cut();
      await w.pass(30);
      endTurns(w, ['f1']);
      const harness = (w.ferrets.harness as FakeFerrets['harness']).bind(w.ferrets);
      let readings = 0;
      let changed = false;
      (w.ferrets as { harness: unknown }).harness = async (...args: Parameters<FakeFerrets['harness']>) => {
        const found = await harness(...args);
        if (args[0] === 'f1' && new Error().stack?.includes('190-offline.feature.ts') && ++readings === 3) {
          changed = true;
          if (late === 'hold') w.held.add('f1');
          if (late === 'settings') w.config.set({ enabled: true, mayActAlone: { nudge: false } });
          if (late === 'turn') w.ferrets.setState(ferretId('f1'), 'working');
          if (late === 'question') w.conversation.askQuestion(ferretId('f1'), 'late-question');
          if (late === 'launch') w.ferrets.handle = async () => 'new-launch' as never;
        }
        return found;
      };
      w.restore();
      await w.pass(30);
      w.disarm();
      should(changed).be.true();
      should(await w.typedTo('f1')).eql([]);
    });
  }

  for (const change of ['question', 'disarm', 'hold', 'off'] as const) {
    it(`r3 #1: should withhold a pick-up when ${change} arrives after the durable ladder intent`, async () => {
      const w = world();
      w.cut();
      await w.pass(30);
      endTurns(w, ['f1']);
      const update = w.kernel.state.update;
      let changed = false;
      w.kernel.state.update = async (file, changeState, name) => {
        const result = await update(file, changeState, name);
        if (
          file === WARDEN_STATE &&
          !changed &&
          result.ok &&
          JSON.stringify(result.value).includes('"phase":"intended"')
        ) {
          changed = true;
          if (change === 'question') w.conversation.askQuestion(ferretId('f1'), 'question-after-intent');
          else if (change === 'hold') w.held.add('f1');
          else if (change === 'off') w.config.set({ enabled: true, mayActAlone: { nudge: false } });
          else w.disarm();
        }
        return result;
      };
      w.restore();
      await w.pass(30);
      w.disarm();
      should(changed).be.true();
      should(await w.typedTo('f1')).eql([]);
    });
  }
});

describe('the pick-up never holds the sweep lane', () => {
  it('should release the lane when a pick-up fleet read stalls', async () => {
    const w = world();
    w.cut();
    await w.pass(30);
    const list = w.ferrets.list.bind(w.ferrets);
    let inPickup = false;
    let release!: () => void;
    const stall = new Promise<void>(resolve => {
      release = resolve;
    });
    w.ferrets.list = async (...args) => {
      if (new Error().stack?.includes('190-offline.feature.ts')) {
        inPickup = true;
        await stall;
      }
      return await list(...args);
    };
    w.restore();
    await w.pass(30);
    should(inPickup).be.true();
    let completed = false;
    const owner = w
      .subsystem()
      .run(false)
      .finally(() => {
        completed = true;
      });
    await w.pass(90, 5_000);
    const completedWhileStalled = completed;
    w.disarm();
    release();
    await owner;
    should(completedWhileStalled).be.true();
  });

  it('r3 #2: a stalled read inside the ladder gate releases the lane at the deadline, and the next ferret still gets its turn', async () => {
    const w = world();
    w.cut();
    await w.pass(30);
    endTurns(w, ['f1', 'f2']);
    const prompt = w.ferrets.prompt.bind(w.ferrets);
    let entered = false;
    let release!: () => void;
    const stall = new Promise<void>(resolve => {
      release = resolve;
    });
    w.ferrets.prompt = async (...args) => {
      if (args[0] === 'f1' && new Error().stack?.includes('stuck-gate.ts')) {
        entered = true;
        await stall;
      }
      return await prompt(...args);
    };
    w.restore();
    await w.pass(30);
    should(entered).be.true();
    let completed = false;
    const sweep = w
      .subsystem()
      .run(false)
      .then(() => {
        completed = true;
      });
    try {
      await w.pass(90, 5_000);
      should({ completed, f2: await w.typedTo('f2') }).eql({ completed: true, f2: ['continue'] });
    } finally {
      w.disarm();
      release();
      await sweep;
    }
    // The late completion of the stalled read can never send.
    should(await w.typedTo('f1')).eql([]);
  });
});

describe('pickup reads the verdict, not the network history', () => {
  it('should pick up a closed memory cut even when every network history read and write is lost', async () => {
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
    endTurns(w, ['f1']);
    await w.pass(10 * 60);
    should(w.sent).eql([]);
    w.restore();
    await w.pass(60);
    w.disarm();
    should(await w.typedTo('f1')).eql(['continue']);
  });

  it('should never start from a closed history row when the verdict has seen no outage', async () => {
    const w = world();
    const now = w.kernel.clock.nowMs();
    await w.kernel.state.write(WARDEN_OUTAGES, { format: 1, outages: [{ since: now - 600_000, until: now }] });
    endTurns(w, ['f1']);
    await w.pass(60);
    w.disarm();
    should(await w.typedTo('f1')).eql([]);
  });
});
