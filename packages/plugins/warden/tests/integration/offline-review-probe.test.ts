import { describe, expect, it } from 'bun:test';
import should from 'should';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import type { FetchPort } from '@ferretry/kernel/contract';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import { fakeRuntimes } from '@ferretry/plugin-runtimes/contract/testing';
import { fakeTerminals } from '@ferretry/plugin-terminals/contract/testing';
import type { LivenessSample } from '@ferretry/plugin-terminals/contract';
import { WARDEN_OUTAGES, WARDEN_PICKUPS, WARDEN_STATE, type Outage } from '../../contract/index.ts';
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
      ? ['person', 'ended', 'busy', 'done', 'held', 'waiting', 'question', 'owner-held', 'unreadable']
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

describe('review probe', () => {
  function endTurns(w: ReturnType<typeof world>, ids: readonly string[]) {
    for (const id of ids) {
      w.ferrets.setState(ferretId(id), 'idle');
      w.ferrets.setPrompt(ferretId(id), { turnState: 'your-turn', turnStateAt: String(w.kernel.clock.now()) });
      w.idle.add(id);
    }
  }

  it('stops a wave when the shared verdict turns offline after the first send', async () => {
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
    expect(w.sent).toHaveLength(1);
  });

  it('inherits ordinary nudge fail-open semantics for unknown connectivity after a proved close', async () => {
    const w = world();
    w.cut();
    await w.pass(30);
    endTurns(w, ['f1', 'f2', 'f3', 'f4']);
    w.restore();
    await w.pass(30);
    expect(w.sent).toHaveLength(3);
    w.net['api.anthropic.com'] = 'hang';
    w.net['api.openai.com'] = 'hang';
    await w.pass(90, 5_000);
    w.disarm();
    expect(w.sent).toHaveLength(4);
  });

  it('does not send twice for one unchanged ended turn within both outage windows', async () => {
    const w = world();
    w.cut();
    await w.pass(30);
    endTurns(w, ['f1']);
    w.restore();
    await w.pass(30);
    expect(await w.typedTo('f1')).toEqual(['continue']);
    w.cut();
    await w.pass(30);
    should(await w.outages()).have.length(2);
    w.restore();
    await w.pass(30);
    w.disarm();
    expect(await w.typedTo('f1')).toEqual(['continue']);
  });

  it('writes no mark when disarm happens while a send is in flight', async () => {
    const w = world();
    w.cut();
    await w.pass(30);
    endTurns(w, ['f1']);
    const send = w.conversation.send;
    w.conversation.send = async (...args) => {
      const answer = await send(...args);
      if (args[2].message === 'continue') w.disarm();
      return answer;
    };
    w.restore();
    await w.pass(30);
    expect(await w.typedTo('f1')).toEqual(['continue']);
    expect((await w.pickups())[0]).not.toHaveProperty('pickedUp');
  });
});

it('review probe: a watcher that takes the pane after the final hold read still blocks continue', async () => {
  const w = world();
  w.cut();
  await w.pass(30);
  w.ferrets.setState(ferretId('f1'), 'idle');
  w.ferrets.setPrompt(ferretId('f1'), { turnState: 'your-turn', turnStateAt: String(w.kernel.clock.now()) });
  w.idle.add('f1');
  const prompt = w.ferrets.prompt.bind(w.ferrets);
  let pickupTurnReads = 0;
  w.ferrets.prompt = async (...args) => {
    const answer = await prompt(...args);
    // Precisely the turn proof after the surface check, on the final eligibility pass.
    if (args[0] === 'f1' && new Error().stack?.includes('190-offline.feature.ts') && ++pickupTurnReads === 2)
      w.held.add('f1');
    return answer;
  };
  w.restore();
  await w.pass(30);
  w.disarm();
  expect(w.held.has('f1')).toBe(true);
  expect(await w.typedTo('f1')).toEqual([]);
});

it('review probe: refusing one full wave still releases later independent ferrets', async () => {
  const w = world();
  w.cut();
  await w.pass(30);
  for (const id of ['f1', 'f2', 'f3', 'f4']) {
    w.ferrets.setState(ferretId(id), 'idle');
    w.ferrets.setPrompt(ferretId(id), { turnState: 'your-turn', turnStateAt: String(w.kernel.clock.now()) });
    w.idle.add(id);
  }
  const send = w.conversation.send;
  w.conversation.send = async (...args) => {
    if (args[0] !== 'f4' && args[2].message === 'continue')
      return { ok: false, error: { code: 'send_refused', message: 'refused' } };
    return await send(...args);
  };
  w.restore();
  await w.pass(11 * 60);
  w.disarm();
  expect(await w.typedTo('f4')).toEqual(['continue']);
});

it('review probe: restart before the mark retains the configured gap if the first ferret resumed', async () => {
  const w = world({ config: { enabled: true, revive: { waveSize: 1, waveGapSeconds: 120 } } });
  w.cut();
  await w.pass(30);
  for (const id of ['f1', 'f2']) {
    w.ferrets.setState(ferretId(id), 'idle');
    w.ferrets.setPrompt(ferretId(id), { turnState: 'your-turn', turnStateAt: String(w.kernel.clock.now()) });
    w.idle.add(id);
  }
  const update = w.kernel.state.update;
  let fail = true;
  w.kernel.state.update = async (file, change, name) =>
    await update(
      file,
      async current => {
        const next = await change(current);
        if (file === WARDEN_PICKUPS && fail && JSON.stringify(next).includes('pickedUp')) throw new Error('crash');
        return next;
      },
      name,
    );
  w.restore();
  await w.pass(30);
  expect(w.sent).toEqual(['f1']);
  w.ferrets.setState(ferretId('f1'), 'working');
  w.ferrets.setPrompt(ferretId('f1'), { turnState: 'working', turnStateAt: String(w.kernel.clock.now()) });
  w.idle.delete('f1');
  fail = false;
  w.restart();
  await w.pass(30);
  w.disarm();
  expect(w.sent).toEqual(['f1']);
});

it('review probe: a stalled pickup fleet read releases the Warden sweep lane', async () => {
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
  expect(inPickup).toBe(true);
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
  expect(completedWhileStalled).toBe(true);
});

for (const late of ['hold', 'settings', 'turn', 'question', 'launch'] as const) {
  it(`rechecks ${late} immediately before ordinary ladder admission`, async () => {
    const w = world();
    await w.pass(30);
    w.cut();
    await w.pass(30);
    w.ferrets.setState(ferretId('f1'), 'idle');
    w.ferrets.setPrompt(ferretId('f1'), { turnState: 'your-turn', turnStateAt: String(w.kernel.clock.now()) });
    w.idle.add('f1');
    const harness = w.ferrets.harness.bind(w.ferrets);
    let readings = 0;
    let changed = false;
    w.ferrets.harness = async (...args) => {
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
    expect(changed).toBe(true);
    expect(await w.typedTo('f1')).toEqual([]);
  });
}

it('checks the stable Mailbox receipt before a ladder nudge after the pickup window, even if the acceptance mark never committed', async () => {
  const w = world();
  w.cut();
  await w.pass(30);
  w.ferrets.setState(ferretId('f1'), 'idle');
  w.ferrets.setPrompt(ferretId('f1'), { turnState: 'your-turn', turnStateAt: String(w.kernel.clock.now()) });
  w.idle.add('f1');
  const update = w.kernel.state.update;
  w.kernel.state.update = async (file, change, name) =>
    await update(
      file,
      async current => {
        const next = await change(current);
        if (file === WARDEN_PICKUPS && JSON.stringify(next).includes('pickedUp')) throw new Error('mark unavailable');
        return next;
      },
      name,
    );
  w.restore();
  await w.pass(30);
  expect(await w.typedTo('f1')).toEqual(['continue']);
  w.restart();
  await w.pass(13 * 60);
  w.disarm();
  expect(await w.typedTo('f1')).toEqual(['continue']);
  expect(w.sent).toEqual(['f1']);
  expect((await w.state()).recoveryNotes).not.toHaveProperty('f1');
});

it('bounds stalled pending receipts without retrying those turns or starving a healthy later ferret', async () => {
  const w = world();
  w.cut();
  await w.pass(30);
  for (const id of ['f1', 'f2', 'f3', 'f4']) {
    w.ferrets.setState(ferretId(id), 'idle');
    w.ferrets.setPrompt(ferretId(id), { turnState: 'your-turn', turnStateAt: String(w.kernel.clock.now()) });
    w.idle.add(id);
  }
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
  expect(attempts).toEqual(['f1', 'f2', 'f3']);
  expect(await w.typedTo('f4')).toEqual(['continue']);
});

it('r2 review: a candidate repeatedly losing its idle proof cannot starve a later ferret', async () => {
  const w = world();
  w.cut();
  await w.pass(30);
  for (const name of ['f1', 'f2', 'f3', 'f4']) {
    const id = ferretId(name);
    w.ferrets.setState(id, 'idle');
    w.ferrets.setPrompt(id, { turnState: 'your-turn', turnStateAt: String(w.kernel.clock.now()) });
    w.idle.add(id);
  }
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
  expect(reads.get('f1')).toBeGreaterThan(10);
  expect(await w.typedTo('f4')).toEqual(['continue']);
});

it('retries a refused pickup through the planner under the same stable id without ladder follow-up', async () => {
  const w = world();
  w.cut();
  await w.pass(30);
  w.ferrets.setState(ferretId('f1'), 'idle');
  w.ferrets.setPrompt(ferretId('f1'), { turnState: 'your-turn', turnStateAt: String(w.kernel.clock.now()) });
  w.idle.add('f1');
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
  expect(await w.typedTo('f1')).toEqual([]);
  expect((await w.pickups())[0]).not.toHaveProperty('pickedUp');
  await w.pass(90);
  w.disarm();
  expect(attempts).toHaveLength(2);
  expect(attempts[0]).toBe(attempts[1]);
  expect(await w.typedTo('f1')).toEqual(['continue']);
});
