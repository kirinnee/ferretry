import { describe, expect, it } from 'bun:test';
import { memoryStore } from '@ferretry/app';
import { ensureDom } from '@ferretry/app/testing';
import { ProjectsStore } from '../../../app/lib/projects-store.ts';
import { createPinsStore } from '../../../app/features/project-switch/pins-store.ts';
import { projectNavShortcuts } from '../../../app/features/project-switch/nav-shortcuts.ts';
import { pinKey } from '../../../app/features/project-switch/switch-model.ts';
import { ANSWERED, PROJECT } from './support/client.ts';
import { ProjectInfoSchema } from '../../../contract/index.ts';

describe('project phone shortcuts', () => {
  it('follows pin and unpin, filters unknown, other-machine and archived keys, and stays identity stable', async () => {
    ensureDom();
    const projects = new ProjectsStore({
      projects: async () => [PROJECT, ProjectInfoSchema.parse({ ...ANSWERED, archivedAt: '2026-12-01T00:00:00Z' })],
    });
    const storage = memoryStore();
    const pins = createPinsStore(() => storage);
    const source = projectNavShortcuts(projects, 'd1', pins);
    expect(source.snapshot()).toEqual([]);
    let heard = 0;
    const off = source.subscribe(() => {
      heard++;
    });
    await projects.hydrate();
    for (const key of ['d2/other', 'd1/unknown', pinKey('d1', ANSWERED.id), pinKey('d1', PROJECT.id)]) pins.toggle(key);
    expect(source.snapshot()).toEqual([
      { key: pinKey('d1', PROJECT.id), label: PROJECT.name, to: `/d/d1/projects/${PROJECT.id}` },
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
    const source = projectNavShortcuts(projects, 'd1');
    const off = source.subscribe(() => {});
    await projects.hydrate().catch(() => {});
    expect(source.snapshot()).toEqual([]);
    off();
  });
});
