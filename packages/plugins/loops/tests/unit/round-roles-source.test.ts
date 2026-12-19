import { describe, expect, test } from 'bun:test';
import { UNENDED_ROLES_MAX } from '../../daemon/lib/round-store.ts';
import { roundRolesSource } from '../../daemon/lib/rounds/round-roles-source.ts';
import { world } from '../support/world.ts';

const role = (task: string, ferret: string, project = 'P') => ({
  task,
  round: 1,
  ferret,
  role: 'reviewer',
  lead: 'lead',
  startedAt: 1,
  project,
});

describe('the round roles Loops gives the board', () => {
  test('answers a {task, ferret, project} row for each role ferret in the roster, and only those', async () => {
    const source = roundRolesSource({
      unendedRoles: async () => [role('F1', 'a'), role('F1', 'b', 'Q'), role('F2', 'gone')] as never,
    });
    expect(await source.liveRoles(new Set(['a', 'b']))).toEqual([
      { task: 'F1', ferret: 'a', project: 'P' },
      { task: 'F1', ferret: 'b', project: 'Q' },
    ]);
  });

  test('throws when the list is full: part of an answer is no answer', async () => {
    const full = Array.from({ length: UNENDED_ROLES_MAX }, (_, i) => role('F1', `f${i}`));
    const source = roundRolesSource({ unendedRoles: async () => full as never });
    await expect(source.liveRoles(new Set(['f0']))).rejects.toThrow('full');
  });

  test('lets a store failure through for the board to read as unknown capacity', async () => {
    const source = roundRolesSource({
      unendedRoles: async () => {
        throw new Error('db down');
      },
    });
    await expect(source.liveRoles(new Set())).rejects.toThrow('db down');
  });
});

describe('Loops contributes its round roles to the board’s hook', () => {
  test('the daemon half answers board.round-roles with one source, “loops”', async () => {
    const w = await world();
    const [contribution] = w.contribution('board.round-roles') as { id: string; item: { liveRoles: unknown } }[];
    expect(contribution?.id).toBe('loops');
    expect(typeof contribution?.item.liveRoles).toBe('function');
    await w.host.stop();
  });
});
