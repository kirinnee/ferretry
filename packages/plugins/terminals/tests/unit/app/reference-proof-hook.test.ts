/**
 * What Terminals provides to a chat's `%terminal:<key>` (`conversation.reference-proof.terminal`, docs/reference-standard.md §6):
 * open, proved closed (a tombstone) or no evidence, for THIS ferret, from the daemon's complete listing, kept fresh by the
 * terminals-changed event; and a click that asks again before it brings that shell's tab on screen.
 */
import { describe, expect, it } from 'bun:test';
import type { AppHookProviders, PanelRevealEvent, ReferenceProof } from '@ferretry/app';
import type { PluginClient } from '@ferretry/kernel/manifest';
import app from '../../../app/index.ts';
import { terminalProof } from '../../../app/reference-proof-hooks.ts';
import { TerminalChanged } from '../../../contract/index.ts';
import { type MountHalf, mountHalf } from '../daemon/runtime/mounts/support.ts';

const HOOK = 'conversation.reference-proof.terminal';
const hooks = (app as unknown as { readonly shell: { readonly hooks: AppHookProviders } }).shell.hooks;
const ID = '0a1b2c3d4e5f';

const view = (sessionId: string, terminals: readonly { id: string; name?: string }[]) => ({
  sessionId,
  terminals: terminals.map(terminal => ({
    ...terminal,
    sessionId,
    title: terminal.name ?? terminal.id,
    state: 'running',
    cols: 80,
    rows: 24,
    viewers: 0,
    idleDeadline: '2026-07-31T10:16:00.000Z',
    createdAt: '2026-07-31T10:00:00.000Z',
    lastActivityAt: '2026-07-31T10:01:00.000Z',
  })),
  limits: {
    perSession: 6,
    global: 24,
    runningGlobal: terminals.length,
    idleTimeoutSeconds: 900,
    scrollbackLines: 5000,
  },
});

const scripted = (lists: Record<string, ReturnType<typeof view> | number>) => {
  const reads: string[] = [];
  const listeners = new Set<(payload: { ferret: string; terminal: string; change: string }) => void>();
  const client = {
    call: async (route: string, init?: { readonly params?: Record<string, string> }) => {
      if (route !== 'GET /v1/ferrets/:ferretId/terminals') throw new Error(`no route ${route}`);
      const ferret = init?.params?.ferretId ?? '';
      reads.push(ferret);
      const held = lists[ferret];
      if (held === undefined || typeof held === 'number')
        throw Object.assign(new Error('refused'), { status: held ?? 404 });
      return held;
    },
    subscribe: (_event: unknown, listener: (payload: { ferret: string; terminal: string; change: string }) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  } as unknown as PluginClient;
  return {
    client,
    reads,
    lists,
    changed: (ferret: string) => {
      for (const listener of [...listeners]) listener({ ferret, terminal: ID, change: 'closed' });
    },
    listening: () => listeners.size,
  };
};

const settle = async (): Promise<void> => {
  for (let turn = 0; turn < 10; turn += 1) await new Promise(resolve => setTimeout(resolve, 0));
};

describe('conversation.reference-proof.terminal', () => {
  it('is provided by Terminals as a per-ferret proof that opens a tab', () => {
    const provide = hooks[HOOK];
    expect(provide).toBeDefined();
    const proof = provide?.({ client: scripted({}).client, daemon: 'studio' }) as ReferenceProof;
    expect(proof.scope).toBe('ferret');
    expect(typeof proof.open).toBe('function');
  });

  it('reads nothing until a text holding a terminal is on screen, then once per ferret', async () => {
    const world = scripted({ f1: view('f1', [{ id: ID, name: 'dev' }]) });
    const proof = terminalProof(world.client, 'studio');
    expect(world.reads).toEqual([]);
    const a = proof.watch({ ferret: 'f1' });
    const b = proof.watch({ ferret: 'f1' });
    await settle();
    expect(world.reads).toEqual(['f1']);
    a();
    b();
    expect(world.listening()).toBe(0);
  });

  it('three answers: open by name or id, proved closed when the complete list lacks it, nothing without a list', async () => {
    const world = scripted({ f1: view('f1', [{ id: ID, name: 'dev' }]) });
    const proof = terminalProof(world.client, 'studio');
    expect(proof.prove('dev', { ferret: 'f1' })).toBeUndefined();
    proof.watch({ ferret: 'f1' });
    proof.want?.(['dev', ID, 'old'], { ferret: 'f1' });
    await settle();
    expect(proof.prove('dev', { ferret: 'f1' })).toEqual({ key: 'dev', state: 'open' });
    expect(proof.prove(ID, { ferret: 'f1' })).toEqual({ key: ID, state: 'open' });
    expect(proof.prove('old', { ferret: 'f1' })).toEqual({ key: 'old', state: 'closed' });
    // another ferret was never read: this list is no evidence about it, either way
    expect(proof.prove('dev', { ferret: 'f2' })).toBeUndefined();
    expect(proof.prove('dev', {})).toBeUndefined();
  });

  it('a refused listing proves nothing, so nothing is called closed', async () => {
    const proof = terminalProof(scripted({ f1: 403 }).client, 'studio');
    proof.watch({ ferret: 'f1' });
    await settle();
    expect(proof.prove('dev', { ferret: 'f1' })).toBeUndefined();
  });

  it('a terminal closing is heard, read again and told to its listeners', async () => {
    const world = scripted({ f1: view('f1', [{ id: ID, name: 'dev' }]) });
    const proof = terminalProof(world.client, 'studio');
    let told = 0;
    proof.subscribe(() => {
      told += 1;
    });
    proof.watch({ ferret: 'f1' });
    proof.want?.(['dev'], { ferret: 'f1' });
    await settle();
    const before = told;
    world.lists.f1 = view('f1', []);
    world.changed('f1');
    await settle();
    expect(proof.prove('dev', { ferret: 'f1' })?.state).toBe('closed');
    expect(told).toBeGreaterThan(before);
    // an event for a ferret nobody watches reads nothing
    const reads = world.reads.length;
    world.changed('other');
    await settle();
    expect(world.reads.length).toBe(reads);
  });

  it('a click asks again, then reveals that exact tab; a shell gone since opens nothing', async () => {
    const world = scripted({ f1: view('f1', [{ id: ID, name: 'dev' }]) });
    const shown: PanelRevealEvent[] = [];
    const proof = terminalProof(world.client, 'studio', event => shown.push(event));
    proof.watch({ ferret: 'f1' });
    await settle();
    proof.open?.('dev', { ferret: 'f1' });
    await settle();
    expect(shown).toEqual([{ daemon: 'studio', ferret: 'f1', panel: 'terminals.terminals', page: ID }]);
    world.lists.f1 = view('f1', []);
    proof.open?.('dev', { ferret: 'f1' });
    await settle();
    expect(shown).toHaveLength(1);
  });
});

/* ───────── a shell a text names that the held list does not hold (B1): never "closed" on a list that predates it ───────── */

const WIRE_FERRET = 'f-hadi';
const LIST_ROUTE = 'GET /v1/ferrets/:ferretId/terminals';

/** A shell client whose `GET` is the REAL daemon route and whose events are the events that daemon REALLY published. */
const overTheDaemon = (half: MountHalf) => {
  const reads: string[] = [];
  const quiets: (boolean | undefined)[] = [];
  const listeners = new Set<(payload: { ferret: string; terminal: string; change: string }) => void>();
  const lives = new Set<(live: boolean) => void>();
  let heard = 0;
  let broken = false;
  const client = {
    call: async (route: string, init?: { readonly params?: Record<string, string>; readonly quiet?: boolean }) => {
      if (route !== LIST_ROUTE) throw new Error(`no route ${route}`);
      reads.push(init?.params?.ferretId ?? '');
      quiets.push(init?.quiet);
      if (broken) throw Object.assign(new Error('offline'), { status: 503 });
      const answer = await half.call('GET', `/v1/ferrets/${init?.params?.ferretId}/terminals`);
      return JSON.parse(answer.body);
    },
    subscribe: (_event: unknown, listener: (payload: { ferret: string; terminal: string; change: string }) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    feed: {
      isLive: () => true,
      subscribeLive: (listener: (live: boolean) => void) => (lives.add(listener), () => lives.delete(listener)),
    },
  } as unknown as PluginClient;
  return {
    client,
    reads,
    quiets,
    /** Delivers what the daemon published since the last call, as the bus would. */
    pump: () => {
      const published = half.host.published.filter(entry => entry.event === TerminalChanged.name);
      for (const entry of published.slice(heard))
        for (const listener of [...listeners]) listener(entry.payload as never);
      heard = published.length;
    },
    skipEvents: () => {
      heard = half.host.published.filter(entry => entry.event === TerminalChanged.name).length;
    },
    break: () => {
      broken = true;
    },
    mend: () => {
      broken = false;
    },
    live: () => {
      for (const listener of [...lives]) listener(false);
      for (const listener of [...lives]) listener(true);
    },
  };
};

const flush = async (): Promise<void> => {
  for (let turn = 0; turn < 40; turn += 1) await new Promise(resolve => setTimeout(resolve, 5));
};

describe('a terminal a text names that was opened after the list was read', () => {
  it('is open when the daemon says it opened, and was never closed on the way', async () => {
    const half = await mountHalf();
    const wire = overTheDaemon(half);
    const proof = terminalProof(wire.client, 'd1');
    const states: (string | undefined)[] = [];
    proof.subscribe(() => states.push(proof.prove('app', { ferret: WIRE_FERRET })?.state));
    await half.call('POST', `/v1/ferrets/${WIRE_FERRET}/terminals`, { name: 'dev' });
    wire.skipEvents();
    const release = proof.watch({ ferret: WIRE_FERRET });
    proof.want?.(['dev'], { ferret: WIRE_FERRET });
    await flush();
    expect(proof.prove('dev', { ferret: WIRE_FERRET })?.state).toBe('open');
    await half.call('POST', `/v1/ferrets/${WIRE_FERRET}/terminals`, { name: 'app' });
    wire.pump();
    await flush();
    expect(proof.prove('app', { ferret: WIRE_FERRET })?.state).toBe('open');
    expect(states).not.toContain('closed');
    release();
  });

  it('is open when a text names it and the event was never heard: the want reads again', async () => {
    const half = await mountHalf();
    const wire = overTheDaemon(half);
    const proof = terminalProof(wire.client, 'd1');
    await half.call('POST', `/v1/ferrets/${WIRE_FERRET}/terminals`, { name: 'dev' });
    wire.skipEvents();
    const release = proof.watch({ ferret: WIRE_FERRET });
    await flush();
    await half.call('POST', `/v1/ferrets/${WIRE_FERRET}/terminals`, { name: 'app' });
    wire.skipEvents();
    expect(proof.prove('app', { ferret: WIRE_FERRET })).toBeUndefined();
    proof.want?.(['app'], { ferret: WIRE_FERRET });
    expect(proof.prove('app', { ferret: WIRE_FERRET })).toBeUndefined();
    await flush();
    expect(proof.prove('app', { ferret: WIRE_FERRET })?.state).toBe('open');
    release();
  });

  it('costs one read for two hundred messages naming dead shells, and none again until a change', async () => {
    const half = await mountHalf();
    const wire = overTheDaemon(half);
    const proof = terminalProof(wire.client, 'd1');
    const release = proof.watch({ ferret: WIRE_FERRET });
    for (let each = 0; each < 200; each += 1) proof.want?.([`gone-${each % 9}`], { ferret: WIRE_FERRET });
    await flush();
    expect(wire.reads.length).toBe(1);
    expect(wire.quiets).toEqual([true]);
    expect(proof.prove('gone-4', { ferret: WIRE_FERRET })?.state).toBe('closed');
    for (let each = 0; each < 200; each += 1) proof.want?.([`gone-${each % 9}`], { ferret: WIRE_FERRET });
    await flush();
    expect(wire.reads.length).toBe(1);
    release();
  });

  it('stays text when the read that would say fails, and is closed once a later read says it is gone', async () => {
    const half = await mountHalf();
    const wire = overTheDaemon(half);
    const proof = terminalProof(wire.client, 'd1');
    wire.break();
    const release = proof.watch({ ferret: WIRE_FERRET });
    proof.want?.(['app'], { ferret: WIRE_FERRET });
    await flush();
    expect(proof.prove('app', { ferret: WIRE_FERRET })).toBeUndefined();
    wire.mend();
    wire.live();
    await flush();
    expect(proof.prove('app', { ferret: WIRE_FERRET })?.state).toBe('closed');
    release();
  });

  it('is read again when the feed comes back live, because events missed meanwhile are gone', async () => {
    const half = await mountHalf();
    const wire = overTheDaemon(half);
    const proof = terminalProof(wire.client, 'd1');
    const release = proof.watch({ ferret: WIRE_FERRET });
    proof.want?.(['app'], { ferret: WIRE_FERRET });
    await flush();
    expect(proof.prove('app', { ferret: WIRE_FERRET })?.state).toBe('closed');
    await half.call('POST', `/v1/ferrets/${WIRE_FERRET}/terminals`, { name: 'app' });
    wire.skipEvents();
    wire.live();
    await flush();
    expect(proof.prove('app', { ferret: WIRE_FERRET })?.state).toBe('open');
    release();
  });
});
