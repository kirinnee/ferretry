import { describe, expect, it } from 'bun:test';
import { memoryStore } from '@ferretry/app';
import { ensureDom } from '@ferretry/app/testing';
import { ProjectInfoSchema } from '../../../contract/index.ts';
import { createPinsStore, PINS_KEY } from '../../../app/features/project-switch/pins-store.ts';
import { createOpenedStore, OPENED_KEY } from '../../../app/features/project-switch/opened-store.ts';
import {
  MAX_PINS,
  pinKey,
  pinnedFirst,
  RECENT_LIMIT,
  switchSections,
  togglePin,
} from '../../../app/features/project-switch/switch-model.ts';

const id = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const project = (n: number, name: string, extra: Record<string, unknown> = {}) =>
  ProjectInfoSchema.parse({
    id: id(n),
    name,
    path: `/work/${name}`,
    source: 'existing-folder',
    createdAt: '2026-08-01T10:00:00.000Z',
    ...extra,
  });
const day = (d: number) => `2026-09-${String(d).padStart(2, '0')}T10:00:00.000Z`;

describe('pins', () => {
  it('toggles: pins last, unpins when pinned, keeps at most MAX_PINS', () => {
    expect(togglePin([], 'a')).toEqual(['a']);
    expect(togglePin(['a'], 'b')).toEqual(['a', 'b']);
    expect(togglePin(['a', 'b'], 'a')).toEqual(['b']);
    const full = Array.from({ length: MAX_PINS }, (_, n) => `k${n}`);
    const next = togglePin(full, 'new');
    expect(next).toHaveLength(MAX_PINS);
    expect(next.at(-1)).toBe('new');
    expect(next).not.toContain('k0');
  });

  it('names one project on one machine', () => {
    expect(pinKey('d1', 'p')).toBe('d1/p');
  });

  it('puts pinned rows first in pin order and keeps the others in their own order', () => {
    const place = (n: number): number => [4, 2].indexOf(n);
    expect(pinnedFirst([1, 2, 3, 4, 5], place)).toEqual([4, 2, 1, 3, 5]);
  });
});

describe('switchSections', () => {
  const base = { daemon: 'd1', currentId: id(1), query: '' };

  it('lists pinned (in pin order), recent (newest first, capped), then the rest by name', () => {
    const projects = [
      project(1, 'alpha', { lastActivity: day(1) }),
      project(2, 'bravo', { lastActivity: day(9) }),
      project(3, 'charlie'),
      project(4, 'delta', { lastActivity: day(5) }),
      project(5, 'echo', { lastActivity: day(2) }),
      project(6, 'foxtrot', { lastActivity: day(3) }),
      project(7, 'golf', { lastActivity: day(4) }),
      project(8, 'hotel', { lastActivity: day(6) }),
    ];
    const sections = switchSections({ ...base, projects, pins: [pinKey('d1', id(5)), pinKey('d1', id(3))] });
    expect(sections.map(s => s.id)).toEqual(['pinned', 'recent', 'all']);
    expect(sections[0]?.rows.map(r => r.project.name)).toEqual(['echo', 'charlie']);
    const recent = sections[1]?.rows.map(r => r.project.name);
    expect(recent).toEqual(['bravo', 'hotel', 'delta', 'golf', 'foxtrot']);
    expect(recent).toHaveLength(RECENT_LIMIT);
    expect(sections[2]?.rows.map(r => r.project.name)).toEqual(['alpha']);
    expect(sections[0]?.rows.every(r => r.pinned)).toBe(true);
  });

  it('marks the open project and leaves archived ones out', () => {
    const projects = [project(1, 'alpha'), project(2, 'bravo', { archivedAt: day(1) })];
    const sections = switchSections({ ...base, projects, pins: [] });
    expect(sections).toHaveLength(1);
    expect(sections[0]?.title).toBe('All projects');
    expect(sections[0]?.rows.map(r => [r.project.name, r.current])).toEqual([['alpha', true]]);
  });

  it('titles the rest "All" once something leads it', () => {
    const projects = [project(1, 'alpha', { lastActivity: day(1) }), project(2, 'bravo')];
    const sections = switchSections({ ...base, projects, pins: [] });
    expect(sections.map(s => s.title)).toEqual(['Recent', 'All']);
  });

  it('uses real device visits when the registry has no activity, merged with newer daemon activity', () => {
    const storage = memoryStore();
    const visits = createOpenedStore(() => storage);
    visits.mark(pinKey('d1', id(1)), Date.parse(day(3)));
    visits.mark(pinKey('d1', id(2)), Date.parse(day(4)));
    const projects = [
      project(1, 'alpha'),
      project(2, 'bravo'),
      project(3, 'charlie', { lastActivity: day(5) }),
      project(4, 'delta'),
    ];
    const sections = switchSections({ ...base, projects, pins: [], opened: visits.snapshot() });
    expect(sections[0]?.rows.map(row => row.project.name)).toEqual(['charlie', 'bravo', 'alpha']);
    expect(sections[1]?.rows.map(row => row.project.name)).toEqual(['delta']);
  });

  it('a search is one flat list: pinned first, then by name, matching name, repository or folder', () => {
    const projects = [
      project(1, 'zeta-site'),
      project(2, 'site-b'),
      project(3, 'other', {
        repos: [{ path: '.', remote: 'https://github.com/fake-org/Site-Tools', provider: 'github' }],
      }),
      project(4, 'nope'),
    ];
    const found = switchSections({ ...base, projects, pins: [pinKey('d1', id(1))], query: '  SITE ' });
    expect(found).toHaveLength(1);
    expect(found[0]?.id).toBe('results');
    expect(found[0]?.rows.map(r => r.project.name)).toEqual(['zeta-site', 'other', 'site-b']);
    expect(switchSections({ ...base, projects, pins: [], query: '/work/nope' })[0]?.rows).toHaveLength(1);
  });

  it('orders two projects of one name by id, so the list never shuffles', () => {
    const projects = [project(2, 'same'), project(1, 'same')];
    const rows = switchSections({ ...base, projects, pins: [] })[0]?.rows ?? [];
    expect(rows.map(r => String(r.project.id))).toEqual([id(1), id(2)]);
  });

  it('says nothing for a search that matches nothing, and for no projects', () => {
    expect(switchSections({ ...base, projects: [project(1, 'alpha')], pins: [], query: 'zzz' })).toEqual([]);
    expect(switchSections({ ...base, projects: [], pins: [] })).toEqual([]);
  });
});

describe('createPinsStore', () => {
  it('preserves A, B and C after a tab writes while Projects is closed, and refreshes on return', () => {
    ensureDom();
    const storage = memoryStore();
    const first = createPinsStore(() => storage);
    const second = createPinsStore(() => storage);
    let stop = first.subscribe(() => {});
    first.toggle('d1/a');
    stop();
    second.toggle('d1/b');
    expect(first.snapshot()).toEqual(['d1/a']);
    stop = first.subscribe(() => {});
    expect(first.snapshot()).toEqual(['d1/a', 'd1/b']);
    stop();
    second.toggle('d1/d');
    first.toggle('d1/c');
    expect(first.snapshot()).toEqual(['d1/a', 'd1/b', 'd1/d', 'd1/c']);
    expect(createPinsStore(() => storage).snapshot()).toEqual(first.snapshot());
  });

  it('keeps in-memory edits through subscriptions and storage events when reads or writes are refused', () => {
    ensureDom();
    for (const blocked of ['get', 'set']) {
      const storage = memoryStore();
      const port = {
        ...storage,
        [blocked === 'get' ? 'getItem' : 'setItem']: () => {
          throw new Error('refused');
        },
      };
      const store = createPinsStore(() => port);
      store.toggle('a');
      const off = store.subscribe(() => {});
      window.dispatchEvent(new StorageEvent('storage', { key: null }));
      store.toggle('b');
      expect(store.snapshot()).toEqual(['a', 'b']);
      off();
    }
  });
  it('starts empty, remembers pins in storage and answers the same array until something changes', () => {
    const storage = memoryStore();
    const store = createPinsStore(() => storage);
    expect(store.snapshot()).toEqual([]);
    expect(store.snapshot()).toBe(store.snapshot());
    store.toggle('d1/a');
    store.toggle('d1/b');
    expect(store.snapshot()).toEqual(['d1/a', 'd1/b']);
    expect(createPinsStore(() => storage).snapshot()).toEqual(['d1/a', 'd1/b']);
    store.toggle('d1/a');
    expect(createPinsStore(() => storage).snapshot()).toEqual(['d1/b']);
  });

  it('reads a damaged or foreign value as nothing pinned', () => {
    for (const raw of ['not json', '{"format":2,"value":["a"]}', '{"format":1,"value":"a"}', '[1]']) {
      expect(createPinsStore(() => memoryStore({ [PINS_KEY]: raw })).snapshot()).toEqual([]);
    }
  });

  it('uses the browser storage, and holds pins for the page when touching it throws or it is absent', () => {
    ensureDom();
    const own = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    try {
      Object.defineProperty(globalThis, 'localStorage', {
        configurable: true,
        get: () => {
          throw new Error('storage blocked');
        },
      });
      const blocked = createPinsStore();
      blocked.toggle('d1/a');
      expect(blocked.snapshot()).toEqual(['d1/a']);
      Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: undefined });
      const absent = createPinsStore();
      absent.toggle('d1/b');
      expect(absent.snapshot()).toEqual(['d1/b']);
    } finally {
      if (own !== undefined) Object.defineProperty(globalThis, 'localStorage', own);
    }
    const kept = createPinsStore();
    kept.toggle('d1/c');
    expect(createPinsStore().snapshot()).toEqual(['d1/c']);
    kept.toggle('d1/c');
  });

  it('holds pins for the page when storage is refused', () => {
    ensureDom();
    const store = createPinsStore(() => null);
    store.toggle('d1/a');
    expect(store.snapshot()).toEqual(['d1/a']);
  });

  it('tells a subscriber about a change here and about another tab writing', () => {
    ensureDom();
    const storage = memoryStore();
    const store = createPinsStore(() => storage);
    let heard = 0;
    const stop = store.subscribe(() => {
      heard += 1;
    });
    store.toggle('d1/a');
    expect(heard).toBe(1);
    storage.setItem(PINS_KEY, JSON.stringify({ format: 1, value: ['d1/z'] }));
    window.dispatchEvent(new StorageEvent('storage', { key: PINS_KEY }));
    expect(heard).toBe(2);
    expect(store.snapshot()).toEqual(['d1/z']);
    window.dispatchEvent(new StorageEvent('storage', { key: 'someone-else' }));
    expect(heard).toBe(2);
    stop();
    store.toggle('d1/b');
    expect(heard).toBe(2);
  });
});

describe('opened projects', () => {
  it('persists visits beside pins and updates an existing visit', () => {
    ensureDom();
    const storage = memoryStore();
    const visits = createOpenedStore(() => storage);
    visits.mark('d1/a', 10);
    visits.mark('d1/b', 20);
    visits.mark('d1/a', 30);
    expect(createOpenedStore(() => storage).snapshot()).toEqual({ 'd1/a': 30, 'd1/b': 20 });
    expect(storage.getItem(OPENED_KEY)).not.toBeNull();
    expect(storage.getItem(PINS_KEY)).toBeNull();
    const off = visits.subscribe(() => {});
    off();
  });
});
