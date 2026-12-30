/**
 * The shell's tab pieces, for a plugin suite that draws its own instance tabs on the real row. A browser scene can import this
 * (the whole `testing` entry carries Node-only harnesses); a unit suite may take the same names from `@ferretry/app/testing`.
 */
export { WorkspaceInstances } from '../shell/workspace-instances.ts';
export { WorkspaceInstancesProvider } from '../shell/workspace-instances-context.tsx';
export type { NewTabChoice, PhoneTab } from '../shell/ferret-workspace-model.ts';
export { SideTabRow } from '../shell/side-tab-row.tsx';
export { ShellContext } from '../shell/context.tsx';
export { isPageInUse } from '../shell/page-in-use.ts';
