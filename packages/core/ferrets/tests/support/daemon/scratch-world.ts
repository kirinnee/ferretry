import { ScratchTrash } from '../../../daemon/lib/scratch/service.ts';
import {
  SCRATCH_ENDED_KEEP_MS,
  SCRATCH_TRASH_KEEP_MS,
  heldPath,
  sessionNameOf,
} from '../../../daemon/lib/scratch/policy.ts';
import type {
  OwnerFact,
  ScratchDisk,
  ScratchLook,
  ScratchRegistry,
  ScratchScan,
} from '../../../daemon/lib/scratch/ports.ts';
import type { ScratchDocument } from '../../../contract/state.ts';

export const BASE = '/tmp/claude-1000';
export const SLUG = '-work-proj';
export const CONVERSATION = '11111111-2222-3333-4444-555555555555';
export const UNIT = `${BASE}/${SLUG}/${CONVERSATION}`;
export const SESSION = `${BASE}/s/${sessionNameOf(CONVERSATION)}`;
export const DAY = 24 * 60 * 60_000;
export const T0 = Date.parse('2026-12-01T00:00:00.000Z');

export const owner = (over: Partial<OwnerFact> = {}): OwnerFact => ({
  id: 'ended1',
  folder: '/work/proj',
  state: 'stopped',
  endedAtMs: T0,
  mode: 'auto',
  birth: 'agent',
  machine: undefined,
  conversation: CONVERSATION,
  adopted: false,
  archived: true,
  ...over,
});

interface Node {
  kind: 'directory' | 'other';
  identity: string;
  scan: ScratchScan;
}

/** An in-memory scratch disk and registry with every seam a test needs to break: what is where, what a scan finds, what a delete does. */
export function world(options: { readonly facts?: readonly OwnerFact[] } = {}) {
  let nowMs = T0 + SCRATCH_ENDED_KEEP_MS + DAY;
  const nodes = new Map<string, Node>();
  const log: string[] = [];
  let doc: ScratchDocument = { seen: [], trash: [] };
  let facts: readonly OwnerFact[] = options.facts ?? [owner()];
  let complete = true;
  const state = {
    inUse: false as boolean | undefined,
    /** Runs every time the open-file proof is asked, before it answers. */
    onInUse: undefined as ((asked: number) => void) | undefined,
    inUseAsked: 0,
    registryWriteFails: undefined as ((doc: ScratchDocument) => boolean) | undefined,
    deletes: 0,
    lookFails: undefined as ((path: string) => boolean) | undefined,
    readFails: false,
    beforePermit: undefined as (() => void) | undefined,
    /** How long each delete takes on the clock. */
    msPerDelete: 0,
    failMoveWith: undefined as Error | undefined,
    afterMove: undefined as (() => void) | undefined,
    named: undefined as { conversation: string; path: string } | undefined,
    live: [] as { id: string; conversation: string | undefined }[],
    rosterReads: 0,
    purgeEntries: ['a.txt', 'b.txt', 'sub/c.txt'],
  };
  nodes.set(UNIT, { kind: 'directory', identity: '7:100', scan: { ok: true, newestMs: T0 } });
  const disk: ScratchDisk = {
    look: async (path): Promise<ScratchLook> => {
      if (state.lookFails?.(path) === true) throw new Error('unreadable');
      const node = nodes.get(path);
      return node === undefined ? { kind: 'missing' } : { kind: node.kind, identity: node.identity };
    },
    scan: async path => nodes.get(path)?.scan ?? { ok: false, reason: 'it could not be read' },
    move: async (from, to, identity, veto, permit) => {
      await veto();
      const node = nodes.get(from);
      if (node === undefined || node.identity !== identity) throw new Error('changed');
      state.beforePermit?.();
      permit();
      if (state.failMoveWith) throw state.failMoveWith;
      nodes.delete(from);
      nodes.set(to, node);
      log.push(`move ${from} -> ${to}`);
      state.afterMove?.();
    },
    put: async (from, to, identity) => {
      const node = nodes.get(from);
      if (node === undefined || node.identity !== identity || nodes.has(to)) throw new Error('refused');
      nodes.delete(from);
      nodes.set(to, node);
      log.push(`put ${from} -> ${to}`);
    },
    remove: async (path, identity, hooks) => {
      const node = nodes.get(path);
      if (node === undefined) return 'already_missing';
      if (node.identity !== identity) throw new Error('changed');
      log.push(`remove ${hooks.resumed ? 'resumed ' : ''}${path}`);
      for (const entry of state.purgeEntries) {
        await hooks.beforeDelete();
        hooks.permit();
        state.deletes += 1;
        nowMs += state.msPerDelete;
        await hooks.afterDelete(entry);
      }
      await hooks.beforeDelete();
      hooks.permit();
      nodes.delete(path);
      await hooks.afterDelete('');
      return 'deleted';
    },
  };
  const registry: ScratchRegistry = {
    read: async () => {
      if (state.readFails) throw new Error('registry unreadable');
      return doc;
    },
    write: async mutate => {
      const next = mutate(doc);
      if (state.registryWriteFails?.(next) === true) throw new Error('journal unavailable');
      doc = next;
    },
  };
  const trash = new ScratchTrash({
    base: BASE,
    registry,
    disk,
    roster: async () => {
      state.rosterReads += 1;
      return { complete, facts };
    },
    live: async () => state.live,
    named: async () => state.named,
    inUse: async () => {
      state.inUseAsked += 1;
      state.onInUse?.(state.inUseAsked);
      return state.inUse;
    },
    clock: { nowMs: () => nowMs },
    exclusive: async act => await act(),
    kept: (path, reason) => log.push(`kept ${path}: ${reason}`),
  });
  return {
    trash,
    nodes,
    log,
    state,
    get doc() {
      return doc;
    },
    setDoc: (next: ScratchDocument) => {
      doc = next;
    },
    setFacts: (next: readonly OwnerFact[]) => {
      facts = next;
    },
    setComplete: (next: boolean) => {
      complete = next;
    },
    setNow: (next: number) => {
      nowMs = next;
    },
    advance: (ms: number) => {
      nowMs += ms;
    },
    now: () => nowMs,
    request: (path = UNIT, ownerId = 'ended1', endedAt = new Date(T0).toISOString()) => ({
      path,
      owner: ownerId,
      endedAt,
    }),
    held: (path = UNIT, ferret = 'ended1', conversation = CONVERSATION) => heldPath(path, ferret, conversation),
    keepMs: SCRATCH_TRASH_KEEP_MS,
  };
}
