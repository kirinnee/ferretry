import type { FileSet } from '../files.ts';
import type { RegistryPluginOrigin } from '../../../contract/state.ts';

export interface PluginOrigins {
  all(): Promise<Readonly<Record<string, RegistryPluginOrigin>>>;
  set(origin: RegistryPluginOrigin): Promise<void>;
  delete(id: string): Promise<void>;
}

/** Whole-folder changes, serialized by the adapter. A mismatch never overwrites the current folder. */
export interface PluginInstallFolders {
  read(id: string): Promise<FileSet | undefined>;
  replace(id: string, expected: string | undefined, files: FileSet | undefined): Promise<void>;
  recover(): Promise<void>;
}
