import { describe, expect, test } from 'bun:test';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import type { StateFileDef, StatePort } from '@ferretry/kernel/contract';
import { MemoryStateFolder } from '@ferretry/kernel/testing';
import type { BoardProjectId } from '../../../contract/index.ts';
import { BoardFiles, BoardSwitchFiles, LaneSetFiles } from '../../../daemon/adapters/lanes/index.ts';
import { KernelFerretFocus } from '../../../daemon/adapters/store/focus-store.ts';
import { KernelSweepMemory } from '../../../daemon/adapters/store/sweep-memory.ts';
import { BoardUnavailableError, EMPTY_SWEEP_MEMORY } from '../../../daemon/lib/board/index.ts';
import { KeyedSerial } from '../../../daemon/lib/lanes/index.ts';
import manifest from '../../../manifest.ts';

const file = (name: string): StateFileDef<string, never> =>
  manifest.data.state.find(candidate => candidate.name === name) as never;
const SWEEP = file('sweep');
const FOCUS = file('focus');
const BOARDS = file('boards');

const warnings = () => {
  const said: string[] = [];
  return { said, diagnostics: { warn: (message: string) => void said.push(message) } };
};

describe('where each ferret’s work is focused', () => {
  const setup = (folder = new MemoryStateFolder()) => {
    const ferrets = new FakeFerrets();
    ferrets.add({ id: ferretId('f1') });
    const { said, diagnostics } = warnings();
    const titles: string[] = [];
    let failTitle = false;
    const focus = new KernelFerretFocus(
      folder.port([FOCUS]),
      FOCUS as never,
      ferrets,
      new KeyedSerial(),
      diagnostics,
      async (ferret, title) => {
        titles.push(`${ferret}:${title}`);
        if (failTitle) throw new Error('rename refused');
      },
    );
    return { folder, focus, said, titles, failTitles: () => (failTitle = true) };
  };

  test('a focus, its anchor and a skip are kept per ferret and survive a restart', async () => {
    const { folder, focus } = setup();
    expect(await focus.focusOf('f1')).toBeNull();
    expect(await focus.anchorOf('f1')).toBeNull();
    expect(await focus.skipOf('f1')).toBeNull();

    expect(await focus.setFocus('f1', { id: 'F1' } as never, undefined, { anchor: true })).toBe(true);
    expect(await focus.setFocus('f1', { id: 'F2' } as never)).toBe(true);
    expect(await focus.skip('f1', { reason: 'docs only', at: '2026-11-07T09:00:00.000Z', extra: 1 } as never)).toBe(
      true,
    );

    const again = setup(folder).focus;
    expect(await again.focusOf('f1')).toEqual({ id: 'F2' });
    expect(await again.anchorOf('f1')).toEqual({ id: 'F1' });
    expect(await again.skipOf('f1')).toEqual({ reason: 'docs only', at: '2026-11-07T09:00:00.000Z' });
    await again.setFocus('f1', { id: 'F3' } as never);
    expect(await again.skipOf('f1')).toBeNull();
  });

  test('a ferret that does not exist, or is no ferret id, cannot be focused or skipped', async () => {
    const { focus } = setup();

    expect(await focus.setFocus('ghost', { id: 'F1' } as never)).toBe(false);
    expect(await focus.setFocus('not a ferret id!', { id: 'F1' } as never)).toBe(false);
    expect(await focus.skip('ghost', { reason: 'x', at: '2026-11-07T09:00:00.000Z' } as never)).toBe(false);
  });

  test('a title names the ferret’s work, and a title that cannot be set never undoes the focus', async () => {
    const { focus, titles, failTitles } = setup();

    await focus.setFocus('f1', { id: 'F1' } as never, 'Badge colour');
    failTitles();
    expect(await focus.setFocus('f1', { id: 'F2' } as never, 'Other')).toBe(true);

    expect(titles).toEqual(['f1:Badge colour', 'f1:Other']);
    expect(await focus.focusOf('f1')).toEqual({ id: 'F2' });
  });

  test('a damaged focus file is never read as no focus and a write is never reported done, and both are warned about', async () => {
    const { folder, focus, said } = setup();
    folder.plant(FOCUS, '{ not json');

    await expect(focus.focusOf('f1')).rejects.toBeInstanceOf(BoardUnavailableError);
    await expect(focus.setFocus('f1', { id: 'F1' } as never)).rejects.toBeInstanceOf(BoardUnavailableError);
    expect(said.some(line => line.includes('could not be read'))).toBe(true);
    expect(said.some(line => line.includes('could not be written'))).toBe(true);
  });
});

describe('the board sweep’s memory', () => {
  const setup = (folder = new MemoryStateFolder()) => {
    const { said, diagnostics } = warnings();
    return { folder, said, memory: new KernelSweepMemory(folder.port([SWEEP]), SWEEP as never, diagnostics) };
  };

  test('reads as a fresh start before the first sweep, then as what the last sweep wrote', async () => {
    const { folder, memory } = setup();
    expect(await memory.read()).toEqual(EMPTY_SWEEP_MEMORY);
    const swept = { ...EMPTY_SWEEP_MEMORY, sweptAt: '2026-11-07T09:00:00.000Z' as never };

    await memory.write(swept);

    expect(await setup(folder).memory.read()).toEqual(swept);
  });

  test('a damaged memory reads as a fresh start and says so, costing at most one early nudge', async () => {
    const { folder, memory, said } = setup();
    folder.plant(SWEEP, '{ not json');

    expect(await memory.read()).toEqual(EMPTY_SWEEP_MEMORY);
    expect(said).toEqual(['the board sweep memory is damaged; starting it again']);
  });
});

describe('the per-project board files when the state under them misbehaves', () => {
  const PROJECT = '0b1f6d1e-6c1b-4f0c-8f4e-2f6f2a3c9a10' as BoardProjectId;
  const over = (port: Partial<StatePort>) => {
    const files = new BoardFiles(port as StatePort, BOARDS as never);
    return { lanes: new LaneSetFiles(files), switches: new BoardSwitchFiles(files) };
  };

  test('a failure that is not damage is passed on as it is, by the lane sets and the switches alike', async () => {
    const broken = over({
      read: async () => {
        throw new Error('the disk is gone');
      },
    });

    await expect(broken.lanes.read(PROJECT)).rejects.toThrow('the disk is gone');
    await expect(broken.switches.read(PROJECT)).rejects.toThrow('the disk is gone');
  });

  test('a stored lane set that its own schema refuses is refused, even when the state port let it through', async () => {
    const lying = over({
      read: async () =>
        ({
          ok: true,
          value: {
            format: 1,
            project: PROJECT,
            switch: { projectId: PROJECT, on: false, setBy: 'default', setAt: null },
            laneSet: { projectId: PROJECT, version: 1, confirmedBy: null, proposedBy: 'x', lanes: [{ id: 'Bad' }] },
          },
        }) as never,
    });

    await expect(lying.lanes.read(PROJECT)).rejects.toThrow('damaged');
  });
});

describe('the per-project board files over the state folder', () => {
  const PROJECT = '0b1f6d1e-6c1b-4f0c-8f4e-2f6f2a3c9a10' as BoardProjectId;

  test('a switch and a lane set are written into one file per project and each reads what the other left', async () => {
    const files = new BoardFiles(new MemoryStateFolder().port([BOARDS]), BOARDS as never);
    const switches = new BoardSwitchFiles(files);
    const lanes = new LaneSetFiles(files);

    expect(await switches.read(PROJECT)).toBeNull();
    expect(await lanes.read(PROJECT)).toBeNull();
    const stored = await switches.set(PROJECT, true, '2026-11-01T12:00:00.000Z');

    expect(stored).toEqual({ projectId: PROJECT, on: true, setBy: 'owner', setAt: '2026-11-01T12:00:00.000Z' });
    expect(await switches.read(PROJECT)).toEqual(stored);
    expect(await lanes.read(PROJECT)).toBeNull();
  });

  test('a damaged board file is refused by the switches and the lane sets with their own errors and is never overwritten', async () => {
    const folder = new MemoryStateFolder();
    const files = new BoardFiles(folder.port([BOARDS]), BOARDS as never);
    folder.plant(BOARDS as never, '{ not json', PROJECT);

    await expect(new BoardSwitchFiles(files).read(PROJECT)).rejects.toThrow();
    await expect(new BoardSwitchFiles(files).set(PROJECT, true, '2026-11-01T12:00:00.000Z')).rejects.toThrow();
    await expect(new LaneSetFiles(files).read(PROJECT)).rejects.toThrow();
    expect(folder.raw(BOARDS as never, PROJECT)).toBe('{ not json');
  });
});
