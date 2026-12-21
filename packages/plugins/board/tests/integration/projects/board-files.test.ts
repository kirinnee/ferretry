import { describe, it } from 'bun:test';
import type { StateFileDef } from '@ferretry/kernel/contract';
import { MemoryStateFolder } from '@ferretry/kernel/testing';
import should from 'should';
import type { BoardProjectId } from '../../../contract/index.ts';
import { type BoardFile, BoardFiles, BoardSwitchFiles } from '../../../daemon/adapters/projects/index.ts';
import { BOARD_SWITCH_UNAVAILABLE_MESSAGE, BoardSwitchUnavailableError } from '../../../daemon/lib/projects/index.ts';
import manifest from '../../../manifest.ts';

const FILE = manifest.data.state.find(file => file.name === 'boards') as StateFileDef<string, BoardFile>;
const PROJECT = '0b1f6d1e-6c1b-4f0c-8f4e-2f6f2a3c9a10' as BoardProjectId;
const OTHER = '0b1f6d1e-6c1b-4f0c-8f4e-2f6f2a3c9a11' as BoardProjectId;

const world = () => {
  const folder = new MemoryStateFolder();
  const files = new BoardFiles(folder.port([FILE]), FILE);
  return { folder, switches: new BoardSwitchFiles(files) };
};

describe('the board switch files (one board file per project)', () => {
  it('should read null for a board nobody switched', async () => {
    should(await world().switches.read(PROJECT)).equal(null);
  });

  it('should store the owner’s switch and read it back', async () => {
    const { switches } = world();

    const stored = await switches.set(PROJECT, true, '2026-11-01T12:00:00.000Z');

    should(stored).eql({ projectId: PROJECT, on: true, setBy: 'owner', setAt: '2026-11-01T12:00:00.000Z' });
    should(await switches.read(PROJECT)).eql(stored);
  });

  it('should keep one project’s file apart from another’s', async () => {
    const { switches } = world();

    await switches.set(PROJECT, true, '2026-11-01T12:00:00.000Z');

    should(await switches.read(OTHER)).equal(null);
  });

  it('should refuse a damaged file with its own fixed words', async () => {
    const { folder, switches } = world();
    folder.plant(FILE, 'nope', PROJECT);

    const error = await switches.read(PROJECT).then(
      () => undefined,
      (caught: unknown) => caught,
    );

    should(error).be.instanceOf(BoardSwitchUnavailableError);
    should((error as Error).message).equal(BOARD_SWITCH_UNAVAILABLE_MESSAGE);
  });
});
