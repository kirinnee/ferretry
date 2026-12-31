import type { KernelPorts } from '@ferretry/kernel/contract';
import {
  homeProfileOf,
  mergeConsentOf,
  PROJECT_SETTINGS_CONFIG,
  projectOwningFolder,
  type ProjectsApi,
} from '../contract/index.ts';
import type { ProjectRegistry } from './lib/registry.ts';

/**
 * The `ProjectsApi` the daemon provides: the registry for the list and its writes, and the project's own settings file
 * (read through the kernel's config) for what another plugin may know of it.
 */
export const projectsPort = (
  registry: ProjectRegistry,
  config: KernelPorts['config'],
  commonDirectoryOf: (folder: string) => Promise<string | undefined>,
  home?: () => Promise<string>,
  /** What Git accounts' copy asks (`copy-port`); a test that has no machine leaves it out. */
  copy?: Pick<ProjectsApi, 'folderGate' | 'adoptCopy'>,
): ProjectsApi => ({
  ...copy,
  list: () => registry.list(),
  find: id => registry.find(id),
  ownershipOfFolder: async folder => {
    const projects = await registry.list();
    const commonDirectory = await commonDirectoryOf(folder).catch(() => undefined);
    const at = await home?.().catch(() => undefined);
    return { project: projectOwningFolder(projects, folder, commonDirectory, at), commonDirectory, home: at };
  },
  register: request => registry.register(request),
  remove: id => registry.remove(id),
  mergeConsent: async id => {
    const settings = config.collection(PROJECT_SETTINGS_CONFIG).get(id);
    // A file that never was good has nothing in effect: it may say never or "Ask me first" beside a mistake, so it asks, never "nothing written".
    if (settings === undefined && config.fileState(PROJECT_SETTINGS_CONFIG, id).state === 'invalid') return 'ask';
    return mergeConsentOf(settings);
  },
  settings: async id => config.collection(PROJECT_SETTINGS_CONFIG).get(id),
  homeProfileOf: async id => homeProfileOf(config.collection(PROJECT_SETTINGS_CONFIG).get(id)),
  setAccounts: (id, accounts) => registry.setAccounts(id, accounts),
});
