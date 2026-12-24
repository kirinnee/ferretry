import { describe, expect, test } from 'bun:test';
import { MemoryStateFolder } from '@ferretry/kernel/testing';
import { ArchiveKeeps, type ArchiveKeepSource, FERRET_STATES, type FerretId } from '../../../../contract/index.ts';
import { DaemonStorage } from '../../../../daemon/adapters/storage/session-storage.ts';
import {
  ARCHIVE_ANSWER_TIMEOUT_MS,
  ARCHIVE_KEEPS_DEADLINE_MS,
  buildArchive,
  evictArchived,
  ferretArchivable,
  hiddenFromLiveList,
} from '../../../../daemon/modules/archive.ts';
import { parseSessionId } from '../../../../daemon/lib/session-id.ts';
import { lineageArchive } from '../../../../daemon/lib/registry/archive-membership.ts';
import { RecordingLog, SESSION_STORE_FILES, sessionConfig, sessionState } from '../../../support/daemon/storage.ts';
import { FerretRegistry } from '../../../../daemon/lib/registry/registry.ts';
import { memoryLineage } from '../../../support/daemon/lineage-fakes.ts';
import type { RetentionOutcome } from '@ferretry/kernel/contract';

/**
 * The archive module on its own: what the kernel's retention runner (CORE-20) drives (due by a cutoff, archive one by id),
 * and the paths where an archive fails, over the real session store on a memory state folder. `tick` below is the runner,
 * once: it asks for what is due by `now - afterHours` and archives each, exactly as the kernel job does.
 */

const T0 = Date.parse('2026-11-06T12:00:00.000Z');
const HOUR = 3_600_000;
const iso = (ms: number) => new Date(ms).toISOString();

const board: ArchiveKeepSource = { kind: 'board', cards: async () => [] };
const fid = (id: string) => id as FerretId;

/** The answer bound's timers, fired by hand: what is pending, and what was cancelled. */
class Timers {
  readonly pending = new Map<number, { readonly delayMs: number; readonly fire: () => void }>();
  private next = 0;
  readonly after = (delayMs: number, fire: () => void): (() => void) => {
    this.next += 1;
    const id = this.next;
    this.pending.set(id, { delayMs, fire });
    return () => this.pending.delete(id);
  };
  /** Fires what is due within `maxMs` (every timer this archive arms is at most 10 s), and nothing set further out. */
  fireWithin(maxMs: number): void {
    for (const [id, timer] of [...this.pending]) {
      if (timer.delayMs > maxMs) continue;
      this.pending.delete(id);
      timer.fire();
    }
  }
  fireAll(): void {
    for (const [id, timer] of [...this.pending]) {
      this.pending.delete(id);
      timer.fire();
    }
  }
}
const agenda: ArchiveKeepSource = { kind: 'agenda', hasOpenItem: async () => false };

/** A session store holding `ids` as autonomous ferrets that ended `endedHoursAgo` before T0. */
async function world(
  ids: readonly string[],
  options: { readonly endedHoursAgo?: number; readonly commits?: () => boolean } = {},
) {
  const folder = new MemoryStateFolder();
  const state = folder.port(SESSION_STORE_FILES);
  const log = new RecordingLog();
  // The archive record is the lineage index; `commits` says whether its database commits (default: it does).
  const lineage = memoryLineage();
  const storage = new DaemonStorage(
    state,
    { now: () => iso(T0) },
    log,
    undefined,
    undefined,
    undefined,
    lineageArchive(lineage.index, async () => options.commits?.() ?? true),
  );
  storage.dropArchivedRows();
  const ended = iso(T0 - (options.endedHoursAgo ?? 48) * HOUR);
  for (const id of ids) {
    lineage.ended(id, Date.parse(ended));
    await storage.writeConfig(
      parseSessionId(id),
      sessionConfig(id, { mode: 'auto', createdAt: ended, updatedAt: ended, teammate: id.slice(0, 5) }),
    );
    await storage.writeState(parseSessionId(id), sessionState(id, { status: 'stopped', finishedAt: ended }));
  }
  return { storage, folder, log, lineage };
}

function mount(
  w: Awaited<ReturnType<typeof world>>,
  clock: { now: number },
  more: {
    readonly afterHours?: number;
    readonly keeps?: readonly ArchiveKeepSource[];
    readonly passLimit?: number;
    readonly isLive?: (id: string) => boolean;
    readonly timers?: Timers;
    readonly loaded?: () => Promise<unknown>;
  } = {},
) {
  const built = buildArchive({
    storage: w.storage,
    lineage: w.lineage.lineage,
    archived: w.lineage.archived,
    remove: async (): Promise<RetentionOutcome> => ({ done: false, why: 'refused', sentence: 'not under test' }),
    nowMs: () => clock.now,
    pinned: async () => new Map(),
    keeps: () => more.keeps ?? [board, agenda],
    isLive: more.isLive ?? (() => false),
    loaded: more.loaded ?? (async () => undefined),
    yieldToLoop: async () => undefined,
    directory: id => `sessions/${id}`,
    after: (more.timers ?? new Timers()).after,
    log: w.log,
    ...(more.passLimit === undefined ? {} : { passLimit: more.passLimit }),
  });
  return {
    ...built,
    tick: async (signal?: AbortSignal): Promise<void> => {
      const stopped = (): boolean => signal?.aborted ?? false;
      if (stopped()) return;
      const cutoff = new Date(clock.now - (more.afterHours ?? 24) * HOUR).toISOString();
      for (const candidate of await built.archivable.due('archive', cutoff as never, 100)) {
        if (stopped()) return;
        await built.archivable.archive(candidate.id);
      }
    },
  };
}

describe('a pass that fails leaves every session live', () => {
  test('a lineage database that cannot commit archives nothing (the ferret is kept and asked again later), and the next try archives it', async () => {
    let failing = true;
    const w = await world(['aa-1'], { commits: () => !failing });
    const clock = { now: T0 };
    const archive = mount(w, clock);

    // The commit failed, so nothing was archived and the ferret reads as kept.
    await archive.tick();
    expect(w.storage.archivedCount()).toBe(0);
    expect(w.lineage.index.get(fid('aa-1'))?.archived).toBe(false);
    expect(w.storage.listSessions().map(row => String(row.id))).toEqual(['aa-1']);
    failing = false;
    clock.now += HOUR;
    await archive.tick();
    expect(w.storage.archivedCount()).toBe(1);
    // And the session's documents were never touched by the failed attempt.
    expect(await w.storage.readState(parseSessionId('aa-1'))).toMatchObject({ status: 'stopped' });
  });
});

describe('a ferret the daemon still holds running is never archived', () => {
  test('whatever its document says, a ferret the registry holds live stays', async () => {
    const w = await world(['aa-1', 'bb-1']);
    const archive = mount(w, { now: T0 }, { isLive: id => id === 'aa-1' });
    await archive.tick();
    expect(w.storage.listArchivedSessions().map(row => String(row.id))).toEqual(['bb-1']);
    expect(w.storage.listSessions().map(row => String(row.id))).toEqual(['aa-1']);
  });
});

describe('Board and Agenda must both have answered', () => {
  test.each([
    ['only Board', [board]],
    ['only Agenda', [agenda]],
    ['neither', []],
  ])('%s: no pass runs', async (_name, keeps) => {
    const w = await world(['aa-1']);
    const archive = mount(w, { now: T0 }, { keeps });
    await archive.tick();
    expect(w.storage.archivedCount()).toBe(0);
  });

  test('a Board that fails keeps every ferret, and one that says a ferret is on an open card keeps that one', async () => {
    const w = await world(['aa-1', 'bb-1']);
    const failing: ArchiveKeepSource = {
      kind: 'board',
      cards: async () => {
        throw new Error('unreadable');
      },
    };
    await mount(w, { now: T0 }, { keeps: [failing, agenda] }).tick();
    expect(w.storage.archivedCount()).toBe(0);

    const holding: ArchiveKeepSource = {
      kind: 'board',
      cards: async () => [{ owner: fid('aa-1'), assignee: null, dropped: false, category: 'review' }],
    };
    await mount(w, { now: T0 }, { keeps: [holding, agenda] }).tick();
    expect(w.storage.listArchivedSessions().map(row => String(row.id))).toEqual(['bb-1']);
  });

  test('a dropped card holds nobody, and a card of a closed lane holds nobody', async () => {
    const w = await world(['aa-1', 'bb-1']);
    const tasks: ArchiveKeepSource = {
      kind: 'board',
      cards: async () => [
        { owner: fid('aa-1'), assignee: null, dropped: true, category: 'active' },
        { owner: fid('bb-1'), assignee: null, dropped: false, category: 'closed' },
      ],
    };
    await mount(w, { now: T0 }, { keeps: [tasks, agenda] }).tick();
    expect(w.storage.listArchivedSessions().map(row => String(row.id))).toEqual(['aa-1', 'bb-1']);
  });
});

/** Lets the pass run until it waits on an answer (its timer is armed), or gives up. */
async function untilAsked(timers: Timers): Promise<void> {
  for (let turn = 0; turn < 500 && timers.pending.size === 0; turn += 1) await Bun.sleep(0);
  if (timers.pending.size === 0) throw new Error('the pass never asked');
}

describe('a garbage answer from Board or Agenda never archives (parsed at the Ferrets boundary)', () => {
  /** A Board that answers `raw`, as a plugin of any quality might: the types say nothing about what really comes back. */
  const boardSaying = (raw: unknown): ArchiveKeepSource => ({
    kind: 'board',
    cards: (async () => raw) as unknown as () => Promise<never>,
  });
  const agendaSaying = (raw: unknown): ArchiveKeepSource => ({
    kind: 'agenda',
    hasOpenItem: (async () => raw) as unknown as () => Promise<boolean>,
  });

  test('the control: a well-formed answer that keeps nobody archives (so every case below can go red)', async () => {
    const w = await world(['aa-1']);
    await mount(w, { now: T0 }, { keeps: [boardSaying([]), agendaSaying(false)] }).tick();
    expect(w.storage.archivedCount()).toBe(1);
  });

  test.each([
    ['an object, not a list', { cards: [{ owner: 'aa-1', assignee: null, dropped: false, category: 'active' }] }],
    ['undefined', undefined],
    ['null', null],
    ['a string', 'aa-1'],
    ['a list of strings', ['aa-1']],
    ['a card with no owner', [{ assignee: null, dropped: false, category: 'active' }]],
    ['a card whose owner is not a ferret id', [{ owner: 'a b/../c', assignee: null, dropped: false }]],
    ['a card with no assignee key', [{ owner: 'zz-9', dropped: false, category: 'active' }]],
    ['a dropped that is the string "false"', [{ owner: 'aa-1', assignee: null, dropped: 'false', category: 'active' }]],
    ['a dropped that is 0', [{ owner: 'aa-1', assignee: null, dropped: 0, category: 'active' }]],
    ['a category that is a number', [{ owner: 'zz-9', assignee: null, dropped: false, category: 3 }]],
    ['a card with a field the contract does not name', [{ owner: 'zz-9', assignee: null, dropped: false, extra: 1 }]],
  ])('Board answering %s keeps every ferret', async (_name, raw) => {
    const w = await world(['aa-1']);
    await mount(w, { now: T0 }, { keeps: [boardSaying(raw), agendaSaying(false)] }).tick();
    expect(w.storage.archivedCount()).toBe(0);
  });

  test.each([
    ['undefined', undefined],
    ['null', null],
    ['0', 0],
    ['1', 1],
    ['the string "false"', 'false'],
    ['an empty string', ''],
    ['an object', {}],
    ['a list', []],
  ])('Agenda answering %s keeps the ferret', async (_name, raw) => {
    const w = await world(['aa-1']);
    await mount(w, { now: T0 }, { keeps: [boardSaying([]), agendaSaying(raw)] }).tick();
    expect(w.storage.archivedCount()).toBe(0);
  });

  test('a Board whose cards() throws synchronously keeps every ferret, and so does an Agenda that does', async () => {
    const w = await world(['aa-1']);
    const throwing = (): never => {
      throw new Error('not even a promise');
    };
    await mount(w, { now: T0 }, { keeps: [{ kind: 'board', cards: throwing }, agendaSaying(false)] }).tick();
    expect(w.storage.archivedCount()).toBe(0);
    await mount(w, { now: T0 }, { keeps: [boardSaying([]), { kind: 'agenda', hasOpenItem: throwing }] }).tick();
    expect(w.storage.archivedCount()).toBe(0);
  });

  test('a Board that never answers keeps every ferret once its answer is late', async () => {
    const w = await world(['aa-1']);
    const timers = new Timers();
    const hanging: ArchiveKeepSource = { kind: 'board', cards: async () => await new Promise<never>(() => {}) };
    const ticking = mount(w, { now: T0 }, { keeps: [hanging, agendaSaying(false)], timers }).tick();
    await untilAsked(timers);
    // The question's own bound, and the one deadline of the whole check that holds it.
    expect([...timers.pending.values()].map(timer => timer.delayMs)).toEqual([
      ARCHIVE_KEEPS_DEADLINE_MS,
      ARCHIVE_ANSWER_TIMEOUT_MS,
    ]);
    timers.fireAll();
    await ticking;
    expect(w.storage.archivedCount()).toBe(0);
  });

  test('an Agenda that never answers keeps the ferret once its answer is late', async () => {
    const w = await world(['aa-1']);
    const timers = new Timers();
    const hanging: ArchiveKeepSource = { kind: 'agenda', hasOpenItem: async () => await new Promise<never>(() => {}) };
    const ticking = mount(w, { now: T0 }, { keeps: [boardSaying([]), hanging], timers }).tick();
    await untilAsked(timers);
    timers.fireAll();
    await ticking;
    expect(w.storage.archivedCount()).toBe(0);
  });

  test('an answer that comes in time cancels its bound: no timer outlives the pass', async () => {
    const w = await world(['aa-1', 'bb-1']);
    const timers = new Timers();
    await mount(w, { now: T0 }, { keeps: [boardSaying([]), agendaSaying(false)], timers }).tick();
    expect(w.storage.archivedCount()).toBe(2);
    expect(timers.pending.size).toBe(0);
  });

  test('the hook refuses an item that is not a keep source, so a garbage contribution is no answer at all', () => {
    const fits = (item: unknown): boolean => ArchiveKeeps.item?.safeParse(item).success === true;
    expect(fits(board)).toBe(true);
    expect(fits(agenda)).toBe(true);
    expect(fits({ kind: 'unfinished', inUse: async () => undefined })).toBe(true);
    expect(fits({ kind: 'unfinished' })).toBe(false);
    expect(fits({ kind: 'unfinished', inUse: true })).toBe(false);
    expect(fits(undefined)).toBe(false);
    expect(fits(null)).toBe(false);
    expect(fits({ kind: 'board' })).toBe(false);
    expect(fits({ kind: 'board', cards: [] })).toBe(false);
    expect(fits({ kind: 'agenda', hasOpenItem: true })).toBe(false);
    expect(fits({ kind: 'agenda', cards: async () => [] })).toBe(false);
    expect(fits({ kind: 'warden', cards: async () => [] })).toBe(false);
  });
});

describe('a store whose archive did not load', () => {
  test('a store whose archive could not load archives nothing and throws to the runner, which asks again later', async () => {
    const w = await world(['aa-1']);
    let loads = 0;
    const archive = mount(
      w,
      { now: T0 },
      {
        loaded: async () => {
          loads += 1;
          throw new Error('the archive registry is damaged');
        },
      },
    );
    await expect(archive.tick()).rejects.toThrow('damaged');
    expect(w.storage.archivedCount()).toBe(0);
    await expect(archive.tick()).rejects.toThrow('damaged');
    expect(loads).toBe(2);
  });
});

describe('the archive module: hiddenFromLiveList and the check deadline (u6-r2)', () => {
  test.each(FERRET_STATES.map(state => [state] as const))(
    'a %s ferret is left out of the live list only when it is archived and stopped',
    state => {
      expect(hiddenFromLiveList(state, false)).toBe(false);
      expect(hiddenFromLiveList(state, true)).toBe(state === 'stopped');
    },
  );

  test('a job already stopped starts no pass at all', async () => {
    const w = await world(['aa-1']);
    const controller = new AbortController();
    controller.abort();
    let asked = 0;
    const counting: ArchiveKeepSource = {
      kind: 'agenda',
      hasOpenItem: async () => {
        asked += 1;
        return false;
      },
    };
    await mount(w, { now: T0 }, { keeps: [board, counting] }).tick(controller.signal);
    expect(asked).toBe(0);
    expect(w.storage.archivedCount()).toBe(0);
  });
});

describe('a ferret leaves memory only after the archived mark is committed (CORE-21 security order)', () => {
  const record = (name: string) =>
    ({
      format: 1,
      id: fid(name),
      name,
      role: 'lead',
      mode: 'auto',
      harness: 'claude-code',
      runner: 'tmux',
      folder: '/w',
      state: 'stopped',
      createdAt: iso(T0),
      stateAt: iso(T0 - 100 * HOUR),
    }) as never;

  /** Marks the ferret archived, as the session store's commit has done by the time the eviction runs. */
  const committed = (registry: FerretRegistry, ...ids: string[]) => {
    for (const id of ids) registry.lineage.setArchived(fid(id), true);
  };

  test('the archived row is already committed, then evict, then announce: at every step the order is what a crash can survive', async () => {
    const registry = new FerretRegistry([record('aa-1')]);
    committed(registry, 'aa-1');
    const steps: string[] = [];
    const evict = registry.evict.bind(registry);
    registry.evict = ferret => {
      steps.push(`evict ${ferret} (committed: ${String(registry.lineage.isArchived(ferret))})`);
      return evict(ferret);
    };
    const left = await evictArchived({
      registry,
      retain: async () => undefined,
      announce: (ferret, state) => steps.push(`announce ${ferret} ${state}`),
      log: { warn: () => undefined },
    })(['aa-1']);
    expect(left).toEqual(['aa-1']);
    expect(steps).toEqual(['evict aa-1 (committed: true)', 'announce aa-1 stopped']);
    expect(registry.get(fid('aa-1'))).toBeUndefined();
    expect(registry.lineage.isArchived(fid('aa-1'))).toBe(true);
  });

  test('eviction keeps what the archive kept (the name hold): evicting never strips the row', async () => {
    const registry = new FerretRegistry([record('aa-1')]);
    registry.lineage.setArchived(fid('aa-1'), true, { archivedAtMs: 5, name: 'oak', lastSequence: 3 });
    await evictArchived({
      registry,
      retain: async () => undefined,
      announce: () => undefined,
      log: { warn: () => undefined },
    })(['aa-1']);
    expect(registry.lineage.get(fid('aa-1'))?.archive).toEqual({ archivedAtMs: 5, name: 'oak', lastSequence: 3 });
  });

  /** A world where `race` runs before the eviction (the commit took time); `retain` records who was put back. */
  const racing = (race: (registry: FerretRegistry) => void) => {
    const registry = new FerretRegistry([record('aa-1')]);
    committed(registry, 'aa-1');
    const announced: string[] = [];
    const retained: string[] = [];
    const warned: string[] = [];
    const run = evictArchived({
      registry,
      retain: async id => {
        retained.push(id);
      },
      announce: (ferret, state) => announced.push(`${ferret} ${state}`),
      log: { warn: message => void warned.push(message) },
    });
    race(registry);
    return { registry, announced, retained, warned, run };
  };
  const working = (registry: FerretRegistry) =>
    registry.put({ ...registry.get(fid('aa-1')), state: 'working' } as never);

  test('a write that lands after the commit keeps the ferret running: no eviction, no announce, not archived, token still authenticates', async () => {
    const w = racing(working);
    expect(await w.run(['aa-1'])).toEqual([]);
    expect(w.announced).toEqual([]);
    expect(w.registry.get(fid('aa-1'))?.state).toBe('working');
    expect(w.registry.lineage.get(fid('aa-1'))?.archived).toBe(false);
    expect(w.retained).toEqual(['aa-1']);
  });

  test('a retain that throws for one ferret does not stop the others: warned once for that id, the rest still leave', async () => {
    const registry = new FerretRegistry([record('aa-1'), record('aa-2')]);
    committed(registry, 'aa-2');
    const announced: string[] = [];
    const warned: string[] = [];
    const left = await evictArchived({
      registry,
      retain: async () => {
        throw new Error('could not be restored to the live index');
      },
      announce: ferret => announced.push(ferret),
      log: { warn: message => void warned.push(message) },
    })(['aa-1', 'aa-2']);
    expect(left).toEqual(['aa-2']);
    expect(announced).toEqual(['aa-2']);
    expect(registry.get(fid('aa-1'))).toBeDefined();
    expect(registry.get(fid('aa-2'))).toBeUndefined();
    expect(warned).toHaveLength(1);
  });

  test('an id that already left memory is not announced archived a second time', async () => {
    const registry = new FerretRegistry([record('aa-1')]);
    expect(registry.evict(fid('aa-1'))).toBe(true);
    const announced: string[] = [];
    const left = await evictArchived({
      registry,
      retain: async () => undefined,
      announce: ferret => announced.push(ferret),
      log: { warn: () => undefined },
    })(['aa-1']);
    expect(announced).toEqual([]);
    expect(left).toEqual([]);
    expect(registry.lineage.isArchived(fid('aa-1'))).toBe(true);
  });

  test('an id the index does not know is neither marked nor announced', async () => {
    const registry = new FerretRegistry();
    const announced: string[] = [];
    const left = await evictArchived({
      registry,
      retain: async () => undefined,
      announce: ferret => announced.push(ferret),
      log: { warn: () => undefined },
    })(['ghost']);
    expect(left).toEqual([]);
    expect(announced).toEqual([]);
  });

  test('the registry itself refuses to evict a held record that is not stopped', () => {
    const registry = new FerretRegistry([{ ...(record('aa-1') as object), state: 'working' } as never]);
    expect(registry.evict(fid('aa-1'))).toBe(false);
    expect(registry.get(fid('aa-1'))?.state).toBe('working');
    expect(registry.lineage.isArchived(fid('aa-1'))).toBe(false);
  });
});

describe('the ferret kind the retention runner drives', () => {
  const kindOver = (
    lineage: ReturnType<typeof memoryLineage>,
    archiveOne: (id: string) => Promise<boolean> = async () => true,
  ) =>
    ferretArchivable({
      lineage: lineage.lineage,
      archiveOne,
      remove: async id => ({ done: false, why: 'refused', sentence: `not under test: ${id}` }),
    });

  test('due takes a CUTOFF, never now: it lists the ferrets that ended by it, oldest first, with their own end time', async () => {
    const lineage = memoryLineage();
    lineage.ended('old-1', T0 - 100 * HOUR);
    lineage.ended('older-1', T0 - 200 * HOUR);
    lineage.ended('recent-1', T0 - 10 * HOUR);
    const kind = kindOver(lineage);
    const due = await kind.due('archive', iso(T0 - 72 * HOUR) as never, 10);
    expect(due.map(each => each.id)).toEqual(['older-1', 'old-1']);
    expect(due[0]?.due).toBe(iso(T0 - 200 * HOUR) as never);
    // A cutoff before every end time hands back nothing: a kind that read it as now would archive everything.
    expect(await kind.due('archive', iso(T0 - 300 * HOUR) as never, 10)).toEqual([]);
    expect((await kind.due('archive', iso(T0 - 72 * HOUR) as never, 1)).length).toBe(1);
  });

  test('delete lists only ARCHIVED ferrets, and any purge begun and not finished whatever the cutoff', async () => {
    const lineage = memoryLineage();
    lineage.ended('arch-1', T0 - 100 * HOUR);
    lineage.ended('live-1', T0 - 100 * HOUR);
    lineage.ended('half-1', T0 - 1 * HOUR);
    lineage.ended('done-1', T0 - 100 * HOUR);
    lineage.index.setArchived(fid('arch-1'), true);
    lineage.index.setPurge(fid('half-1'), 'started');
    lineage.index.setPurge(fid('done-1'), 'done');
    const kind = kindOver(lineage);
    const due = await kind.due('delete', iso(T0 - 72 * HOUR) as never, 10);
    expect(due.map(each => each.id)).toEqual(['half-1', 'arch-1']);
  });

  test('archive answers gone, done, or in_use with a reason', async () => {
    const lineage = memoryLineage();
    lineage.ended('old-1', T0 - 100 * HOUR);
    lineage.ended('kept-1', T0 - 100 * HOUR);
    const kind = kindOver(lineage, async id => id === 'old-1');
    expect(await kind.archive('ghost')).toMatchObject({ done: false, why: 'gone' });
    expect(await kind.archive('old-1')).toEqual({ done: true });
    expect(await kind.archive('kept-1')).toMatchObject({ done: false, why: 'in_use' });
    lineage.index.setArchived(fid('old-1'), true);
    expect(await kind.archive('old-1')).toEqual({ done: true });
  });
});

describe('at the moment of a PURGE the ferret is held by what opened after the archive, and by anything unreadable', () => {
  const standing = (owner: string, more: { assignee?: string | null; dropped?: boolean; category?: string } = {}) => ({
    owner: owner as FerretId,
    assignee: (more.assignee ?? null) as FerretId | null,
    dropped: more.dropped ?? false,
    category: more.category,
  });
  const task = (standings: ReturnType<typeof standing>[]): ArchiveKeepSource => ({
    kind: 'board',
    cards: async () => standings,
  });
  /** What the purge asks of the archive about `aa-1`, with these keep sources wired. */
  async function held(kept: ArchiveKeepSource[], timers = new Timers()) {
    const w = await world(['aa-1']);
    return { asked: mount(w, { now: T0 }, { keeps: kept, timers }).purgeKeeps('aa-1'), timers };
  }

  test('an open agenda item holds it, a task it owns or is assigned holds it, a closed, shipped or dropped one does not', async () => {
    expect(await (await held([board, agenda])).asked).toBeUndefined();
    expect(await (await held([board, { kind: 'agenda', hasOpenItem: async id => id === 'aa-1' }])).asked).toBe(
      'it has an open agenda item',
    );
    const open = 'it is on a task that is still open';
    expect(await (await held([task([standing('aa-1', { category: 'active' })]), agenda])).asked).toBe(open);
    expect(await (await held([task([standing('zz-9', { assignee: 'aa-1', category: 'review' })]), agenda])).asked).toBe(
      open,
    );
    // a lane that could not be read counts as in flight: when unsure, keep it
    expect(await (await held([task([standing('aa-1')]), agenda])).asked).toBe(open);
    for (const done of [
      standing('aa-1', { category: 'closed' }),
      standing('aa-1', { category: 'shipped' }),
      standing('aa-1', { category: 'active', dropped: true }),
      standing('other-1', { category: 'active' }),
    ])
      expect(await (await held([task([done]), agenda])).asked).toBeUndefined();
  });

  test('no agenda or no board wired, a throwing source, a wrong-shaped answer and a late answer all hold it, with the reason', async () => {
    expect(await (await held([board])).asked).toBe('no agenda is wired to say whether it has an open item');
    expect(await (await held([agenda])).asked).toBe('no board is wired to say whether it is on an open task');
    const unreadable = 'whether it has an open agenda item or a task could not be checked';
    const throwing: ArchiveKeepSource = {
      kind: 'agenda',
      hasOpenItem: async () => {
        throw new Error('the agenda is down');
      },
    };
    expect(await (await held([board, throwing])).asked).toBe(unreadable);
    expect(await (await held([board, { kind: 'agenda', hasOpenItem: async () => 'yes' as never }])).asked).toBe(
      unreadable,
    );
    expect(await (await held([{ kind: 'board', cards: async () => [{ owner: 5 } as never] }, agenda])).asked).toBe(
      unreadable,
    );
    const silent: ArchiveKeepSource = { kind: 'agenda', hasOpenItem: () => new Promise<boolean>(() => {}) };
    const { asked, timers } = await held([board, silent]);
    await Promise.resolve();
    timers.fireAll();
    expect(await asked).toBe(unreadable);
  });
});
