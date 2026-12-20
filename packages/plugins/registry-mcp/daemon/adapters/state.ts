import type { StatePort } from '@ferretry/kernel/contract';
import { type McpRegistryCache, McpRegistryCacheFile, McpRegistrySwitch } from '../../contract/index.ts';

/** The kept rows: a cache, so a file that cannot be read is no rows, and the list is read in full again. */
export const cacheStore = (state: StatePort) => ({
  load: async (): Promise<McpRegistryCache | undefined> => {
    const read = await state.read(McpRegistryCacheFile);
    return read.ok ? read.value : undefined;
  },
  save: async (cache: McpRegistryCache): Promise<void> => await state.write(McpRegistryCacheFile, cache),
});

/** The person's choice, read once at boot and then held in memory (Find asks it from a synchronous place). */
export async function loadSwitch(state: StatePort): Promise<boolean> {
  const read = await state.read(McpRegistrySwitch);
  return read.ok && read.value?.added === true;
}

export const saveSwitch = async (state: StatePort, added: boolean): Promise<void> =>
  await state.write(McpRegistrySwitch, { added });
