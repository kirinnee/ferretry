import type {
  ConfigCollectionDef,
  ConfigFileDef,
  ConfigFileStatus,
  ConfigPort,
  ConfigWriteOutcome,
} from '@ferretry/kernel/contract';

/**
 * What a route needs of its own config file: the disk version (`etag`) and its standing (`state`) to read a coherent
 * snapshot, and `write` pinned to the version it read (`ifMatch`), which answers `conflict` when the file moved since.
 */
export interface ConfigDoor {
  etag(def: ConfigFileDef<any> | ConfigCollectionDef<any>, name?: string): Promise<string>;
  state(def: ConfigFileDef<any> | ConfigCollectionDef<any>, name?: string): ConfigFileStatus;
  write(
    def: ConfigFileDef<any> | ConfigCollectionDef<any>,
    name: string | undefined,
    edit: { readonly patch: Readonly<Record<string, unknown>> },
    options?: { readonly ifMatch?: string },
  ): Promise<ConfigWriteOutcome>;
}

/**
 * The door a plugin writes its own `config/` file through (the kernel checks the schema, holds a loosening and keeps the
 * comments). The leaf's `ConfigPort` reads and watches; the write is there when the host provides it, and the route says
 * 503 when it does not (the reads still work). Same shape as Updates' door; it is not shared because one folder owns it.
 */
export function configDoorOf(port: ConfigPort): ConfigDoor | undefined {
  const maybe = port as ConfigPort & Partial<ConfigDoor>;
  const { write } = maybe;
  if (typeof write !== 'function') return undefined;
  return {
    etag: async (def, name) => await port.etag(def, name),
    state: (def, name) => port.fileState(def, name),
    write: (def, name, edit, options) => write.call(port, def, name, edit, options),
  };
}
