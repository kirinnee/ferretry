import type { StatePort } from '@ferretry/kernel/contract';
import { PAGE_ICONS_FILE } from '../../contract/wire.ts';
import type { IconMemoryPorts } from './icon-memory.ts';

/**
 * An identity's icon memory kept in `kernel.state`: one declared file per identity (`icons/<identity>.json`, `0600`,
 * `PAGE_ICONS_FILE`), read once and written whole after a change. The memory re-checks everything it reads, so a damaged or
 * edited file costs nothing worse than icons.
 */
export function iconMemoryState(state: Pick<StatePort, 'read' | 'write'>, identity: string): IconMemoryPorts {
  return {
    load: async () => {
      const read = await state.read(PAGE_ICONS_FILE, identity);
      return read.ok ? read.value : undefined;
    },
    save: async document => {
      const { icons } = document as { icons: Record<string, string> };
      await state.write(PAGE_ICONS_FILE, { icons }, identity);
    },
  };
}
