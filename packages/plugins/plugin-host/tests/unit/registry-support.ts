import type { RegistryPart, RegistryPreparedPart } from '@ferretry/plugin-registry/contract';
type RegistryProvenance = Parameters<RegistryPreparedPart['apply']>[0]['provenance'];
import type { PluginPackage } from '../../contract/registry.ts';
import { contentHash } from '../../daemon/lib/files.ts';
import type { PluginInstallFolders } from '../../daemon/lib/registry/ports.ts';
import type { RegistryPluginOrigin } from '../../contract/state.ts';
import { pluginPartProvider } from '../../daemon/lib/registry/provider.ts';
import { PluginHost } from '../../daemon/lib/service.ts';
import { Supervisor } from '../../daemon/lib/supervisor.ts';
import {
  FakeAsks,
  FakeBundler,
  FakeLauncher,
  FakeSigner,
  MemoryApprovals,
  MemoryCopies,
  MemoryFolders,
  TestClock,
  fixedNow,
  manifestText,
  quietLog,
  sha256,
} from './support.ts';

export const packageOf = (version = '1.0.0', id = 'standup'): PluginPackage => ({
  id,
  files: Object.entries({
    'manifest.ts': manifestText(id, { version }),
    'daemon/index.ts': `export default { version: '${version}' };`,
  }).map(([path, content]) => ({ path, content, encoding: 'text', size: new TextEncoder().encode(content).length })),
});
export const partOf = (pkg = packageOf()): RegistryPart => ({
  id: 'plugin',
  kind: 'plugin',
  name: pkg.id,
  payload: pkg,
});
export const target = { scope: 'machine' as const };
export const provenance = {
  source: 'registry',
  publisher: `fy_daemon_${'A'.repeat(43)}`,
  publisherName: 'Publisher',
  registryId: `cat_${'A'.repeat(22)}`,
  registryName: 'Mine',
  itemId: `itm_${'A'.repeat(22)}`,
  kind: 'plugin',
  name: 'standup',
  version: 1,
  digest: `sha256:${'a'.repeat(64)}`,
} satisfies RegistryProvenance;
export const checks = {
  context: (id: string) => ({
    folderId: id,
    inTreeIds: new Set(['board']),
    reservedSegments: new Set(['plugins']),
    hasApprovedVersion: false,
  }),
  sha256,
  pause: async () => {},
};

export function registryRig() {
  const source = new MemoryFolders();
  let failAfterWrite = false;
  const folders: PluginInstallFolders = {
    read: async id => source.folders.get(id),
    recover: async () => {},
    async replace(id, expected, files, placed) {
      const current = source.folders.get(id);
      if ((current === undefined ? undefined : await contentHash(current, sha256)) !== expected)
        throw new Error('changed after review');
      if (files === undefined) source.folders.delete(id);
      else source.folders.set(id, new Map(files));
      if (files !== undefined) placed?.();
      if (failAfterWrite) {
        failAfterWrite = false;
        throw new Error('write failed after swapping');
      }
    },
  };
  const copies = new MemoryCopies();
  const approvals = new MemoryApprovals();
  const originRecords: Record<string, RegistryPluginOrigin> = {};
  const origins = {
    all: async () => ({ ...originRecords }),
    set: async (origin: RegistryPluginOrigin) => {
      originRecords[origin.id] = origin;
    },
    delete: async (id: string) => {
      delete originRecords[id];
    },
  };
  const holdRecords: Record<string, string> = {};
  const holds = {
    all: async () => ({ ...holdRecords }),
    set: async (id: string, reason: string) => {
      holdRecords[id] = reason;
    },
    delete: async (id: string) => {
      delete holdRecords[id];
    },
  };
  const launcher = new FakeLauncher();
  const asks = new FakeAsks();
  const host = new PluginHost({
    folders: source,
    copies,
    approvals,
    origins,
    holds,
    bundler: new FakeBundler(),
    asks,
    processes: new Supervisor({ launcher, clock: new TestClock(), log: quietLog as never, changed() {}, parked() {} }),
    sha256,
    signer: new FakeSigner(),
    daemonId: () => provenance.publisher,
    now: fixedNow,
    pause: checks.pause,
    inTree: () => [],
    reserved: () => [],
    changed() {},
    log: quietLog as never,
  });
  const deps = { ...checks, folders, copies, approvals, origins, host };
  const registry = pluginPartProvider(deps);
  return {
    ...deps,
    ...registry,
    holds: holdRecords,
    source,
    launcher,
    asks,
    failNext: () => {
      failAfterWrite = true;
    },
    edit(path: string, bytes: Uint8Array) {
      const changed = new Map(source.folders.get('standup'));
      changed.set(path, bytes);
      source.folders.set('standup', changed);
    },
    async install(version = '1.0.0', previous?: import('@ferretry/plugin-registry/contract').RegistryPartReceipt) {
      const part = partOf(packageOf(version));
      const prepared = await registry.provider.prepare({ part, target, previous });
      const state = await prepared.apply({ provenance, governance: undefined, bindings: {} });
      return { part, target, state };
    },
  };
}
