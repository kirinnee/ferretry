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
  /** `placed` acknowledges this call's plain replacement before cleanup can fail; never called for a refused CAS. */
  replace(id: string, expected: string | undefined, files: FileSet | undefined, placed?: () => void): Promise<void>;
  recover(): Promise<void>;
}

/** Why a plugin is parked on purpose (a withdrawal, a blocked publisher), by plugin id. Durable: a restart keeps it. */
export interface PluginHolds {
  all(): Promise<Readonly<Record<string, string>>>;
  set(id: string, reason: string): Promise<void>;
  delete(id: string): Promise<void>;
}
