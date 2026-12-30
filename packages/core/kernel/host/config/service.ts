/**
 * The daemon's config files (§7.2): every plugin's declared `defineConfig` files and collections, read, watched, put
 * into effect file by file with the last good version winning, and written by every editor through one door. Today's
 * `ConfigFilesService` with the per-file knowledge taken out: the schema and the `loosens` judgement are the
 * plugin's, the mechanism is the kernel's.
 *
 * ## One evaluation, many readers
 *
 * A reload scans every declared path and evaluates each file (`./evaluate.ts`). Readers take the answer of the LAST
 * reload, synchronously, from their {@link ConfigPort}; what moves the configuration is a short list, and each of
 * them reloads: the watcher on a change it sees, this service's own writes and confirmations, and boot. A reload
 * that finds a file different from the last reload tells the listeners of that file's def; the first reload is the
 * baseline, not a change.
 *
 * ## The accepted record
 *
 * What is in effect is remembered in `state/kernel/accepted-config/`, file by file, with its text, so the last good
 * version of a file survives a restart and a loosening confirmed once is not asked about again. A record belongs to
 * the plugin it was accepted for (its id is stored with it): another plugin that claims the path does not inherit it,
 * and a record that names no plugin is accepted for nobody.
 *
 * ## Writing
 *
 * A write is checked first and refused whole if it does not check: bad YAML, a raw secret, a schema failure, a
 * def the plugin did not declare. A loosening is put into effect only when the caller confirms it in the same act
 * (`confirmedLoosening`, decided by Gate, never by the plugin); otherwise the file is written and the edit is HELD,
 * the tighter version in effect. A patch edits only the changed keys, so comments survive.
 *
 * Every load and every write runs one at a time, so two of them can never each decide against a record the other is
 * about to replace.
 */
import { ConfigFileTurns } from './file-turn.ts';
import { addedSecretReferenceSentences, secretReferencesIn } from '../secrets.ts';
import { type Duration, milliseconds } from '@ferretry/std';
import type {
  Cancel,
  Clock,
  ConfigCollectionDef,
  ConfigFileDef,
  ConfigFileStatus,
  ConfigFilesWriter,
  ConfigPort,
  ConfigStateChange,
  ConfigWriteAllDocument,
  ConfigWriteAllOutcome,
  ConfigWriteIssue,
  ConfigWriteOutcome,
  Log,
  StatePort,
} from '../../contract/index.ts';
import { judgeLoosening, type LooseningPlace } from '../../contract/define.ts';
import { cannotBeAllowed, heldForAgentsSentences } from './held-for-agents.ts';
import { StoreDamagedError } from '../state/errors.ts';
import type { HostFs } from '../state/host-fs.ts';
import { createStatePort } from '../state/state-port.ts';
import { acceptedConfigFile, acceptedName, pathOfAcceptedName } from './accepted.ts';
import { PasskeyAsked } from './own-save.ts';
import {
  type AnyConfigDef as ConfigDef,
  assertNoSharedPaths,
  CONFIG_EXTENSION,
  type ConfigDeclaration,
  claimOf,
} from './claims.ts';
import { checkConfigText, type ConfigIssue, type ConfigRefusal, writeRefusal } from './check.ts';
import { configEtagger, ephemeralConfigEtagKey } from './etag.ts';
import { type ConfigCheckMemo, createConfigCheckMemo } from './check-memo.ts';
import {
  type AcceptedConfig,
  ABSENT_CONFIG_ETAG,
  type ConfigEntryState,
  type DiskState,
  type EvaluatedConfig,
  defaultsOf,
  evaluateConfig,
  configNameOf,
} from './evaluate.ts';
import { assertDistinctSchemaNames, schemaModeline, schemaPublications } from './schemas.ts';
import { type ConfigTreeEvents, watchConfigFiles } from './watcher.ts';
import { readConfigDisk } from './disk.ts';
import { CONFIG_FILE_MAX_BYTES, editConfigText, readConfigTextToEdit, SCHEMA_FOLDER } from '@ferretry/std/yaml';
import { isMergeRule, isWithinList, type MergeRule, patchedValue } from './patch.ts';
import {
  ALREADY_HELD_ISSUE,
  BROKEN_UNDER_SET_ISSUE,
  type DocumentVerdict,
  DUPLICATE_ISSUE,
  firstStop,
  heldSet,
  judgeSet,
  refusedDocument,
  repeatedDocument,
  NOT_UTF8_ISSUE,
  UNREADABLE_ISSUE,
} from './write-all.ts';
import { configFirstLook, configFirstLookFile, takenUnasked } from './first-look.ts';
import { configWriteSetFile, type WriteSetJournal } from './write-set-journal.ts';
import { type ConfigFileMove, configFileMoves, type StampedConfigFile } from './state-change.ts';
import { announceEffectiveChanges, ConfigPreparations, type PreparationRun } from './prepare.ts';

/** The most a configuration file may hold; a larger one is not read, and keeps its last good version. */
export { CONFIG_FILE_MAX_BYTES };

/** How long an acknowledged write may take to land before the acknowledgement lapses. */
export const ACKNOWLEDGEMENT_TTL_MS = 10 * 60_000;

const PRIVATE_FILE_MODE = 0o600;

// ─── What callers see ─────────────────────────────────────────────────────────────────────────────────────────────

/** An edit held for the owner. The tighter version stays in effect until it is confirmed or discarded. */
export interface HeldConfigEdit {
  /** `<path>@<full etag>`: names ONE reviewed edit; confirm and discard compare it inside the write queue, so an edit nobody saw (even one whose etag shares a prefix) is never put into effect or dropped. */
  readonly id: string;
  readonly plugin: string;
  /** The file, relative to `config/`. */
  readonly path: string;
  readonly name?: string;
  readonly etag: string;
  /** Whether the held edit is the file's removal. */
  readonly removal: boolean;
  /** Plain sentences naming what widened. */
  readonly sentences: readonly string[];
}

/** A whole new text, or a patch of top-level keys (an `undefined` value removes the key). */
export type ConfigEdit = string | { readonly patch: Readonly<Record<string, unknown>> };

export interface ConfigWriteOptions {
  /** Whether the caller may put a loosening into effect in this same act (Gate proved it). Default: no. */
  readonly confirmedLoosening?: boolean;
  /** Asked only when the edit loosens and `confirmedLoosening` is not set: Gate's judge for a plugin's own write. */
  readonly judge?: (sentences: readonly string[], removal: boolean) => boolean;
  /** The etag the editor read; a file that moved since is refused `conflict`. */
  readonly ifMatch?: string;
  /**
   * Set by `ConfigPort.writeAsCaller` ONLY (built here from the kernel's own judge, never from anything a plugin passes):
   * asked once with the `${secret:NAME}` references an untrusted write adds, answers whether the AMBIENT call is the
   * owner. Absent, or false: they are held (NN2). It is never asked for an edit that adds none.
   */
  readonly judgeSecretAdds?: (sentences: readonly string[]) => boolean;
  /**
   * Set by `ConfigPort.writeAsCaller` ONLY, as `judgeSecretAdds` is: answers whether the ambient call is a PERSON. Asked
   * only when the def holds something for agents (`heldForAgents`) in this edit; anything but a clear yes (a ferret's
   * credential, a job, a standing that is gone) is an agent, so the edit is held.
   */
  readonly judgeCallerIsPerson?: () => boolean;
  /**
   * Set by the kernel's OWN owner routes only (`PUT /v1/config/file`, the plugin switch) after Gate admitted the call as a
   * person: Gate never admits a ferret to a route that changes a file. It is what `heldForAgents` takes as proof of a person
   * where the write carries no `judgeCallerIsPerson`. A write with neither is not proved, so it counts as a ferret's.
   */
  readonly byPerson?: true;
  /**
   * The plugin's OWN write (`kernel.config.write`): an edit that adds a `${secret:NAME}` reference is held for the
   * owner, and neither Gate's judge nor anything else confirms it (NN2). The owner's writer never sets it.
   */
  readonly byPlugin?: true;
  /**
   * An AGENT's write (`config_write`): as untrusted as a plugin's own, so an edit that adds a `${secret:NAME}` reference
   * is held for the owner and nothing confirms it (NN2). The owner's writer never sets it.
   */
  readonly byAgent?: true;
  /** A removal, or a write of `ConfigFilesWriter`: one that would be held is refused `would_hold`, with the file untouched and nothing held. */
  readonly refuseIfHeld?: true;
  /** A look: judged as this caller's write would be and always answered `would_hold` with every sentence (none: nothing loosens). Nothing is written. */
  readonly look?: true;
  /** A removal by the file's own plugin only (`ConfigPort.remove`): the caller made this very version itself a moment ago. */
  readonly takesBack?: true;
}

/** A write whose `${secret:NAME}` additions only the owner may make: a plugin's own, or an agent's. */
/** The part of a write's options that says who is calling: all `heldForAgents` reads. */
type CallerProof = Pick<ConfigWriteOptions, 'byAgent' | 'byPerson' | 'judgeCallerIsPerson'>;

const untrustedWrite = (writeOptions: Pick<ConfigWriteOptions, 'byPlugin' | 'byAgent'>): boolean =>
  writeOptions.byPlugin === true || writeOptions.byAgent === true;

type Checked = ReturnType<typeof checkConfigText>;

export type ConfigWriteRefusal =
  | ConfigRefusal
  | 'not_declared'
  | 'bad_name'
  | 'conflict'
  | 'not_a_mapping'
  | 'unreadable';

export type ConfigWriteResult =
  | {
      readonly kind: 'applied';
      readonly etag: string;
      readonly text: string;
      /** What the write loosened, when the caller confirmed it. */
      readonly loosened: readonly string[];
      /** An owner write that left another edit of the file held: its id and what it widens. */
      readonly stillHeld?: { readonly id: string; readonly sentences: readonly string[] };
    }
  | { readonly kind: 'held'; readonly etag: string; readonly id: string; readonly sentences: readonly string[] }
  | { readonly kind: 'refused'; readonly reason: ConfigWriteRefusal; readonly issues: readonly ConfigIssue[] }
  | {
      readonly kind: 'refused';
      readonly reason: 'would_hold';
      readonly issues: readonly ConfigIssue[];
      readonly sentences: readonly string[];
    };

export type ConfigRemoveResult =
  | { readonly kind: 'applied'; readonly loosened: readonly string[] }
  | { readonly kind: 'held'; readonly id: string; readonly sentences: readonly string[] }
  | { readonly kind: 'refused'; readonly reason: 'not_declared' | 'bad_name' | 'conflict' }
  | { readonly kind: 'refused'; readonly reason: 'unreadable'; readonly issues: readonly ConfigIssue[] }
  | { readonly kind: 'refused'; readonly reason: 'would_hold'; readonly sentences: readonly string[] };

export interface ConfigFileView {
  readonly path: string;
  readonly exists: boolean;
  readonly text: string | undefined;
  readonly etag: string;
  readonly state: ConfigEntryState;
  readonly issues: readonly ConfigIssue[];
}

export interface ConfigStatus {
  readonly files: readonly { readonly path: string; readonly plugin: string; readonly state: ConfigEntryState }[];
  readonly issues: readonly ConfigIssue[];
  readonly held: readonly HeldConfigEdit[];
}

export interface ConfigFilesOptions {
  /** The home, absolute; config is `<home>/config`. */
  readonly home: string;
  readonly defs: readonly ConfigDeclaration[];
  readonly fs: HostFs;
  readonly clock: Pick<Clock, 'nowMs' | 'after' | 'every'>;
  readonly log: Log;
  /** The binary's name, for the sentences that name a command. */
  readonly binary: string;
  /**
   * The key of every etag (`configEtagKey`, derived from the daemon's identity so it is the same after a restart);
   * absent, one that lives as long as this service (`ephemeralConfigEtagKey`): a restart then reads every etag afresh.
   */
  readonly etagKey?: Uint8Array;
  /** The kernel's state port, which must declare {@link acceptedConfigFile}; absent, one is made over `fs`. */
  readonly state?: StatePort;
  /** Where the checks the loads make are kept; absent, a fresh one. A test hands one in to see what is kept. */
  readonly checks?: ConfigCheckMemo;
  /** The plugins that are off without a line in `plugins.yaml` (`Manifest.startsOff`), told to every judgement (`LooseningPlace`). */
  readonly startsOff?: ReadonlySet<string>;
  /** The name a person reads for each plugin (`Manifest.title`), told to every judgement too. */
  readonly titles?: ReadonlyMap<string, string>;
  /**
   * Gate's judge of a plugin's OWN loosening write (`Admission.judgeConfigWrite`, read live, with the call's actor):
   * true puts it into effect. Absent or throwing: held for the owner.
   */
  readonly judge?: (input: {
    readonly plugin: string;
    readonly path: string;
    readonly removal: boolean;
    readonly sentences: readonly string[];
    readonly secretAdd?: true;
    /** The person's own save (`ConfigPort.writeAsOwner`): the judge may throw {@link PasskeyAsked} instead of holding it. */
    readonly ownSave?: true;
    readonly agentCall?: true;
  }) => boolean;
}

export interface ConfigFiles {
  /** The `ConfigPort` of one plugin: only its own declared defs, answering the last reload. */
  port(pluginId: string): ConfigPort;
  write(
    plugin: string,
    def: ConfigDef,
    name: string | undefined,
    edit: ConfigEdit,
    options?: ConfigWriteOptions,
  ): Promise<ConfigWriteResult>;
  /**
   * The owner's own patch, made to BOTH the version in effect and an edit held for the owner (`ConfigPort.writeAsOwner`);
   * a top-level key named in `within` merges into its mapping one level deep (`./patch.ts`).
   */
  writeAsOwner(
    plugin: string,
    def: ConfigDef,
    name: string | undefined,
    edit: { readonly patch: Readonly<Record<string, unknown>>; readonly within?: readonly string[] },
    options?: ConfigWriteOptions,
  ): Promise<ConfigWriteResult>;
  /** Removes a file. Removing what loosens (a budget, a rule) is held like any loosening edit. */
  remove(
    plugin: string,
    def: ConfigDef,
    name: string | undefined,
    options?: ConfigWriteOptions,
  ): Promise<ConfigRemoveResult>;
  /**
   * Several of one plugin's files as ONE act (`ConfigPort.writeAll`): all checked and judged first, then written
   * under an intent record ({@link configWriteSetFile}) whose removal is the commit. `judge` is asked per document with
   * its path, as `write` asks its own; `ifMatch` is each document's own.
   */
  writeAll(
    plugin: string,
    documents: readonly ConfigWriteAllDocument[],
    options?: Omit<ConfigWriteOptions, 'judge' | 'ifMatch' | 'refuseIfHeld'> & {
      readonly judge?: (path: string, sentences: readonly string[], removal: boolean) => boolean;
    },
  ): Promise<ConfigWriteAllOutcome>;
  /** One file as it is on disk, with its etag and state; absent, the schema's modeline is not invented. */
  read(plugin: string, def: ConfigDef, name?: string): Promise<ConfigFileView | undefined>;
  held(): readonly HeldConfigEdit[];
  /** Confirms ONE held edit by id; `false` when there is no such edit any more. */
  confirm(id: string): Promise<boolean>;
  /** Drops ONE held edit: the file goes back to the version in effect. Only ever tightens. */
  discard(id: string): Promise<boolean>;
  /**
   * The daemon says "this text of this file is mine" before its first load: when the disk then holds EXACTLY that text, it is
   * accepted as if the person had confirmed it (the ordinary record is written, with its plugin). A text that differs by a
   * byte is held as any unconfirmed edit. Used once, by a start that made a new home and wrote its `config/plugins.yaml`.
   */
  acknowledge(path: string, text: string): void;
  /** Scan, evaluate, remember. Boot calls it once before any plugin reads; the watcher calls it on a change. */
  reload(): Promise<void>;
  /**
   * Told every file of EVERY plugin that moved on disk or in state at a reload (`./state-change.ts`), with its plugin:
   * what the host publishes as `kernel.config-changed`. The first load is the baseline. Answers the cancel.
   */
  onStateChange(listener: (plugin: string, move: ConfigFileMove) => void): Cancel;
  status(): ConfigStatus;
  /** Watch the tree and reload when it changes (debounced). Answers the stop. */
  startWatching(events?: ConfigTreeEvents): () => void;
  /** Every folder of the tree as of now, root included: what a platform file-event hub watches (`ConfigTreeEvents`). */
  directories(): Promise<readonly string[]>;
  /** Writes every def's JSON Schema into `config/.schema/`, each only when it changed. */
  publishSchemas(): Promise<void>;
  /** The writer over every declared file, as Gate receives it (`kernel.configFiles`). */
  writer(): ConfigFilesWriter;
  /**
   * Every `${secret:NAME}` the plugin's OWN files name, as they are IN EFFECT (an edit held for the owner names
   * nothing yet): what `kernel.secrets` checks a name against.
   */
  secretReferences(plugin: string): ReadonlySet<string>;
  /**
   * The same references, counted only in the plugin's defs that are marked `credentialRecords`: the owner-written
   * secrets of its credential records, which a provider acting for it (the Vault) may count as its own.
   */
  credentialRecordReferences(plugin: string): ReadonlySet<string>;
}

/** Located issues as the contract says them: where, what and the fix, never a value. */
const writeIssues = (issues: readonly ConfigIssue[]): ConfigWriteIssue[] =>
  issues.map(issue => ({
    path: issue.path,
    ...(issue.line === undefined ? {} : { line: issue.line }),
    ...(issue.column === undefined ? {} : { column: issue.column }),
    message: issue.message,
    fix: issue.fix,
  }));

/** A write result as the contract says it: never thrown, `conflict` on its own. */
function writeOutcome(result: ConfigWriteResult): ConfigWriteOutcome {
  if (result.kind === 'applied')
    return {
      kind: 'written',
      etag: result.etag,
      loosened: result.loosened,
      ...(result.stillHeld === undefined ? {} : { stillHeld: result.stillHeld }),
    };
  if (result.kind === 'held') return { kind: 'held', etag: result.etag, id: result.id, sentences: result.sentences };
  if (result.reason === 'conflict') return { kind: 'conflict' };
  if (result.reason === 'would_hold')
    return { kind: 'refused', reason: 'would_hold', issues: [], sentences: result.sentences };
  return { kind: 'refused', reason: contractReason(result.reason), issues: writeIssues(result.issues) };
}

/**
 * A single write's refusal reason as the contract names it. `ConfigWriteOutcome` has no `unreadable` (only a set's
 * outcome does, and the contract is not widened here), so an unreadable target is said as `yaml` — the file is not text
 * the kernel reads — and its sentence rides in `issues`, the same one a set's refusal carries.
 */
const contractReason = (
  reason: Exclude<ConfigWriteRefusal, 'conflict'>,
): 'yaml' | 'raw_secret' | 'schema' | 'not_declared' | 'bad_name' | 'not_a_mapping' =>
  reason === 'unreadable' ? 'yaml' : reason;

/** An entry's state as the contract names it. */
function statusOf(evaluated: EvaluatedConfig | undefined): ConfigFileStatus {
  if (evaluated === undefined) return { state: 'absent', inEffect: false, sentences: [] };
  const inEffect = evaluated.inEffect !== undefined;
  switch (evaluated.state) {
    case 'ok':
      return { state: 'valid', inEffect, sentences: [] };
    case 'pending':
      return { state: 'held', inEffect, sentences: evaluated.held?.sentences ?? [] };
    case 'invalid':
      return { state: 'invalid', inEffect, sentences: evaluated.issues.map(issue => issue.message) };
    default:
      return { state: 'absent', inEffect, sentences: [] };
  }
}

// ─── Internals ────────────────────────────────────────────────────────────────────────────────────────────────────

interface Slot {
  readonly declaration: ConfigDeclaration;
  readonly path: string;
  readonly name: string | undefined;
}

interface Settled {
  readonly slot: Slot;
  readonly evaluated: EvaluatedConfig;
  readonly diskText: string | undefined;
  readonly diskEtag: string;
}

const idOf = (path: string, etag: string): string => `${path}@${etag}`;

const issueKey = (issue: ConfigIssue): string =>
  `${issue.path}\u0000${String(issue.line)}\u0000${String(issue.column)}\u0000${issue.message}`;

const duration = (ms: number): Duration => milliseconds(ms);

export function createConfigFiles(options: ConfigFilesOptions): ConfigFiles {
  const { home, fs, log, binary } = options;
  assertNoSharedPaths(options.defs);
  assertDistinctSchemaNames(options.defs);
  const root = `${home}/config`;
  const state: StatePort =
    options.state ?? createStatePort({ home, pluginId: 'kernel', files: [acceptedConfigFile], fs });
  const declarations = [...options.defs];
  /** Every etag this service makes or compares: keyed, so no reader can test a guess at a hidden value (`./etag.ts`). */
  const digest = configEtagger(options.etagKey ?? ephemeralConfigEtagKey());
  /** The write-set intent record's own port (the kernel's state folder): only this service reads or writes it. */
  const journalState: StatePort = createStatePort({ home, pluginId: 'kernel', files: [configWriteSetFile], fs });
  const firstLook = configFirstLook(
    createStatePort({ home, pluginId: 'kernel', files: [configFirstLookFile], fs }),
    log,
  );
  /** Said once per damaged record, not on every load. */
  let journalDamageSaid = false;

  const turns = new ConfigFileTurns();
  const serial = turns.serial;

  let settled = new Map<string, Settled>();
  let loaded = false;
  let reported = new Set<string>();
  let issues: readonly ConfigIssue[] = [];
  const listeners = new Map<ConfigDef, Set<() => void>>();
  const preparations = new ConfigPreparations(options.clock, log);
  /** `ConfigPort.watchState`'s listeners, by def: a file of that def moved on disk or in state. */
  const stateListeners = new Map<ConfigDef, Set<(change: ConfigStateChange) => void>>();
  /** The host's feed of every move, for the `kernel.config-changed` bus event. */
  const moveListeners = new Set<(plugin: string, move: ConfigFileMove) => void>();
  /** Texts about to be written on the owner's behalf: consumed by the first load that finds exactly those bytes. */
  const acknowledged = new Map<string, { readonly etag: string; readonly text: string; readonly at: number }>();
  const acknowledgedRemovals = new Map<string, number>();

  /**
   * The checks the last load made ({@link ConfigCheckMemo}). The check is pure in the definition, the path and the
   * text, and every load evaluates every file — its accepted text and its disk text, which are most often the same —
   * so without this one read, write or reload of any file parsed every declared file twice: seconds once a few of them
   * are near the size cap. Only a load keeps a check, and only for a file it settled: a write that is refused leaves
   * nothing here (an agent writing a refused text under a new name each call once grew this without end).
   */
  const checks: ConfigCheckMemo = options.checks ?? createConfigCheckMemo();
  /**
   * The checks of the texts the write in progress is about to put on disk, handed to the load that follows it so that
   * load does not parse them again. Only texts that passed their check, at most two (the owner's patch of a held file
   * writes the version in effect and the held one), and emptied by that load whatever happens.
   */
  let landing: readonly { readonly path: string; readonly digest: string; readonly checked: Checked }[] = [];
  /** A check outside a load: one the last load kept answers, and nothing new is kept. */
  const check = (def: ConfigDef, path: string, text: string): Checked =>
    checks.get(path, digest(text)) ?? checkConfigText(def, path, text, binary);
  /**
   * The check of a text about to be PUT ON DISK (CFG-LEAK-W): the check above, then the two rules of a write — the read
   * mask is never written back (W0), and no raw secret is given to a flag that `prior` does not already give (W). `prior`
   * is the text on disk before this write, or the version in effect for the patch of a held file; `undefined` for none.
   * Called at exactly the four places a text lands (`writeLocked`, the two versions of a held-file patch, and a set's
   * `planDocument`), never by a reload, `confirm`, `discard` or a roll-back: a file that already holds either keeps
   * loading, and the check memo stays "the reload's check".
   */
  const judgeWrite = (def: ConfigDef, path: string, text: string, prior: string | undefined): Checked => {
    const checked = check(def, path, text);
    if (!checked.ok) return checked;
    return (
      writeRefusal(path, text, checked.written, prior, binary) ?? refusedByDef(def, path, checked, prior) ?? checked
    );
  };
  /** What the def itself refuses to see newly written (`ConfigDef.refuses`): one issue per sentence, never a throw. */
  const refusedByDef = (
    def: ConfigDef,
    path: string,
    checked: Checked & { ok: true },
    prior: string | undefined,
  ): Checked | undefined => {
    if (def.refuses === undefined) return undefined;
    try {
      const was = prior === undefined ? undefined : check(def, path, prior);
      // A text on disk that does not check has no value: what is IN EFFECT is the "before" then, so repairing a broken file that has
      // always held the key is no new key.
      const before = was?.ok === true ? was.value : settled.get(path)?.evaluated.value;
      const found = def.refuses(before, checked.value, configNameOf(path));
      if (found.length === 0) return undefined;
      return {
        ok: false,
        reason: 'schema',
        issues: found.map(note => ({
          path,
          severity: 'error' as const,
          message: typeof note === 'string' ? note : note.message,
          fix: typeof note === 'string' ? 'save it without this key' : note.fix,
        })),
      };
    } catch {
      // A rule that stops working must not do so silently: the save goes on unjudged by it, and this says so.
      log.warn(`config ${path}: the def's \`refuses\` failed; this save was not judged by it`);
      return undefined;
    }
  };
  /** A check inside a load: kept, since this load settles the file. */
  const checkInLoad = (def: ConfigDef, path: string, text: string): Checked => {
    const key = digest(text);
    const checked =
      checks.get(path, key) ??
      landing.find(item => item.path === path && item.digest === key)?.checked ??
      checkConfigText(def, path, text, binary);
    checks.keep(path, key, checked);
    return checked;
  };

  // ── slots ────────────────────────────────────────────────────────────────────────────────────────────────────────

  const declared = (plugin: string, def: ConfigDef): ConfigDeclaration | undefined =>
    declarations.find(item => item.plugin === plugin && item.def === def);

  const slotFor = (declaration: ConfigDeclaration, name: string | undefined): Slot | undefined => {
    const { def } = declaration;
    if (def.shape === 'file') return name === undefined ? { declaration, path: def.file, name: undefined } : undefined;
    if (name === undefined || !def.name.test(name)) return undefined;
    return { declaration, path: `${def.collection}/${name}${CONFIG_EXTENSION}`, name };
  };

  /** The stored record for a path, whoever it was accepted for; `undefined` when there is none or it cannot be read. */
  const readStored = async (path: string) => {
    const read = await state.read(acceptedConfigFile, acceptedName(path));
    return read.ok ? read.value : undefined;
  };

  /** What was accepted for THIS plugin at this path: a record of another plugin, or of none, is nothing. */
  const acceptedFor = (plugin: string, stored: Awaited<ReturnType<typeof readStored>>): AcceptedConfig | undefined =>
    stored?.plugin === plugin ? { etag: stored.etag, text: stored.text } : undefined;

  const writeAccepted = async (plugin: string, path: string, accepted: AcceptedConfig | undefined): Promise<void> => {
    const name = acceptedName(path);
    if (accepted === undefined) return await state.remove(acceptedConfigFile, name);
    const record = { etag: accepted.etag, text: accepted.text, plugin };
    try {
      await state.write(acceptedConfigFile, record, name);
    } catch (error) {
      if (!(error instanceof StoreDamagedError)) throw error;
      // The record is the daemon's own; one that cannot be read means nothing accepted, so it is replaced.
      await state.remove(acceptedConfigFile, name);
      await state.write(acceptedConfigFile, record, name);
    }
  };

  /**
   * The hold on programs has NO first-start rule: the build before wrote an accepted record for every file it had in effect
   * (at every load, whoever wrote the file), so after an update every program in use still has a record with its own etag and
   * stays in effect with no press. A file with NO record (written while no daemon ran, or the records are gone) is judged as
   * new and waits, with its sentence, whoever wrote it. The names are said once in the log, as a record of what waited.
   */
  const lostRecordSaid = new Set<string>();
  const readDisk = async (path: string): Promise<DiskState> => await readConfigDisk(fs, `${root}/${path}`);

  /** Every slot there is: each declared file, each collection item on disk, and each accepted item whose file is gone. */
  const gatherSlots = async (extra: ConfigIssue[]): Promise<readonly Slot[]> => {
    const acceptedPaths = (await state.list(acceptedConfigFile)).map(pathOfAcceptedName);
    const slots: Slot[] = [];
    for (const declaration of declarations) {
      const { def } = declaration;
      if (def.shape === 'file') {
        slots.push({ declaration, path: def.file, name: undefined });
        continue;
      }
      const names = new Set<string>();
      for (const entry of await fs.list(`${root}/${def.collection}`)) {
        if (entry.name.startsWith('.') || entry.directory) continue;
        if (!entry.name.endsWith(CONFIG_EXTENSION)) continue;
        const name = entry.name.slice(0, -CONFIG_EXTENSION.length);
        if (def.name.test(name)) names.add(name);
        else
          extra.push({
            path: `${def.collection}/${entry.name}`,
            severity: 'warning',
            message: `"${name}" is not a name ${declaration.plugin} reads here`,
            fix: 'rename the file, or move it out of the config folder',
          });
      }
      for (const path of acceptedPaths) {
        const rest = path.startsWith(`${def.collection}/`) ? path.slice(def.collection.length + 1) : undefined;
        if (rest?.endsWith(CONFIG_EXTENSION) !== true) continue;
        const name = rest.slice(0, -CONFIG_EXTENSION.length);
        if (!name.includes('/') && def.name.test(name)) names.add(name);
      }
      for (const name of [...names].toSorted())
        slots.push({ declaration, path: `${def.collection}/${name}${CONFIG_EXTENSION}`, name });
    }
    return slots;
  };

  /** A `.yaml` file at the top of `config/` that no plugin declared: said once, never read. */
  const strayFiles = async (): Promise<readonly ConfigIssue[]> => {
    const claimed = new Set(declarations.map(({ def }) => claimOf(def).split('/')[0]));
    const found: ConfigIssue[] = [];
    for (const entry of await fs.list(root)) {
      if (entry.name.startsWith('.') || claimed.has(entry.name) || entry.directory) continue;
      if (entry.name.endsWith(CONFIG_EXTENSION))
        found.push({
          path: entry.name,
          severity: 'warning',
          message: 'no plugin reads this file',
          fix: 'check its name, or move it out of the config folder',
        });
    }
    return found;
  };

  const report = (all: readonly ConfigIssue[], held: readonly HeldConfigEdit[]): void => {
    const seen = new Set<string>();
    for (const issue of all) {
      const key = issueKey(issue);
      seen.add(key);
      if (!reported.has(key))
        log[issue.severity === 'error' ? 'warn' : 'info'](
          `config ${issue.path}${issue.line === undefined ? '' : `:${issue.line}`}: ${issue.message}`,
        );
    }
    for (const edit of held) {
      const key = `held\u0000${edit.id}`;
      seen.add(key);
      if (!reported.has(key))
        log.info(`config ${edit.path}: an edit is held for the owner (${edit.sentences.join('; ')})`);
    }
    reported = seen;
  };

  const heldOf = (all: ReadonlyMap<string, Settled>): readonly HeldConfigEdit[] =>
    [...all.values()].flatMap(({ slot, evaluated }) =>
      evaluated.held === undefined
        ? []
        : [
            {
              id: idOf(slot.path, evaluated.held.etag),
              plugin: slot.declaration.plugin,
              path: slot.path,
              ...(slot.name === undefined ? {} : { name: slot.name }),
              etag: evaluated.held.etag,
              removal: evaluated.held.removal === true,
              sentences: evaluated.held.sentences,
            },
          ],
    );

  // ── load ─────────────────────────────────────────────────────────────────────────────────────────────────────────

  const load = async (withFingerprint = false): Promise<void> => {
    const preparation = loaded ? preparations.begin() : undefined;
    try {
      // Fingerprinting is reload IO too, including the first explicit reload after a write established the baseline.
      // An unreadable tree must still load each file on its own; the watcher reports its own fingerprint failures.
      if (withFingerprint) bootFingerprint ??= await fingerprint().catch(() => UNKNOWN_BOOT_FINGERPRINT);
      await loadAll(preparation);
    } finally {
      preparation?.end();
      landing = [];
    }
  };

  /**
   * Puts every file of a write set and its accepted record back as they were before the set (`journal`), then removes
   * the record. Idempotent: run again after a stop part-way through, it writes the same texts and records.
   */
  const rollBack = async (journal: WriteSetJournal): Promise<readonly string[]> => {
    // A file is put back only while it still holds what the set wrote (or already its prior): one the owner changed
    // since is theirs, and is left as it is.
    const kept: string[] = [];
    const putBack: (typeof journal.documents)[number][] = [];
    for (const document of journal.documents) {
      const absolute = `${root}/${document.path}`;
      const current = await fs.readText(absolute).catch(() => undefined);
      const now = current === undefined ? null : digest(current);
      const before = document.prior === null ? null : digest(document.prior);
      if (now !== document.written && now !== before) {
        kept.push(document.path);
        continue;
      }
      putBack.push(document);
      if (document.prior === null) await fs.remove(absolute);
      else await fs.writeAtomic(absolute, document.prior, PRIVATE_FILE_MODE);
    }
    for (const document of putBack) {
      const name = acceptedName(document.path);
      if (document.accepted === null) await state.remove(acceptedConfigFile, name);
      else await state.write(acceptedConfigFile, document.accepted, name);
    }
    await journalState.remove(configWriteSetFile);
    return kept;
  };

  /**
   * A write set the daemon stopped in the middle of (its intent record is still there): put back whole before this
   * load evaluates anything, so the last good version of every one of its files is in effect and none of the set is.
   */
  const recoverWriteSet = async (): Promise<void> => {
    const read = await journalState.read(configWriteSetFile);
    if (!read.ok) {
      if (!journalDamageSaid)
        log.warn(
          `config: an interrupted write set cannot be read, so its files are judged as they are (${read.error.reason})`,
        );
      journalDamageSaid = true;
      return;
    }
    journalDamageSaid = false;
    if (read.value === undefined) return;
    const kept = await rollBack(read.value);
    log.warn(
      `config: a write set of ${read.value.documents.length} file(s) for ${read.value.plugin} did not finish; ${String(read.value.documents.length - kept.length)} of them were put back as they were` +
        (kept.length === 0 ? '' : `, and ${String(kept.length)} changed since were left as they are`),
    );
  };

  /** Where a file is judged (`LooseningPlace`): its name, and the names of the files among `paths`. */
  const placeOf = (slot: Slot, paths: readonly string[]): LooseningPlace => ({
    ...(slot.name === undefined ? {} : { name: slot.name }),
    startsOff: plugin => options.startsOff?.has(plugin) === true,
    titleOf: plugin => options.titles?.get(plugin),
    names: collection =>
      paths.flatMap(path =>
        path.startsWith(`${collection}/`) && !path.slice(collection.length + 1).includes('/')
          ? [configNameOf(path)]
          : [],
      ),
  });
  /** The same for a write: the files of the last load. */
  const placeNow = (slot: Slot): LooseningPlace => placeOf(slot, [...settled.keys()]);

  const loadAll = async (preparation?: PreparationRun): Promise<void> => {
    await recoverWriteSet();
    const extra: ConfigIssue[] = [];
    const slots = await gatherSlots(extra);
    const unrecorded = new Map<string, string[]>();
    const paths = slots.map(slot => slot.path);
    const now = options.clock.nowMs();
    const next = new Map<string, Settled>();
    const looking = await firstLook.begins();
    /** An earlier build's silent yes to a first file (`./first-look.ts`). */
    const unasked = (slot: Slot, disk: DiskState, text: string): boolean => {
      const { def } = slot.declaration;
      const asked = (each: string): boolean | undefined => {
        const read = checkInLoad(def, slot.path, each);
        return read.ok ? takenUnasked(def, read.value, placeOf(slot, paths)) : undefined;
      };
      return asked(text) === true && firstLook.drops(disk, asked);
    };
    for (const slot of slots) {
      const disk = await readDisk(slot.path);
      const plugin = slot.declaration.plugin;
      const stored = await readStored(slot.path);
      const mine = acceptedFor(plugin, stored);
      let accepted = looking && mine !== undefined && unasked(slot, disk, mine.text) ? undefined : mine;
      const ack = acknowledged.get(slot.path);
      if (ack !== undefined) {
        if (disk.kind === 'text' && digest(disk.text) === ack.etag) {
          accepted = { etag: ack.etag, text: ack.text };
          acknowledged.delete(slot.path);
        } else if (now - ack.at > ACKNOWLEDGEMENT_TTL_MS) acknowledged.delete(slot.path);
      }
      const removalAt = acknowledgedRemovals.get(slot.path);
      if (removalAt !== undefined) {
        if (disk.kind === 'absent') {
          accepted = undefined;
          acknowledgedRemovals.delete(slot.path);
        } else if (now - removalAt > ACKNOWLEDGEMENT_TTL_MS) acknowledgedRemovals.delete(slot.path);
      }
      const evaluated = evaluateConfig({
        def: slot.declaration.def,
        path: slot.path,
        disk,
        accepted,
        digest,
        binary,
        place: placeOf(slot, paths),
        check: text => checkInLoad(slot.declaration.def, slot.path, text),
      });
      if (
        mine === undefined &&
        disk.kind === 'text' &&
        evaluated.state === 'pending' &&
        (slot.declaration.def as { heldForAgents?: unknown }).heldForAgents !== undefined
      )
        unrecorded.set(claimOf(slot.declaration.def), [
          ...(unrecorded.get(claimOf(slot.declaration.def)) ?? []),
          slot.path,
        ]);
      // Compared with this plugin's own record, so another plugin's record is never removed by a load that accepts nothing.
      if (JSON.stringify(evaluated.accepted) !== JSON.stringify(mine))
        await writeAccepted(plugin, slot.path, evaluated.accepted);
      const diskText = disk.kind === 'text' ? disk.text : undefined;
      next.set(slot.path, {
        slot,
        evaluated,
        diskText,
        diskEtag: diskText === undefined ? ABSENT_CONFIG_ETAG : digest(diskText),
      });
    }
    for (const [claim, names] of unrecorded) {
      const said = `${claim}:${names.join(',')}`;
      if (lostRecordSaid.has(said)) continue;
      lostRecordSaid.add(said);
      log.warn(
        `config: ${String(names.length)} file(s) for ${claim} have no accepted record (new since the daemon last accepted anything, or the record store was lost or cleared), so they wait for the owner: ${names.join(', ')}`,
      );
    }
    if (looking) await firstLook.ends();
    const previous = settled;
    const wasLoaded = loaded;
    const prepared = preparation?.change(previous, next);
    if (prepared !== undefined) await prepared;
    settled = next;
    loaded = true;
    // Only the files that are there keep their checks: one removed (or never written) is forgotten.
    checks.keepOnly(next);
    // Policy revocation must share the effective snapshot's synchronous turn, before diagnostic IO can yield.
    if (wasLoaded) announce(previous, next);
    preparation?.end();
    const held = heldOf(next);
    // A folder that cannot be listed is a warning, not a failed load: the settled files above are already in effect, and
    // the listeners (the Gate's `policyChanged` among them) have already heard what moved.
    const strays = await strayFiles().catch((error: unknown): readonly ConfigIssue[] => [
      {
        path: '.',
        severity: 'warning',
        message: `the config folder could not be listed for files no plugin reads: ${error instanceof Error ? error.message : String(error)}`,
        fix: 'check that the config folder can be read',
      },
    ]);
    issues = [...[...next.values()].flatMap(item => item.evaluated.issues), ...extra, ...strays];
    report(issues, held);
  };

  const announce = (before: ReadonlyMap<string, Settled>, after: ReadonlyMap<string, Settled>): void => {
    announceEffectiveChanges(before, after, listeners, log);
    announceMoves(before, after);
  };

  /** Where each file stands at a load, for `./state-change.ts`: its state as the contract names it, its disk etag. */
  const stampsOf = (all: ReadonlyMap<string, Settled>): ReadonlyMap<string, StampedConfigFile> =>
    new Map(
      [...all].map(([path, { slot, evaluated, diskEtag }]) => [
        path,
        {
          ...(slot.name === undefined ? {} : { name: slot.name }),
          stamp: {
            state: statusOf(evaluated).state,
            etag: diskEtag,
            ...(evaluated.held?.removal === true ? { removal: evaluated.held.etag } : {}),
          },
        },
      ]),
    );

  /** `watchState` and the host's feed: every file that moved on disk or in state, told once, after the load. */
  const announceMoves = (before: ReadonlyMap<string, Settled>, after: ReadonlyMap<string, Settled>): void => {
    for (const move of configFileMoves(stampsOf(before), stampsOf(after))) {
      const declaration = (after.get(move.path) ?? before.get(move.path))?.slot.declaration as ConfigDeclaration;
      const told = [
        ...[...(stateListeners.get(declaration.def) ?? [])].map(listener => () => listener(move.change)),
        ...[...moveListeners].map(listener => () => listener(declaration.plugin, move)),
      ];
      for (const tell of told) {
        try {
          tell();
        } catch (error) {
          log.warn(`a config listener failed: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
    }
  };

  // ── reading ──────────────────────────────────────────────────────────────────────────────────────────────────────

  const port = (pluginId: string): ConfigPort => {
    const own = (def: ConfigFileDef<any> | ConfigCollectionDef<any>): void => {
      if (declared(pluginId, def as ConfigDef) === undefined)
        throw new Error(`${pluginId} did not declare that config file`);
    };
    return {
      withFile: turns.reader(own, () => settled),
      file<Shape>(def: ConfigFileDef<Shape>): Shape | undefined {
        own(def);
        // The settled value is authority (including secret references), never a plugin's mutable object.
        return structuredClone(settled.get(def.file)?.evaluated.value) as Shape | undefined;
      },
      collection<Shape>(def: ConfigCollectionDef<Shape>): ReadonlyMap<string, Shape> {
        own(def);
        const found = new Map<string, Shape>();
        for (const { slot, evaluated } of settled.values()) {
          if (slot.declaration.def === def && slot.name !== undefined && evaluated.value !== undefined)
            found.set(slot.name, structuredClone(evaluated.value) as Shape);
        }
        return new Map([...found].toSorted(([a], [b]) => a.localeCompare(b)));
      },
      watch(def, listener): Cancel {
        own(def);
        const set = listeners.get(def) ?? new Set<() => void>();
        listeners.set(def, set);
        set.add(listener);
        return () => void set.delete(listener);
      },
      prepare(def, hooks): Cancel {
        own(def);
        return preparations.subscribe(def, hooks);
      },
      watchState(def, listener): Cancel {
        own(def);
        const set = stateListeners.get(def as ConfigDef) ?? new Set<(change: ConfigStateChange) => void>();
        stateListeners.set(def as ConfigDef, set);
        // Each subscription its own entry, so one listener handed in twice is cancelled one at a time.
        const entry = (change: ConfigStateChange): void => listener(change);
        set.add(entry);
        return () => void set.delete(entry);
      },
      names(def): readonly string[] | undefined {
        own(def);
        const declaration = declared(pluginId, def as ConfigDef);
        if (!loaded) return undefined;
        return [...settled.values()].flatMap(({ slot, evaluated }) =>
          slot.declaration === declaration && slot.name !== undefined && statusOf(evaluated).state !== 'absent'
            ? [slot.name]
            : [],
        );
      },
      fileState(def, name): ConfigFileStatus {
        own(def);
        const declaration = declared(pluginId, def as ConfigDef) as ConfigDeclaration;
        const slot = slotFor(declaration, name);
        return statusOf(slot === undefined ? undefined : settled.get(slot.path)?.evaluated);
      },
      // The etag only (`read` below carries the text and the issues, which a plugin is never handed). Its own def, an
      // existing slot: the same two refusals every other member makes.
      etag: async (def, name): Promise<string> => {
        own(def);
        const declaration = declared(pluginId, def as ConfigDef) as ConfigDeclaration;
        const slot = slotFor(declaration, name);
        if (slot === undefined) throw new Error(`${pluginId} has no config file of that name`);
        // A full reload per ask is O(every config file), so a caller that asks once per file went quadratic. The disk is
        // read for THIS file only, and when its etag is the one the last load settled it is the answer a reload would
        // give (the same read, the same digest); anything else — a file that moved, one never loaded — takes the reload.
        const disk = await readDisk(slot.path);
        const onDisk = disk.kind === 'text' ? digest(disk.text) : ABSENT_CONFIG_ETAG;
        if (loaded && settled.get(slot.path)?.diskEtag === onDisk) return onDisk;
        return (await read(pluginId, def as ConfigDef, name))?.etag ?? ABSENT_CONFIG_ETAG;
      },
      // A plugin's own write takes the one writer; a loosening goes into effect only on Gate's judge, else it is held.
      write: async (def, name, edit, writeOptions = {}): Promise<ConfigWriteOutcome> =>
        writeOutcome(
          await write(pluginId, def as ConfigDef, name, edit, {
            byPlugin: true,
            judge: ownJudge(pluginId, () => pathOf(pluginId, def as ConfigDef, name)),
            judgeCallerIsPerson: personJudge(pluginId, () => pathOf(pluginId, def as ConfigDef, name)),
            ...(writeOptions.ifMatch === undefined ? {} : { ifMatch: writeOptions.ifMatch }),
          }),
        ),
      // As `write`, except that the secret references the edit adds go into effect when the ambient call is the owner.
      // Nothing the plugin passes is read for that: the options carry `ifMatch` alone.
      // A whole text over a held edit that still loosens is held whole (`writeLocked`). A patch of a file with an edit held is made to BOTH versions (the
      // version in effect and the held one), so it never puts the held edit into effect nor discards it.
      writeAsCaller: async (def, name, edit, writeOptions = {}): Promise<ConfigWriteOutcome> => {
        const callerOptions: ConfigWriteOptions = {
          byPlugin: true,
          judge: ownJudge(pluginId, () => pathOf(pluginId, def as ConfigDef, name)),
          judgeSecretAdds: ownerJudge(pluginId, () => pathOf(pluginId, def as ConfigDef, name)),
          judgeCallerIsPerson: personJudge(pluginId, () => pathOf(pluginId, def as ConfigDef, name)),
          ...(writeOptions.ifMatch === undefined ? {} : { ifMatch: writeOptions.ifMatch }),
        };
        return writeOutcome(
          typeof edit === 'string'
            ? await write(pluginId, def as ConfigDef, name, edit, callerOptions)
            : await writeAsCallerPatch(pluginId, def as ConfigDef, name, { patch: edit.patch }, callerOptions),
        );
      },
      writeAsOwner: async (def, name, edit, writeOptions = {}): Promise<ConfigWriteOutcome> =>
        writeOutcome(
          await writeAsOwner(pluginId, def as ConfigDef, name, edit, {
            byPlugin: true,
            judge: ownJudge(pluginId, () => pathOf(pluginId, def as ConfigDef, name), true),
            judgeCallerIsPerson: personJudge(pluginId, () => pathOf(pluginId, def as ConfigDef, name)),
            ...(writeOptions.ifMatch === undefined ? {} : { ifMatch: writeOptions.ifMatch }),
          }),
        ),
      remove: async (def, name, writeOptions = {}): Promise<ConfigWriteOutcome> =>
        await removeOutcome(pluginId, def as ConfigDef, name, {
          judge: ownJudge(pluginId, () => pathOf(pluginId, def as ConfigDef, name)),
          judgeCallerIsPerson: personJudge(pluginId, () => pathOf(pluginId, def as ConfigDef, name)),
          ...(writeOptions.ifMatch === undefined ? {} : { ifMatch: writeOptions.ifMatch }),
          ...(writeOptions.refuseIfHeld === true ? { refuseIfHeld: true as const } : {}),
          ...(writeOptions.takesBack === true ? { takesBack: true as const } : {}),
        }),
      // The same judge as a single write, asked per document with that document's own path.
      writeAll: async documents =>
        await writeAll(pluginId, documents, {
          byPlugin: true,
          judgeCallerIsPerson: personJudge(pluginId, () =>
            documents.map(item => claimOf(item.def as ConfigDef)).join(','),
          ),
          judge: (path, sentences, removal) => ownJudge(pluginId, () => path)(sentences, removal),
        }),
    };
  };

  const read = async (plugin: string, def: ConfigDef, name?: string): Promise<ConfigFileView | undefined> => {
    const declaration = declared(plugin, def);
    const slot = declaration === undefined ? undefined : slotFor(declaration, name);
    if (slot === undefined) return undefined;
    return await serial(async () => {
      await load();
      const found = settled.get(slot.path);
      return {
        path: slot.path,
        exists: found?.diskText !== undefined,
        text: found?.diskText,
        etag: found?.diskEtag ?? ABSENT_CONFIG_ETAG,
        state: found?.evaluated.state ?? 'absent',
        issues: found?.evaluated.issues ?? [],
      };
    });
  };

  // ── writing ──────────────────────────────────────────────────────────────────────────────────────────────────────

  const acknowledge = (path: string, text: string): void => {
    acknowledged.set(path, { etag: digest(text), text, at: options.clock.nowMs() });
  };

  /**
   * The text a patch makes of the file: only the changed keys are rewritten, so comments and order survive. `within`
   * names the top-level keys whose mapping the patch merges into one level deep (`./patch.ts`); none, for every
   * caller but the owner's `writeAsOwner`.
   */
  const patched = (
    slot: Slot,
    existing: string | undefined,
    patch: Readonly<Record<string, unknown>>,
    merge?: MergeRule,
  ): string | undefined => {
    const { def } = slot.declaration;
    // One parse: a file that does not parse is replaced whole, and the edit is told so rather than parsing it again.
    const { read, base } = readConfigTextToEdit(existing ?? '');
    const written = read.ok ? read.read.value : {};
    if (typeof written !== 'object' || written === null || Array.isArray(written)) return undefined;
    const meaning = def.schema.safeParse(written);
    const current = (meaning.success ? meaning.data : written) as Record<string, unknown>;
    const target = patchedValue(
      current,
      patch,
      merge?.within,
      written as Record<string, unknown>,
      merge?.deep === true,
    );
    try {
      return editConfigText(existing === undefined ? undefined : base, target, current, schemaModeline(def, slot.path));
    } catch {
      // A text the editor cannot write (aliases nested past every bound): it cannot carry the patch, as a list cannot. The
      // error is not repeated: it may quote the file.
      log.warn(`config ${slot.path}: its text could not be edited, so it was left as it is`);
      return undefined;
    }
  };

  const askJudge = (writeOptions: ConfigWriteOptions, sentences: readonly string[], removal: boolean): boolean => {
    try {
      return writeOptions.judge?.(sentences, removal) === true;
    } catch (error) {
      // The passkey is asked for before anything is written, never swallowed into a hold.
      if (error instanceof PasskeyAsked) throw error;
      return false;
    }
  };

  /** Whether the ambient call is the owner, for the secret references an edit adds; false on anything but a clear yes. */
  const askSecretAdds = (writeOptions: ConfigWriteOptions, sentences: readonly string[]): boolean => {
    try {
      return writeOptions.judgeSecretAdds?.(sentences) === true;
    } catch {
      return false;
    }
  };

  /** The judge of the secret references a `writeAsCaller` adds: the ambient call decides, at the moment it is asked. */
  const ownerJudge =
    (plugin: string, path: () => string) =>
    (sentences: readonly string[]): boolean =>
      options.judge?.({ plugin, path: path(), removal: false, sentences, secretAdd: true }) === true;

  /**
   * What a disk text that is NOT the version in effect (an edit held for the owner) names: its parsed value when it
   * checks, and its raw text besides, so a reference that does not parse is still counted. Only ever used to keep a
   * reference out of the owner's yes, so counting more is the fail-closed side.
   */
  const heldDiskReferences = (def: ConfigDef, slot: Slot, text: string): readonly unknown[] => {
    const read = check(def, slot.path, text);
    return read.ok ? [read.value, text] : [text];
  };

  /** The judge of who calls, for a def's `heldForAgents`: no passkey, only whether the ambient call is a person. */
  const personJudge = (plugin: string, path: () => string) => (): boolean =>
    options.judge?.({ plugin, path: path(), removal: false, sentences: [], agentCall: true }) === true;

  /**
   * What a def holds for an AGENT (`heldForAgents`) in this edit. Asked, always, of a write by an agent's credential
   * (`byAgent`) and of a whole text over a file with something waiting (`always`); of a plugin's `writeAsCaller` only when
   * the ambient call is not a person (a ferret's own credential through the plugin's route, a job, anything undetermined).
   * Never of the owner's own write or of a plugin's write that carries no caller. The caller is asked only when the def has
   * something to say, so every other def is judged as before.
   */
  const heldForAgentsOf = (
    def: ConfigDef,
    path: string,
    before: unknown,
    after: unknown,
    writeOptions: CallerProof,
    always: boolean,
  ): readonly string[] => {
    const sentences = heldForAgentsSentences(def, path, before, after);
    if (sentences.length === 0) return [];
    if (always || writeOptions.byAgent === true) return sentences;
    if (writeOptions.byPerson === true) return [];
    // A caller that is not PROVED to be a person counts as a ferret: no proof, no pass.
    if (writeOptions.judgeCallerIsPerson === undefined) return sentences;
    try {
      return writeOptions.judgeCallerIsPerson() === true ? [] : sentences;
    } catch {
      return sentences;
    }
  };

  /** A plugin's own write: Gate's judge, never a confirmation of its own. */
  const ownJudge =
    (plugin: string, path: () => string, ownSave = false) =>
    (sentences: readonly string[], removal: boolean): boolean =>
      options.judge?.({ plugin, path: path(), removal, sentences, ...(ownSave ? { ownSave: true as const } : {}) }) ===
      true;

  /**
   * The refusal of a target that cannot be read — the one check every writer makes (`writeLocked`, the owner's write
   * over a held edit, `remove`, and a set's `planDocument`, which says the same sentence as a document verdict). Such a
   * file reads as `absent` to the etag and the load, so without this a write pinned `ifMatch: absent` would overwrite it.
   */
  const unreadableIssues = (slot: Slot): readonly ConfigIssue[] => {
    const { message, fix } = UNREADABLE_ISSUE(slot.path);
    return [{ path: slot.path, severity: 'error', message, fix: fix ?? '' }];
  };

  /**
   * Why a WRITE over this disk is refused, or `undefined` when it may go ahead: the target cannot be read, or it is not
   * UTF-8 and the write would replace bytes it did not edit. Both say the `unreadable` reason; the sentence says which.
   * The single `remove` does not ask: it journals nothing, so it has nothing to put back. A set asks for every file it
   * touches, a removal included, because its journal holds the prior as decoded text and a roll-back would write U+FFFD
   * over the owner's bytes.
   */
  const unwritableIssues = (slot: Slot, disk: DiskState): readonly ConfigIssue[] | undefined => {
    if (disk.kind === 'unreadable') return unreadableIssues(slot);
    if (disk.kind !== 'text' || disk.lossy !== true) return undefined;
    const { message, fix } = NOT_UTF8_ISSUE(slot.path);
    return [{ path: slot.path, severity: 'error', message, fix: fix ?? '' }];
  };

  const conflictOf = (slot: Slot, found: string, ifMatch: string | undefined): ConfigWriteResult | undefined => {
    // The file moved since the editor read it, or since the last reload: nothing the readers (and so the editor) saw
    // describes the disk any more, so an edit made from it is never applied.
    const reloaded = settled.get(slot.path)?.diskEtag ?? ABSENT_CONFIG_ETAG;
    const stale = ifMatch !== undefined && ifMatch !== found;
    if (!stale && (found === reloaded || !loaded)) return undefined;
    return {
      kind: 'refused',
      reason: 'conflict',
      issues: [
        {
          path: slot.path,
          severity: 'error',
          message: `${slot.path} changed since it was read`,
          fix: 'read it again and redo the edit',
        },
      ],
    };
  };

  /**
   * One write, inside the queue. The disk is read fresh and must be the disk the last reload saw. `within` is passed by
   * the owner's `writeAsOwner` only: a plain write's patch replaces whole top-level keys.
   */
  const writeLocked = async (
    slot: Slot,
    def: ConfigDef,
    edit: ConfigEdit,
    writeOptions: ConfigWriteOptions,
    merge?: MergeRule,
  ): Promise<ConfigWriteResult> => {
    const absolute = `${root}/${slot.path}`;
    const disk = await readDisk(slot.path);
    const unwritable = unwritableIssues(slot, disk);
    if (unwritable !== undefined) return { kind: 'refused', reason: 'unreadable', issues: unwritable };
    const existing = disk.kind === 'text' ? disk.text : undefined;
    const found = existing === undefined ? ABSENT_CONFIG_ETAG : digest(existing);
    const moved = conflictOf(slot, found, writeOptions.ifMatch);
    if (moved !== undefined) return moved;
    const text = typeof edit === 'string' ? edit : patched(slot, existing, edit.patch, merge);
    if (text === undefined) return { kind: 'refused', reason: 'not_a_mapping', issues: [] };
    const checked = judgeWrite(def, slot.path, text, existing);
    if (!checked.ok) return { kind: 'refused', reason: checked.reason, issues: checked.issues };
    const etag = digest(text);
    const before = settled.get(slot.path)?.evaluated.value;
    const unchanged = etag === settled.get(slot.path)?.evaluated.inEffect?.etag;
    // Something WAITS in this file when its text on disk is not the version in effect (an edit HELD for the owner, or one
    // that does not check yet, its loosening behind a bad key) or a REMOVAL of it is held. Looked at first, because a WHOLE
    // text over a waiting file is asked about its secret references too, whoever writes it (below).
    const diskHeld = existing !== undefined && found !== settled.get(slot.path)?.evaluated.inEffect?.etag;
    const waiting = diskHeld || settled.get(slot.path)?.evaluated.held !== undefined;
    // A reference a text adds is a loosening for the untrusted writers (a plugin, an agent), and for ANY whole text over a
    // waiting file: a held edit whose only loosening is a new `${secret:NAME}` reference has no sentence of its own, so
    // without this a save of that text would put it into effect unseen.
    const wholeOverWaiting = typeof edit === 'string' && waiting;
    const added =
      unchanged || !(untrustedWrite(writeOptions) || wholeOverWaiting)
        ? []
        : addedSecretReferenceSentences(before, checked.value);
    // What a def holds for an AGENT (`heldForAgents`: a program that would start in every new ferret) is asked of an agent's
    // write, and of a whole text over a file with something waiting, as the references above are: the owner's own write and
    // a plugin's own write on the owner's behalf are never asked it, so their paths need no passkey they did not need.
    const program = unchanged
      ? []
      : heldForAgentsOf(def, slot.path, before, checked.value, writeOptions, wholeOverWaiting);
    const other = unchanged ? [] : [...judgeLoosening(def, before, checked.value, placeNow(slot)), ...program];
    const loosens = [...other, ...added];
    // The caller's own write only (`judgeSecretAdds`): a secret reference goes into effect when the ambient call is the
    // owner, and the owner's yes covers ONLY a reference the caller's edit introduces. A reference that is in neither the
    // version in effect nor the caller's edit comes from an edit already HELD on the disk (a ferret's): the owner never
    // answered for it, so it keeps the whole write held as a plain write holds it. The disk text is looked at only when it
    // is not the version in effect, so a clean file asks exactly what it asked before.
    const onDisk = diskHeld ? heldDiskReferences(def, slot, existing) : undefined;
    const known = [before, onDisk];
    const byCaller = added.length === 0 ? [] : addedSecretReferenceSentences(known, checked.value);
    const fromHeld = added.length > byCaller.length;
    // THE rule over a waiting change (docs/config-files.md rule 3): a WHOLE text over a file with something WAITING in it
    // (`waiting`: an edit HELD for the owner, a held removal, or an edit that does not check yet) that still loosens
    // against the version in effect — a sentence, or a new secret reference — is held whole, whoever saves: a passkey
    // proof, the unlock or the host admin included. The text on disk is the ferret's edit with the saver's own line in
    // it, so a "yes" to the text would be a "yes" to a sentence nobody read; a repair of the bad key is no different.
    // Only `confirm`, by the etag that was reviewed, puts it into effect. Nobody is ASKED either: a proof is spent only
    // by a save that can take effect. A text that no longer loosens takes effect. A PATCH is not this case: over a held
    // edit or a broken file it goes to `patchBothVersions`, because a narrowing must not wait. The price: a person who repairs their own broken file and
    // loosens in it confirms once more.
    const overHeld = wholeOverWaiting && !unchanged && loosens.length > 0;
    const ownerAdds = !overHeld && byCaller.length > 0 && !fromHeld && askSecretAdds(writeOptions, byCaller);
    // What a def holds for an agent is its OWN decision: neither `confirmedLoosening` nor the ordinary judge clears it. A
    // caller that is a proved person has no such sentence to begin with; the owner's own yes is `confirm`, by etag.
    const confirmed =
      !overHeld &&
      program.length === 0 &&
      (added.length === 0 || ownerAdds) &&
      (writeOptions.confirmedLoosening === true ||
        (loosens.length > 0 && (other.length === 0 || askJudge(writeOptions, other, false))));
    if (writeOptions.look === true) return { kind: 'refused', reason: 'would_hold', issues: [], sentences: loosens };
    // Asked to refuse rather than hold: decided by this one judgement, before the disk is touched.
    if (!(loosens.length === 0 || confirmed) && writeOptions.refuseIfHeld === true)
      return { kind: 'refused', reason: 'would_hold', issues: [], sentences: loosens };
    if (loosens.length === 0 || confirmed) acknowledge(slot.path, text);
    landing = [{ path: slot.path, digest: etag, checked }];
    try {
      await fs.writeAtomic(absolute, text, PRIVATE_FILE_MODE);
    } catch (error) {
      // Nothing landed: no acknowledgement may outlive a write that did not happen.
      if (acknowledged.get(slot.path)?.etag === etag) acknowledged.delete(slot.path);
      throw error;
    }
    // Names only (a secret NAME is a name; the grammar keeps it to A-Z, digits and underscores); never a value. Written
    // once the file is on disk, and credits the owner only for the references the owner's own edit added.
    if (ownerAdds && confirmed) {
      const had = secretReferencesIn(known);
      const names = [...secretReferencesIn(checked.value)].filter(name => !had.has(name)).sort();
      log.info(`config ${slot.path}: the owner put a secret reference into effect (${names.join(', ')})`);
    }
    await load();
    const held = settled.get(slot.path)?.evaluated.held;
    return held !== undefined && held.etag === etag
      ? { kind: 'held', etag, id: idOf(slot.path, etag), sentences: held.sentences }
      : { kind: 'applied', etag, text, loosened: confirmed ? loosens : [] };
  };

  /**
   * Whether the text on disk is not the version in effect because something waits in it: an edit HELD for the owner (a held
   * removal included), or a text that does not check, whose loosening waits behind the mistake. A patch of such a file is
   * made to both versions ({@link patchBothVersions}): made to the disk text alone, it could repair the mistake and put
   * into effect a line nobody was shown. A file that cannot be read has no text, and every writer refuses it.
   */
  const waitsIn = (entry: Settled): boolean =>
    entry.evaluated.held !== undefined || (entry.evaluated.state === 'invalid' && entry.diskText !== undefined);

  const write = async (
    plugin: string,
    def: ConfigDef,
    name: string | undefined,
    edit: ConfigEdit,
    writeOptions: ConfigWriteOptions = {},
    merge?: MergeRule,
  ): Promise<ConfigWriteResult> => {
    const declaration = declared(plugin, def);
    if (declaration === undefined) return { kind: 'refused', reason: 'not_declared', issues: [] };
    const slot = slotFor(declaration, name);
    if (slot === undefined) return { kind: 'refused', reason: 'bad_name', issues: [] };
    // Never guessed at: a merge rule that is not what the contract says would otherwise replace a section the caller meant to merge.
    if (merge !== undefined && !isMergeRule(merge))
      return {
        kind: 'refused',
        reason: 'schema',
        issues: [
          {
            path: slot.path,
            severity: 'error',
            message: '`within` must be a list of top-level key names, and `deep` is `true` and only with `within`',
            fix: 'name the sections to merge as a list',
          },
        ],
      };
    // A PATCH of a file something waits in (`waitsIn`) is made to BOTH versions (as `writeAsOwner`), judged as the
    // caller's change alone: a plain write patch applied to that disk text would let a caller who may confirm a loosening
    // confirm the waiting one too. A whole text stays on `writeLocked`, which holds it whole while it still loosens.
    return await serial(async () => {
      const entry = settled.get(slot.path);
      if (typeof edit === 'string' || entry === undefined || !waitsIn(entry))
        return await writeLocked(slot, def, edit, writeOptions, merge);
      return await patchBothVersions(slot, def, entry, edit.patch, merge, writeOptions, false);
    });
  };

  /**
   * The owner's patch, made to both versions of a file with an edit held (docs/config-files.md rule 3). The judge is
   * asked about the sentences of the owner's OWN patch against the version in effect, never about the held edit.
   * `within` merges the named top-level mappings one level deep in BOTH versions, each into its own mapping, so a
   * sub-key only the held version has survives; the schema, the loosening judgement and the judge see the merged texts.
   */
  const writeAsOwner = async (
    plugin: string,
    def: ConfigDef,
    name: string | undefined,
    edit: { readonly patch: Readonly<Record<string, unknown>>; readonly within?: readonly string[] },
    writeOptions: ConfigWriteOptions = {},
  ): Promise<ConfigWriteResult> => {
    const declaration = declared(plugin, def);
    if (declaration === undefined) return { kind: 'refused', reason: 'not_declared', issues: [] };
    const slot = slotFor(declaration, name);
    if (slot === undefined) return { kind: 'refused', reason: 'bad_name', issues: [] };
    // Never guessed at: a `within` that is not a list would otherwise replace a section the caller meant to merge.
    const within = edit.within;
    if (!isWithinList(within))
      return {
        kind: 'refused',
        reason: 'schema',
        issues: [
          {
            path: slot.path,
            severity: 'error',
            message: '`within` must be a list of top-level key names',
            fix: 'name the sections to merge as a list',
          },
        ],
      };
    return await serial(async () => {
      const entry = settled.get(slot.path);
      if (entry === undefined || !waitsIn(entry))
        return await writeLocked(slot, def, { patch: edit.patch }, writeOptions, { within });
      return await patchBothVersions(slot, def, entry, edit.patch, { within }, writeOptions, false);
    });
  };

  /**
   * The caller's own PATCH of one of its files (`ConfigPort.writeAsCaller`). With no edit held it is exactly the plain
   * write of that patch. With an edit of the same file held for the owner it is made to BOTH versions
   * ({@link patchBothVersions}), so a patch of one field can neither put another caller's held edit into effect nor
   * discard it; a whole text goes to `writeLocked`, as for any write, and is held whole while it still loosens.
   */
  const writeAsCallerPatch = async (
    plugin: string,
    def: ConfigDef,
    name: string | undefined,
    edit: { readonly patch: Readonly<Record<string, unknown>> },
    writeOptions: ConfigWriteOptions,
  ): Promise<ConfigWriteResult> => {
    const declaration = declared(plugin, def);
    if (declaration === undefined) return { kind: 'refused', reason: 'not_declared', issues: [] };
    const slot = slotFor(declaration, name);
    if (slot === undefined) return { kind: 'refused', reason: 'bad_name', issues: [] };
    return await serial(async () => {
      const entry = settled.get(slot.path);
      if (entry === undefined || !waitsIn(entry)) return await writeLocked(slot, def, edit, writeOptions);
      return await patchBothVersions(slot, def, entry, edit.patch, undefined, writeOptions, true);
    });
  };

  /**
   * One patch made to both versions of a file something waits in, inside the queue (docs/config-files.md rule 3). The
   * version in effect is patched and judged as the caller's own act; the waiting version (the file on disk) is patched
   * and stays held.
   *
   * A disk text that does NOT CHECK is the same case with three differences. A patch that repairs it leaves a text that
   * checks, which the load then holds like any unseen edit. A patch that does not repair it still takes effect at once (a
   * narrowed grant never waits for somebody else's typo): the broken text carries the patch too, so a later repair does not
   * undo it, and a text that is not even a mapping is left byte for byte as it is. And a patch that would have to WAIT
   * cannot wait in a text that does not check, so it is refused with the file's own problem, and nothing is written. `asCaller` is `ConfigPort.writeAsCaller`: a `${secret:NAME}` reference the patch adds goes into
   * effect when the ambient call is the owner, and only a reference the patch itself introduces — one that only the
   * held version names keeps the whole patch waiting with it, as a whole-text write holds it.
   */
  const patchBothVersions = async (
    slot: Slot,
    def: ConfigDef,
    entry: Settled,
    patch: Readonly<Record<string, unknown>>,
    merge: MergeRule | undefined,
    writeOptions: ConfigWriteOptions,
    asCaller: boolean,
  ): Promise<ConfigWriteResult> => {
    const plugin = slot.declaration.plugin;
    const absolute = `${root}/${slot.path}`;
    const disk = await readDisk(slot.path);
    const unwritable = unwritableIssues(slot, disk);
    if (unwritable !== undefined) return { kind: 'refused', reason: 'unreadable', issues: unwritable };
    const existing = disk.kind === 'text' ? disk.text : undefined;
    const found = existing === undefined ? ABSENT_CONFIG_ETAG : digest(existing);
    const moved = conflictOf(slot, found, writeOptions.ifMatch);
    if (moved !== undefined) return moved;
    const inEffect = entry.evaluated.inEffect;
    // The version in effect, patched: what the caller's act means today.
    const effectiveText = patched(slot, inEffect?.text, patch, merge);
    if (effectiveText === undefined) return { kind: 'refused', reason: 'not_a_mapping', issues: [] };
    const effective = judgeWrite(def, slot.path, effectiveText, inEffect?.text);
    const broken = entry.evaluated.state === 'invalid';
    // The waiting version (the file on disk), patched. A held REMOVAL has no text to carry the patch, and a broken text
    // that is no mapping cannot carry one: a patch of it would throw away everything it says.
    const carried =
      existing === undefined || (broken && !readConfigTextToEdit(existing).read.ok)
        ? undefined
        : patched(slot, existing, patch, merge);
    if (existing !== undefined && carried === undefined && !broken)
      return { kind: 'refused', reason: 'not_a_mapping', issues: [] };
    const checkedHeld = carried === undefined ? undefined : judgeWrite(def, slot.path, carried, existing);
    if (checkedHeld !== undefined && !checkedHeld.ok && !broken)
      return { kind: 'refused', reason: checkedHeld.reason, issues: checkedHeld.issues };
    if (!effective.ok) {
      // Nothing was ever in effect and the patch alone is no whole file (a new item with a required key), but it repairs the
      // one on disk: a repair is no yes to what that text loosens, so it is written and the load judges it as unseen.
      if (broken && inEffect === undefined && carried !== undefined && checkedHeld?.ok === true)
        return await writeWaiting(slot, carried);
      return { kind: 'refused', reason: effective.reason, issues: effective.issues };
    }
    // What the disk holds afterwards: the patched text, unless it could not carry the patch (or the patch made it no YAML
    // at all, over the size cap say); `undefined` for the file a held removal took away.
    // (A broken disk text holding a DIFFERENT value of a key a def refuses is carried as it is: that key does nothing either way, and the
    // warning on the file says so right after the save.)
    const heldText =
      carried !== undefined && (checkedHeld?.ok === true || checkedHeld?.reason !== 'yaml') ? carried : existing;
    // Both passed: the load after the write is handed their checks.
    landing = [
      { path: slot.path, digest: digest(effectiveText), checked: effective },
      ...(heldText === undefined || checkedHeld?.ok !== true
        ? []
        : [{ path: slot.path, digest: digest(heldText), checked: checkedHeld }]),
    ];
    const before = entry.evaluated.value;
    const unchanged = digest(effectiveText) === inEffect?.etag;
    const added =
      unchanged || !untrustedWrite(writeOptions) ? [] : addedSecretReferenceSentences(before, effective.value);
    const program = unchanged ? [] : heldForAgentsOf(def, slot.path, before, effective.value, writeOptions, false);
    const other = unchanged ? [] : [...judgeLoosening(def, before, effective.value, placeNow(slot)), ...program];
    const loosens = [...other, ...added];
    // The owner's yes to a secret reference covers ONLY a reference the patch itself introduces: one the held version
    // already names (a ferret's) is not the caller's to confirm, and keeps the whole patch waiting with the held edit.
    const known = [before, existing === undefined ? undefined : heldDiskReferences(def, slot, existing)];
    const byCaller = !asCaller || added.length === 0 ? [] : addedSecretReferenceSentences(known, effective.value);
    const fromHeld = added.length > byCaller.length;
    const ownerAdds = asCaller && byCaller.length > 0 && !fromHeld && askSecretAdds(writeOptions, byCaller);
    const confirmed =
      program.length === 0 &&
      (added.length === 0 || ownerAdds) &&
      (writeOptions.confirmedLoosening === true ||
        (loosens.length > 0 && (other.length === 0 || askJudge(writeOptions, other, false))));
    if (loosens.length === 0 || confirmed) {
      // In effect at once; the held edit, changed, stays in the file and is judged against the new record.
      await writeAccepted(plugin, slot.path, { etag: digest(effectiveText), text: effectiveText });
      if (heldText !== undefined && heldText !== existing) await fs.writeAtomic(absolute, heldText, PRIVATE_FILE_MODE);
      // Names only, once the version is in effect, crediting the owner for the references its own patch added.
      if (ownerAdds && confirmed) {
        const had = secretReferencesIn(known);
        const names = [...secretReferencesIn(effective.value)].filter(name => !had.has(name)).sort();
        log.info(`config ${slot.path}: the owner put a secret reference into effect (${names.join(', ')})`);
      }
      await load();
      const still = settled.get(slot.path)?.evaluated.held;
      return {
        kind: 'applied',
        etag: heldText === undefined ? ABSENT_CONFIG_ETAG : digest(heldText),
        text: heldText ?? effectiveText,
        loosened: confirmed ? loosens : [],
        ...(still === undefined ? {} : { stillHeld: { id: idOf(slot.path, still.etag), sentences: still.sentences } }),
      };
    }
    // It would wait, in a text that still does not check: nothing there can be held or shown, so nothing is written.
    if (broken && checkedHeld?.ok !== true) {
      const problem = checkedHeld ?? check(def, slot.path, existing ?? '');
      return problem.ok
        ? { kind: 'refused', reason: 'not_a_mapping', issues: [] }
        : { kind: 'refused', reason: problem.reason, issues: problem.issues };
    }
    // Asked to refuse rather than hold: nothing is written, and what already waits stays as it is.
    if (writeOptions.refuseIfHeld === true)
      return { kind: 'refused', reason: 'would_hold', issues: [], sentences: loosens };
    // The patch itself waits: the version in effect is untouched, and the patch rides with the held edit
    // (a held removal is superseded by the caller's newer act, said by the answer's sentences).
    return await writeWaiting(slot, heldText ?? effectiveText);
  };

  /** Puts a text on disk that nobody said yes to: the load holds it while it loosens, else it is in effect. */
  const writeWaiting = async (slot: Slot, waiting: string): Promise<ConfigWriteResult> => {
    const etag = digest(waiting);
    await fs.writeAtomic(`${root}/${slot.path}`, waiting, PRIVATE_FILE_MODE);
    await load();
    const held = settled.get(slot.path)?.evaluated.held;
    return held !== undefined && held.etag === etag
      ? { kind: 'held', etag, id: idOf(slot.path, etag), sentences: held.sentences }
      : { kind: 'applied', etag, text: waiting, loosened: [] };
  };

  const remove = async (
    plugin: string,
    def: ConfigDef,
    name: string | undefined,
    writeOptions: ConfigWriteOptions = {},
  ): Promise<ConfigRemoveResult> => {
    const declaration = declared(plugin, def);
    if (declaration === undefined) return { kind: 'refused', reason: 'not_declared' };
    const slot = slotFor(declaration, name);
    if (slot === undefined) return { kind: 'refused', reason: 'bad_name' };
    return await serial(async () => {
      await load();
      const disk = await readDisk(slot.path);
      if (disk.kind === 'unreadable') return { kind: 'refused', reason: 'unreadable', issues: unreadableIssues(slot) };
      const etag = disk.kind === 'text' ? digest(disk.text) : ABSENT_CONFIG_ETAG;
      if (writeOptions.ifMatch !== undefined && writeOptions.ifMatch !== etag)
        return { kind: 'refused', reason: 'conflict' };
      const current = settled.get(slot.path);
      const defaults = defaultsOf(def);
      // A deletion is judged even with no defaults: `after` is then `undefined` (K5).
      // Taken back: the version the caller named is the one on the disk AND the one in effect, so nothing else goes with it:
      // no loosening is judged, and a program a ferret's file runs is not asked about either (a login just made and taken back
      // asks nobody).
      const takenBack = writeOptions.takesBack === true && writeOptions.ifMatch === current?.evaluated.inEffect?.etag;
      const program =
        current?.evaluated.inEffect === undefined || takenBack
          ? []
          : heldForAgentsOf(def, slot.path, current.evaluated.value, undefined, writeOptions, false);
      const sentences =
        current?.evaluated.inEffect === undefined || takenBack
          ? []
          : [...judgeLoosening(def, current.evaluated.value, defaults, placeNow(slot)), ...program];
      const confirmed =
        program.length === 0 &&
        (writeOptions.confirmedLoosening === true || (sentences.length > 0 && askJudge(writeOptions, sentences, true)));
      // Asked to refuse rather than hold: decided by this one judgement, before the disk is touched.
      if (sentences.length > 0 && !confirmed && writeOptions.refuseIfHeld === true)
        return { kind: 'refused', reason: 'would_hold', sentences };
      if (sentences.length === 0 || confirmed) acknowledgedRemovals.set(slot.path, options.clock.nowMs());
      await fs.remove(`${root}/${slot.path}`);
      await load();
      const held = settled.get(slot.path)?.evaluated.held;
      return held?.removal === true
        ? { kind: 'held', id: idOf(slot.path, held.etag), sentences: held.sentences }
        : { kind: 'applied', loosened: confirmed ? sentences : [] };
    });
  };

  /** The file a def and name write, relative to `config/` (the def's own path when the name does not fit). */
  const pathOf = (plugin: string, def: ConfigDef, name: string | undefined): string => {
    const declaration = declared(plugin, def);
    const slot = declaration === undefined ? undefined : slotFor(declaration, name);
    return slot?.path ?? claimOf(def);
  };

  const removeOutcome = async (
    plugin: string,
    def: ConfigDef,
    name: string | undefined,
    writeOptions: ConfigWriteOptions,
  ): Promise<ConfigWriteOutcome> => {
    const removed = await remove(plugin, def, name, writeOptions);
    if (removed.kind === 'applied') return { kind: 'written', etag: ABSENT_CONFIG_ETAG, loosened: removed.loosened };
    if (removed.kind === 'held')
      return { kind: 'held', etag: ABSENT_CONFIG_ETAG, id: removed.id, sentences: removed.sentences };
    if (removed.reason === 'conflict') return { kind: 'conflict' };
    if (removed.reason === 'unreadable')
      return { kind: 'refused', reason: contractReason('unreadable'), issues: writeIssues(removed.issues) };
    if (removed.reason === 'would_hold')
      return { kind: 'refused', reason: 'would_hold', issues: [], sentences: removed.sentences };
    return { kind: 'refused', reason: removed.reason, issues: [] };
  };

  /** One document of a set, checked against the disk and judged for loosening, as `writeLocked` checks one write. */
  interface Planned {
    readonly slot: Slot;
    /** The new text, or `undefined` for the file's removal. */
    readonly text: string | undefined;
    readonly checked: Checked | undefined;
    readonly prior: string | undefined;
    readonly stored: Awaited<ReturnType<typeof readStored>>;
  }

  const planDocument = async (
    slot: Slot,
    document: ConfigWriteAllDocument,
    untrusted: boolean,
    writeOptions: CallerProof,
  ): Promise<{ readonly verdict: DocumentVerdict; readonly planned?: Planned }> => {
    const { def } = slot.declaration;
    const ref = { path: slot.path, ...(slot.name === undefined ? {} : { name: slot.name }) };
    const entry = settled.get(slot.path);
    // A set never discards a held edit, and never carries one into effect: the owner settles it first.
    if (entry?.evaluated.held !== undefined)
      return { verdict: refusedDocument('already_held', ref, [ALREADY_HELD_ISSUE(slot.path)]) };
    const disk = await readDisk(slot.path);
    // What cannot be read, or read only lossily, could not be put back byte for byte by a roll-back, so the set does not
    // touch it, whatever it does to it (a removal included).
    const unwritable = unwritableIssues(slot, disk);
    if (unwritable !== undefined) return { verdict: refusedDocument('unreadable', ref, writeIssues(unwritable)) };
    const prior = disk.kind === 'text' ? disk.text : undefined;
    const found = prior === undefined ? ABSENT_CONFIG_ETAG : digest(prior);
    if (conflictOf(slot, found, document.ifMatch) !== undefined) return { verdict: { kind: 'conflict', ...ref } };
    // The intent record copies the file as it is; a file holding a raw secret is never copied into the kernel's state.
    const was = prior === undefined ? undefined : check(def, slot.path, prior);
    if (was !== undefined) {
      if (!was.ok && was.reason === 'raw_secret')
        return { verdict: refusedDocument('raw_secret', ref, writeIssues(was.issues)) };
    }
    const stored = await readStored(slot.path);
    const before = entry?.evaluated.value;
    const { edit } = document;
    if (typeof edit === 'object' && 'remove' in edit) {
      // A removal is judged against the defaults, as `remove` judges it (K5).
      const program =
        entry?.evaluated.inEffect === undefined
          ? []
          : heldForAgentsOf(def, slot.path, before, undefined, writeOptions, false);
      const loosens =
        entry?.evaluated.inEffect === undefined
          ? []
          : [...judgeLoosening(def, before, defaultsOf(def), placeNow(slot)), ...program];
      return {
        verdict: { kind: 'ready', document: ref, removal: true, loosens, added: [], program: program.length > 0 },
        planned: { slot, text: undefined, checked: undefined, prior, stored },
      };
    }
    // A patch of a text that does not read has nothing to keep it in: it would replace the whole file with itself.
    if (typeof edit !== 'string' && was?.ok === false && was.reason === 'yaml')
      return { verdict: refusedDocument('yaml', ref, writeIssues(was.issues)) };
    const text = typeof edit === 'string' ? edit : patched(slot, prior, edit.patch);
    if (text === undefined) return { verdict: refusedDocument('not_a_mapping', ref) };
    const checked = judgeWrite(def, slot.path, text, prior);
    if (!checked.ok) return { verdict: refusedDocument(checked.reason, ref, writeIssues(checked.issues)) };
    const unchanged = digest(text) === entry?.evaluated.inEffect?.etag;
    const references = unchanged ? [] : addedSecretReferenceSentences(before, checked.value);
    const added = untrusted ? references : [];
    // What the def holds for an agent, asked of this set's caller as a single write's is (a caller not proved a person is held).
    const program = unchanged ? [] : heldForAgentsOf(def, slot.path, before, checked.value, writeOptions, false);
    const widened = unchanged ? [] : [...judgeLoosening(def, before, checked.value, placeNow(slot)), ...program];
    // Made over a text that does not check: what still loosens may be a line of that text nobody was shown. A held set is
    // written nowhere, so there would be nothing to confirm: it is refused until the file is settled, as over a held edit.
    if (prior !== undefined && entry?.evaluated.state === 'invalid' && widened.length + references.length > 0)
      return { verdict: refusedDocument('already_held', ref, [BROKEN_UNDER_SET_ISSUE(slot.path)]) };
    const loosens = [...widened, ...added];
    return {
      verdict: { kind: 'ready', document: ref, removal: false, loosens, added, program: program.length > 0 },
      planned: { slot, text, checked, prior, stored },
    };
  };

  const writeAll: ConfigFiles['writeAll'] = async (plugin, documents, writeOptions = {}) =>
    await serial(async (): Promise<ConfigWriteAllOutcome> => {
      // Each document's own def and name first: nothing is read for a set that names a file it may not write.
      const slots: Slot[] = [];
      for (const document of documents) {
        const def = document.def as ConfigDef;
        const declaration = declared(plugin, def);
        if (declaration === undefined) return refusedDocument('not_declared', { path: claimOf(def) });
        const slot = slotFor(declaration, document.name);
        if (slot === undefined)
          return refusedDocument('bad_name', {
            path: claimOf(def),
            ...(document.name === undefined ? {} : { name: document.name }),
          });
        slots.push(slot);
      }
      const twice = repeatedDocument(slots);
      if (twice !== undefined) return refusedDocument('duplicate', { path: twice.path }, [DUPLICATE_ISSUE(twice.path)]);
      // Every document checked before ANY is written: the first one refused or stale is the set's answer.
      const plans: { readonly verdict: DocumentVerdict; readonly planned?: Planned }[] = [];
      for (const [index, slot] of slots.entries())
        plans.push(
          await planDocument(
            slot,
            documents[index] as ConfigWriteAllDocument,
            untrustedWrite(writeOptions),
            writeOptions,
          ),
        );
      const stop = firstStop(plans.map(plan => plan.verdict));
      if (stop !== undefined) return stop;
      const ready = plans.map(plan => plan.verdict as Extract<DocumentVerdict, { kind: 'ready' }>);
      const judged = judgeSet(
        ready,
        document =>
          writeOptions.confirmedLoosening === true ||
          askJudge(
            {
              judge: (sentences, removal) => writeOptions.judge?.(document.document.path, sentences, removal) === true,
            },
            document.loosens,
            document.removal,
          ),
      );
      if (judged.held.length > 0) return heldSet(judged, documents.length);
      const planned = plans.map(plan => plan.planned as Planned);
      if (planned.length === 0) return { kind: 'written', documents: [] };
      // The intent record: every file and accepted record as they are now. From here until it is removed, a stop puts
      // the whole set back on the next load; its removal below is the commit.
      const journal: WriteSetJournal = {
        plugin,
        documents: planned.map(item => ({
          path: item.slot.path,
          prior: item.prior ?? null,
          accepted: item.stored ?? null,
          written: item.text === undefined ? null : digest(item.text),
        })),
      };
      await journalState.write(configWriteSetFile, journal);
      try {
        landing = planned.flatMap(item =>
          item.text === undefined || item.checked === undefined
            ? []
            : [{ path: item.slot.path, digest: digest(item.text), checked: item.checked }],
        );
        for (const item of planned) {
          const absolute = `${root}/${item.slot.path}`;
          if (item.text === undefined) await fs.remove(absolute);
          else await fs.writeAtomic(absolute, item.text, PRIVATE_FILE_MODE);
        }
        // Each one in effect as written: the set was judged whole, so its records move with its files.
        for (const item of planned)
          await writeAccepted(
            plugin,
            item.slot.path,
            item.text === undefined ? undefined : { etag: digest(item.text), text: item.text },
          );
        await journalState.remove(configWriteSetFile);
      } catch (error) {
        landing = [];
        // Still running: the load puts the set back now (its intent record is there), the one way a crashed set is put
        // back too. A load the failing disk stops leaves the record, and the next load tries again.
        await load().catch(() => undefined);
        throw error;
      }
      await load();
      return {
        kind: 'written',
        documents: planned.map((item, index) => ({
          path: item.slot.path,
          ...(item.slot.name === undefined ? {} : { name: item.slot.name }),
          etag: item.text === undefined ? ABSENT_CONFIG_ETAG : digest(item.text),
          removed: item.text === undefined,
          loosened: judged.loosened[index] ?? [],
        })),
      };
    });

  const confirm = async (id: string): Promise<boolean> =>
    await serial(async () => {
      await load();
      const held = heldOf(settled).find(item => item.id === id);
      if (held === undefined) return false;
      // A hold that says it cannot be allowed here has no Allow: the owner reads the file and adds it themselves.
      if (held.sentences.some(cannotBeAllowed)) return false;
      const found = settled.get(held.path);
      await writeAccepted(
        held.plugin,
        held.path,
        found?.diskText === undefined ? undefined : { etag: found.diskEtag, text: found.diskText },
      );
      await load();
      return true;
    });

  const discard = async (id: string): Promise<boolean> =>
    await serial(async () => {
      await load();
      const held = heldOf(settled).find(item => item.id === id);
      if (held === undefined) return false;
      const found = settled.get(held.path);
      const inEffect = found?.evaluated.inEffect;
      const absolute = `${root}/${held.path}`;
      if (inEffect === undefined) await fs.remove(absolute);
      else {
        acknowledge(held.path, inEffect.text);
        await fs.writeAtomic(absolute, inEffect.text, PRIVATE_FILE_MODE);
      }
      await load();
      return true;
    });

  // ── watching and schemas ────────────────────────────────────────────────────────────────────────────────────────

  const fingerprint = async (): Promise<string> => {
    const parts: string[] = [];
    for (const { def } of declarations) {
      const claim = claimOf(def);
      if (def.shape === 'file') {
        const info = await fs.info(`${root}/${claim}`);
        parts.push(`${claim}:${String(info?.size)}:${String(info?.modifiedAtMs)}:${String(info?.inode)}`);
        continue;
      }
      for (const entry of await fs.list(`${root}/${claim}`)) {
        const info = await fs.info(`${root}/${claim}/${entry.name}`);
        parts.push(`${claim}/${entry.name}:${String(info?.size)}:${String(info?.modifiedAtMs)}:${String(info?.inode)}`);
      }
    }
    return parts.toSorted().join('\n');
  };

  const directories = async (): Promise<readonly string[]> => {
    const found = new Set<string>([root]);
    for (const { def } of declarations) {
      const claim = claimOf(def);
      const folder =
        def.shape === 'collection' ? claim : claim.includes('/') ? claim.slice(0, claim.lastIndexOf('/')) : '';
      if (folder !== '') found.add(`${root}/${folder}`);
    }
    return [...found];
  };

  /**
   * The baseline when boot could not fingerprint the tree. No real fingerprint can equal it (the real ones are
   * `claim:size:mtime:inode` lines), so the watcher's first read differs from it and reloads once: a file that could
   * not be statted, or an edit made after boot, is then loaded rather than absorbed as the baseline.
   */
  const UNKNOWN_BOOT_FINGERPRINT = '\u0000unknown-boot-fingerprint';

  /** The tree as boot's first reload found it, taken before that reload read a file: the watcher's baseline. */
  let bootFingerprint: string | undefined;

  const startWatching = (events?: ConfigTreeEvents): (() => void) =>
    watchConfigFiles({
      // An edit made after the boot reload and before this watch is armed (the schemas are published between) is a
      // change, not the baseline: without this the watcher's first read would absorb it and it would never load.
      ...(bootFingerprint === undefined ? {} : { initialFingerprint: bootFingerprint }),
      fingerprint,
      onChange: async () => await serial(async () => await load()),
      onError: error =>
        log.warn(`the config watcher failed: ${error instanceof Error ? error.message : String(error)}`),
      timers: {
        setInterval: (callback, ms) => options.clock.every(duration(ms), callback),
        clearInterval: handle => (handle as Cancel)(),
        setTimeout: (callback, ms) => options.clock.after(duration(ms), callback),
        clearTimeout: handle => (handle as Cancel)(),
      },
      ...(events === undefined ? {} : { events }),
    });

  const publishSchemas = async (): Promise<void> => {
    for (const { name, text } of schemaPublications(declarations.map(({ def }) => def))) {
      const target = `${root}/${SCHEMA_FOLDER}/${name}`;
      if ((await fs.readText(target).catch(() => undefined)) !== text)
        await fs.writeAtomic(target, text, PRIVATE_FILE_MODE);
    }
  };

  const status = (): ConfigStatus => ({
    files: [...settled.values()].map(({ slot, evaluated }) => ({
      path: slot.path,
      plugin: slot.declaration.plugin,
      state: evaluated.state,
    })),
    issues,
    held: heldOf(settled),
  });

  return {
    port,
    write,
    writeAsOwner,
    remove,
    writeAll,
    read,
    secretReferences: plugin => {
      const named = new Set<string>();
      for (const entry of settled.values())
        if (entry.slot.declaration.plugin === plugin) secretReferencesIn(entry.evaluated.value, named);
      return named;
    },
    credentialRecordReferences: plugin => {
      const named = new Set<string>();
      for (const entry of settled.values())
        if (entry.slot.declaration.plugin === plugin && entry.slot.declaration.def.credentialRecords === true)
          secretReferencesIn(entry.evaluated.value, named);
      return named;
    },
    held: () => heldOf(settled),
    confirm,
    discard,
    acknowledge,
    reload: async () => await serial(async () => await load(true)),
    onStateChange: listener => {
      const entry = (plugin: string, move: ConfigFileMove): void => listener(plugin, move);
      moveListeners.add(entry);
      return () => void moveListeners.delete(entry);
    },
    directories,
    status,
    startWatching,
    publishSchemas,
    writer: (): ConfigFilesWriter => ({
      declarations: () => declarations.map(({ plugin, def }) => ({ plugin, def })),
      read: async target => {
        const view = await read(target.plugin, target.def as ConfigDef, target.name);
        if (view === undefined) return undefined;
        const declaration = declared(target.plugin, target.def as ConfigDef) as ConfigDeclaration;
        const slot = slotFor(declaration, target.name) as Slot;
        const inEffect = settled.get(slot.path)?.evaluated.inEffect;
        // The load the read made has just checked the text in effect, so this is the check it kept, not a parse.
        const checked = inEffect === undefined ? undefined : check(declaration.def, slot.path, inEffect.text);
        return {
          path: view.path,
          exists: view.exists,
          text: view.text,
          etag: view.etag,
          status: statusOf(settled.get(slot.path)?.evaluated),
          ...(view.issues.length === 0 ? {} : { issues: view.issues }),
          ...(checked?.ok === true ? { written: checked.written } : {}),
        };
      },
      write: async (target, edit, writeOptions = {}) =>
        writeOutcome(
          typeof edit === 'string'
            ? await write(target.plugin, target.def as ConfigDef, target.name, edit, writeOptions)
            : await write(
                target.plugin,
                target.def as ConfigDef,
                target.name,
                { patch: edit.patch },
                writeOptions,
                edit.within === undefined && edit.deep === undefined
                  ? undefined
                  : { within: edit.within, deep: edit.deep },
              ),
        ),
      remove: async (target, writeOptions = {}) =>
        await removeOutcome(target.plugin, target.def as ConfigDef, target.name, writeOptions),
      held: () => heldOf(settled),
      confirm,
      discard,
    }),
  };
}
