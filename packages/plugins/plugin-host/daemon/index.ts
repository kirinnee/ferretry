import { implementDaemon } from '@ferretry/kernel/manifest';
import { milliseconds, seconds } from '@ferretry/std';
import { PLUGIN_AUDIT, PluginListChanged } from '../contract/index.ts';
import manifest from '../manifest.ts';
import { StateApprovalRecord } from './adapters/approval-record.ts';
import { RootApprovedCopies } from './adapters/approved-copies.ts';
import { BunHalfBundler } from './adapters/bun-bundler.ts';
import { BunLauncher } from './adapters/bun-launcher.ts';
import { LimitedPluginLauncher } from './adapters/limited-launcher.ts';
import { IdentityListSigner } from './adapters/list-signer.ts';
import { RuntimePrograms } from './adapters/programs.ts';
import { webSha256 } from './adapters/sha256.ts';
import { RootSourceFolders } from './adapters/source-folders.ts';
import { RootPluginInstallFolders } from './adapters/registry-folders.ts';
import { StatePluginOrigins } from './adapters/registry-origins.ts';
import { StatePluginHolds } from './adapters/holds.ts';
import { reconcilePluginOrigins } from './lib/registry/origins.ts';
import { pluginPartProvider } from './lib/registry/provider.ts';
import { approvedPluginSource } from './lib/registry/source.ts';
import { sourceImports } from './adapters/source-imports.ts';
import type { PluginInstallFolders } from './lib/registry/ports.ts';
import type { ApprovedCopies, HalfBundler, SourceFolders } from './lib/ports.ts';
import { pluginHostRoutes } from './lib/routes.ts';
import { PluginHost } from './lib/service.ts';
import { type Launcher, Supervisor } from './lib/supervisor.ts';
import { LiveDaemonHooks } from './lib/live-hooks.ts';
import { addedHookTools } from './lib/hook-tools.ts';
import { addedHookRoutes } from './lib/hook-routes.ts';
import { ScopeReadback } from './lib/scope-readback.ts';

/** What a test may stand in. The product passes none: Bun runs every plugin and the folders are read from disk. */
export interface PluginHostOptions {
  readonly launcher?: Launcher;
  readonly bundler?: HalfBundler;
  /** A test seeds the plugin folders and the approved copies without a disk; the product reads the two roots. */
  readonly folders?: SourceFolders;
  readonly copies?: ApprovedCopies;
  readonly installFolders?: PluginInstallFolders;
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
      const programs = new RuntimePrograms(downloads, kernel.log);
      const liveHooks = new LiveDaemonHooks(kernel.clock, kernel.log);
      const scopeReadback = new ScopeReadback(kernel.hostFacts);
      let generation = 0;
      const changed = (): void => {
        generation += 1;
        kernel.events.publish(PluginListChanged, { generation });
      };
      const supervisor = new Supervisor({
        launcher:
          options.launcher ??
          new LimitedPluginLauncher(
            new BunLauncher(kernel.spawn, programs, kernel.clock),
            kernel.spawn,
            programs,
            {
              platform: () => kernel.hostFacts.platform,
              executable: async () => await kernel.paths.which('bun'),
              path: () => kernel.hostFacts.launchGuard().searchPath ?? '/usr/bin:/bin',
              exists: async path => (await kernel.paths.checkDirectory(path)).ok,
              verifyScope: async target => {
                await scopeReadback.check(target);
              },
              directory: async path => {
                const checked = await kernel.paths.checkDirectory(path);
                return checked.ok ? checked.value.realPath : undefined;
              },
            },
            kernel.clock,
          ),
        hooks: liveHooks,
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
      const sourceRoot = kernel.roots.root('plugin-sources');
      const folders = options.folders ?? new RootSourceFolders(sourceRoot);
      const copies = options.copies ?? new RootApprovedCopies(downloads);
      const approvals = new StateApprovalRecord(kernel.state);
      const origins = new StatePluginOrigins(kernel.state);
      const holds = new StatePluginHolds(kernel.state);
      const installFolders = options.installFolders ?? new RootPluginInstallFolders(sourceRoot, webSha256);
      const pause = () => new Promise<void>(resolve => void kernel.clock.after(milliseconds(0), resolve));
      const host = new PluginHost({
        folders,
        copies,
        approvals,
        origins,
        holds,
        bundler: options.bundler ?? new BunHalfBundler(kernel.spawn, downloads),
        asks: needs.asks,
        processes: supervisor,
        sha256: webSha256,
        signer: new IdentityListSigner(kernel.signer),
        daemonId: () => kernel.identity.daemonId,
        now: () => kernel.clock.now(),
        pause,
        inTree: () => kernel.plugins.inventory(),
        reserved: () => kernel.plugins.claimedSegments(),
        changed,
        log: kernel.log,
      });
      const registry = pluginPartProvider({
        origins,
        source: async id =>
          await approvedPluginSource(id, {
            origins,
            folders,
            copies,
            approvals,
            sha256: webSha256,
            pause,
            imports: sourceImports,
            context: name => ({
              folderId: name,
              inTreeIds: new Set(kernel.plugins.inventory().map(plugin => plugin.id)),
              reservedSegments: new Set(kernel.plugins.claimedSegments()),
              hasApprovedVersion: false,
            }),
          }),
        folders: installFolders,
        approvals,
        copies,
        host,
        sha256: webSha256,
        pause,
        context: async id => ({
          folderId: id,
          inTreeIds: new Set(kernel.plugins.inventory().map(plugin => plugin.id)),
          reservedSegments: new Set(kernel.plugins.claimedSegments()),
          hasApprovedVersion: false,
        }),
      });
      kernel.lifecycle.onStop(async () => await host.stop());
      kernel.jobs.add({
        id: PLUGIN_HOST_BOOT_JOB,
        schedule: { onceAfterStart: true },
        run: async () => {
          await installFolders.recover();
          await reconcilePluginOrigins({ origins, folders, approvals, host });
          await programs.prepare();
          await host.boot();
        },
      });
      kernel.jobs.add({
        id: PLUGIN_HOST_SCAN_JOB,
        schedule: { every: seconds(2) },
        after: [PLUGIN_HOST_BOOT_JOB],
        run: async () => await host.scan(),
      });
      return {
        routes: { ...pluginHostRoutes(host), ...addedHookRoutes(liveHooks) },
        tools: addedHookTools(liveHooks),
        hooks: { 'registry.parts:plugin': registry.provider },
      };
    },
  });
}

export default pluginHostDaemon();
