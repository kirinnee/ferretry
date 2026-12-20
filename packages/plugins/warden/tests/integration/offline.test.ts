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
  const everyone = [...STUCK, ...(options.extra === true ? ['person', 'ended', 'busy', 'done'] : [])];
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
  const pressed: string[] = [];
  conversation.interrupt = async ferret => {
    pressed.push(ferret);
    return { ok: true, value: { pressed: true } };
  };
  const hold = { held: false };
  const { asks } = wardenAsks();
  const terminals = fakeTerminals([], { samples });
  const boot = () =>
    createWardenSubsystem({
      kernel: { ...fake.kernel, fetch } as typeof fake.kernel,
      accounts: () => ({ ownerHold: () => hold.held }) as never,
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
    for (let turn = 0; turn < 4; turn += 1) await new Promise(resolve => setTimeout(resolve, 2));
  };
  const typedTo = async (ferret: string): Promise<string[]> =>
    (await conversation.sends(ferretId(ferret))).sends.map(send => send.message);
  const state = async (): Promise<Record<string, unknown>> =>
    ((await fake.kernel.state.read(WARDEN_STATE)) as { value?: Record<string, unknown> }).value ?? {};
  const outages = async (): Promise<readonly { since: number; until?: number; pickedUp: string[] }[]> =>
    ((await fake.kernel.state.read(WARDEN_OUTAGES)) as { value?: { outages: never[] } }).value?.outages ?? [];
  return {
    ...fake,
    ferrets,
    conversation,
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
    pass: async (seconds: number): Promise<void> => {
      for (let elapsed = 0; elapsed < seconds * 1000; elapsed += TICK) {
        await fake.clock.advance(TICK);
        await settle();
      }
    },
    settle,
    /** The network is cut: both hosts refuse, and two ferrets' turns fail within the minute. */
    cut: async (): Promise<void> => {
      net['api.anthropic.com'] = 'refused';
      net['api.openai.com'] = 'refused';
      subsystem.failedTurn('f1');
      subsystem.failedTurn('f2');
      await settle();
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

const continued = async (w: ReturnType<typeof world>, ids: readonly string[] = STUCK): Promise<string[]> =>
  await Promise.all(ids.map(async id => `${id}:${(await w.typedTo(id)).filter(text => text === 'continue').length}`));

describe('the connectivity verdict, through the wiring', () => {
  it('should read ONLINE when Anthropic is refused but OpenAI answers: no outage, nothing held', async () => {
    const w = world();
    w.net['api.anthropic.com'] = 'refused';
    w.subsystem().failedTurn('f1');
    w.subsystem().failedTurn('f2');
    await w.settle();
    should([...w.requests].sort()).eql(['api.anthropic.com', 'api.openai.com']);
    should(await w.outages()).eql([]);
  });

  it('should read UNKNOWN when the hosts only time out: no outage, and the machine acts as before', async () => {
    const w = world();
    w.net['api.anthropic.com'] = 'hang';
    w.net['api.openai.com'] = 'hang';
    w.subsystem().failedTurn('f1');
    w.subsystem().failedTurn('f2');
    await w.settle();
    await w.clock.advance(5_000);
    await w.settle();
    should(await w.outages()).eql([]);
    await w.pass(30 * 60);
    should(await w.outages()).eql([]);
    // The ladder was never held: the silent ferrets were nudged on time.
    should((await w.typedTo('f3')).some(text => text === REFLEX_NUDGE_MESSAGE)).be.true();
  });

  it('should make ONE look at most one probe per host, however many signs it hears', async () => {
    const w = world();
    for (const id of STUCK) w.subsystem().failedTurn(id);
    for (const id of STUCK) w.subsystem().failedTurn(id);
    await w.settle();
    should(w.requests).have.length(2);
  });

  it('should need two ferrets: one failed turn, said twice, tests nothing', async () => {
    const w = world();
    w.subsystem().failedTurn('f1');
    w.subsystem().failedTurn('f1');
    await w.settle();
    should(w.requests).have.length(0);
  });

  it('should open ONE outage when both hosts are refused, and keep testing every 30 s until one answers', async () => {
    const w = world();
    await w.cut();
    should((await w.outages()).map(o => o.until)).eql([undefined]);
    const before = w.requests.length;
    await w.pass(120);
    should(w.requests.length - before).equal(8);
    w.restore();
    await w.pass(30);
    const [outage] = await w.outages();
    should(outage?.until).be.a.Number();
  });
});

describe('eight stuck ferrets through a ten-minute outage', () => {
  it('should do NOTHING while it lasts: no word, no Escape, no stop, no notice, no budget, no intent', async () => {
    const w = world();
    // Four minutes of silence: not yet due.
    await w.pass(4 * 60);
    const quiet = await w.state();
    await w.cut();
    // Ten minutes down: every one of them would be due, twice over.
    await w.pass(10 * 60);
    for (const id of STUCK) should(await w.typedTo(id)).eql([]);
    should(w.pressed).eql([]);
    should(w.ferrets.stops).eql([]);
    should(await w.notices()).equal(0);
    const state = await w.state();
    should(state.interrupted ?? {}).eql({});
    should(state.actions ?? []).eql(quiet.actions ?? []);
    should(state.launches ?? {}).eql(quiet.launches ?? {});
  });

  it('should then pick each one up ONCE, and press NO Escape for a whole silence window after', async () => {
    const w = world();
    await w.pass(4 * 60);
    await w.cut();
    await w.pass(10 * 60);
    w.restore();
    // The first tick back ends the outage; three ferrets a tick after that.
    await w.pass(30 + 3 * 30);
    should(await continued(w)).eql(STUCK.map(id => `${id}:1`));
    const [outage] = await w.outages();
    should([...(outage?.pickedUp ?? [])].sort()).eql([...STUCK]);
    // Nothing is due for five minutes after the network came back (it came back half a minute into the first look): the pick-up comes first.
    await w.pass(3 * 60);
    should(w.pressed).eql([]);
    for (const id of STUCK) should(await w.typedTo(id)).not.containEql(REFLEX_NUDGE_MESSAGE);
    // The ordinary ladder then takes over, as before.
    await w.pass(25 * 60);
    should(w.pressed.length).be.greaterThan(0);
    // And the pick-up is never sent again.
    should(await continued(w)).eql(STUCK.map(id => `${id}:1`));
  });

  it('should pick up only the ferrets the outage cut: not a person’s, an ended one, a finished one or one that has made progress', async () => {
    const w = world({ extra: true });
    await w.pass(4 * 60);
    await w.cut();
    await w.pass(10 * 60);
    // `busy` wrote something after the outage began.
    w.modelWrote('busy', new Date(w.clock.nowMs()).toISOString());
    w.restore();
    await w.pass(30 + 3 * 30);
    should(await continued(w)).eql(STUCK.map(id => `${id}:1`));
    should(await continued(w, ['person', 'ended', 'busy', 'done'])).eql(['person:0', 'ended:0', 'busy:0', 'done:0']);
  });
});

describe('the pick-up, at the moment of delivery', () => {
  const outageThenBack = async (w: ReturnType<typeof world>): Promise<void> => {
    await w.pass(4 * 60);
    await w.cut();
    await w.pass(5 * 60);
    w.restore();
  };

  it('should wait for a person who holds the screen, then send once they let go', async () => {
    const w = world();
    await outageThenBack(w);
    w.hold.held = true;
    await w.pass(5 * 30);
    should(await continued(w)).eql(STUCK.map(id => `${id}:0`));
    w.hold.held = false;
    await w.pass(3 * 30);
    should(await continued(w)).eql(STUCK.map(id => `${id}:1`));
  });

  it('should wait while the owner has nudging off, and send when it is on again', async () => {
    const w = world({ config: { enabled: true, mayActAlone: { nudge: false } } });
    await outageThenBack(w);
    await w.pass(5 * 30);
    should(await continued(w)).eql(STUCK.map(id => `${id}:0`));
    w.config.set({ enabled: true, mayActAlone: { nudge: true } });
    await w.pass(3 * 30);
    should(await continued(w)).eql(STUCK.map(id => `${id}:1`));
  });

  it('should give up on a ferret nobody could tell within the half hour after the outage', async () => {
    const w = world();
    await outageThenBack(w);
    w.hold.held = true;
    await w.pass(31 * 60);
    w.hold.held = false;
    await w.pass(3 * 30);
    should(await continued(w)).eql(STUCK.map(id => `${id}:0`));
  });

  it('should send nothing after the feature is disarmed, and finish the work after a restart, still once', async () => {
    const w = world();
    await outageThenBack(w);
    // The first tick back ends the outage; the daemon stops before any pick-up.
    await w.pass(30);
    should((await w.outages())[0]?.until).be.a.Number();
    w.disarm();
    await w.pass(5 * 30);
    should(await continued(w)).eql(STUCK.map(id => `${id}:0`));
    w.restart();
    await w.pass(4 * 30);
    should(await continued(w)).eql(STUCK.map(id => `${id}:1`));
    w.restart();
    await w.pass(4 * 30);
    should(await continued(w)).eql(STUCK.map(id => `${id}:1`));
  });
});

describe('the stop check while the internet is down', () => {
  it('should look at a failed stop again only once the network is back', async () => {
    const w = world();
    w.ferrets.failStops(ferretId('f1'), 1);
    await w.cut();
    w.subsystem().stopping('f1', 'stop', w.ferrets.launchOf(ferretId('f1')));
    await w.ferrets.stop(ferretId('f1'), 'polite', 'stopped by owner').catch(() => undefined);
    await w.clock.advance(STOP_CHECK_GRACE_MS + 60_000);
    await w.settle();
    const attempted = w.ferrets.stops.length;
    await w.pass(120);
    should(w.ferrets.stops).have.length(attempted);
    w.restore();
    await w.pass(120);
    should(w.ferrets.stops.length).be.greaterThan(attempted);
  });
});
