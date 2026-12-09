import type { RuntimesHarnessKit } from '@ferretry/plugin-runtimes/contract';
import { claudeRuntimesKit } from './index.ts';

/** The pinned installer Runtimes' harness kit asks for (`RuntimesHarnessKit['installer']`): what, from where and how big; a `run` that never throws; `installed`, a stat. */
export type PinnedInstaller = NonNullable<RuntimesHarnessKit['installer']>;

/**
 * The kit with this machine's pinned installer (`../../adapters/pinned-claude.ts`): the one member that needs the kernel's
 * network, roots and spawn, so it is added when the plugin is built rather than written into the constant.
 */
export const claudeKitWithInstaller = (installer: PinnedInstaller): RuntimesHarnessKit => ({
  ...claudeRuntimesKit,
  installer,
});
