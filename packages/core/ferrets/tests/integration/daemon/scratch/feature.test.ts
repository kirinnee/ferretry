import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { MemoryStateFolder, diskScratchRoot } from '@ferretry/kernel/testing';
import { Harnesses, ScratchFile, type FerretSummary } from '../../../../contract/index.ts';
import scratchFeature, { scratchPortFor } from '../../../../daemon/features/scratch.feature.ts';
import { SCRATCH_TRASH_KEEP_MS } from '../../../../daemon/lib/scratch/policy.ts';
import type { FerretsContext } from '../../../../daemon/features/types.ts';
import { answering } from '../../../support/daemon/trash-authorization.ts';

const parents: string[] = [];
afterEach(async () => {
  for (const parent of parents.splice(0)) await rm(parent, { recursive: true, force: true });
});
const DAY = 24 * 60 * 60_000;
const yes = answering(async () => true);
const ENDED = '11111111-2222-3333-4444-555555555555';
const LIVE = '66666666-2222-3333-4444-555555555555';
const old = new Date(Date.now() - 40 * DAY);

const summary = (over: Record<string, unknown> & { id: string }): FerretSummary =>
  ({
    state: 'stopped',
    stateAt: new Date(Date.now() - 30 * DAY).toISOString(),
    mode: 'auto',
    birth: 'agent',
    folder: '/work/proj',
    harness: 'claude-code',
    harnessConversation: ENDED,
    launches: [{ at: old.toISOString(), fresh: true }],
    ...over,
  }) as unknown as FerretSummary;

async function fresh(options: { readonly base?: boolean; readonly flushed?: boolean } = {}) {
  const parent = await mkdtemp(`${tmpdir()}/fy-scratch-feature-`);
  parents.push(parent);
  const made = await diskScratchRoot(parent);
  const unit = `${made.base}/-work-proj/${ENDED}`;
  await mkdir(unit, { recursive: true });
  await writeFile(`${unit}/a.txt`, 'a');
  for (const file of [`${unit}/a.txt`, unit]) await utimes(file, old, old);
  const state = new MemoryStateFolder();
  const archived = new Map<string, FerretSummary | undefined>([['ended1', summary({ id: 'ended1' })]]);
  const live = [
    summary({ id: 'live1', state: 'busy', harnessConversation: LIVE }),
    summary({
      id: 'remote1',
      state: 'busy',
      machine: 'other',
      folder: undefined,
      harnessConversation: '77777777-2222-3333-4444-555555555555',
    }),
  ];
  let scratchFolder: { conversation: string; path: string } | undefined;
  const log: string[] = [];
  const context = {
    kernel: {
      roots: {
        root: () => (options.base === false ? { resolve: () => ({ ok: false, error: 'outside' }) } : made.root),
      },
      state: state.port([ScratchFile]),
      clock: { nowMs: () => Date.now() },
      hostFacts: { platform: 'linux', procFile: async () => 'Uid:\t1000\n', pids: async () => [] },
      log: { info: (message: string) => log.push(message) },
    },
    hooks: {
      provider: (hook: unknown) =>
        hook === Harnesses ? { key: 'claude-code', scratchFolder: async () => scratchFolder } : 'unavailable',
      providers: () => new Map(),
    },
    registry: {
      list: () => live,
      get: (id: string) => live.find(row => row.id === id),
      lineage: {
        isPurged: () => false,
        isArchived: (id: string) => archived.has(id),
        archivedRows: () =>
          [...archived.keys()].map(id => ({ id, state: 'stopped', endedAtMs: Date.now() - 30 * DAY })),
      },
    },
    ready: async () => undefined,
    service: { rosterComplete: async () => true },
    lineageFlush: async () => options.flushed !== false,
    archivedSummary: async (id: string) => archived.get(id),
  } as unknown as FerretsContext;
  const served = scratchFeature.register(context);
  return {
    ...made,
    parent,
    unit,
    served,
    state,
    port: served?.port,
    archived,
    setScratch: (next: typeof scratchFolder) => (scratchFolder = next),
    log,
  };
}

describe('the scratch feature on the real kernel root', () => {
  test('a host with no scratch base serves nothing', async () => {
    expect((await fresh({ base: false })).served).toBeUndefined();
  });

  test("an ended, archived Claude ferret's conversation folder is a candidate, then held, then removed", async () => {
    const f = await fresh();
    const [candidate] = (await f.port!.scratchTrashCandidates!()) ?? [];
    expect(candidate).toMatchObject({ path: f.unit, owner: 'ended1' });
    const held = await f.port!.trashScratch!(candidate!, yes);
    expect(held.phase).toBe('held');
    expect(await f.port!.listTrashedScratch!()).toEqual([held]);
    expect(existsSync(f.unit)).toBe(false);
    await f.port!.restoreScratch!(f.unit);
    expect(existsSync(f.unit)).toBe(true);
    await f.port!.trashScratch!(candidate!, yes);
    // The trash day has not passed: a purge removes nothing.
    await f.port!.purgeScratch!(yes);
    expect((await f.port!.listTrashedScratch!()).length).toBe(1);
    expect(SCRATCH_TRASH_KEEP_MS).toBe(DAY);
  });

  test('only a recorded first launch that began a NEW conversation proves the ferret owns it', async () => {
    const owns = async (over: Record<string, unknown>) => {
      const f = await fresh();
      f.archived.set('ended1', summary({ id: 'ended1', ...over }));
      return (await f.port!.scratchTrashCandidates!())?.length;
    };
    expect(await owns({})).toBe(1);
    // A start that failed ("not found", a failed resume, a lease): the record names the conversation, no launch was recorded.
    expect(await owns({ launches: undefined })).toBe(0);
    expect(await owns({ launches: [] })).toBe(0);
    // A first launch that only continued a conversation, or a later launch that began another.
    expect(await owns({ launches: [{ at: old.toISOString(), fresh: false }] })).toBe(0);
    expect(await owns({ earlierConversation: true })).toBe(0);
    expect(await owns({ transcript: { identity: 'adopted' } })).toBe(0);
  });

  test('an archived ferret that cannot be read, or an incomplete lineage, proves nothing', async () => {
    const unreadable = await fresh();
    unreadable.archived.set('ended1', undefined);
    expect(await unreadable.port!.scratchTrashCandidates!()).toEqual([]);
    const unflushed = await fresh({ flushed: false });
    expect(await unflushed.port!.scratchTrashCandidates!()).toEqual([]);
  });

  test('refuses to move what is not a candidate; errors reach the caller as refusals', async () => {
    const f = await fresh();
    await expect(
      f.port!.trashScratch!({ path: f.unit, owner: 'live1', endedAt: new Date().toISOString() }, yes),
    ).rejects.toThrow();
    expect(existsSync(f.unit)).toBe(true);
    await expect(f.port!.restoreScratch!(f.unit)).rejects.toThrow();
    await expect(f.port!.trashScratch!({ path: 3 } as never, yes)).rejects.toThrow();
  });

  test('records the session folder a live Claude ferret named, once, with its identity', async () => {
    const f = await fresh();
    const session = `${f.base}/s/123456789012`;
    await mkdir(`${session}/scratchpad`, { recursive: true });
    f.setScratch({ conversation: LIVE, path: `${session}/scratchpad` });
    await f.port!.recordScratch!(yes);
    await f.port!.recordScratch!(yes);
    f.setScratch({ conversation: ENDED, path: `${session}/scratchpad` });
    await f.port!.recordScratch!(yes);
    const seen = (
      JSON.parse(f.state.raw(ScratchFile) ?? '{}') as { seen: { ferret: string; path: string; device: string }[] }
    ).seen;
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ ferret: 'live1', path: session });
    // Nothing more is recorded for a caller that says no.
    f.setScratch({ conversation: LIVE, path: `${f.base}/s/999999999999/scratchpad` });
    await mkdir(`${f.base}/s/999999999999/scratchpad`, { recursive: true });
    await f.port!.recordScratch!(answering(async () => false));
    expect((JSON.parse(f.state.raw(ScratchFile) ?? '{}') as { seen: unknown[] }).seen).toHaveLength(1);
  });
});

describe('who is handed scratch cleanup', () => {
  const whole = {
    repoWorktrees: async () => ({}),
    recordScratch: async () => undefined,
    scratchTrashCandidates: async () => [],
    trashScratch: async () => ({}),
    listTrashedScratch: async () => [],
    restoreScratch: async () => undefined,
    purgeScratch: async () => undefined,
  } as never;
  test('Warden gets all of it and every other plugin none of it', () => {
    expect(Object.keys(scratchPortFor('warden', whole)).sort()).toEqual(Object.keys(whole as object).sort());
    for (const needer of ['tidy', 'projects', 'board', 'pulls'])
      expect(Object.keys(scratchPortFor(needer, whole))).toEqual(['repoWorktrees']);
  });
});
