import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import type { FetchPort } from '@ferretry/kernel/contract';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import { fakeRuntimes } from '@ferretry/plugin-runtimes/contract/testing';
import { fakeTerminals } from '@ferretry/plugin-terminals/contract/testing';
import type { LivenessSample } from '@ferretry/plugin-terminals/contract';
import { WARDEN_OUTAGES, WARDEN_STATE } from '../../contract/index.ts';
import { REFLEX_NUDGE_MESSAGE } from '../../daemon/lib/index.ts';
import { findAll } from '../../daemon/ask-reads.ts';
import { createWardenSubsystem } from '../../daemon/subsystem.ts';
import { wardenAsks } from '../support/asks.ts';
import { fakeKernel, wardenConfig } from '../support/kernel.ts';

/**
 * The world of the offline tests (feature 190), shared by `offline.test.ts` and `offline-pickup.test.ts`: the real subsystem,
 * over fakes. The network is a fetch the test switches per host, the fleet is eight autonomous ferrets silent behind
 * frozen screens, and the clock only moves when the test moves it. It sits in one file so the two test files stay under
 * the integration tier's thirty seconds a file, each with every test it had.
 */

const TICK = 30_000;
export const STUCK = ['f1', 'f2', 'f3', 'f4', 'f5', 'f6', 'f7', 'f8'] as const;
type Host = 'api.anthropic.com' | 'api.openai.com';
/** `reset`: the host answers with a reset, which proves nothing (`unclear`: neither a reply nor a refusal nor silence). */
type Net = 'up' | 'refused' | 'hang' | 'reset';

export function world(options: { readonly config?: unknown; readonly extra?: boolean } = {}) {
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
      if (net[host] === 'reset') throw Object.assign(new Error('Connection reset'), { code: 'ECONNRESET' });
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

export const nudged = async (w: ReturnType<typeof world>, id: string): Promise<boolean> =>
  (await w.typedTo(id)).includes(REFLEX_NUDGE_MESSAGE);

export function endTurns(w: ReturnType<typeof world>, ids: readonly string[]): void {
  for (const id of ids) {
    w.ferrets.setState(ferretId(id), 'idle');
    w.ferrets.setPrompt(ferretId(id), { turnState: 'your-turn', turnStateAt: String(w.kernel.clock.now()) });
    w.idle.add(id);
  }
}
