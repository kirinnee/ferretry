import type { KernelPorts } from '@ferretry/kernel/contract';
import { homeProfileOf, mergeConsentOf, PROJECT_SETTINGS_CONFIG, type ProjectsApi } from '../contract/index.ts';
import type { ProjectRegistry } from './lib/registry.ts';

/**
 * The `ProjectsApi` the daemon provides: the registry for the list and its writes, and the project's own settings file
 * (read through the kernel's config) for what another plugin may know of it.
 */
export const projectsPort = (registry: ProjectRegistry, config: KernelPorts['config']): ProjectsApi => ({
  list: () => registry.list(),
  find: id => registry.find(id),
  register: request => registry.register(request),
  remove: id => registry.remove(id),
  mergeConsent: async id => mergeConsentOf(config.collection(PROJECT_SETTINGS_CONFIG).get(id)),
  settings: async id => config.collection(PROJECT_SETTINGS_CONFIG).get(id),
  homeProfileOf: async id => homeProfileOf(config.collection(PROJECT_SETTINGS_CONFIG).get(id)),
  setAccounts: (id, accounts) => registry.setAccounts(id, accounts),
});
