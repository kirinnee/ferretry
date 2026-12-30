/**
 * What a harness plugin can hand Runtimes so that harness's runtime behaviour lives in the harness's own plugin.
 *
 * The kit rides on the one port the owner already fills (`ProfileComponentSource.kit`, `./component-source.ts`): Claude Code
 * and Codex each already give Runtimes a settings source, and Runtimes already looks it up per harness. Every member is
 * OPTIONAL: a harness that does not give one cannot do that thing, and Runtimes says so with `unsupportedHarnessSentence`
 * (`./harness-words.ts`) and does not borrow another harness's answer.
 *
 * A member is added here only with the move that fills it, and what a member exchanges is written in plain contract types
 * (documents are `SettingsObject`s), so a plugin never imports Runtimes' daemon.
 */

import type { DownloadProgress, FerretsApi } from '@ferretry/core-ferrets/contract';
import type { ProcessesPort, RootHandle } from '@ferretry/kernel/contract';
import type { GivenByLogin, LoginPlace } from '@ferretry/plugin-logins/contract';

import type {
  KitHostLogin,
  KitHostDocumentRead,
  KitHostSetup,
  KitHostScanInput,
  KitImportSetup,
  KitHarvestInput,
  KitHarvestParts,
} from './harness-kit-host.ts';

export type {
  KitHostLogin,
  KitHostDocumentRead,
  KitHostSkill,
  KitProjectInstructionHint,
  KitHostSetup,
  KitHostScanInput,
  KitImportSetup,
  KitImportedEnvironment,
  KitHarvestInput,
  KitHarvestParts,
  KitProviderRow,
  KitFoundProvider,
} from './harness-kit-host.ts';

/** A settings or config document as a plain object (a parsed `settings.json` / `config.toml`). */
export type KitSettingsObject = Readonly<Record<string, unknown>>;

/** How one document on a runtime's launch line is spelled. */
export type KitSettingsFormat = 'json' | 'toml';

/** One MCP server of the account model, as a kit renders it. Exactly one of `command` or `url` is set. */
export interface KitMcpServer {
  readonly command?: string;
  readonly args?: readonly string[];
  readonly env?: Readonly<Record<string, string>>;
  readonly url?: string;
  readonly auth?: 'oauth';
}

/** A server's variables, split by how a document carries them. */
export interface KitServerEnvironment {
  /** Variables written as literal values. */
  readonly literal: Readonly<Record<string, string>>;
  /** Variables forwarded from the launch environment by name, because their value names a secret. */
  readonly forwarded: readonly string[];
}

/** The agent-permission words a fixed layer is built for (Settings › Agent permissions). */
export type KitAgentPermissions = 'auto' | 'skip';

/** What a plugin is asked for to build the layer a launched agent gets last. */
export interface KitFixedLayerInput {
  readonly agentPermissions: KitAgentPermissions;
  /** The folder the agent is launched in. */
  readonly cwd: string;
  /** The `fy` executable the tools server runs as. */
  readonly fyCommand: string;
  /** Whether the installed harness accepts `--permission-mode auto` (only Claude asks). */
  readonly acceptsAutoPermissionMode: boolean;
  /** What every agent is told: the tools and the settings rules. Runtimes owns the words; the harness only places them. */
  readonly instruction: string;
}

/** What one fixed-layer entry is for, as the read-only lock shows it. */
export type KitFixedPurpose =
  | 'permission-mode'
  | 'skip-prompt'
  | 'trust'
  | 'onboarding'
  | 'remote-control'
  | 'one-time-prompts'
  | 'no-questions'
  | 'no-alt-screen'
  | 'tools'
  | 'instructions';

/** One locked entry of the fixed layer: a document key, or a bare launch flag. Runtimes spells its `key` from its `path`. */
export interface KitFixedEntry {
  readonly purpose: KitFixedPurpose;
  readonly target: 'settings' | 'claude-json' | 'launch';
  readonly path: readonly string[];
  readonly value: unknown;
}

/** The fixed layer for one harness, or the sentence that says why an auto launch cannot be honoured. */
export type KitFixedLayerResult =
  | {
      readonly ok: true;
      readonly layer: {
        readonly entries: readonly KitFixedEntry[];
        /** Launch arguments, appended after every flag the profile carries. */
        readonly args: readonly string[];
        readonly settingsOverlay?: KitSettingsObject;
        readonly rules?: string;
        readonly configJson?: KitSettingsObject;
        /**
         * The flags this layer takes over from a profile, by how much of the command line each uses (`bare`: the flag alone,
         * `value`: it and the next token unless written `--flag=value`, `config`: `-c key=value`, taken over only for the keys the
         * layer sets). REQUIRED, because it is the other half of the layer: a layer that names its own permission option without
         * saying which of a profile's it replaces would launch with BOTH options and lose the override report.
         */
        readonly supersededFlags: Readonly<Record<string, 'bare' | 'value' | 'config'>>;
        /** Bare flags the layer passes itself: a profile that carries the same flag does not pass it twice (a strict parser refuses that). Absent: none. */
        readonly carriedFlags?: readonly string[];
        /** The `-c key` settings the layer decides, for the flags whose `config` shape it replaces by key (the tools server's own table is always the layer's). Absent: none. */
        readonly fixedConfigKeys?: readonly string[];
      };
    }
  | { readonly ok: false; readonly refusal: { readonly kind: string; readonly message: string } };

/** What a plugin is asked for to find where a credential lives. */
export interface KitCredentialInput {
  readonly store: 'host' | 'ferretry' | 'environment';
  readonly userHome: string;
  /** Where the person's own harness home is, when it can be named. */
  readonly hostHome?: string;
  /** What the credential's own `env` authenticates with, for an `environment` store. */
  readonly env?: Readonly<Record<string, string>>;
  /** The file or directory the login-keeper named for a Ferretry-kept login. */
  readonly signInFile?: string;
  /** The variables the login-keeper named for a Ferretry-kept login's runtimes (a Claude login's one secure-storage variable). */
  readonly variables?: Readonly<Record<string, string>>;
}

/** Where one credential lives, as a kit says it. Never a credential value. */
export type KitCredentialResolution =
  | { readonly kind: 'stored'; readonly directory?: string; readonly file?: string; readonly secureStorage?: string }
  | { readonly kind: 'environment'; readonly env: Readonly<Record<string, string>>; readonly args?: readonly string[] }
  | { readonly kind: 'unavailable'; readonly reason: string };

/** A link a runtime's home holds to a credential file: its own path, pointing at the file. */
export interface KitCredentialLink {
  readonly path: string;
  readonly target: string;
}

/** What a plugin is asked for to write the config documents of one runtime home. */
export interface KitDocumentsInput {
  /** The settings the runtime would write, with the profile's layers and the fixed layer already merged. */
  readonly settings: KitSettingsObject;
  /** The servers the profile contributes, each already rendered by {@link RuntimesHarnessKit.renderMcpServer}, by name. */
  readonly servers: Readonly<Record<string, KitSettingsObject>>;
  /** The merged `hooks` block of a hooks component, when the profile has one; the harness chooses which document holds it. */
  readonly hooksBlock?: KitSettingsObject;
}

/** The documents one runtime home holds. */
export interface KitDocuments {
  readonly settings: KitSettingsObject;
  /** A second document whose top-level keys are each replaced whole before launch (Claude's `.claude.json`). */
  readonly claudeJson?: KitSettingsObject;
  /** Where in `settings` the servers were written, so Runtimes can name which of the person's own settings one replaced. */
  readonly serversAt?: readonly string[];
}

/** One setting a plumbing key writes: a settings path and its value. */
export interface KitPlumbingEntry {
  readonly key: string;
  readonly path: readonly string[];
  readonly value: unknown;
  /** Set when the entry replaces the person's own value at its path (Codex's); unset when it chains it (Claude's status line). */
  readonly replacesOwn?: true;
}

/** What a plugin is asked for to name the plumbing keys a runtime's settings always carry. */
export interface KitPlumbingInput {
  /** The settings the runtime would write, so a command the person already set can be chained. */
  readonly settings: KitSettingsObject;
  /** The status line command for this runtime, given the person's own command when their settings name one. */
  readonly statusLine?: (ownCommand?: string) => string;
  /** The shared history pool's SQLite directory, for a runtime that keeps one (Codex). */
  readonly sqliteHome?: string;
}

/**
 * Whether a server reached at `url` speaks the older SSE transport rather than streamable HTTP. Read from the path's last
 * segment (`…/sse`), the convention every SSE server Ferretry has seen follows.
 */
export function isSseUrl(url: string): boolean {
  const pathname = new URL(url).pathname.replace(/\/+$/, '');
  return pathname.split('/').at(-1)?.toLowerCase() === 'sse';
}

/** One model a runtime offers, as the catalog of its login lists it. */
export interface KitRuntimeModel {
  readonly id: string;
  readonly label: string;
  readonly tier?: 'best' | 'balanced' | 'fast';
  readonly context?: number;
  readonly efforts: readonly string[];
  readonly defaultEffort?: string;
  readonly note?: string;
  readonly available: boolean;
}

/** What a plugin is asked for to name a runtime's extra environment and files. */
export interface KitExtrasInput {
  /** The directory every runtime of the harness shares its state database in. */
  readonly sqliteHome: string;
  /** The runtime's own state directory under its home. */
  readonly statePath: string;
  /** What the runtime offers: the login's catalog (when it has one), its models, and the one it launches with. */
  readonly models: {
    readonly catalog?: { readonly id: string };
    readonly entries: readonly KitRuntimeModel[];
    readonly default: string | undefined;
  };
  /** The runtime's generated settings. A person's own setting is theirs and stands. */
  readonly settings: KitSettingsObject;
}

/** What a harness adds to a runtime beyond the common launch. */
export interface KitExtras {
  readonly env: Readonly<Record<string, string>>;
  /** A model catalog file the runtime reads, with its text, the launch arguments that name it and how it is recorded. */
  readonly catalog?: {
    /** The file's name inside the runtime's state directory. */
    readonly file: string;
    /** The absolute path the launch arguments name. */
    readonly path: string;
    readonly text: string;
    readonly args: readonly string[];
    /** The format of the text, published so a machine that updated rewrites the file. */
    readonly format: number;
  };
}

/** What `ferrets.changed` says of one ferret. */
export interface KitFerretChange {
  readonly ferret: string;
  readonly state?: string;
  readonly gone?: true;
}

/** What an ended ferret's follow-up stands on, from the kernel's roots, processes and clock and the published fleet. */
export interface KitEndHost {
  /** The published accounts of the fleet. */
  readonly inventory: {
    accounts(): Promise<readonly { readonly kind: string; readonly wrapper: string; readonly home: string }[]>;
  };
  /** `kernel.roots.root('fleet')`, unscoped. */
  readonly fleet: RootHandle;
  readonly processes: Pick<ProcessesPort, 'runsFrom' | 'usersOf' | 'programsOn' | 'terminate'>;
  /** `<FY_HOME>/fleet/homes`: the only place a runtime's config directory may be. */
  readonly homesDirectory: () => string;
  readonly sleep: (milliseconds: number) => Promise<void>;
  /** The published wrapper of a runtime by its name, or `undefined` when none is published under it. */
  wrapperOf(runtime: string): Promise<string | undefined>;
}

/** What a harness plugin is asked for when a ferret stops. */
export interface KitEndInput {
  readonly ferrets: Pick<FerretsApi, 'get'>;
  /** `undefined` while the host offers none: the follow-up then does nothing. */
  readonly host: KitEndHost | undefined;
  /** A line for the daemon log when a follow-up could not run. Names no value. */
  readonly warn?: (message: string) => void;
  /** The owner is to be told why a ferret never started. */
  readonly launchFailed: (failure: {
    readonly ferret: string;
    readonly runtime: string;
    readonly message: string;
  }) => void;
}

/** What a launch's autonomous prelude is asked for. */
export interface KitAutonomousPreludeInput {
  /** The variable that points the harness at its home, as Runtimes' wrapper exports it. */
  readonly homeEnv: string;
}

/**
 * The instruction argument of a launch, split around the place the ferret's sections go: the wrapper writes the shell
 * word `before`, then the sections, then `after` (an empty `after` writes nothing). Both parts are quoted by Runtimes.
 */
export interface KitInstructionArgument {
  readonly before: string;
  readonly after: string;
}

/** What a harness adds to the launch line of a runtime's wrapper script. */
export interface KitWrapper {
  /** The shell `case` patterns of the arguments that may name a conversation to resume. */
  readonly conversationArgs: string;
  /** The arguments that start a runtime on a model. */
  modelArgs(model: string): readonly string[];
  /** A per-ferret section as this harness's own argument carries it, before Runtimes quotes it for the shell. */
  quoteSection(text: string): string;
  /** The instruction argument with a place for the sections, or `undefined` for any other argument. */
  instructionArgument(arg: string): KitInstructionArgument | undefined;
  /** The lines that withhold the question tool from an agent. */
  questionLines(): readonly string[];
  /** Arguments the wrapper supplies itself (`questionLines`), which the exec line drops from the launch's own. */
  readonly suppliedArguments?: readonly string[];
  /** What an auto launch prepares first (Claude's first-run seed). Absent: nothing. */
  autonomousPrelude?(input: KitAutonomousPreludeInput): readonly string[];
  /** What an auto launch writes after the conversation claim, to trust the folder it starts in (Codex). Absent: nothing. */
  trustFolderLines?(): readonly string[];
  /** Lines that ask the installed harness about a flag, run before the auto launch's `exec`. */
  promptSnapshotLines?(command: string): readonly string[];
}

/** What a harness is asked about the components that reach it, to say which it only half reads. */
export interface KitPartialSupportInput {
  /** The instructions components that reach the harness and have a body, by name. */
  readonly instructions: readonly { readonly name: string; readonly body: string }[];
  /** The MCP servers that reach the harness and are reached at an address, by name. */
  readonly mcp: readonly { readonly name: string; readonly url: string }[];
  /** The skills components that reach the harness, by name, with their items. */
  readonly skills: readonly { readonly name: string; readonly items: readonly string[] }[];
  /** Each skill item's frontmatter keys, by item name. */
  readonly skillFrontmatter: Readonly<Record<string, readonly string[]>>;
}

/** One thing the harness only half reads: which component, and what that means for it, in the product's words. */
export interface KitPartialSupportNote {
  readonly kind: 'instructions' | 'mcp' | 'skills';
  readonly name: string;
  readonly reason: string;
}

/** One place inside a harness home that a profile asset lands, beyond the three every harness has (settings, instructions, skills). */
export interface KitAsset {
  readonly field: 'settings' | 'memory' | 'skills' | 'hooks' | 'hooksDir' | 'mcp';
  /** Destination name inside the runtime's home. For `skills` it names the container, and each selected item lands beneath it. */
  readonly dest: string;
  /** `link`: the destination IS the source; `copy`: the source's bytes at the last apply; `generated`: composed from a stack of layers. */
  readonly materialization: 'link' | 'copy' | 'generated';
  /** Set only for the layered settings field: the format its layers merge into. */
  readonly format?: KitSettingsFormat;
}

/** A settings document and the launch flags that go with it. */
export interface KitPairItem {
  readonly settings: KitSettingsObject;
  readonly flags?: string[] | undefined;
}

/**
 * One address, one key: what of a profile does not count beside a login. The harness owns which of its names are a place or a key;
 * Runtimes writes a home and a launch file without them. Names and pure functions only.
 */
export interface KitOnePair {
  /** Where a login of variables sends its key by itself. */
  place(given: GivenByLogin): LoginPlace;
  /** The names of the document and its flags that do not count beside a login of this place, in name order. */
  leftOut(item: KitPairItem, place: LoginPlace): readonly string[];
  /** Whether what the login's store holds decides about something in it: with an account in the store another part counts than without. */
  dependsOnStore(item: KitPairItem): boolean;
  without(item: KitPairItem, names: readonly string[]): KitPairItem;
  /** The settings that send a signed-in login to an address it names itself. */
  goTo(address: string): KitSettingsObject;
  /** The document's lines that name a place or bring a key, by name. */
  lines(settings: KitSettingsObject): Readonly<Record<string, unknown>>;
  /** Words of which one stands in every settings file that names a place. A launch file looks for them; plain letters only. */
  readonly words: readonly string[];
}

/** What a harness plugin hands Runtimes for the harness it owns. Every member is optional; see the file comment. */
export interface RuntimesHarnessKit {
  // Words.
  /** The command that starts the harness: `claude`, `codex`. */
  readonly command?: string;
  /** The variable that points the harness at its home. */
  readonly homeEnv?: string;
  /** The settings file the harness reads and its format. */
  readonly settingsFile?: { readonly format: KitSettingsFormat; readonly file: string; readonly directory: string };
  /** What installs the harness, and what it is called to the person. */
  readonly install?: {
    readonly npm: string;
    readonly cask: string;
    readonly nixpkgs: string;
    readonly label: string;
  };
  /**
   * Ferretry's own pinned copy of the harness, for a machine where no package manager can install it (none present, no write access,
   * a read-only nix npm). Runtimes plans a manager first and falls back to this; it never runs a vendor script or `sudo`.
   * Absent: the harness has no pinned copy and the manager plan is all there is.
   */
  readonly installer?: {
    /** The one sentence shown before it runs: what is downloaded, from where, and its size. */
    readonly command: string;
    /**
     * What a person may run by hand for the SAME pinned version (`npm install -g <package>@<version>`) when the install fails,
     * so the hand-over is a command and not the sentence above. Absent: Runtimes hands over its own manager command.
     */
    readonly manualCommand?: string;
    /** Run the pinned install. An expected failure is answered, never thrown. */
    readonly run: (
      /** Told how far the download is (received, total bytes), when the program is a pinned download. */
      onBytes?: DownloadProgress,
    ) => Promise<{ readonly installed: boolean; readonly reason?: string; readonly sentence?: string }>;
    /** The absolute path of the pinned copy when it is on disk and runs, else `undefined`. Cheap: no launch of the harness. */
    readonly installed: () => Promise<string | undefined>;
  };
  /** The model catalog a sign-in lists models from. Runtimes reads it from its table of plugin-off facts (`harness-kind.ts`), which a drift test pins to this. */
  readonly signInCatalog?: string;
  /** Whether every runtime of the harness keeps its state database in one directory they share (the shared history pool). */
  readonly keepsSharedState?: true;
  /** Whether a host login of this harness names its organization type in the person's own account file. */
  readonly hostOrganization?: true;
  /** Skill folders the harness keeps for itself, which a skills component may not use. */
  readonly ownedSkillEntries?: readonly string[];
  /**
   * The settings the harness's built-in profile (`ferretry-<harness>`) holds so it works well alone: a settings component body, with
   * no permission among them. Absent: the built-in profile holds none.
   */
  readonly comfortSettings?: KitSettingsObject;
  /**
   * Where a profile's assets land in this harness's home, BEYOND the three every harness has: Runtimes derives the settings document
   * (`settingsFile`), the instructions file (`importSetup.instructionsName`) and the `skills` folder itself, so a kit that gives none of
   * these still lands them where the base did; it names only what is its own (Claude's `.mcp.json`, Codex's hooks).
   */
  readonly assets?: readonly KitAsset[];
  /** Whether the harness offers fast mode on a model, from the id alone. Claude's is a rule on the id; Codex's is the live account's to say. */
  fastSupport?(model: string): boolean;

  /** What of a profile does not count beside a login. Absent: the harness takes no address from a profile. */
  readonly onePair?: KitOnePair;

  // The layer every launched agent gets last, and the mode it is built for: `permissionMode` in the harness's own file, read live (none: skip).
  fixedLayer?(input: KitFixedLayerInput): KitFixedLayerResult;
  permissionMode?(): KitAgentPermissions;
  // The credential store.
  credentialStore?(input: KitCredentialInput): KitCredentialResolution;
  /** Whether the host home the caller names (`KitCredentialInput.hostHome`) is this harness's own; a kit that finds its home itself leaves it out. */
  readonly namesHostHome?: true;
  credentialEnvironment?(resolution: KitCredentialResolution): Readonly<Record<string, string>>;
  credentialLink?(home: string, resolution: KitCredentialResolution): KitCredentialLink | undefined;

  // MCP rendering and config documents.
  renderMcpServer?(server: KitMcpServer, env: KitServerEnvironment, bearer?: string): KitSettingsObject;
  /** Where the host keeps the harness's MCP servers and how to read each: the document it sits in, the table, the keys a component can carry. */
  readonly mcpImport?: {
    /** `mcp` is the user-scope account file a scan reads beside the settings; `settings` is the settings document itself. */
    readonly document: 'mcp' | 'settings';
    readonly format: KitSettingsFormat;
    /** The document's name in a sentence. */
    readonly file: string;
    readonly table: string;
    readonly knownKeys: readonly string[];
    /** Whether a server the host marks `enabled = false` is left out. */
    readonly skipDisabled: boolean;
  };
  configDocuments?(input: KitDocumentsInput): KitDocuments;
  /** Whether the config document keeps servers an earlier Ferretry wrote, so an upgrade can prove which were Ferretry's. */
  readonly keepsPriorServers?: true;
  /** What the harness reads only in part among the components that reach it. */
  partialSupport?(input: KitPartialSupportInput): readonly KitPartialSupportNote[];
  plumbing?(input: KitPlumbingInput): readonly KitPlumbingEntry[];

  // Login notes and host import.
  loginNote?(login: KitHostLogin): string;
  scanHost?(input: KitHostScanInput): Promise<KitHostSetup>;
  readonly importSetup?: KitImportSetup;
  /** The project folders the host keeps state for, from the user-scope account file a scan read. Names only. */
  projectFolders?(mcp: KitHostDocumentRead | undefined): readonly string[];
  harvest?(input: KitHarvestInput): KitHarvestParts;

  // The launch line.
  readonly wrapper?: KitWrapper;

  // What one harness adds to a runtime beyond the common launch.
  runtimeExtras?(input: KitExtrasInput): KitExtras;

  // What a harness leaves behind that a ended ferret has to answer for. Never throws: housekeeping never fails an ending.
  onFerretChanged?(input: KitEndInput, change: KitFerretChange): Promise<void>;
  /** Ends what a closed window of this launch file left running in its home, when nothing else uses the home. Never throws. */
  endLeftovers?(host: KitEndHost, wrapper: string): Promise<void>;
}
