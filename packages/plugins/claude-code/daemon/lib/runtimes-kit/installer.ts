import type { RuntimesHarnessKit } from '@ferretry/plugin-runtimes/contract';
import { claudeRuntimesKit } from './index.ts';

/**
 * What Runtimes' harness kit asks of a pinned installer (`RuntimesHarnessKit['installer']`, E-276 install PR1): one sentence
 * saying what, from where and how big; a `run` that never throws on an expected failure; and `installed`, the pinned path
 * when it is on disk (a stat, nothing started).
 */
export interface PinnedInstaller {
  readonly command: string;
  readonly run: () => Promise<{ readonly installed: boolean; readonly reason?: string }>;
  readonly installed: () => Promise<string | undefined>;
}

/**
 * The kit with this machine's pinned installer (`../../adapters/pinned-claude.ts`): the one member that needs the kernel's
 * network, roots and spawn, so it is added when the plugin is built rather than written into the constant.
 */
export const claudeKitWithInstaller = (installer: PinnedInstaller): RuntimesHarnessKit =>
  ({ ...claudeRuntimesKit, installer }) as RuntimesHarnessKit;
