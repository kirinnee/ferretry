/** The shipped Ferrets service and session files; only the runner, harness and host ports are doubles. */
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import type { RootsPort } from '@ferretry/kernel/contract';
import { diskPaths, diskSessionsRoots } from '@ferretry/kernel/testing';
import { FakeVault } from '@ferretry/core-vault/contract/testing';
import { PERSON_ORIGIN, type FerretRecord } from '../../../contract/index.ts';
import { ferretId, T0 } from '../../../contract/testing/index.ts';
import { FerretsService, type FerretsPorts } from '../../../daemon/lib/ferrets/service.ts';
import { SessionFiles } from '../../../daemon/modules/session-files.ts';
import { DirectoryCutOff } from '../../../daemon/lib/tokens/cut-off-mark.ts';
import type { FerretLaunchLeases } from '../../../daemon/lib/ferrets/launch-leases.ts';
import type { FerretRegistry } from '../../../daemon/lib/registry/registry.ts';
import { additivesFixture } from '../../unit/daemon/ferrets/additives-fixture.ts';
import { memoryStorage } from './storage.ts';

export async function liveSession(
  options: {
    readonly id?: string;
    readonly records?: readonly FerretRecord[];
    readonly serial?: FerretsPorts['serial'];
    readonly leases?: (registry: FerretRegistry) => FerretLaunchLeases;
  } = {},
) {
  const home = await mkdtemp(`${tmpdir()}/fy-live-session-`);
  await mkdir(`${home}/work`);
  const disk = await diskSessionsRoots(home);
  const { storage } = await memoryStorage({ clock: { now: () => T0 } });
  const f = additivesFixture({ empty: true });
  for (const record of options.records ?? []) f.registry.put(record);
  const id = ferretId(options.id ?? 'live-session');
  const directory = new DirectoryCutOff({
    ready: async () => {},
    tokens: f.tokens,
    save: async () => {},
    now: () => T0,
  });
  const roots: Pick<RootsPort, 'root'> = { root: (_name, scope) => disk.root(scope?.subfolder ?? id) };
  const files = new SessionFiles({
    roots,
    storage,
    clock: { now: () => T0 },
    sleep: async () => {},
    paths: diskPaths(),
    fleet: () =>
      f.registry
        .list()
        .map(record => ({ id: record.id, ...(record.parent === undefined ? {} : { parent: record.parent }) })),
    seed: id => {
      const record = f.registry.get(ferretId(id));
      return record === undefined ? undefined : { record, details: f.registry.detailsOf(record.id) };
    },
    tokenCutOff: directory,
    log: { warn: () => {} },
  });
  const vault = new FakeVault();
  const ports: FerretsPorts = {
    ...f.ports,
    newId: () => id,
    session: files.port,
    serial: options.serial ?? files.serial,
    cutOffMark: files.cutOffMark,
    vault,
    ...(options.leases === undefined ? {} : { leases: options.leases(f.registry) }),
  };
  const service = new FerretsService(f.registry, f.tokens, ports);
  await files.backfill(async () => f.registry.list().map(record => record.id));
  return {
    ...f,
    id,
    home,
    folder: disk.folderOf(id),
    storage,
    files,
    ports,
    service,
    directory,
    roots,
    start: async (request: Partial<Parameters<FerretsService['start']>[0]> = {}) => {
      const result = await service.start({ folder: `${home}/work`, by: 'owner', ...request }, PERSON_ORIGIN);
      if (!result.ok) throw new Error(`start refused: ${result.error.reason}`);
      return result.value;
    },
    close: async () => {
      await storage.close();
      await rm(home, { recursive: true, force: true });
    },
  };
}
