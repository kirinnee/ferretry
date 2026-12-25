import { expect, test } from 'bun:test';
import type { KernelPorts, StateFileDef } from '@ferretry/kernel/contract';
import { boardLaunchParts } from '../../../daemon/launch-wiring.ts';
import { PLANNING_SKILL_WARNING } from '../../../daemon/lib/work/planning-skill/parts.ts';
import { PLANNING_SKILL_TEXT } from '../../../daemon/lib/work/planning-skill/text.ts';

const FILE = { name: 'planning-skill' } as unknown as StateFileDef;
/** No ferret has a task here, so no plugin is asked. */
const BORDERS = {
  focusOf: async () => null,
  startingOn: () => undefined,
  get: async () => undefined,
  places: { border: async () => 'never' },
};
const SHARED = { shared: 'ferretry-planning' };

function kernel(warned: string[], share: () => Promise<unknown> = async () => SHARED) {
  const written: string[] = [];
  return {
    written,
    kernel: {
      state: {
        read: async () => ({ ok: true, value: PLANNING_SKILL_TEXT }),
        write: async (_file: StateFileDef, _value: unknown, name?: string) => void written.push(name ?? ''),
      },
      roots: { share },
      log: { warn: (sentence: string) => void warned.push(sentence) },
    } as unknown as Pick<KernelPorts, 'state' | 'roots' | 'log'>,
  };
}

test('a launch gets Board’s compaction lines and the planning skill, in that order', async () => {
  const world = kernel([]);
  const sources = boardLaunchParts(world.kernel, FILE, BORDERS);
  expect(sources.map(source => source.id)).toEqual(['board-compaction', 'board-planning', 'board-borders']);
  const parts = await sources[1]!.item.parts({ ferret: 'f1', harness: 'codex' } as never);
  expect(parts.map(part => part.kind)).toEqual(['skill', 'instruction']);
  expect(world.written).toEqual([]);
});

test('a skill that cannot be shared is said through the kernel log and the launch goes on', async () => {
  const warned: string[] = [];
  const world = kernel(warned, async () => {
    throw new Error('not shared');
  });
  const parts = await boardLaunchParts(world.kernel, FILE, BORDERS)[1]!.item.parts({
    ferret: 'f1',
    harness: 'codex',
  } as never);
  expect(parts).toEqual([]);
  expect(warned).toEqual([`${PLANNING_SKILL_WARNING} (ferret f1)`]);
});
