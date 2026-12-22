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
