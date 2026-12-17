import { implementDaemon } from '@ferretry/kernel/manifest';
import { seconds } from '@ferretry/std';
import { PLUGIN_AUDIT, PluginListChanged } from '../contract/index.ts';
import manifest from '../manifest.ts';
import { StateApprovalRecord } from './adapters/approval-record.ts';
import { RootApprovedCopies } from './adapters/approved-copies.ts';
import { BunClientBundler } from './adapters/bun-bundler.ts';
import { BunLauncher } from './adapters/bun-launcher.ts';
import { IdentityListSigner } from './adapters/list-signer.ts';
import { BunManifestEvaluator } from './adapters/manifest-evaluator.ts';
import { RuntimePrograms } from './adapters/programs.ts';
import { webSha256 } from './adapters/sha256.ts';
import { RootSourceFolders } from './adapters/source-folders.ts';
import type { ApprovedCopies, ClientBundler, ManifestEvaluator, SourceFolders } from './lib/ports.ts';
import { pluginHostRoutes } from './lib/routes.ts';
import { PluginHost } from './lib/service.ts';
import { type Launcher, Supervisor } from './lib/supervisor.ts';

/** What a test may stand in. The product passes none: Bun runs every plugin and the folders are read from disk. */
export interface PluginHostOptions {
  readonly launcher?: Launcher;
  readonly evaluator?: ManifestEvaluator;
  readonly bundler?: ClientBundler;
  /** A test seeds the plugin folders and the approved copies without a disk; the product reads the two roots. */
  readonly folders?: SourceFolders;
  readonly copies?: ApprovedCopies;
}

export const PLUGIN_HOST_BOOT_JOB = 'plugin-host.boot';
export const PLUGIN_HOST_SCAN_JOB = 'plugin-host.scan';

/**
 * Plugin Host (daemon half). At boot every approved copy is proved to still hash to its name and started; then a job looks
 * at the plugin folders every two seconds, and a folder that no longer hashes to its approved version raises one agenda ask.
 * Nothing runs until the owner approves; a failed start keeps the old version running.
 */
export function pluginHostDaemon(options: PluginHostOptions = {}) {
  return implementDaemon(manifest, {
    build: ({ kernel, needs }) => {
      const downloads = kernel.roots.root('downloads');
      const programs = new RuntimePrograms(downloads);
      let generation = 0;
      const changed = (): void => {
        generation += 1;
        kernel.events.publish(PluginListChanged, { generation });
      };
      const supervisor = new Supervisor({
        launcher: options.launcher ?? new BunLauncher(kernel.spawn, programs),
        clock: kernel.clock,
        log: kernel.log,
        changed,
        parked: (id, reason) => {
          void needs.gate
            .audit({
              event: PLUGIN_AUDIT.parked,
              actor: { kind: 'host' },
              subject: id,
              outcome: 'failed',
              detail: { reason: reason.slice(0, 160) },
              cause: 'daemon',
            })
            .catch(() => undefined);
        },
      });
      const host = new PluginHost({
        folders: options.folders ?? new RootSourceFolders(kernel.roots.root('plugin-sources')),
        copies: options.copies ?? new RootApprovedCopies(downloads),
        approvals: new StateApprovalRecord(kernel.state),
        evaluator: options.evaluator ?? new BunManifestEvaluator(kernel.spawn, programs),
        bundler: options.bundler ?? new BunClientBundler(),
        asks: needs.asks,
        processes: supervisor,
        sha256: webSha256,
        signer: new IdentityListSigner(kernel.signer),
        daemonId: () => kernel.identity.daemonId,
        now: () => kernel.clock.now(),
        inTree: () => kernel.plugins.inventory(),
        changed,
        log: kernel.log,
      });
      kernel.lifecycle.onStop(async () => await host.stop());
      kernel.jobs.add({
        id: PLUGIN_HOST_BOOT_JOB,
        schedule: { onceAfterStart: true },
        run: async () => await host.boot(),
      });
      kernel.jobs.add({
        id: PLUGIN_HOST_SCAN_JOB,
        schedule: { every: seconds(2) },
        after: [PLUGIN_HOST_BOOT_JOB],
        run: async () => await host.scan(),
      });
      return { routes: pluginHostRoutes(host) };
    },
  });
}

export default pluginHostDaemon();
