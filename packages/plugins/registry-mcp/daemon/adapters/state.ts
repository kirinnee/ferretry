import type { StatePort } from '@ferretry/kernel/contract';
import {
  McpRegistryCacheHeadFile,
  McpRegistryCachePartFile,
  McpRegistrySwitch,
  type McpRegistryCachedRow,
} from '../../contract/index.ts';
import { type CacheStore, RowStore } from '../lib/rows.ts';

/** Kept rows are read and written one part at a time, and the daemon's thread is given back between two. */
export function cacheStore(state: StatePort, yieldNow: () => Promise<void>): CacheStore {
  const removeParts = async (keep: ReadonlySet<string>): Promise<void> => {
    for (const name of await state.list(McpRegistryCachePartFile)) {
      if (keep.has(name)) continue;
      await state.remove(McpRegistryCachePartFile, name);
      await yieldNow();
    }
  };
  return {
    load: async () => {
      const head = await state.read(McpRegistryCacheHeadFile);
      if (!head.ok || head.value === undefined) return undefined;
      const parts: { file: string; rows: McpRegistryCachedRow[] }[] = [];
      for (const named of head.value.parts) {
        const part = await state.read(McpRegistryCachePartFile, named.name);
        if (!part.ok || part.value === undefined || part.value.rows.length !== named.rows) return undefined;
        parts.push({ file: named.name, rows: [...part.value.rows] });
        await yieldNow();
      }
      const { since, fullAt, checkedAt } = head.value;
      return { meta: { since, fullAt, checkedAt }, store: RowStore.restored(parts) };
    },
    save: async (store, meta, live) => {
      const names: string[] = [];
      for (const [at, part] of store.parts.entries()) {
        if (part.dirty || part.file === undefined) {
          const name = `p${String(at)}-${String(meta.checkedAt)}`;
          live();
          await state.write(McpRegistryCachePartFile, { rows: part.rows }, name);
          part.file = name;
          part.dirty = false;
          await yieldNow();
        }
        names.push(part.file as string);
      }
      live();
      await state.write(McpRegistryCacheHeadFile, {
        ...meta,
        parts: store.parts.map((part, at) => ({ name: names[at] as string, rows: part.rows.length })),
      });
      store.gone.length = 0;
      await removeParts(new Set(names));
    },
    clear: async () => {
      await state.remove(McpRegistryCacheHeadFile);
      await removeParts(new Set());
    },
  };
}

/** The person's choice, read once at boot and then held in memory (Find asks it from a synchronous place). */
export async function loadSwitch(state: StatePort): Promise<boolean> {
  const read = await state.read(McpRegistrySwitch);
  return read.ok && read.value?.added === true;
}

export const saveSwitch = async (state: StatePort, added: boolean): Promise<void> =>
  await state.write(McpRegistrySwitch, { added });
