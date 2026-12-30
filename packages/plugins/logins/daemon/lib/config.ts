import type { ConfigCollectionDef, ConfigPort } from '@ferretry/kernel/contract';
import {
  ENDPOINTS_CONFIG,
  type EndpointFile,
  LOGINS_CONFIG,
  type LoginFile,
  MODELS_CONFIG,
  type ModelCatalogFile,
  TOOL_LOGINS_CONFIG,
  type ToolLoginFile,
} from '../../contract/index.ts';

/**
 * The contract widens its typed config defs to `ConfigDef` so a manifest accepts them (`contract/config-def.ts`); a
 * half reading one narrows it back here, once, to the shape the def's own schema parsed.
 */
export const loginFiles = (config: ConfigPort): ReadonlyMap<string, LoginFile> =>
  config.collection(LOGINS_CONFIG as ConfigCollectionDef<LoginFile>);
export const toolLoginFiles = (config: ConfigPort): ReadonlyMap<string, ToolLoginFile> =>
  config.collection(TOOL_LOGINS_CONFIG as ConfigCollectionDef<ToolLoginFile>);
/** Whether what this login's file says counts: a file that does not check keeps its last good version in effect, and that version's mark is never trusted. */
export const loginFileInEffect = (config: ConfigPort, id: string): boolean => {
  const { state } = config.fileState(LOGINS_CONFIG, id);
  return state === 'valid' || state === 'held';
};
/** Proved that no login file stands on the disk, a broken or a held one counted. Not read yet is no proof. */
export const noLoginFile = (config: ConfigPort): boolean =>
  config.names?.(LOGINS_CONFIG as ConfigCollectionDef<LoginFile>)?.length === 0;
export const endpointFiles = (config: ConfigPort): ReadonlyMap<string, EndpointFile> =>
  config.collection(ENDPOINTS_CONFIG as ConfigCollectionDef<EndpointFile>);
export const modelFiles = (config: ConfigPort): ReadonlyMap<string, ModelCatalogFile> =>
  config.collection(MODELS_CONFIG as ConfigCollectionDef<ModelCatalogFile>);
