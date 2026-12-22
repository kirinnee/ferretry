/**
 * What Browsers provides to a chat's `%browser:<key>` (`conversation.reference-proof.browser`, docs/reference-standard.md §6):
 * open, proved closed (a tombstone) or no evidence, for THIS ferret, from the browser status, a complete list only in a settled
 * state; kept fresh by the page-changed event; and a click that asks again before it brings that page's tab on screen.
 */
import { describe, expect, it } from 'bun:test';
import type { AppHookProviders, PanelRevealEvent, ReferenceProof } from '@ferretry/app';
import type { PluginClient } from '@ferretry/kernel/manifest';
import app from '../../../app/index.ts';
import { browserProof } from '../../../app/reference-proof-hooks.ts';

const HOOK = 'conversation.reference-proof.browser';
const hooks = (app as unknown as { readonly shell: { readonly hooks: AppHookProviders } }).shell.hooks;
const PAGE = 'p-1a2b3c4d5e6f';

const page = (id: string, name?: string) => ({
  id,
  url: 'https://example.test/',
  title: 'Example',
  ...(name === undefined ? {} : { name }),
});

const status = (sessionId: string, state: string, pages: readonly { id: string; name?: string }[]) => ({
  sessionId,
  state,
  // A running browser with a page reads as that page's snapshot; every other state is the bare list.
  pages: pages.map(each => page(each.id, each.name)),
  ...(state === 'running' && pages[0] !== undefined
    ? {
        url: 'https://example.test/',
        title: 'Example',
        activePageId: pages[0].id,
        pageState: 'ready',
        canGoBack: false,
        canGoForward: false,
      }
    : {}),
  viewport: { width: 320, height: 240 },
  viewers: 0,
  persistentProfile: true,
  idleTimeoutSeconds: 60,
  capacity: { running: 0, maximum: 3 },
});

type Held = ReturnType<typeof status> | number;
const scripted = (statuses: Record<string, Held>) => {
  const reads: string[] = [];
  const listeners = new Set<(payload: { ferret: string; page: string; change: string }) => void>();
  const lives = new Set<(live: boolean) => void>();
  const client = {
    call: async (route: string, init?: { readonly params?: Record<string, string> }) => {
      if (route !== 'GET /v1/ferrets/:ferretId/browser') throw new Error(`no route ${route}`);
      const ferret = init?.params?.ferretId ?? '';
      reads.push(ferret);
      const held = statuses[ferret];
      if (held === undefined || typeof held === 'number')
        throw Object.assign(new Error('refused'), { status: held ?? 404 });
      return held;
    },
    subscribe: (_event: unknown, listener: (payload: { ferret: string; page: string; change: string }) => void) => {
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
    statuses,
    live: () => {
      for (const listener of [...lives]) listener(false);
      for (const listener of [...lives]) listener(true);
    },
    changed: (ferret: string, change = 'closed') => {
      for (const listener of [...listeners]) listener({ ferret, page: PAGE, change });
    },
  };
};

const settle = async (): Promise<void> => {
  for (let turn = 0; turn < 10; turn += 1) await new Promise(resolve => setTimeout(resolve, 0));
};

describe('conversation.reference-proof.browser', () => {
  it('is provided by Browsers as a per-ferret proof that opens a tab', () => {
    const provide = hooks[HOOK];
    expect(provide).toBeDefined();
    const proof = provide?.({ client: scripted({}).client, daemon: 'studio' }) as ReferenceProof;
    expect(proof.scope).toBe('ferret');
    expect(typeof proof.open).toBe('function');
  });

  it('reads nothing until a text holding a page is on screen, then once per ferret', async () => {
    const world = scripted({ f1: status('f1', 'running', [{ id: PAGE, name: 'app' }]) });
    const proof = browserProof(world.client, 'studio');
    expect(world.reads).toEqual([]);
    proof.watch({ ferret: 'f1' });
    proof.watch({ ferret: 'f1' });
    await settle();
    expect(world.reads).toEqual(['f1']);
  });

  it('open by name or id; closed only from a settled list; nothing while starting, in error or unread', async () => {
    const world = scripted({
      f1: status('f1', 'running', [{ id: PAGE, name: 'app' }]),
      f2: status('f2', 'starting', []),
      f3: status('f3', 'stopped', []),
    });
    const proof = browserProof(world.client, 'studio');
    expect(proof.prove('app', { ferret: 'f1' })).toBeUndefined();
    for (const ferret of ['f1', 'f2', 'f3']) {
      proof.watch({ ferret });
      proof.want?.(['app', PAGE, 'gone'], { ferret });
    }
    await settle();
    expect(proof.prove('app', { ferret: 'f1' })).toEqual({ key: 'app', state: 'open' });
    expect(proof.prove(PAGE, { ferret: 'f1' })).toEqual({ key: PAGE, state: 'open' });
    expect(proof.prove('gone', { ferret: 'f1' })).toEqual({ key: 'gone', state: 'closed' });
    expect(proof.prove('app', { ferret: 'f2' })).toBeUndefined();
    // a stopped browser holds no pages: they ended with it
    expect(proof.prove('app', { ferret: 'f3' })).toEqual({ key: 'app', state: 'closed' });
    expect(proof.prove('app', {})).toBeUndefined();
  });

  it('a refused status proves nothing', async () => {
    const proof = browserProof(scripted({ f1: 403 }).client, 'studio');
    proof.watch({ ferret: 'f1' });
    await settle();
    expect(proof.prove('app', { ferret: 'f1' })).toBeUndefined();
  });

  it('a page opening or closing is heard and read again; a title change is not', async () => {
    const world = scripted({ f1: status('f1', 'running', [{ id: PAGE, name: 'app' }]) });
    const proof = browserProof(world.client, 'studio');
    let told = 0;
    proof.subscribe(() => {
      told += 1;
    });
    proof.watch({ ferret: 'f1' });
    proof.want?.(['app'], { ferret: 'f1' });
    await settle();
    const before = told;
    world.statuses.f1 = status('f1', 'running', []);
    world.changed('f1', 'updated');
    await settle();
    expect(proof.prove('app', { ferret: 'f1' })?.state).toBe('open');
    world.changed('f1', 'closed');
    await settle();
    expect(proof.prove('app', { ferret: 'f1' })?.state).toBe('closed');
    expect(told).toBeGreaterThan(before);
  });

  it('a click asks again, then reveals that page; a page gone since opens nothing', async () => {
    const world = scripted({ f1: status('f1', 'running', [{ id: PAGE, name: 'app' }]) });
    const shown: PanelRevealEvent[] = [];
    const proof = browserProof(world.client, 'studio', event => shown.push(event));
    proof.watch({ ferret: 'f1' });
    await settle();
    proof.open?.('app', { ferret: 'f1' });
    await settle();
    expect(shown).toEqual([{ daemon: 'studio', ferret: 'f1', panel: 'browsers.browser', page: PAGE }]);
    world.statuses.f1 = status('f1', 'running', []);
    proof.open?.('app', { ferret: 'f1' });
    await settle();
    expect(shown).toHaveLength(1);
  });
});

/* ───────── a page a text names that the held status does not hold (B1) ───────── */

describe('a page a text names that was opened after the status was read', () => {
  const ferret = { ferret: 'f1' };

  it('is text until the read that asks is back, then open; never closed on the way', async () => {
    const world = scripted({ f1: status('f1', 'running', [{ id: PAGE, name: 'app' }]) });
    const proof = browserProof(world.client, 'studio');
    const seen: (string | undefined)[] = [];
    proof.subscribe(() => seen.push(proof.prove('docs', ferret)?.state));
    proof.watch(ferret);
    await settle();
    world.statuses.f1 = status('f1', 'running', [
      { id: PAGE, name: 'app' },
      { id: 'p-aaaaaaaaaaaa', name: 'docs' },
    ]);
    proof.want?.(['docs'], ferret);
    expect(proof.prove('docs', ferret)).toBeUndefined();
    await settle();
    expect(proof.prove('docs', ferret)?.state).toBe('open');
    expect(seen).not.toContain('closed');
  });

  it('costs one read for two hundred messages naming gone pages, and none again until a change', async () => {
    const world = scripted({ f1: status('f1', 'running', [{ id: PAGE, name: 'app' }]) });
    const proof = browserProof(world.client, 'studio');
    proof.watch(ferret);
    for (let each = 0; each < 200; each += 1) proof.want?.([`gone-${each % 9}`], ferret);
    await settle();
    expect(world.reads).toEqual(['f1']);
    expect(proof.prove('gone-2', ferret)?.state).toBe('closed');
    for (let each = 0; each < 200; each += 1) proof.want?.([`gone-${each % 9}`], ferret);
    await settle();
    expect(world.reads).toEqual(['f1']);
    world.changed('f1', 'closed');
    await settle();
    expect(world.reads).toEqual(['f1', 'f1']);
  });

  it('stays text when the read fails, and is read again when the feed comes back live', async () => {
    const world = scripted({ f1: 503 });
    const proof = browserProof(world.client, 'studio');
    proof.watch(ferret);
    proof.want?.(['docs'], ferret);
    await settle();
    expect(proof.prove('docs', ferret)).toBeUndefined();
    world.statuses.f1 = status('f1', 'running', [{ id: PAGE, name: 'app' }]);
    world.live();
    await settle();
    expect(proof.prove('docs', ferret)?.state).toBe('closed');
  });

  it('reads quietly while a text only shows it (no passkey prompt), and a press is not quiet', async () => {
    const quiets: (boolean | undefined)[] = [];
    const world = scripted({ f1: status('f1', 'running', [{ id: PAGE, name: 'app' }]) });
    const original = (
      world.client as unknown as { call: (route: string, init?: { quiet?: boolean }) => Promise<unknown> }
    ).call;
    (world.client as unknown as { call: typeof original }).call = async (route, init) => {
      quiets.push(init?.quiet);
      return await original(route, init);
    };
    const proof = browserProof(world.client, 'studio', () => undefined);
    proof.watch(ferret);
    await settle();
    expect(quiets).toEqual([true]);
    proof.open?.('app', ferret);
    await settle();
    expect(quiets).toEqual([true, undefined]);
  });
});
