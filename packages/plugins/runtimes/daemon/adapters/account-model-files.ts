/**
 * The files the account model's catalogue reads (docs/design/account-model.md §5.3,
 * docs/config-files.md): the configuration files in effect with the revision they were read at, the
 * component documents they name, and what a document is now.
 *
 * Reads only. Every write a reviewed change makes goes through the provisioner, inside its rollback
 * boundary (the configuration documents through the all-or-none config writer first), so nothing here can
 * leave a machine half-changed.
 */

import { join, relative } from 'node:path';
import { z } from 'zod';
import type { DerivedAtSave } from '../lib/account/runtimes-edits.ts';
import type { AccountModel } from '../lib/account/schema.ts';
import { parseRuntimeIds, RuntimeIdsMovedAsideError, type RuntimeIds, runtimeIdsPath } from '../lib/account/ids.ts';
import type { AccountDocumentReading, FleetCatalogServiceDeps } from '../lib/service/catalog-service.ts';
import { type RuntimeRename, SESSION_STATUSES, type SessionStatus } from '../lib/service/foreign.ts';
import type { FleetPublication } from '../lib/service/publication.ts';
import type { RuntimeConfigWriter } from '../lib/service/ports.ts';
import type { OpenWindows } from '../lib/service/windows.ts';
import {
  ABSENT_DOCUMENT_REVISION,
  FleetApplyAfterConfigError,
  type FleetDocumentWrite,
  type FleetLayout,
  type FleetModelApplyPlan,
} from '../lib/provisioning.ts';
import { hostFolderOf, supportedKinds } from '../lib/harness-kind.ts';
import type { ClaudeStatuslineCommand } from '../lib/account/adapt.ts';
import { waitingMarkOf } from '../lib/account/one-pair.ts';
import type { AdapterHost, ConfigFilesPort, HostFiles, SharedHistoryPooling } from './ports.ts';
import { FileFleetProvisioner } from './file-provisioner.ts';
import { readPublishedManifest } from './manifest-file.ts';
import { isOriginalsName } from './mutation-journal.ts';

/**
 * `ids.json` is not in the configuration files, so an apply that was killed while it was moved aside leaves a fleet whose
 * published manifest names runtimes and no ids: planning from that would give every runtime a NEW id and an empty home
 * (its login and history are keyed by the id). So while the fleet's folder holds an original an interrupted apply moved
 * aside, and the manifest names runtimes (or cannot be read), the ids are not "absent": the change is refused, naming the
 * originals, so a person puts the right one back (`mv .fy-fleet-backup-<name> ids.json`).
 */
async function refuseWhenMovedAside(host: AdapterHost, fleet: string, manifestPath: string): Promise<void> {
  const text = await host.files.readText(manifestPath);
  if (text === undefined) return;
  let named = true;
  try {
    const manifest: unknown = JSON.parse(text);
    named =
      typeof manifest !== 'object' ||
      manifest === null ||
      !('runtimes' in manifest) ||
      !Array.isArray(manifest.runtimes) ||
      manifest.runtimes.length > 0;
  } catch {
    named = true;
  }
  if (!named) return;
  const originals = (await host.disk.entries(fleet)).map(entry => entry.name).filter(isOriginalsName);
  if (originals.length === 0) return;
  throw new RuntimeIdsMovedAsideError(
    `the runtime ids file ${fleet}/ids.json is missing while the published fleet names runtimes, and an interrupted apply left originals beside it (${originals.toSorted().join(', ')}): one of them is the ids.json it moved aside; put it back (mv <that original> ${fleet}/ids.json) and run the change again, because planning without it would give every runtime a new id and an empty home`,
  );
}

/** The fleet's folder of its own records (`setup/import.json`, `setup/clone-base.json`). */
const SETUP_FOLDER = 'setup';

/** The largest component document the catalogue reads; a larger one is reported as unreadable. */
const MAX_COMPONENT_BYTES = 1024 * 1024;

const digest = (bytes: Uint8Array): string => new Bun.CryptoHasher('sha256').update(bytes).digest('hex');

/** Configuration and component documents are private: they name everything a runtime runs with. */
const DOCUMENT_MODE = 0o600;

/**
 * The directories of this daemon's home that the catalogue names: the state home, the fleet folder the `fleet` root
 * names, and the manifest in it. The configuration folder is passed beside (`configDirectory`).
 */
interface FleetHomePaths {
  readonly home: string;
  readonly fleet: string;
  readonly fleetManifest: string;
}

/** Where the configuration lives. */
export interface ConfigAccountLocations {
  /** `<FY_HOME>/config`. */
  readonly configDirectory: string;
}

/**
 * The configuration in effect, as the catalogue reads it: the account model the files hold — each at
 * its last good version — and the writes that would move them to another model. `fresh` loads the directory first
 * instead of answering the last load.
 */
export async function readConfigAccountDocument(
  config: Pick<ConfigFilesPort<AccountModel>, 'inEffect' | 'load' | 'editsFor' | 'mentionsRenamed'>,
  locations: ConfigAccountLocations,
  fresh = false,
): Promise<AccountDocumentReading> {
  const loaded = fresh ? await config.load() : await config.inEffect();
  const { evaluation } = loaded;
  const model = evaluation.effective.model;
  // Which runtimes only exist because Ferretry derives them (no file holds them): a removal of one keeps it removed.
  const derived = (
    loaded.files as { derived?: Partial<Pick<DerivedAtSave, 'runtimes' | 'profiles' | 'pinnedModelOf'>> } | undefined
  )?.derived;
  return {
    format: evaluation.fleetFiles === 0 ? 'none' : 'present',
    model,
    revision: evaluation.fleetRevision,
    unreadable: loaded.unreadable,
    ...(loaded.notices === undefined || loaded.notices.length === 0 ? {} : { notices: loaded.notices }),
    stoodInLogins: loaded.stoodInLogins,
    ...(derived?.runtimes === undefined ? {} : { derivedRuntimes: derived.runtimes }),
    ...(derived?.profiles === undefined ? {} : { derivedProfiles: derived.profiles }),
    ...(derived?.pinnedModelOf === undefined ? {} : { pinnedModelOf: derived.pinnedModelOf }),
    documents: (next: AccountModel, rename?: RuntimeRename): readonly FleetDocumentWrite[] =>
      [
        ...config.editsFor(loaded, next, runtimeFileMoves(rename)),
        ...(rename === undefined ? [] : config.mentionsRenamed(loaded, rename)),
      ].map(edit => ({
        path: join(locations.configDirectory, edit.path),
        // A patch has no text of its own: its JSON is what the preview counts.
        content: edit.content ?? (edit.patch === undefined ? '' : JSON.stringify(edit.patch)),
        mode: DOCUMENT_MODE,
        ...(edit.expect === undefined ? {} : { expect: edit.expect }),
        ...(edit.patch === undefined ? {} : { patch: edit.patch }),
        ...(edit.content === undefined && edit.patch === undefined ? { remove: true as const } : {}),
      })),
  };
}

/** `<FY_HOME>/config`: the configuration folder beside the fleet folder the `fleet` root names. */
export const configDirectoryOf = (home: string): string => join(home, 'config');

/** A runtime's file under `config/` (`RUNTIME_ITEMS`: `config/runtimes/<name>.yaml`). */
const runtimeConfigPath = (name: string): string => `runtimes/${name}.yaml`;

/** A renamed runtime's file, new path → old path, so it moves with the owner's comments. */
export const runtimeFileMoves = (rename: RuntimeRename | undefined): ReadonlyMap<string, string> =>
  rename === undefined ? new Map() : new Map([[runtimeConfigPath(rename.to), runtimeConfigPath(rename.from)]]);

/**
 * The account model this machine declares, or `undefined` for a machine with no fleet files yet.
 * `fresh` (the default) loads the directory first — what a decision about authority needs, such as an
 * agent-control switch that must be in effect the moment it is saved; `false` answers the last load,
 * for a reader that runs on a timer.
 */
export async function readDeclaredAccountModel(
  config: Pick<ConfigFilesPort<AccountModel>, 'inEffect' | 'load' | 'editsFor' | 'mentionsRenamed'>,
  locations: ConfigAccountLocations,
  fresh = true,
): Promise<AccountModel | undefined> {
  const reading = await readConfigAccountDocument(config, locations, fresh);
  return reading.format === 'none' ? undefined : reading.model;
}

/** What a document is now: its sha256, or the absent sentinel. Throws when it exists and cannot be read. */
export async function documentRevision(files: Pick<HostFiles, 'readBytes'>, path: string): Promise<string> {
  const bytes = await files.readBytes(path);
  return bytes === undefined ? ABSENT_DOCUMENT_REVISION : digest(bytes);
}

/**
 * The status a raw state document says, or `undefined` when it says none a reader can count. Only the status is
 * read: the catalogue counts running sessions, and parsing the whole state of every session to count them was
 * the cost the session status tally exists to remove.
 */
export function sessionStatusOf(raw: unknown): SessionStatus | undefined {
  if (typeof raw !== 'object' || raw === null || !('status' in raw)) return undefined;
  const status = SessionStatusSchema.safeParse(raw.status);
  return status.success ? status.data : undefined;
}

const SessionStatusSchema = z.enum(SESSION_STATUSES);

/** What the composition root hands the catalogue: its own collaborators, and nothing it would build twice. */
export interface FileFleetCatalogOptions {
  /** The host: its files, command lookup, provisioner calls and clock (`./ports.ts`). */
  readonly host: AdapterHost;
  readonly paths: FleetHomePaths;
  readonly userHome: string;
  readonly hostCodexHome?: string;
  /** Every session's status, as its state document says it: {@link sessionStatusOf} reads one. */
  sessionStatuses(): Promise<readonly SessionStatus[]>;
  /** The session records a runtime removal or rename reads and re-points. Absent: neither is known. */
  readonly sessionRecords?: Required<Pick<FleetCatalogServiceDeps, 'sessionRecords' | 'renameSessions'>>;
  readonly credentials: FleetCatalogServiceDeps['credentials'];
  readonly loginChanges: FleetCatalogServiceDeps['loginChanges'];
  /** The model catalogs and presets in effect (Logins'): what each runtime offers and what an apply pins. Absent: none. */
  readonly modelCatalogs?: FleetCatalogServiceDeps['modelCatalogs'];
  /** The providers Logins has a preset for. Absent: an import recognises none. */
  readonly providers?: FleetCatalogServiceDeps['providers'];
  /** Where Logins keeps each Ferretry-kept login: how a person-run wrapper is signed in. Absent: no Ferretry-kept login is reachable. */
  readonly loginStores?: FleetCatalogServiceDeps['loginStores'];
  /** What the store of each signed-in login holds, and `fy` by its full path for the launch files. */
  readonly signInKinds?: FleetCatalogServiceDeps['signInKinds'];
  readonly fyProgram?: FleetCatalogServiceDeps['fyProgram'];
  /** Which windows run in the runtimes' homes now. Absent: none does. */
  readonly windows?: OpenWindows;
  /** Writes the configuration documents of a change. GAP(kernel): plugins have no config write port. */
  readonly configWriter: RuntimeConfigWriter;
  readonly locate: FleetCatalogServiceDeps['locate'];
  readonly toolSilent?: FleetCatalogServiceDeps['toolSilent'];
  readonly machineName: () => string;
  /** What a person types to run this binary: the wrapper's history claim and statusLine run it. */
  readonly clientName: string;
  /** The configuration files: read for the model in effect, and told about every file a change writes. */
  readonly config: ConfigFilesPort<AccountModel>;
  /** The shared-history migration an apply runs. GAP(conversation): the lease store's own. */
  readonly sharedHistory: SharedHistoryPooling;
  /** Claude's statusLine command, bound to the logins plugin's `claudeStatuslineCommand(binary, own)`. GAP(logins). */
  readonly claudeStatusline: ClaudeStatuslineCommand;
  /** `<FY_HOME>/config`. */
  readonly configDirectory: string;
  /**
   * The daemon's one fleet publication: every apply runs exclusively under it, so a read of the published
   * fleet never lands between a file moved aside and its replacement (`lib/fleet/publication.ts`).
   * Required, so no composition can apply a fleet its readers are not kept out of.
   */
  readonly publication: FleetPublication;
  /** Says one plain line (the daemon log): an unreadable manifest is being rebuilt. */
  readonly say?: (sentence: string) => void;
  /** What each harness's own plugin hands Runtimes, read live. Absent: no plugin gives any. */
  readonly kits?: FleetCatalogServiceDeps['kits'];
}

/**
 * The provisioner as the catalogue and the setup use it: ONE call that lands a change's documents and its fleet.
 *
 * A document is one of three kinds, told apart by where it sits. A file of the FLEET folder (the asset tree) is written
 * by the provisioner inside its own rollback boundary with the rest of the plan. A file of the CONFIGURATION folder is
 * written first, all or none, by the config writer (`ConfigPort.writeAll`): the files are the source of truth, so they
 * land before the plan, and a plan that then fails is republished from them. Anything else is refused in a sentence and
 * nothing is changed.
 *
 * A configuration set the owner's judge HOLDS (a loosening, an added `${secret:NAME}`) is held whole: nothing of the
 * change is written, the fleet is not touched, and the sentence says so. The configuration is loaded again once a change
 * that wrote configuration returns, because readers answer from the last load.
 */
export function configThenFleet(
  inner: FleetCatalogServiceDeps['provisioner'],
  writer: RuntimeConfigWriter,
  config: Pick<ConfigFilesPort<AccountModel>, 'load'>,
  configDirectory: string,
  disk: Pick<AdapterHost['disk'], 'contains'>,
): FleetCatalogServiceDeps['provisioner'] {
  return {
    preview: async plan => await inner.preview(plan),
    ...(inner.homeStanding === undefined ? {} : { homeStanding: inner.homeStanding.bind(inner) }),
    apply: async (plan, documents = []) => {
      const inFleet = documents.filter(document => disk.contains(document.path));
      const inConfig = documents.filter(
        document => !disk.contains(document.path) && !relative(configDirectory, document.path).startsWith('..'),
      );
      const elsewhere = documents.filter(document => !inFleet.includes(document) && !inConfig.includes(document));
      if (elsewhere.length > 0) {
        throw new Error(
          `refusing to write ${elsewhere.map(document => document.path).join(', ')}: it is neither a file of the fleet folder nor of the configuration folder; nothing was changed`,
        );
      }
      try {
        await writer.write(inConfig);
        try {
          return await inner.apply(plan, inFleet);
        } catch (error) {
          // The files above are on disk and are not rolled back with the fleet: whoever words the failure must know.
          throw inConfig.length === 0
            ? error
            : new FleetApplyAfterConfigError(
                inConfig.map(document => document.path),
                error,
              );
        }
      } finally {
        if (inConfig.length > 0) await config.load().catch(() => undefined);
      }
    },
  };
}

/**
 * Whether every launcher script a plan would write under `binDirectory` already holds exactly that content, and no home has a change of its
 * address or key lines waiting: such a home is looked at again by each publish.
 */
async function wrappersCurrent(
  files: Pick<HostFiles, 'readText'>,
  binDirectory: string,
  operations: FleetModelApplyPlan['operations'],
): Promise<boolean> {
  for (const operation of operations) {
    if (operation.kind === 'settings' && operation.onePair !== undefined)
      if ((await files.readText(waitingMarkOf(operation.onePair.home)).catch(() => undefined)) !== undefined)
        return false;
    if (operation.kind !== 'file' || relative(binDirectory, operation.path).startsWith('..')) continue;
    const onDisk = await files.readText(operation.path).catch(() => undefined);
    if (onDisk !== operation.content) return false;
  }
  return true;
}

/**
 * The catalogue's collaborators over this machine's files.
 *
 * Its own provisioner, over the fleet root: the apply claim is a folder beside the manifest, so two provisioners in
 * one daemon still apply one at a time.
 */
export function fileFleetCatalogDeps(options: FileFleetCatalogOptions): FleetCatalogServiceDeps {
  const { host, paths, userHome, sessionRecords: records } = options;
  const layout: FleetLayout = {
    stateHome: paths.home,
    userHome,
    fleetDirectory: paths.fleet,
    binDirectory: join(paths.fleet, 'bin'),
    homesDirectory: join(paths.fleet, 'homes'),
    assetsDirectory: join(paths.fleet, 'assets'),
    manifestPath: paths.fleetManifest,
    defaultHomeDirectories: supportedKinds().map(kind => join(userHome, hostFolderOf(kind))),
  };
  // Strict, unlike a component read: an `ids.json` that exists and cannot be read must refuse the
  // change, because planning without it would give every runtime a new id and a new directory.
  // Read between applies: mid-apply the file is moved aside, and a plan made from that gap would be
  // exactly that — every runtime re-minted — for a republish that overlapped another one.
  const ids = async (): Promise<RuntimeIds | undefined> =>
    await options.publication.reading(async () => {
      const text = await host.files.readText(runtimeIdsPath(paths.fleet));
      if (text !== undefined) return parseRuntimeIds(JSON.parse(text));
      await refuseWhenMovedAside(host, paths.fleet, layout.manifestPath);
      return undefined;
    });
  return {
    document: async fresh =>
      await readConfigAccountDocument(options.config, { configDirectory: options.configDirectory }, fresh),
    // Through the fleet's assets and the harness homes only (S43): any other path reads as "not there", and the
    // configuration check has already said why.
    // The setup folder holds the fleet's own records (the import record, the clone record), which are not components:
    // they are read as the fleet's own text files. Everything else is a component source.
    readAsset: async path =>
      path.startsWith(`${paths.fleet}/${SETUP_FOLDER}/`) && !path.split('/').includes('..')
        ? ((await host.texts.read(path)) ?? undefined)
        : await host.disk.readSource(path, MAX_COMPONENT_BYTES),
    documentRevision: async path => await documentRevision(host.files, path),
    ids,
    locate: options.locate,
    ...(options.toolSilent === undefined ? {} : { toolSilent: options.toolSilent }),
    commandExists: command => host.commands.which(command) !== undefined,
    wrappersCurrent: async plan =>
      await options.publication.reading(
        async () => await wrappersCurrent(host.files, layout.binDirectory, plan.operations),
      ),
    sessionStatuses: async () => await options.sessionStatuses(),
    ...(records === undefined
      ? {}
      : {
          sessionRecords: async () => await records.sessionRecords(),
          renameSessions: async rename => await records.renameSessions(rename),
        }),
    machineName: options.machineName,
    credentials: options.credentials,
    loginChanges: options.loginChanges,
    ...(options.modelCatalogs === undefined ? {} : { modelCatalogs: options.modelCatalogs }),
    ...(options.providers === undefined ? {} : { providers: options.providers }),
    ...(options.loginStores === undefined ? {} : { loginStores: options.loginStores }),
    ...(options.signInKinds === undefined ? {} : { signInKinds: options.signInKinds }),
    ...(options.fyProgram === undefined ? {} : { fyProgram: options.fyProgram }),
    ...(options.windows === undefined ? {} : { windows: options.windows }),
    configWriter: options.configWriter,
    provisioner: configThenFleet(
      new FileFleetProvisioner(
        host.disk,
        host.claimFor,
        options.sharedHistory,
        // Exclusive around the file mutation ONLY — after the claim is held, before the configuration is reloaded,
        // since a load can republish and that must queue behind this apply rather than run inside it (S67).
        async mutate => await options.publication.publishing(mutate),
        options.say,
        undefined,
        harness => options.kits?.().get(harness)?.onePair,
        options.windows,
      ),
      options.configWriter,
      options.config,
      options.configDirectory,
      host.disk,
    ),
    layout,
    // The published manifest, read between applies (S67): the republish asks whether anything would change. A manifest
    // that cannot be read counts as not published — it is derived data, so the republish writes it again instead of
    // being refused by the very file it replaces.
    publishedManifest: async () =>
      await options.publication.reading(async () => await readPublishedManifest(host.files, layout.manifestPath)),
    mint: () => crypto.randomUUID(),
    mintId: () => crypto.randomUUID().replaceAll('-', '').slice(0, 22),
    now: host.now,
    claudeStatusline: options.claudeStatusline,
    fyCommand: options.clientName,
    ...(options.hostCodexHome === undefined ? {} : { hostCodexHome: options.hostCodexHome }),
    // Measured on the pinned Claude (measured-facts.md); nothing is launched to find out.
    acceptsAutoPermissionMode: true,
  };
}
