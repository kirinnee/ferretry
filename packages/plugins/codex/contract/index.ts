/**
 * @ferretry/plugin-codex/contract — wire schemas, port + token, events, state and config declarations, words.
 * Codex is a harness (§4.3): it takes `harnesses:codex` from Ferrets and offers nothing but a read port.
 */
import { InstantSchema, ITEM_NAME_PATTERN } from '@ferretry/std';
import {
  type FerretId,
  defineConfig,
  defineEvent,
  definePort,
  defineState,
  type Loosens,
  type LoosensWithRemoval,
} from '@ferretry/kernel/contract';
import { z } from 'zod';
import { configDef } from './config-def.ts';
import {
  DiscoverySchema,
  HeldCatalogSchema,
  HarnessConfigSchema,
  type Discovery,
  type HarnessCliView,
  type HarnessConfig,
  type HooksItem,
  HooksItemSchema,
  type SettingsItem,
  SettingsItemSchema,
} from './wire.ts';
import { settingsAddressSentences } from './address-facts.ts';
import { launchFlagsLoosen } from './launch-flags.ts';
import { widenLaunchSettings } from './launch-settings.upgrade.ts';
import { settingsItemAgentHeld } from './settings-hold.ts';

export * from './wire.ts';
export type * from './link.ts';
export type * from './protocol-route.ts';
export { launchFlagsKept } from './launch-flags.ts';

/** The harness key and plugin id. */
export const CODEX = 'codex' as const;

// ─── project servers (what MCP asks before handing a project server's sign-in to a launch) ───────────────────────

/** What a harness decided about one project server for one ferret. Only `disabled` withholds it. */
export type ProjectServerApproval = 'approved' | 'pending' | 'disabled';

export interface ProjectServerQuery {
  readonly ferret: FerretId;
  /** The folder the servers are declared in; the harness keys its per-project decisions by it. */
  readonly root: string;
  /** The `.mcp.json` server names to answer for. */
  readonly servers: readonly string[];
}

/**
 * `read`: one decision per asked server. `unreadable`: the harness's own documents could not be read, so nobody can
 * tell whether a server was declined. `not-taken`: this harness takes no project server's sign-in at all. A reason
 * names a file or a rule, never a document's contents.
 */
export type ProjectServerApprovals =
  | { readonly state: 'read'; readonly servers: Readonly<Record<string, ProjectServerApproval>> }
  | { readonly state: 'unreadable'; readonly reason: string }
  | { readonly state: 'not-taken'; readonly reason: string };

// ─── port ────────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Where in the conversation file a launch began: the file's own conversation id (absent for a fresh start, whose file this
 * launch creates) and the byte length that file had before the process started. A record that begins at or after
 * `position` of that file was written by this launch's process; one before it, by an earlier one or by another machine.
 */
export interface RecordedRollout {
  readonly conversation?: string;
  readonly position: number;
}

/** What a Codex launch record says about the launch: its route, its identity, and where in the conversation it began. */
export interface RecordedLaunch {
  readonly channel?: 'typed' | 'protocol';
  /** One launch generation: two reads that name the same one saw the same launch. */
  readonly launchId?: string;
  readonly rollout?: RecordedRollout;
}

/** What others (Updates, Onboarding, the app) may read about this harness. The harness itself is offered through Ferrets' `harnesses` hook. */
export interface CodexApi {
  /** Where `claude` is, how it was installed, whether Ferretry verified its version. Asks npm only when someone looks. */
  view(): Promise<HarnessCliView>;
  /** What discovery last found; `undefined` before the first look. Never reads the harness's sign-in files. */
  discovery(): Promise<Discovery | undefined>;
  /**
   * What the ferret's CURRENT launch recorded: the route it ran on, its identity and the position in the conversation file
   * where it began, all written before the process started. Read-only, ids and numbers only. Absent, unreadable, or a launch
   * whose record could not be committed is unproved, never inferred from runtime config or from an earlier launch's record.
   */
  recordedLaunch?(ferret: FerretId): Promise<RecordedLaunch | undefined>;
  /**
   * ADDITIVE. Which of a project's `.mcp.json` servers this harness takes for one ferret. Codex has no per-project
   * approval of `.mcp.json` servers: it reads a project's servers from `.codex/config.toml`, and today a Codex launch
   * is handed no project server's sign-in. So it always answers `not-taken`, never "all approved".
   */
  approvedProjectServers?(query: ProjectServerQuery): Promise<ProjectServerApprovals>;
}
export const CodexPort = definePort<CodexApi>('codex');

/** Read models others may call (`manifest.data.readModels`). */
export const CODEX_READ_MODELS = ['view', 'discovery'] as const;

// ─── events ──────────────────────────────────────────────────────────────────────────────────────────────────────

/** An update of `claude` ended (after its write). */
export const CodexUpdateFinished = defineEvent(
  'codex.update-finished',
  z.strictObject({ outcome: z.enum(['succeeded', 'unchanged', 'rolled-back', 'failed']), finishedAt: InstantSchema }),
);

// ─── state (§9.2) ────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Codex's own per-ferret home format. Ferretry writes inside it and never reads its sign-in files: what a login's store holds, a key or an
 * account, only Logins reads, and answers in one word (`LoginsApi.signInKinds`).
 */
export const CODEX_AGENT_HOMES = defineState({
  name: 'agentHomes',
  path: 'agent-homes/*',
  store: 'opaque',
  format: 1,
});

/**
 * The ONE history pool every Codex ferret shares (docs/design/shared-history.md): a plain folder of this plugin's state,
 * never inside `agent-homes`. `sqlite` in it is Codex's state database folder, reached by `CODEX_SQLITE_HOME` (an env var,
 * not a link); the entries below are linked into each ferret home. `auth.json` and `config.toml` stay the ferret's own.
 */
export const CODEX_HISTORY_POOL = defineState({
  name: 'historyPool',
  path: 'history-pool/*',
  store: 'opaque',
  format: 1,
});

/** The entries of a Codex home that are history (v4's list), each linked to the same name in the pool. */
export const CODEX_HISTORY_ENTRIES = [
  { name: 'sessions', kind: 'folder' },
  { name: 'archived_sessions', kind: 'folder' },
  { name: 'history.jsonl', kind: 'file' },
] as const;

/** The folder of the pool that holds Codex's SQLite state (`CODEX_SQLITE_HOME`). */
export const CODEX_POOL_SQLITE = 'sqlite';

export const CODEX_DISCOVERY = defineState({
  name: 'discovery',
  path: 'discovery.json',
  store: 'json',
  format: 1,
  schema: DiscoverySchema,
});

export const CODEX_FAST_CATALOG = defineState({
  name: 'fastCatalog',
  path: 'fast-catalog.json',
  store: 'json',
  format: 1,
  schema: HeldCatalogSchema,
});

/** Per-ferret rollout provenance: baseline plus an explicitly resumed native conversation id. */
export const CodexRolloutBindingSchema = z.strictObject({
  format: z.literal(1),
  home: z.string(),
  baseline: z.array(z.string()),
  /** Whether the baseline saw every rollout already there (absent in a binding written before it was recorded). */
  baselineComplete: z.boolean().optional(),
  /** A pooled launch of a NEW conversation: the first day (`YYYY-MM-DD`) its rollout can be filed under; older days are never read. */
  since: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/u)
    .optional(),
  native: z.string().optional(),
  /**
   * The launch this binding was written for (the same id as the launch record's). The binding is written first and a launch
   * does not start without it, so a launch record whose id is not this one belongs to an EARLIER launch: it never speaks for
   * the running process, in this daemon or after a restart.
   */
  launchId: z.string().uuid().optional(),
});
export type CodexRolloutBinding = z.infer<typeof CodexRolloutBindingSchema>;
export const CODEX_ROLLOUTS = defineState({
  name: 'rollouts',
  path: 'rollouts/*.json',
  store: 'json',
  format: 1,
  schema: CodexRolloutBindingSchema,
});

/** One section's fingerprint: a SHA-256 in hex, never the value it was taken of. */
const SectionDigestSchema = z.string().regex(/^[0-9a-f]{64}$/u);

/**
 * What one ferret was last launched under (W2-c, `Harness.launchSettings`): one fingerprint per section of this
 * plugin's own launch settings, written at every start and resume. Fingerprints and launch metadata only — no setting
 * value, path or environment value is kept — in daemon state, never the ferret's home, where its agent could rewrite it.
 */
export const CodexLaunchSettingsRecordSchema = z.strictObject({
  format: z.literal(2),
  /** One launch generation, changed even when a resume reuses the same native thread and settings. */
  launchId: z.string().uuid().optional(),
  /** Final generated MCP aliases omitted from this launch. Names only; absent on older records means unknown. */
  omittedMcpNames: z.array(z.string().min(1).max(256)).optional(),
  /**
   * Where in the conversation file THIS launch began, read before the process started: the conversation it resumes and the
   * byte length its file already had (a fresh start has no file yet: position 0, no conversation). A rollout record that
   * starts at or after `position` of that same file was written by this launch's process: the proof the Warden's read of a
   * pane ferret needs, with no clock in it. Absent when the file could not be measured, or on an older record: no pane call
   * is then offered until the next launch.
   */
  rollout: z
    .strictObject({ conversation: z.string().min(1).optional(), position: z.number().int().nonnegative() })
    .optional(),
  sections: z.strictObject({
    'permission-mode': SectionDigestSchema,
    'fixed-layer': SectionDigestSchema,
    settings: SectionDigestSchema,
    /** Absent on a record written before hooks were fingerprinted: its hooks are unknown until the next start or resume. */
    hooks: SectionDigestSchema.optional(),
  }),
  /** The runtime this launch ran as (a name, not a secret): the selection of settings and hooks is read for it again. */
  runtime: z.string().min(1).max(128).optional(),
  /** The login the ferret chose for itself, when it did: what counts of the profile is read for it again. Absent: the runtime's. */
  login: z.string().min(1).max(128).optional(),
  /**
   * Where this launch put Codex's databases (`CODEX_SQLITE_HOME`), recorded ONCE where the launch decided it: `pooled`
   * is the history pool's `sqlite` folder, `own` is the ferret's own home. A word, not the folder, so the record keeps
   * no path. Every other program run against the same Codex (`codex queue`) reads it from here instead of working it out
   * again: Codex's queue lives in that folder's `queue_1.sqlite`, so a different guess is a message nobody ever reads.
   * Absent on a record written before it existed: nothing is then known, and the message is typed.
   */
  sqlite: z.enum(['pooled', 'own']).optional(),
  /**
   * The channel this launch ran on, read from the runtime at THIS launch (`resolveChannel`): `protocol` is an app-server in
   * the pane with the TUI joined to it, `typed` the plain TUI. Absent on a record written before it existed: typed.
   */
  channel: z.enum(['typed', 'protocol']).optional(),
});
export type CodexLaunchSettingsRecord = z.infer<typeof CodexLaunchSettingsRecordSchema>;
export const CODEX_LAUNCH_SETTINGS = defineState({
  name: 'launchSettings',
  path: 'launch-settings/*.json',
  store: 'json',
  format: 2,
  upgrade: { from: 1, run: widenLaunchSettings },
  schema: CodexLaunchSettingsRecordSchema,
  onDamaged: { narrower: 'a damaged launch record reads as unknown: nothing to say until the next launch' },
});

// ─── config (§9.2, §7.2) ─────────────────────────────────────────────────────────────────────────────────────────

/**
 * The `machineLoosening` rule for the permission mode. An unset mode means `skip` (owner decision !A525), so only an
 * EXPLICIT `auto` going to `skip` (or being removed, which reads as `skip`) is a loosening; no value to an explicit
 * `auto` is a tightening.
 */
export const harnessConfigLoosens: Loosens<HarnessConfig> = (before, after) =>
  before?.permissionMode === 'auto' && after.permissionMode === 'skip'
    ? ['agents now skip every permission prompt']
    : [];

/**
 * Any change to the harness `binary` or `searchPaths` (added, removed or changed, never judged by its value): the path
 * names the program every new ferret launches, so it is code execution and the owner's to approve (owner decision
 * !A525). Pure and total; the sentences name what changed, never a path.
 */
const harnessPathsChange: Loosens<HarnessConfig> = (before, after) => [
  ...(before?.binary === after.binary ? [] : ['agents now launch a different Codex program (binary changed)']),
  ...(JSON.stringify(before?.searchPaths ?? []) === JSON.stringify(after.searchPaths)
    ? []
    : ['agents now look for the Codex program in different directories (searchPaths changed)']),
];

/**
 * Turning the owner's own `~/.codex` history back ON is a loosening: Ferretry would read conversations it had been told
 * not to. `after` is the parsed file, so a removed `hostHistory` line (or a removed file's default) reads as `true` and is
 * held like an explicit `true`. Turning it off is a narrowing and is never held.
 */
export const harnessHostHistoryLoosens: Loosens<HarnessConfig> = (before, after) =>
  before?.hostHistory === false && after.hostHistory
    ? ['agents now let Ferretry read your own Codex conversations on this computer (hostHistory turned on)']
    : [];

/** What an agent's edit of this file is HELD for: a looser permission mode, history turned back on, or any change of where the program is. */
const harnessConfigHeld: Loosens<HarnessConfig> = (before, after) => [
  ...harnessConfigLoosens(before, after),
  ...harnessHostHistoryLoosens(before, after),
  ...harnessPathsChange(before, after),
];

/** `config/harness-codex.yaml`: the binary, the search directories and the permission mode. */
export const CODEX_CONFIG = configDef(
  defineConfig({
    file: 'harness-codex.yaml',
    schema: HarnessConfigSchema,
    axis: 'configure',
    loosens: harnessConfigHeld,
  }),
);

/**
 * A settings item loosens when an edit adds a launch flag that sets the approval policy or sandbox (`--sandbox`, `-a`,
 * `--full-auto`, `-c approval_policy=…`): the same loosening as a looser `permissionMode`, so an agent's edit waits for
 * the owner and the owner's own edit does not. The launch drops those flags anyway (`./launch-flags.ts`); the hold is so
 * none is ever written unseen.
 */
export const settingsItemLoosens: Loosens<SettingsItem> = (before, after) => [
  ...launchFlagsLoosen(before?.flags ?? [], after.flags ?? []),
  ...settingsAddressSentences(before, after),
];

/** `config/codex/settings/<name>.yaml`: a config document and its launch flags. */
export const CODEX_SETTINGS = configDef(
  defineConfig({
    collection: 'codex/settings',
    name: ITEM_NAME_PATTERN,
    schema: SettingsItemSchema,
    axis: 'configure',
    loosens: settingsItemLoosens,
    heldForAgents: settingsItemAgentHeld,
  }),
);

/**
 * What an AGENT's write of `config/codex/hooks/<name>.yaml` is held for: EVERY add and EVERY change (owner ruling !A525
 * item 9). A hook is a shell command Codex runs on an event, so a new or edited one is code the owner must see; an
 * unchanged file holds nothing. Compared as written (a re-ordered key counts as a change: it fails closed). The sentence
 * never names a command. The owner's write through fy, the app or PUT /v1/config/file is never held; a hand edit or a
 * file copied onto disk is held like any unacknowledged edit until `fy config confirm`.
 */
export const hooksItemHeld: LoosensWithRemoval<HooksItem> = (before, after) => {
  // A removal says it is one (it was "changed hooks": untrue, and a guard may be the one taken away).
  if (after === undefined) return before === undefined ? [] : ['agents no longer run a removed Codex hooks component'];
  return before === undefined
    ? ['agents now run a new Codex hooks component']
    : JSON.stringify(before) === JSON.stringify(after)
      ? []
      : ['agents now run changed Codex hooks'];
};

/** `config/codex/hooks/<name>.yaml`. Same shape as Claude Code's hooks items; Runtimes renders them as the runtime's `hooks.json`. An agent's add or change is HELD (`hooksItemHeld`). */
export const CODEX_HOOKS = configDef(
  defineConfig({
    collection: 'codex/hooks',
    name: ITEM_NAME_PATTERN,
    schema: HooksItemSchema,
    axis: 'configure',
    loosens: hooksItemHeld,
  }),
);
