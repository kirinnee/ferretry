/**
 * THE BOARD MANIFEST LOADS (Work E16): `definePlugin` refuses a route declared twice, so a second owner of a topic route would stop
 * the board plugin from loading at all. The topic's tree is E7b's one route; E16 owns none, only the two panels that draw it.
 */
import { describe, expect, it } from 'bun:test';
import { TOPIC_HEALTH_SLOT, TOPIC_TASKS_SLOT } from '../../../contract/index.ts';
import manifest from '../../../manifest.ts';

describe('the board manifest', () => {
  it('loads, and no route is declared twice', () => {
    const keys = (manifest.actions?.routes ?? []).map(route => route.key);
    expect(keys.length).toBeGreaterThan(0);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('declares the topic’s tree and its decisions once each, and no route of the topic page’s own', () => {
    const keys = (manifest.actions?.routes ?? []).map(route => route.key as string);
    expect(keys.filter(key => key === 'GET /v1/board/topics/:ask')).toHaveLength(1);
    expect(keys.filter(key => key === 'GET /v1/board/work/decisions')).toHaveLength(1);
    expect(keys.filter(key => key.startsWith('GET /v1/board/topics/') && key.endsWith('/tasks'))).toEqual([]);
  });

  it('fills the two slots the Agenda’s topic page offers Board', () => {
    const slots = (manifest.ui?.panels ?? []).map(panel => [panel.slot, panel.id]);
    expect(slots).toContainEqual([TOPIC_TASKS_SLOT, 'topic-tasks']);
    expect(slots).toContainEqual([TOPIC_HEALTH_SLOT, 'topic-health']);
  });
});
