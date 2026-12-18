import { describe, expect, it } from 'bun:test';
import { memoryStore } from '@ferretry/app';
import { ensureDom } from '@ferretry/app/testing';
import { ProjectsStore } from '../../../app/lib/projects-store.ts';
import { createPinsStore } from '../../../app/features/project-switch/pins-store.ts';
import { projectNavShortcuts } from '../../../app/features/project-switch/nav-shortcuts.ts';
import { pinKey } from '../../../app/features/project-switch/switch-model.ts';
import { ANSWERED, PROJECT } from './support/client.ts';
import {
  type ProjectInfo,
  ProjectChanged,
  ProjectInfoSchema,
  ProjectRegistered,
  ProjectRemoved,
} from '../../../contract/index.ts';
import type { ProjectsClient } from '../../../app/lib/client.ts';
import { projectsStoreFor } from '../../../app/views/context.ts';

/** Separate foreground/background clients read the same fake registry, with events delivered by name. */
const registryClient = (read: () => Promise<readonly ProjectInfo[]>) => {
  const listeners = new Map<string, Set<() => void>>();
  const client: ProjectsClient = {
    call: async <Answer>(): Promise<Answer> => (await read()) as Answer,
    subscribe: (event, listener) => {
      const subscribers = listeners.get(event.name) ?? new Set();
      listeners.set(event.name, subscribers);
      const wake = (): void => listener(event.schema.parse({ id: PROJECT.id }));
      subscribers.add(wake);
      return () => void subscribers.delete(wake);
    },
  };
  return {
    client,
    listeners,
    announce: (event: { readonly name: string }): void => {
      for (const wake of listeners.get(event.name) ?? []) wake();
    },
  };
};

describe('project phone shortcuts', () => {
  it('follows pin and unpin, filters unknown, other-machine and archived keys, and stays identity stable', async () => {
    ensureDom();
    const projects = new ProjectsStore({
      projects: async () => [PROJECT, ProjectInfoSchema.parse({ ...ANSWERED, archivedAt: '2026-12-01T00:00:00Z' })],
    });
    const storage = memoryStore();
    const pins = createPinsStore(() => storage);
    const source = projectNavShortcuts(projects, 'd1', {}, pins);
    expect(source.snapshot()).toEqual([]);
    let heard = 0;
    const off = source.subscribe(() => {
      heard++;
    });
    await projects.hydrate();
    for (const key of ['d2/other', 'd1/unknown', pinKey('d1', ANSWERED.id), pinKey('d1', PROJECT.id)]) pins.toggle(key);
    expect(source.snapshot()).toEqual([
      { key: pinKey('d1', PROJECT.id), icon: 'folder', label: PROJECT.name, to: `/d/d1/projects/${PROJECT.id}` },
    ]);
    expect(source.snapshot()).toBe(source.snapshot());
    expect(heard).toBeGreaterThan(0);
    pins.toggle(pinKey('d1', PROJECT.id));
    expect(source.snapshot()).toEqual([]);
    off();
  });

  it('draws no shortcut if the registry cannot be read', async () => {
    ensureDom();
    const projects = new ProjectsStore({
      projects: async () => {
        throw new Error('offline');
      },
    });
    const source = projectNavShortcuts(projects, 'd1', {});
    const off = source.subscribe(() => {});
    await projects.hydrate().catch(() => {});
    expect(source.snapshot()).toEqual([]);
    off();
  });

  it('updates the mounted background source after registration, rename, archive and removal, then releases its events', async () => {
    // Arrange: the foreground and phone bar have different clients and stores, as the real shell does.
    ensureDom();
    let rows: readonly ProjectInfo[] = [PROJECT];
    let backgroundReads = 0;
    const foreground = registryClient(async () => rows);
    const background = registryClient(async () => {
      backgroundReads++;
      return rows;
    });
    const projects = projectsStoreFor(background.client);
    const foregroundProjects = projectsStoreFor(foreground.client);
    const storage = memoryStore();
    const pins = createPinsStore(() => storage);
    const source = projectNavShortcuts(projects, 'd1', background.client, pins);
    expect(background.listeners.size).toBe(0);
    const off = source.subscribe(() => {});
    await projects.hydrate();
    expect([...background.listeners.keys()]).toEqual([
      ProjectRegistered.name,
      ProjectChanged.name,
      ProjectRemoved.name,
    ]);

    // Act: a foreground registration and pin happen after the phone bar has already loaded its registry.
    rows = [PROJECT, ANSWERED];
    await foregroundProjects.refresh();
    pins.toggle(pinKey('d1', ANSWERED.id));
    expect(source.snapshot()).toEqual([]);
    background.announce(ProjectRegistered);
    await projects.hydrate();

    // Assert: each event re-reads through the background client, including changes made away from this screen.
    expect(source.snapshot()).toEqual([
      { key: pinKey('d1', ANSWERED.id), icon: 'folder', label: ANSWERED.name, to: `/d/d1/projects/${ANSWERED.id}` },
    ]);
    rows = [PROJECT, { ...ANSWERED, name: 'renamed scratch' }];
    background.announce(ProjectChanged);
    await projects.hydrate();
    expect(source.snapshot()[0]?.label).toBe('renamed scratch');

    rows = [PROJECT, ProjectInfoSchema.parse({ ...ANSWERED, archivedAt: '2026-12-01T00:00:00Z' })];
    background.announce(ProjectChanged);
    await projects.hydrate();
    expect(source.snapshot()).toEqual([]);

    rows = [PROJECT, ANSWERED];
    background.announce(ProjectChanged);
    await projects.hydrate();
    expect(source.snapshot()).toHaveLength(1);
    rows = [PROJECT];
    background.announce(ProjectRemoved);
    await projects.hydrate();
    expect(source.snapshot()).toEqual([]);
    expect(foregroundProjects.projects()).toHaveLength(2);

    off();
    expect([...background.listeners.values()].every(listeners => listeners.size === 0)).toBe(true);
    const readsAtStop = backgroundReads;
    background.announce(ProjectRegistered);
    background.announce(ProjectChanged);
    background.announce(ProjectRemoved);
    expect(backgroundReads).toBe(readsAtStop);
  });

  it('refreshes past an initial in-flight read and keeps the newer event result when the old read finishes', async () => {
    // Arrange: the first background read still holds the pre-registration registry.
    ensureDom();
    const older = Promise.withResolvers<readonly ProjectInfo[]>();
    let reads = 0;
    const background = registryClient(() => (++reads === 1 ? older.promise : Promise.resolve([PROJECT, ANSWERED])));
    const projects = projectsStoreFor(background.client);
    const storage = memoryStore();
    const pins = createPinsStore(() => storage);
    pins.toggle(pinKey('d1', ANSWERED.id));
    const source = projectNavShortcuts(projects, 'd1', background.client, pins);
    const off = source.subscribe(() => {});
    const initial = projects.hydrate();

    // Act: registration is announced before that read settles.
    background.announce(ProjectRegistered);
    await projects.hydrate();
    older.resolve([PROJECT]);
    await initial;

    // Assert: the new project remains visible after the pre-write result arrives late.
    expect(reads).toBe(2);
    expect(source.snapshot()[0]?.label).toBe(ANSWERED.name);
    off();
  });

  it('keeps existing shortcuts after a refused background refresh and recovers on the next event', async () => {
    // Arrange: a background read may be refused; the source must keep using that client.
    ensureDom();
    let refused = false;
    const background = registryClient(async () => {
      if (refused) throw new Error('background read refused');
      return [PROJECT];
    });
    const projects = projectsStoreFor(background.client);
    const storage = memoryStore();
    const pins = createPinsStore(() => storage);
    pins.toggle(pinKey('d1', PROJECT.id));
    const source = projectNavShortcuts(projects, 'd1', background.client, pins);
    const off = source.subscribe(() => {});
    await projects.hydrate();
    const before = source.snapshot();

    // Act: a registry event triggers a failed background read.
    refused = true;
    background.announce(ProjectChanged);
    await projects.hydrate().catch(() => {});

    // Assert: no foreground read replaces it; another event can retry normally.
    expect(projects.getSnapshot().status).toBe('error');
    expect(source.snapshot()).toBe(before);
    refused = false;
    background.announce(ProjectChanged);
    await projects.hydrate();
    expect(projects.getSnapshot().status).toBe('ready');
    expect(source.snapshot()).toBe(before);
    off();
  });
});
