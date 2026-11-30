import { FakeFerrets } from '@ferretry/core-ferrets/contract/testing';
import { ownerStanding, StandInAdmission } from '@ferretry/core-gate/contract/testing';
import type { ConfigCollectionDef, ConfigWriteAllDocument, KernelPorts } from '@ferretry/kernel/contract';
import { testHost } from '@ferretry/kernel/testing';
import { FakeVault } from '@ferretry/core-vault/contract/testing';
import type { LoginView } from '@ferretry/plugin-logins/contract';
import {
  fakeLoginChanges,
  fakeLoginEnvImport,
  fakeLogins,
  sampleLogin,
} from '@ferretry/plugin-logins/contract/testing';
import { PROFILE_ITEMS, RUNTIME_ITEMS, RuntimesPort, type RuntimesApi } from '../../contract/index.ts';
import type { ProfileFile, RuntimeFile } from '../../contract/index.ts';
import { deriveRuntimes, withDerived } from '../../daemon/lib/account/derived-runtimes.ts';
import type { StarterModels } from '../../daemon/lib/models/catalog.ts';
import type { EffectiveStacks } from '../../daemon/lib/service/effective-stacks.ts';
import { type RuntimesAssembly, runtimesDaemon, unavailableAssembly } from '../../daemon/index.ts';

// The `runtimes` port on the kernel's testing host, and the lattice of shared bases: shared by the profile-layers tests
// of the unit tier and the perf tier.

const stoppers: (() => Promise<void>)[] = [];
/** Stops every world a test built; each test file hooks it to `afterEach`. */
export const stopWorlds = async (): Promise<void> => {
  for (const stop of stoppers.splice(0)) await stop();
};

export const owner = { governed: false, decide: () => ({ allowed: true, refusal: 'granted' }) };

const FILES = {
  runtimes: {
    work: { login: 'claude-you', profile: 'a' },
    other: { login: 'claude-you', profile: 'c' },
  },
  profiles: {
    a: { contents: ['instructions/notes', 'mcp/shared'] },
    b: { contents: ['mcp/shared', 'skills/pdf'] },
    c: { contents: ['skills/pdf'] },
  },
  'model-sets': { fast: { models: ['m1'], default: 'm1' } },
};

export interface World {
  readonly kernel: KernelPorts;
  readonly port: RuntimesApi;
  /** Every document handed to `writeAll`, one array per call. */
  readonly writes: (readonly ConfigWriteAllDocument[])[];
  readonly values: (def: ConfigCollectionDef<unknown>) => string;
  /** The catalogue's one-at-a-time section, the one every apply runs in (the very one `changeProfileLayers` must use). */
  readonly section: <T>(act: () => Promise<T>) => Promise<T>;
}

export interface WorldOptions {
  /** `false`: the profile files cannot be read (no etag seam). */
  readonly etag?: boolean;
  /** Runs right AFTER a profile's etag was read and BEFORE anything is written: a concurrent edit lands here. */
  readonly afterEtag?: (profile: string, kernel: KernelPorts) => Promise<void>;
  /** The logins Logins lists (default: the one ready host login `claude-you` the files' runtimes run on). */
  readonly logins?: readonly LoginView[];
  /** The model each (login, harness) was pinned to, by `pinKey`, and the harness starters: what the assembler derives profiles from. */
  readonly pins?: ReadonlyMap<string, string>;
  readonly starters?: StarterModels;
  /** Counts the reads of the effective runtimes and profiles, by `fresh`. */
  readonly onEffective?: (fresh: boolean) => void;
}

/**
 * The effective runtimes and profiles the way the account assembler derives them (`deriveRuntimes` over the files, the
 * logins, the pins and the starters): the catalogue's `effectiveStacks`, which the unavailable assembly cannot answer.
 */
function effectiveOf(kernel: KernelPorts, logins: readonly LoginView[], options: WorldOptions): EffectiveStacks {
  const runtimes = kernel.config.collection(RUNTIME_ITEMS as unknown as ConfigCollectionDef<RuntimeFile>);
  const profiles = kernel.config.collection(PROFILE_ITEMS as unknown as ConfigCollectionDef<ProfileFile>);
  const derived = deriveRuntimes({
    runtimes,
    profiles,
    modelSets: new Map(),
    logins: [...logins],
    ...(options.pins === undefined ? {} : { pins: options.pins }),
    ...(options.starters === undefined ? {} : { starters: options.starters }),
  });
  const runtimeFiles = withDerived(runtimes, derived.runtimes);
  const profileFiles = withDerived(profiles, derived.profiles);
  return {
    profileOf: runtime => runtimeFiles.get(runtime)?.profile,
    layersOf: profile => profileFiles.get(profile)?.contents,
  };
}

export async function world(files: Record<string, unknown> = FILES, options: WorldOptions = {}): Promise<World> {
  const seen: { kernel?: KernelPorts; section?: World['section'] } = {};
  const host = await testHost({
    plugins: [
      runtimesDaemon(ctx => {
        seen.kernel = ctx.kernel;
        const base: RuntimesAssembly = unavailableAssembly(ctx);
        seen.section = async act => await base.catalog.serialise(act);
        const assembly: RuntimesAssembly = {
          ...base,
          catalog: new Proxy(base.catalog, {
            get(target, property) {
              if (property === 'effectiveStacks')
                return async (fresh = false) => {
                  options.onEffective?.(fresh);
                  return effectiveOf(ctx.kernel, options.logins ?? [sampleLogin('claude-you')], options);
                };
              const value: unknown = Reflect.get(target, property, target);
              return typeof value === 'function' ? value.bind(target) : value;
            },
          }),
        };
        // The testing host's own etag of a stored profile: its value's JSON, as its writes answer it.
        return options.etag === false
          ? assembly
          : {
              ...assembly,
              profileEtag: async name => {
                // A profile with no file is `'absent'`, as the port's contract says (`ProfileLayerDeps.etag`).
                const etag =
                  JSON.stringify(
                    ctx.kernel.config.collection(PROFILE_ITEMS as unknown as ConfigCollectionDef<unknown>).get(name),
                  ) ?? 'absent';
                await options.afterEtag?.(name, ctx.kernel);
                return etag;
              },
            };
      }),
    ] as never,
    fakes: {
      ferrets: new FakeFerrets(),
      // The login every runtime of the files runs on: a runtime resolves (and so has layers) only on a login it can read.
      logins: fakeLogins(options.logins ?? [sampleLogin('claude-you')]),
      loginChanges: fakeLoginChanges(),
      loginEnvImport: fakeLoginEnvImport(),
      vault: new FakeVault(),
    },
    gate: new StandInAdmission(() => ownerStanding()),
    config: files,
  });
  stoppers.push(async () => await host.stop());
  const kernel = seen.kernel as KernelPorts;
  const writes: (readonly ConfigWriteAllDocument[])[] = [];
  const real = kernel.config.writeAll.bind(kernel.config);
  (kernel.config as { writeAll: typeof kernel.config.writeAll }).writeAll = async documents => {
    writes.push(documents);
    return await real(documents);
  };
  return {
    kernel,
    port: host.provided(RuntimesPort),
    section: act => (seen.section as World['section'])(act),
    writes,
    values: def => JSON.stringify([...kernel.config.collection(def).entries()]),
  };
}

/** Two profiles per level, each naming BOTH profiles of the next level and one item of its own. */
export const lattice = (depth: number): Record<string, { contents: string[] }> => {
  const profiles: Record<string, { contents: string[] }> = {};
  for (let level = 0; level <= depth; level++)
    for (const side of ['a', 'b'])
      profiles[`${side}${String(level)}`] = {
        contents:
          level === depth
            ? [`mcp/${side}${String(level)}`]
            : [`profile/a${String(level + 1)}`, `profile/b${String(level + 1)}`, `mcp/${side}${String(level)}`],
      };
  return profiles;
};
