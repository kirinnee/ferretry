/**
 * Runtimes' daemon half (§2.3, §3.3): the sixteen routes the manifest declares, and the `runtimes` port others read
 * through (`list`, `get`, `default`, `resolve`, the homes, the profile layers).
 *
 * `build` is synchronous and touches nothing but the kernel's ports: the routes are handlers over the services in
 * `lib/service`, the port is read from the declared configuration (`config/runtimes/*.yaml`, `config/profiles/*.yaml`,
 * `config/runtimes.yaml`) and from Ferrets, and a change to either publishes `runtimes.changed` /
 * `runtimes.default-changed` so a view wakes without polling.
 *
 * What the services stand on is `RuntimesAssembly`. {@link runtimesDaemon} takes a function that builds it from the
 * kernel's ports; the default is {@link hostAssembly}, the real one over the files (`host-assembly.ts`).
 * {@link unavailableAssembly} is the one that refuses every read and change in a sentence: it is what a daemon whose host
 * seams cannot be reached falls back to, and what the tests of that sentence build.
 *
 * LoginsPort is required and supplies safe sign-in facts: they are also what the model's logins are read from.
 */
import type { ConfigCollectionDef, ConfigFileDef, DoctorFinding } from '@ferretry/kernel/contract';
import { liveRepliesOn } from '@ferretry/core-ferrets/contract';
import { implementDaemon, type DaemonContext } from '@ferretry/kernel/manifest';
import { milliseconds } from '@ferretry/std';
import { profileSecretNames } from './lib/service/profile-references.ts';
import type { LoginId, LoginView } from '@ferretry/plugin-logins/contract';
import {
  INSTRUCTION_ITEMS,
  type KitEndHost,
  MODEL_SET_ITEMS,
  PROFILE_COMPONENTS_KEY,
  PROFILE_ITEMS,
  RUNTIME_ITEMS,
  RUNTIMES_CONFIG,
  RuntimesChanged,
  RuntimesDefaultChanged,
  RuntimesLaunchFailed,
  type InstructionsFile,
  type ModelSetFile,
  type ProfileFile,
  type RuntimeFile,
  type RuntimeCheckEnvironment,
  RuntimeHomeUnreadable,
  type RuntimeFactsApi,
  type RuntimeHomesApi,
  type RuntimeId,
  type RuntimesFile,
  type ToolInstallProgress,
  type HostMcpTable,
} from '../contract/index.ts';
import manifest from '../manifest.ts';
import { type HarnessKind, harnessKeyOfKind } from './lib/manifest.ts';
import { fleetHomes } from './adapters/fleet-home-reader.ts';
import { harnessKits, PROFILE_COMPONENT_SOURCE_HOOKS } from './adapters/profile-components.ts';
import {
  endedSeams,
  fileAssembly,
  checkEnvironmentSource,
  hostClaudeAccountText,
  hostMcpSource,
  launchFactsSource,
  FIRST_MOMENT_JOB,
  MANIFEST_REPAIR_JOB,
  manifestUnreadableProbe,
  RepairOwner,
  repairRequester,
} from './host-assembly.ts';
import { organizationTypeOfAccountDocument } from './lib/account-organization-type.ts';
import { loginOrganizationType } from './lib/login-organization-type.ts';
import { ownRuleParts } from './lib/own-rules.ts';
import { profileInstructionParts } from './lib/profile-instructions.ts';
import { factsByFormerName, LaunchGate, type RuntimeLaunchFactsSource } from './lib/launch-gate.ts';
import { presetElsewhere, readsAnotherCatalog } from './lib/launch-model.ts';
import { modelCatalogSourcesOf } from './adapters/model-sources.ts';
import { FleetManifestUnreadableError } from './lib/manifest-reading.ts';
import { FleetPublication } from './lib/service/publication.ts';
import { type RepliesSource, repliesCatalog } from './lib/service/replies-catalog.ts';
import { startableCatalog } from './lib/service/startable-catalog.ts';
import { assembleServices, unavailableCatalogDeps, unavailableSetupDeps } from './lib/service/assembly.ts';
import type { FleetCatalogService } from './lib/service/catalog-service.ts';
import { autoLaunchCheck } from './lib/service/auto-launch-check.ts';
import { autoResumeAnswer, autoResumeSwitch, readAutoResume } from './lib/service/auto-resume-answer.ts';
import { runtimeStartAnswer } from './lib/service/runtime-start-answer.ts';
import { startByLabel } from './lib/service/start-by-label.ts';
import { DisableExpiryWatch, earliestExpiry, keepUnpublished, runtimesBackOn } from './lib/service/disable-expiry.ts';
import { loginUsers } from './lib/service/login-users.ts';
import { fleetFromFiles } from './lib/service/fleet-from-files.ts';
import { createProfileLayers } from './lib/service/profile-layers.ts';
import { createRuntimesApi } from './lib/service/runtimes-api.ts';
import { toldRuntimesFrom } from './lib/service/told-runtimes.ts';
import { loginsModelCatalogs } from './adapters/model-sources.ts';
import { statePins } from './adapters/starter-pins.ts';
import { withDerived } from './lib/account/derived-runtimes.ts';
import { FIRST_MOMENT_MS } from './lib/models/last-row.ts';
import { starterModelsOf } from './lib/models/catalog.ts';
import { RuntimeEnd } from './lib/service/runtime-end.ts';
import type { FleetSetupService } from './lib/service/setup-service.ts';
import { ferretRuntimeRoutes } from './routes/ferret-runtime.ts';
import { fleetCatalogRoutes } from './routes/fleet-catalog.ts';
import { fleetSetupRoutes } from './routes/fleet-setup.ts';
import { GenericRuntimes } from './lib/generic-runtime.ts';

// The contract widens its config defs so `manifest.data.config` accepts them (`contract/config-def.ts`); these put the shapes back.
const runtimeItems = RUNTIME_ITEMS as unknown as ConfigCollectionDef<RuntimeFile>;
const profileItems = PROFILE_ITEMS as unknown as ConfigCollectionDef<ProfileFile>;
const modelSetItems = MODEL_SET_ITEMS as unknown as ConfigCollectionDef<ModelSetFile>;
const instructionItems = INSTRUCTION_ITEMS as unknown as ConfigCollectionDef<InstructionsFile>;
const runtimesFile = RUNTIMES_CONFIG as unknown as ConfigFileDef<RuntimesFile>;

/** What the routes and the port stand on. */
export interface RuntimesAssembly {
  readonly catalog: Pick<
    FleetCatalogService,
    'machine' | 'components' | 'profiles' | 'previewProfile' | 'runtimes' | 'propose' | 'read' | 'apply' | 'serialise'
  > &
    Partial<
      Pick<
        FleetCatalogService,
        'republish' | 'runtimesAfterLoginChange' | 'publishFromFiles' | 'publishMissing' | 'currentRuntimeName'
      >
    >;
  /** What the tool install now running is doing, per tool (generic harnesses only). Absent: nothing is running. */
  readonly installProgress?: () => ToolInstallProgress;
  readonly setup: Pick<
    FleetSetupService,
    | 'scan'
    | 'installTools'
    | 'exclusively'
    | 'exportBundle'
    | 'reviewClone'
    | 'forgetCloneSource'
    | 'recordCloneKeys'
    | 'executors'
  >;
  /** Running-ferret model discovery and controls. Pending until Ferrets exposes these operations. */
  readonly runtime?: import('./routes/ferret-runtime.ts').FerretRuntimeSubsystem;
  /**
   * What an ended Codex ferret's follow-up stands on: the app-server supervisor, a runtime's published wrapper and the
   * dead pane's last screen. Absent until the host offers the process and pane seams; the subscriber then does nothing.
   */
  readonly ended?: KitEndHost;
  /** The harness homes the fleet published and a reader of one. Absent: no homes (the fail-closed fallback). */
  readonly homes?: RuntimeHomesApi;
  /**
   * The etag of one profile file as it is on disk right now, reckoned as the kernel's config writer reckons it (what a
   * change's `ifMatch` is compared with; `ConfigPort.etag` for a host). Absent: the
   * profile layers answer in a sentence that they cannot read the files, and change nothing.
   */
  readonly profileEtag?: (profile: string) => Promise<string>;
  /** The harnesses installed here, as of the last lookup: which CLI a login that drives both gets its derived runtime on. Absent or `undefined`: not known. */
  readonly installed?: () => readonly HarnessKind[] | undefined;
  /** The tool each login's runtime has while nothing can be said of that tool. Absent or `undefined`: none. */
  readonly standing?: () => ReadonlyMap<string, HarnessKind> | undefined;
  /** Looks the harness commands up ahead of a read of `installed`, as the catalogue's own read does. Absent: nothing to look up. */
  readonly primeInstalled?: () => Promise<void>;
  /**
   * The machine's "Auto-resume after restart" switch: `true` on, `false` off, `undefined` when it cannot be read (a no:
   * nothing is resumed). Absent, the switch is `runtimes.yaml` `autoResume` as that file stands; present, this answer is
   * used as given and `undefined` never falls back to the file.
   */
  readonly autoResume?: () => boolean | undefined;
  /**
   * Builds what the services stand on NOW and throws a sentence when it cannot be (the fleet folder cannot be opened).
   * `fy doctor` calls it: the build itself touches nothing, so a broken fleet root would otherwise show only as routes
   * that fail. Absent: nothing to probe, which `fy doctor` says.
   */
  readonly probe?: () => void;
  /**
   * The published runtimes' launch facts (`lib/launch-gate.ts`): the compaction trigger a Claude start is checked against and
   * carries. Absent: a start of a runtime is refused rather than launched unchecked.
   */
  readonly launchFacts?: RuntimeLaunchFactsSource;
  /** The text of the person's own Claude account file, for the channel's default of a host-kept login. Absent: none is read. */
  readonly hostClaudeAccount?: () => Promise<string | undefined>;
  /** The MCP server tables of the host's own setup files, read now. Absent: none is read. */
  readonly hostMcp?: (kits: ReturnType<typeof harnessKits>) => Promise<readonly HostMcpTable[]>;
  /** What a published runtime's launch carries, for a consumer that fills `${VAR}` from it. Absent: nothing is offered. */
  readonly checkEnvironment?: (runtime: string) => Promise<RuntimeCheckEnvironment | undefined>;
  /**
   * Whether the published fleet manifest exists and cannot be read. Asked once after start: when it is, the fleet is
   * published again from the configuration (the manifest is derived data). Absent: nothing to repair.
   */
  readonly manifestUnreadable?: () => Promise<boolean>;
  /** Every plugin has started. `back` is called when a tool nothing could be said of answers again. */
  readonly everyPluginStarted?: (back: () => void) => void;
  /** Who owns the manifest repair across its running and backoff states; readers ask through it (see {@link RepairOwner}). */
  readonly repair?: RepairOwner;
  /** From now on a publish keeps no model of the last rows (`lib/models/last-row.ts`). Absent: it never does. */
  readonly endFirstMoment?: () => void;
}

export type RuntimesAssembler = (
  ctx: DaemonContext<typeof manifest> & {
    readonly loginsOfOtherTools?: () => ReadonlySet<string>;
    readonly standsElsewhere?: () => ReadonlySet<string>;
  },
) => RuntimesAssembly;

/** The assembly of a daemon whose host seams are not wired: every read and change answers in a sentence. */
export const unavailableAssembly: RuntimesAssembler = ctx => {
  const catalogDeps = unavailableCatalogDeps(
    () => ctx.kernel.clock.nowMs(),
    ctx.needs.logins,
    ctx.needs.loginChanges,
    (message, fields) => {
      ctx.kernel.log.warn(message, fields);
    },
  );
  const services = assembleServices(catalogDeps, unavailableSetupDeps);
  return services;
};

/** What `machineBrowserPorts()` refuses with while `runtimes.yaml` cannot be read as it stands (unreadable, a link, too large, broken). */
const BROWSER_PORTS_UNREADABLE =
  'runtimes.yaml cannot be read as it stands, so Runtimes cannot say which ports the agent browser binds';

/** The homes of a daemon whose assembly offers none: no home is published, so no reader is handed out. */
const noHomes: RuntimeHomesApi = { homes: async () => [], home: () => undefined };

/** The names whose parsed value differs between two readings of a collection. */
function changedNames<Shape>(before: ReadonlyMap<string, Shape>, after: ReadonlyMap<string, Shape>): readonly string[] {
  const names = new Set([...before.keys(), ...after.keys()]);
  return [...names]
    .filter(name => JSON.stringify(before.get(name)) !== JSON.stringify(after.get(name)))
    .toSorted((left, right) => left.localeCompare(right));
}

/** `make` run at most once, on the first call. */
function once<Value>(make: () => Value): () => Value {
  let made: { readonly value: Value } | undefined;
  return () => {
    made ??= { value: make() };
    return made.value;
  };
}

/** An object that stands for `make()` and builds it on the first property read; methods run on the real object. */
function deferred<Target extends object>(make: () => Target): Target {
  return new Proxy({} as Target, {
    get(_stand, property) {
      const target = make();
      const value: unknown = Reflect.get(target, property, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
    has: (_stand, property) => property in make(),
  });
}

/**
 * The homes service built once, on the first call, and handed out as a plain object (a spread copies its own keys; a
 * proxy has none). One build keeps the homes `homes()` listed for the `home(id)` that follows.
 */
function onceHomes(make: () => RuntimeHomesApi): RuntimeHomesApi {
  const built = once(make);
  return {
    // A fleet folder that cannot be opened is the typed refusal the contract names, not whatever the build threw.
    homes: async () => {
      let service: RuntimeHomesApi;
      try {
        service = built();
      } catch {
        throw new RuntimeHomeUnreadable('The fleet folder could not be opened.');
      }
      return await service.homes();
    },
    // `home()` is `RuntimeHomeReader | undefined`: it never throws, and a fleet that cannot be opened names no home.
    home: id => {
      try {
        return built().home(id);
      } catch {
        return undefined;
      }
    },
    // The asset tree answers through the same built service; a fleet that cannot be opened lists and reads nothing.
    assetSkills: () => ({
      skills: async limit => {
        try {
          return (await built().assetSkills?.().skills(limit)) ?? [];
        } catch {
          return [];
        }
      },
      skillManifest: async (name, maxBytes) => {
        try {
          return await built().assetSkills?.().skillManifest(name, maxBytes);
        } catch {
          return undefined;
        }
      },
    }),
  };
}

/**
 * The assembly of this build, and the daemon's default: the catalogue and the setup over the files (the model in effect
 * from Runtimes' own files and Logins' facts, the provisioner on the `fleet` root, the all-or-none config writer), the
 * published fleet and an ended Codex ferret's follow-up through the kernel's roots and processes. What the kernel does
 * not open (another plugin's components, the tool installer, the secret store) stays unavailable and says so.
 */
export const hostAssembly: RuntimesAssembler = ctx => {
  // ONE publication gate: every apply (the catalogue's and the setup's share one provisioner) runs exclusively under
  // it, and every read of the published fleet (the ended-runtime seams, the manifest the republish compares) waits (S67).
  const publication = new FleetPublication();
  const repair = new RepairOwner();
  let firstMoment = true;
  // `build` touches nothing (it is also run against an inert kernel to compare it with the manifest): the fleet folder
  // is opened and its paths spelled on the first use of a service, never while the half is built.
  let said = false;
  const assembled = once(() => {
    try {
      return { ...fileAssembly(ctx, publication, () => firstMoment), ended: endedSeams(ctx.kernel, publication) };
    } catch (error) {
      // The build no longer fails when the fleet folder cannot be opened, so say so here, once, and in `fy doctor`.
      if (!said) {
        said = true;
        ctx.kernel.log.warn(
          `Runtimes could not open the fleet folder, so its catalogue, setup and ended-runtime follow-up are unavailable: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      throw error;
    }
  });
  return {
    catalog: deferred(() => assembled().catalog),
    setup: deferred(() => assembled().setup),
    ended: deferred(() => assembled().ended),
    homes: onceHomes(() =>
      fleetHomes(
        ctx.kernel.roots,
        publication,
        sentence => {
          ctx.kernel.log.warn(sentence);
        },
        repairRequester(ctx.kernel, repair),
      ),
    ),
    profileEtag: async profile => await assembled().profileEtag(profile),
    // The fleet folder may not open: then what is installed is not known (not "nothing"), so no login's runtime is hidden for it.
    installed: () => {
      try {
        return assembled().installed();
      } catch {
        return undefined;
      }
    },
    standing: () => {
      try {
        return assembled().standing();
      } catch {
        return undefined;
      }
    },
    primeInstalled: async () => {
      try {
        await assembled().primeInstalled();
      } catch {
        // Not known stays not known: `installed` answers `undefined` too.
      }
    },
    launchFacts: launchFactsSource(ctx.kernel, publication, repairRequester(ctx.kernel, repair)),
    hostClaudeAccount: hostClaudeAccountText(ctx.kernel),
    hostMcp: hostMcpSource(ctx.kernel),
    checkEnvironment: checkEnvironmentSource(ctx.kernel, publication, repairRequester(ctx.kernel, repair)),
    manifestUnreadable: manifestUnreadableProbe(ctx.kernel, publication),
    everyPluginStarted: back => {
      publication.pluginBack = back;
      publication.everyPluginStarted = true;
    },
    repair,
    endFirstMoment: () => {
      firstMoment = false;
    },
    probe: () => {
      assembled();
    },
  };
};

export function runtimesDaemon(assemble: RuntimesAssembler = hostAssembly) {
  return implementDaemon(manifest, {
    build(ctx) {
      const { config, events, clock } = ctx.kernel;
      const generic = new GenericRuntimes({
        kernel: ctx.kernel,
        ferrets: ctx.needs.ferrets,
        logins: ctx.needs.logins,
        // Claude Code and Codex as installed at the last lookup (the assembly below), for a login that either could run.
        installedKinds: async () => (await installedNow())?.map(harnessKeyOfKind),
      });
      let installedNow: () => Promise<readonly HarnessKind[] | undefined> = async () => undefined;
      const assembly = generic.assembly(
        assemble({
          ...ctx,
          kernel: generic.accountKernel(),
          loginsOfOtherTools: generic.loginsOfOtherTools,
          standsElsewhere: generic.standsElsewhere,
        }),
      );
      // The command lookups are made ahead of a read of what is installed, but NEVER waited for here: a lookup that waits for a read of
      // this plugin's own files (which wait for the rows derived here) would hold a boot for ever. Until one lookup has finished
      // it is not known what is installed (nothing derives on a tool of its own for a login Claude Code or Codex could take).
      let primed = false;
      installedNow = async () => {
        if (!primed) {
          void assembly.primeInstalled?.().then(
            () => {
              primed = true;
            },
            () => undefined,
          );
          return undefined;
        }
        return assembly.installed?.();
      };

      const pins = statePins(ctx.kernel.state, sentence => {
        ctx.kernel.log.warn(sentence);
      });
      // The SAME files the roster's model derives from (a tool of its own, such as OpenCode, is `generic`'s): read raw here, a
      // start refused a runtime the list showed as ready.
      const account = generic.accountKernel().config;
      const catalogs = loginsModelCatalogs(ctx.needs.logins, sentence => {
        ctx.kernel.log.warn(sentence);
      });
      const { listFor, derived, ...api } = generic.api(
        createRuntimesApi({
          runtimes: () => account.collection(runtimeItems),
          profiles: () => account.collection(profileItems),
          defaultSetting: () => config.file(runtimesFile)?.defaultRuntime,
          withoutRuntime: () => config.file(runtimesFile)?.withoutRuntime,
          standsElsewhere: generic.standsElsewhere,
          // Every harness the registry holds; the API refuses (by name) the ones Runtimes has no behaviour for.
          harnesses: () => ctx.needs.ferrets.harnesses(),
          logins: ctx.needs.logins,
          now: () => clock.nowMs(),
          currentName: async former => await assembly.catalog.currentRuntimeName?.(former),
          installed: () => assembly.installed?.(),
          standing: () => assembly.standing?.(),
          primeInstalled: async () => await assembly.primeInstalled?.(),
          // What the account model derives the runtimes from, so a start, `runtime show` and the layers agree on the profile.
          derivation: async () => {
            const [pinned, sources] = await Promise.all([pins.read(), catalogs()]);
            return {
              starters: starterModelsOf(sources),
              catalogs: sources,
              ...(pinned.state === 'read' ? { pins: pinned.pins } : { pinsUnreadable: pinned.file }),
            };
          },
        }),
      );
      // The names a start may type, read from the files alone (no login is asked before a start is judged): every runtime file with
      // its label, and the runtimes the last read derived, which have a stored name and no label.
      /** Whether a file under this runtime's name waits for the owner's yes. */
      const runtimeWaits = (name: string): boolean => config.fileState(runtimeItems, name).state === 'held';
      const namesOnFile = async () => [
        ...[...config.collection(runtimeItems)].map(([id, file]) => ({ id, label: file.label, login: file.login })),
        ...[...derived().runtimes].map(([id, file]) => ({ id, login: file.login })),
      ];
      // What a runtime's profile stack names, and the one act that edits a profile's layers: read live, written through
      // the kernel's config writer, never kept. The etag is the profile file's own, read when asked.
      const layers = generic.layers(
        createProfileLayers({
          effective: () => ({
            runtimes: withDerived(config.collection(runtimeItems), derived().runtimes),
            profiles: withDerived(config.collection(profileItems), derived().profiles),
          }),
          profiles: () => config.collection(profileItems),
          etag: async name => {
            if (assembly.profileEtag === undefined)
              throw new Error('Runtimes cannot read its profile files on this daemon right now');
            return await assembly.profileEtag(name);
          },
          state: name => config.fileState(profileItems, name),
          writeAll: async documents => await config.writeAll(documents),
          // The same one-at-a-time section as an apply (S67). A daemon whose catalogue cannot be opened has no apply to
          // run beside, so the act stands alone there (and its etag read refuses in a sentence).
          serialise: async act => {
            let entered = false;
            try {
              return await assembly.catalog.serialise(async () => {
                entered = true;
                return await act();
              });
            } catch (error) {
              // The section itself could not be reached: stand alone. Whatever the act itself threw is not caught here.
              if (entered) throw error;
              return await act();
            }
          },
        }),
      );

      // A change to the files wakes the views, once per change and naming what moved. The first reading is the baseline.
      let runtimes = config.collection(runtimeItems);
      let profiles = config.collection(profileItems);
      let modelSets = config.collection(modelSetItems);
      let defaultSetting = config.file(runtimesFile)?.defaultRuntime;
      const announce = (): void => {
        const nextRuntimes = config.collection(runtimeItems);
        const nextProfiles = config.collection(profileItems);
        const nextModelSets = config.collection(modelSetItems);
        const moved = {
          runtimes: changedNames(runtimes, nextRuntimes),
          profiles: changedNames(profiles, nextProfiles),
          modelSets: changedNames(modelSets, nextModelSets),
        };
        runtimes = nextRuntimes;
        profiles = nextProfiles;
        modelSets = nextModelSets;
        if (moved.runtimes.length + moved.profiles.length + moved.modelSets.length > 0)
          events.publish(RuntimesChanged, moved);
      };
      config.watch(RUNTIME_ITEMS, announce);
      config.watch(PROFILE_ITEMS, announce);
      config.watch(MODEL_SET_ITEMS, announce);
      config.watch(RUNTIMES_CONFIG, () => {
        const next = config.file(runtimesFile)?.defaultRuntime;
        if (next === defaultSetting) return;
        defaultSetting = next;
        void api.default().then(
          chosen => events.publish(RuntimesDefaultChanged, { defaultRuntime: chosen ?? null }),
          () => events.publish(RuntimesDefaultChanged, { defaultRuntime: null }),
        );
      });

      // A runtime, or the login it runs on, switched off `until` a time reads as on once that time passes (the port
      // judges both blocks at now), so the views are told AT that instant rather than at their next read
      // (docs/disabling.md). One timer, for the earliest `until` ahead among the runtime files and the logins (read
      // through the Logins port), set again whenever a runtime file moves or Logins says a login changed.
      //
      // Logins drops a login's `disabled` from its view once the `until` has passed, so the list read when the timer
      // fires no longer names the block that expired: the fire judges the logins' `until`s as the arming read saw them.
      // A re-read that lands after a login's `until` passed but before the timer fired keeps the block it no longer
      // names, so that expiry is still published; the timer is set for the earliest `until` not yet published, which
      // fires at once for one already past.
      // A login list that cannot be read counts as no login blocks, so the runtimes' own `until`s still arm and publish.
      const loginBlocks = async (): Promise<ReadonlyMap<string, LoginView>> =>
        await ctx.needs.logins.list().then(
          list => new Map(list.logins.map(view => [view.id as string, view])),
          () => {
            ctx.kernel.log.warn('the logins could not be read: a login switched off until a time is not watched');
            return new Map();
          },
        );
      let expiredUpTo = clock.nowMs();
      let armedLogins: ReadonlyMap<string, LoginView> = new Map();
      let loginReads = 0;
      const expiry = new DisableExpiryWatch({
        next: async () => {
          const read = ++loginReads;
          const fresh = await loginBlocks();
          // An older read landing after a newer one never replaces what the newer one saw.
          // `rearm` discards the value of a stale read (its generation moved), so there is none to compute.
          if (read !== loginReads) return undefined;
          armedLogins = keepUnpublished(armedLogins, fresh, expiredUpTo, clock.nowMs());
          return earliestExpiry(config.collection(runtimeItems), armedLogins, expiredUpTo);
        },
        now: () => clock.nowMs(),
        republish: async () => {
          // The fleet manifest and the wrappers are published again AT this instant (docs/disabling.md), under the
          // same exclusive section as every apply. A republish that cannot run (the model is not readable yet) is said
          // once and never stops the views from hearing it.
          await assembly.catalog.republish?.().catch((error: unknown) => {
            ctx.kernel.log.warn(
              `a login or runtime switched off until a time came back on, but the fleet could not be published again: ${error instanceof Error ? error.message : String(error)}`,
            );
          });
          const now = clock.nowMs();
          const after = expiredUpTo;
          expiredUpTo = now;
          const back = runtimesBackOn(config.collection(runtimeItems), armedLogins, after, now);
          // A reading that already found one startable has told the views (a login's expiry reaches both); the rest are told here.
          const unheard = told.unheard(back);
          if (unheard.length > 0)
            events.publish(RuntimesChanged, { runtimes: [...unheard], profiles: [], modelSets: [] });
          void told.after(back);
        },
        setTimer: (run, ms) => clock.after(milliseconds(ms), run),
      });
      void expiry.rearm();
      // The fleet is published from the files as they stand (docs/config-files.md): once after start (below) and after
      // every change to them, as v4 did after each configuration load. A hand edit, a conversion or a copied home
      // therefore has its homes, wrappers and manifest (the runtime accounts MCP's inventory and Settings read) with no
      // write through a route first. An unchanged fleet is left exactly as it is; a refusal is said and never thrown.
      //
      // Whatever a profile names is read too, so a change to a COMPONENT file wakes it as well: Runtimes' own instruction
      // files directly, and each owner's (MCP, Skills, Claude Code and Codex settings and hooks) through the `watch` its
      // component source offers, which the owner answers from its OWN configuration (no other plugin's file is read here,
      // and nothing polls). The owners are looked at again before every publish, so one that starts late is heard from
      // the next change on.
      const heard = new WeakSet<object>();
      const stopOwners: (() => void)[] = [];
      const watchOwners = (): void => {
        for (const hook of PROFILE_COMPONENT_SOURCE_HOOKS) {
          try {
            const source = ctx.hooks.provider(hook, PROFILE_COMPONENTS_KEY);
            if (source === 'unavailable' || heard.has(source)) continue;
            heard.add(source);
            const stop = source.watch?.(() => {
              fromFiles.soon();
            });
            if (stop !== undefined) stopOwners.push(stop);
          } catch {
            // An owner that cannot be looked up now is looked at again at the next publish.
          }
        }
      };
      ctx.kernel.lifecycle.onStop(() => {
        for (const stop of stopOwners.splice(0)) stop();
      });
      // The views hear which runtimes moved after EVERY publish, not only when a file did (a login's own runtime has no file).
      const told = toldRuntimesFrom(
        api,
        names => events.publish(RuntimesChanged, { runtimes: [...names], profiles: [], modelSets: [] }),
        ctx.kernel.log,
      );
      // What the views can have read already is the baseline: a login added before the first publish is told too.
      void told.after();
      const fromFiles = fleetFromFiles({
        republish: async () => {
          watchOwners();
          const outcome = await assembly.catalog.publishFromFiles?.();
          void told.after();
          return outcome;
        },
        warn: message => {
          ctx.kernel.log.warn(message);
        },
      });
      // A tool that has come since a login was saved gives that login a runtime, and no file moved. Never rejects.
      const publishMissing = async (): Promise<void> => {
        watchOwners();
        await assembly.catalog.publishMissing?.().catch((error: unknown) => {
          ctx.kernel.log.warn(
            `a runtime whose tool is here now could not be published: ${error instanceof Error ? error.message : String(error)}`,
          );
        });
        void told.after();
      };
      // Asked again while it runs, it is the same one: whoever still misses a runtime asks again.
      let asked: Promise<void> | undefined;
      const publishMissingOnce = async (): Promise<void> => {
        asked ??= publishMissing().finally(() => {
          asked = undefined;
        });
        await asked;
      };
      /** For one who does not wait. */
      const publishMissingSoon = (): void => void publishMissingOnce();
      for (const def of [RUNTIME_ITEMS, PROFILE_ITEMS, MODEL_SET_ITEMS, RUNTIMES_CONFIG, INSTRUCTION_ITEMS])
        config.watch(def, fromFiles.soon);
      // Ends with the publish after start, however that ended, or with the first moment when that publish never does.
      const published = Promise.withResolvers<void>();
      // A manifest the previous version wrote in a shape this one does not read is derived data: rebuilt (the apply keeps
      // the old file aside and says so), never left to refuse every start. It runs once after start AND whenever a launch
      // reader meets the damage later (it asks through the runner's single-flight kick; a healthy manifest never publishes).
      // A repair that did not succeed THROWS: the runner retries a failed job with its backoff until the manifest reads.
      ctx.kernel.jobs.add({
        id: MANIFEST_REPAIR_JOB,
        schedule: { onceAfterStart: true },
        run: async () => {
          assembly.everyPluginStarted?.(fromFiles.soon);
          // ONE owner across running and backoff: held from here until the manifest reads (a failure THROWS and stays
          // held, so the runner's retry is the only thing that runs the repair again while it is unreadable).
          assembly.repair?.begin();
          try {
            if (!(await assembly.manifestUnreadable?.())) {
              assembly.repair?.release();
              // A manifest that reads is still published from the files an owner wrote by hand (v4 published after the
              // first load): a machine whose files were edited, or converted, has homes the moment it starts.
              await fromFiles.now();
              return;
            }
            const failure = await assembly.catalog.republish?.({ rebuild: true }).then(
              () => undefined,
              (error: unknown) => (error instanceof Error ? error.message : String(error)),
            );
            if (!(await assembly.manifestUnreadable?.())) {
              assembly.repair?.release();
              return;
            }
            const message = `the fleet manifest could not be read and could not be rebuilt yet: ${failure ?? 'the configuration could not be published'}`;
            ctx.kernel.log.warn(message);
            throw new Error(message);
          } finally {
            published.resolve();
          }
        },
      });
      // Until now a publish kept the models of the last rows where only a built-in catalog was known (`last-row.ts`).
      ctx.kernel.jobs.add({
        id: FIRST_MOMENT_JOB,
        schedule: { onceAfterStart: true, delay: milliseconds(FIRST_MOMENT_MS) },
        run: async () => {
          assembly.endFirstMoment?.();
          published.resolve();
          await fromFiles.now();
        },
      });
      // A republish that cannot run (the model is not readable yet) is said once and never fails the event.
      const republishForBudget = async (): Promise<void> => {
        await assembly.catalog.republish?.().then(
          () => undefined,
          (error: unknown) => {
            ctx.kernel.log.warn(
              `a login's budget hold moved, but the fleet could not be published again: ${error instanceof Error ? error.message : String(error)}`,
            );
          },
        );
        void told.after();
      };
      const unwatchExpiry = config.watch(RUNTIME_ITEMS, () => void expiry.rearm());
      ctx.kernel.lifecycle.onStop(() => {
        unwatchExpiry();
        expiry.stop();
      });

      // Ferrets never calls a plugin (§2.1): Runtimes hears that a ferret stopped and looks after its own runtime.
      const ending = new RuntimeEnd({
        ferrets: ctx.needs.ferrets,
        host: assembly.ended,
        kits: () => harnessKits(hook => ctx.hooks.provider(hook, PROFILE_COMPONENTS_KEY)),
        warn: message => {
          ctx.kernel.log.warn(message);
        },
        launchFailed: failure => events.publish(RuntimesLaunchFailed, failure),
      });

      // What the launch gate reads: the published runtimes. Absent facts refuse a start of a runtime (fail closed).
      const launchFacts: RuntimeLaunchFactsSource = assembly.launchFacts ?? {
        facts: async () => {
          throw new Error('the published runtimes are not available on this daemon');
        },
      };

      // How a runtime's replies are talked to (`replies-catalog.ts`): its file's `channel` and what its harness declares.
      // The kernel inventory is the applied Live replies plugin switch, also read by Codex's draft provider. No entry = off.
      const replies: RepliesSource = {
        asked: name => config.collection(runtimeItems).get(name)?.channel,
        protocol: harness => ctx.needs.ferrets.harnessFacts(harness)?.protocol,
        liveOn: () => liveRepliesOn(ctx.kernel),
      };
      const listed = async () =>
        repliesCatalog(await startableCatalog(await assembly.catalog.runtimes(), api), replies);

      // `GET /v1/runtimes` calls a runtime ready only when a start would take it (`startable-catalog.ts`).
      const catalogForRoutes = new Proxy(assembly.catalog, {
        get(target, property) {
          if (property === 'runtimes') return listed;
          const value: unknown = Reflect.get(target, property, target);
          return typeof value === 'function' ? value.bind(target) : value;
        },
      });

      // The "Auto-resume after restart" switch, as the `auto-resume.decide` answer and `autoResume()` both read it.
      const autoResumeOn = (): boolean | undefined =>
        readAutoResume(assembly.autoResume, () =>
          autoResumeSwitch(config.fileState(runtimesFile).state, config.file(runtimesFile)),
        );

      // Published facts and cached settings (no caller: the machine’s own view).
      const facts: RuntimeFactsApi = {
        // Config already holds the parsed runtime files: no catalogue, discovery or login roster under a launch lock.
        channel: async runtime => config.collection(runtimeItems).get(runtime)?.channel,
        // The machine's one switch for unattended resumes: the Warden's auto-revive reads it (no per-ferret one exists).
        autoResume: async () => autoResumeOn(),
        catalog: async () => (await listed()).runtimes,
        tools: async () => (await assembly.catalog.machine(undefined)).tools,
        // Two settings only, never the rest of the machine view: Browsers' loopback firewall and Logins' shared-ports fact.
        // They are `runtimes.yaml` keys, left out = `random` and `warn`, as a file that is not there. A file that cannot be
        // read as it stands says nothing: the port refuses, and a reader reads a refusal as "unknown" and fails closed
        // (Logins: shared host), where a made-up `random` would turn that guard off.
        machineBrowserPorts: async () => {
          const state = config.fileState(runtimesFile).state;
          if (state === 'invalid') throw new Error(BROWSER_PORTS_UNREADABLE);
          const file = config.file(runtimesFile);
          if (state !== 'absent' && file === undefined) throw new Error(BROWSER_PORTS_UNREADABLE);
          return {
            browserPorts: file?.browserPorts ?? 'random',
            browserFirewallFailure: file?.browserFirewallFailure ?? 'warn',
          };
        },
      };

      // ONE gate: its `start.decide` keeps the facts it read and its `launch.parts` contributes from exactly those.
      // The login's organisation type, for the Claude harness's channel default: Logins names it for a login it keeps (its
      // own account file), and for a host-kept one the person's `~/.claude.json` says. One non-secret field, never a token.
      const organizationType = async (login: string): Promise<string | undefined> =>
        await loginOrganizationType(
          ctx.needs.logins,
          async () => organizationTypeOfAccountDocument(await assembly.hostClaudeAccount?.()),
          login,
          harnessKits(hook => ctx.hooks.provider(hook, PROFILE_COMPONENTS_KEY)),
        );
      // A row that is not there yet (its tool came after its login) is published and waited for, a moment at the most.
      const checkAutoLaunch = autoLaunchCheck({
        facts: async runtime => await launchFacts.facts(runtime),
        unreadable: error => error instanceof FleetManifestUnreadableError,
        publish: publishMissingOnce,
        repaired: async () => await assembly.repair?.released,
        after: (ms, then) => ctx.kernel.clock.after(milliseconds(ms), then),
        log: sentence => {
          ctx.kernel.log.warn(sentence);
        },
      });
      const launchGate = new LaunchGate({
        source: factsByFormerName(launchFacts, async runtime => {
          const resolved = await api.resolve(runtime as RuntimeId).catch(() => undefined);
          return resolved?.ok === true ? resolved.runtime.id : undefined;
        }),
        organizationType,
        lastModel: async ferret => (await ctx.needs.ferrets.launchFacts(ferret))?.model,
        warn: message => ctx.kernel.log.warn(message),
        unpublished: {
          needsItsModels: async (login, kind) => {
            const view = await ctx.needs.logins.get(login as LoginId);
            const preset = view === undefined ? undefined : presetElsewhere(view);
            // The catalogs are asked for only when they decide it: any other login starts whatever they answer.
            if (preset === undefined) return false;
            return readsAnotherCatalog(preset, kind, modelCatalogSourcesOf(await ctx.needs.logins.modelSources()));
          },
          publishSoon: publishMissingSoon,
        },
      });

      return {
        routes: {
          ...fleetCatalogRoutes(catalogForRoutes, ctx.kernel.log),
          ...fleetSetupRoutes(
            assembly.setup,
            assembly.installProgress,
            publishMissing,
            publishMissingSoon,
            ctx.kernel.log,
            () => ctx.kernel.paths.home(),
          ),
          ...ferretRuntimeRoutes(assembly.runtime ?? ctx.needs.ferrets.runtimeControl),
        },
        provides: {
          // Read per call, inside the request that asks: nothing is kept (`contract/host-mcp.ts`).
          runtimesHostMcp: {
            read: async () =>
              (await assembly.hostMcp?.(harnessKits(hook => ctx.hooks.provider(hook, PROFILE_COMPONENTS_KEY)))) ?? [],
          },
          runtimes: {
            ...api,
            ...layers,
            ...(assembly.homes ?? noHomes),
            // What `fy recommend` offers a start from: the catalogue's own runtimes and the machine's tools.
            ...facts,
            ...(assembly.checkEnvironment === undefined
              ? {}
              : {
                  checkEnvironment: async (runtime: RuntimeId): Promise<RuntimeCheckEnvironment | undefined> =>
                    await assembly.checkEnvironment?.(runtime),
                }),
          },
        },
        doctor: {
          // The half builds without opening the fleet folder, so a broken fleet root shows here, not as a failed boot.
          'runtimes-config': async (): Promise<DoctorFinding> => {
            if (assembly.probe === undefined)
              return {
                state: 'warn',
                detail:
                  'Runtimes is running without its host seams, so every catalogue read and change answers that it is unavailable',
                fix: 'restart the daemon; if this stays, report it',
              };
            try {
              assembly.probe();
            } catch (error) {
              return {
                state: 'fail',
                detail: `the fleet folder could not be opened, so Runtimes cannot read or change anything: ${error instanceof Error ? error.message : String(error)}`,
                fix: 'check that the Ferretry home is a folder this user can write, then restart the daemon',
              };
            }
            return { state: 'ok', detail: 'the fleet folder is open' };
          },
        },
        // Logins asks which runtimes use a login before it removes one (`logins.used-by`).
        hooks: {
          // The login's compaction trigger, from the facts `start.decide` read (never its environment: docs/secrets.md).
          'launch.parts': () => [
            { id: 'runtimes-compact-at', item: launchGate.parts },
            // Ferretry's own rules (tools, settings files, browser, hypermedia, Pack, a helper's reporting): before every plugin's own words (the default is 50) and the person's last.
            {
              id: 'runtimes-own-rules',
              order: 20,
              item: ownRuleParts(ctx.kernel.identity.binaries.client, {
                warn: message => ctx.kernel.log.warn(message),
                after: (ms, fn) => ctx.kernel.clock.after(milliseconds(ms), fn),
              }),
            },
            // The person's own rules: the instruction items the launching runtime's profile names, read at every launch.
            {
              id: 'runtimes-profile-instructions',
              // Last of every launch's parts (the default is 50): the person's words come after Ferretry's and every plugin's.
              order: 90,
              item: profileInstructionParts({
                layers: async runtime => await layers.layers(runtime),
                // A ferret recorded under a runtime's former name still gets its profile (the launch gate does the same).
                currentName: async runtime => {
                  const resolved = await api.resolve(runtime as RuntimeId).catch(() => undefined);
                  return resolved?.ok === true ? resolved.runtime.id : undefined;
                },
                items: () => config.collection(instructionItems),
                warn: sentence => ctx.kernel.log.warn(sentence),
              }),
            },
          ],
          'logins.used-by:runtimes': loginUsers(
            () => config.collection(runtimeItems),
            async change => {
              // No preview to give: Logins then names the runtimes without a launch status.
              if (assembly.catalog.runtimesAfterLoginChange === undefined) throw new Error('no preview here');
              return await assembly.catalog.runtimesAfterLoginChange(change);
            },
            // What "Used by" shows is the list `runtime ls` shows: the files plus the runtimes derived per ready login.
            listFor,
          ),
          // Whether an automatic resume may spend (W2-a): the switch, then the ferret's runtime, each a no when in doubt.
          'auto-resume.decide': autoResumeAnswer({
            switchOn: autoResumeOn,
            // It has one try, so it starts on what this start of the daemon published, never on the last run's rows.
            published: async () => await published.promise,
            resolve: async id => await api.resolve(id),
            waiting: runtimeWaits,
          }),
          // A start that names a runtime spends that runtime's login: its harness and login, or why it cannot start now.
          'runtime.start:runtimes': startByLabel(
            generic.start(
              runtimeStartAnswer({
                resolve: async (id, harness) => await api.resolve(id, harness),
                default: async () => await api.default(),
                waiting: runtimeWaits,
                logins: ctx.needs.logins,
                // The hold's own words, the end in the zone the owner's device last reported (Usage's; absent with Usage off).
                heldPhrase: login =>
                  ctx.uses?.usage
                    .current()
                    ?.pauses()
                    .find(held => held.login === login)?.phrase,
                // What the runtime serves, for a move or handover to plan its model on (`catalog?`): the published view.
                catalog: facts.catalog,
                autoRefusal: async (runtime, harness) => {
                  // Only a harness offering an Auto check requires the published refusal to be verified too.
                  if (ctx.needs.ferrets.harnessFacts(harness)?.checksAutoLaunch !== true) return undefined;
                  return await checkAutoLaunch(runtime);
                },
              }),
            ),
            // The name the owner gave a runtime starts it too, when no runtime has that stored name.
            namesOnFile,
            // Asked only once a label matches: the name of a login's own runtime is no label for another login.
            async () => (await ctx.needs.logins.list()).logins.map(login => login.id),
          ),
          // A start's own compaction trigger is judged against its model's window, and the facts launch.parts uses are read
          // here; with no facts to read, a Claude start of a runtime is refused.
          'start.decide': async input => (await generic.decide(input)) ?? (await launchGate.decide(input)),
          // The secret NAMES a runtime's profile binds (the manifest account's `secretEnv`), for the Vault to let a check
          // put them into the one command it starts for that runtime. Names only; none when the fleet is unreadable.
          'secrets.profile-references:profiles': {
            references: async (runtime: string): Promise<readonly string[]> => {
              try {
                return profileSecretNames(await (assembly.homes ?? noHomes).homes(), runtime);
              } catch {
                return [];
              }
            },
          },
        },

        subscribers: {
          'ferrets.changed': async change => await ending.onChanged(change),
          // A login switched off or on, or its `until` moved: the expiry timer reads the logins again.
          'logins.changed': async () => {
            fromFiles.soon();
            await expiry.rearm();
          },
          // Other model catalogs: the rows and wrappers follow (docs/model-catalog.md); the same rows are left as they are.
          'logins.models-changed': fromFiles.soon,
          // A login its budget starts or stops holding: the fleet is published again so its wrappers follow (docs/budgets.md).
          'usage.login-paused': async () => await republishForBudget(),
          'usage.login-resumed': async () => await republishForBudget(),
        },
      };
    },
  });
}

export default runtimesDaemon();
