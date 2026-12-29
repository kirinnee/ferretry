import type { z } from 'zod';
import type { Op } from '../contract/act.ts';
import type { ConfigDef, EventDef, HookDef, PortToken, StateFileDef } from '../contract/define.ts';
import type { ItemKind, PluginApi } from '../contract/ids.ts';
import type { ManifestKernelFields } from '../contract/kernel.ts';
import type { PublicDoorPermission, RootName, RouteKey } from '../contract/ports.ts';
import type { MemberRouteDescriptor, RouteDescriptor, ScopedRoute } from '../contract/route.ts';
import type { SocketDescriptor } from '../contract/socket.ts';
import type { InstructionWhen, Word } from '../contract/snapshot.ts';
import type { PluginKind } from './kinds.ts';
import type { SettingsGroupId } from './settings-groups.ts';
import type { SettableDecl } from './settables.ts';
import type { ReadOnlySpawnEntry } from './read-only-spawn.ts';
import type { TailHalfDecl } from './tail.ts';
import type { PluginJobDecl, PluginOsLimits } from './plugin-limits.ts';
import type { ContextMenuDecl, LayoutDataDecl, OverlayDecl, PostProcessingDecl } from './ui-hooks.ts';
export type { ReadOnlySpawnEntry } from './read-only-spawn.ts';
import type { WritePinPermission } from '../contract/root-write.ts';

export { DATA_KINDS, type PluginKind } from './kinds.ts';

// actions ──────────────────────────────────────────────────────────────────────────────────────────────────────────

/** A route as declared: `'GET /v1/board'` plus the full descriptor (§7.1). */
export interface RouteDecl<Key extends string = string> extends RouteDescriptor {
  readonly key: Key;
}

export interface SocketDecl<Key extends string = string> extends SocketDescriptor {
  readonly key: Key;
}

export interface MemberRouteDecl<Key extends string = string> extends MemberRouteDescriptor {
  readonly key: Key;
}

/** The descriptor of an agent tool: a route's, minus method and path. */
export type ToolDescriptor = Omit<ScopedRoute, 'method' | 'path' | 'precedence' | 'available'>;

/** An MCP tool for ferrets (§3.3). A tool-kind plugin names the `Op` of each act; the generator refuses one without. */
export interface ToolDecl<Name extends string = string> extends ToolDescriptor {
  readonly name: Name;
  readonly op?: Op;
  readonly summary?: string;
  readonly input?: z.ZodType;
  /** Added plugins supply JSON Schema as data; the host never evaluates author code while discovering tools. */
  readonly inputSchema?: Readonly<Record<string, z.infer<ReturnType<typeof z.json>>>>;
}

/** One option a verb takes, as `fy <verb> --help` lists it: the flag as typed (`--compact-at <tokens|auto>`) and its sentence. */
export interface VerbOptionDecl {
  readonly flag: string;
  readonly help: string;
  /** The verb refuses to run without it (`error: required option '--scope <scope>' not specified`), before any handler. */
  readonly required?: boolean;
  /**
   * Accepted but not listed by `--help`: a synonym, a former name an agent's old instructions still use, or a flag the
   * verb reads only to refuse it with a sentence of its own. The shell refuses every option a verb does not declare, so an
   * option the verb's code reads is declared — listed, or hidden.
   */
  readonly hidden?: boolean;
  /** It speaks of this plugin: while that is off `--help` does not list it, and a value given all the same is left out with one line. */
  readonly withPlugin?: string;
  /** Only its sentence speaks of `withPlugin`: the option stays while that is off, and `--help` says this instead. */
  readonly helpWithout?: string;
}

/** One positional argument a verb takes, as `fy <verb> --help` lists it under Arguments. */
export interface VerbArgDecl {
  /** The placeholder name (`id`, `name`): shown as `<id>`, `[id]` when optional, `[id...]` when variadic. */
  readonly name: string;
  readonly help: string;
  readonly optional?: boolean;
  readonly variadic?: boolean;
}

/** A `fy` verb (code) or an alias to an existing verb (data). */
export interface VerbDecl<Verb extends string = string> {
  readonly verb: Verb;
  readonly summary?: string;
  /**
   * The arguments `fy <verb> --help` lists. An empty array says the verb takes none; leaving it out means the verb
   * line's own placeholders (`<id>`, `[name...]`) are shown without a sentence, which a test refuses for a verb in the table.
   */
  readonly args?: readonly VerbArgDecl[];
  /** The options `fy <verb> --help` lists under the summary (only the ones worth naming; the verb's parser owns the rest). */
  readonly options?: readonly VerbOptionDecl[];
  /** Data plugins only: the verb line this alias runs (`card move --to done`). */
  readonly alias?: string;
  /**
   * Declares this verb the default of its group: the bare group (`fy catalog`, `fy catalog --json`) runs it, flags passed
   * through, where a group without one refuses with "needs a sub-verb". At most one per group, and only a direct child.
   */
  readonly default?: boolean;
  /** It speaks of this OTHER plugin: while that is off no help lists it and it answers that the plugin is off. */
  readonly withPlugin?: string;
}

/** A button or menu item on a thing, naming the route it calls; hidden when Gate would refuse this device. */
export interface AppActionDecl<Id extends string = string> {
  readonly id: Id;
  readonly on: 'task' | 'ferret' | 'ask' | 'page' | 'terminal' | 'project' | 'daemon';
  readonly label: string;
  /** A route key of this plugin or of a contract it consumes. */
  readonly calls: string;
}

// ui ───────────────────────────────────────────────────────────────────────────────────────────────────────────────

/** The shell's frame slots (§5.2). Plugin screens may offer their own (`<plugin>.<name>`). */
export type FrameSlot =
  | 'nav'
  | 'top'
  | 'main'
  | 'side'
  | 'bottom'
  | 'composer.tools'
  | 'ferret.side'
  | 'ferret.toolbar'
  | 'card.detail'
  | 'daemon.status'
  | 'home.needs'
  | 'home.ferrets'
  | 'home.left'
  | 'home.today'
  | 'home.foot'
  | 'settings'
  | 'device.settings';
export type SlotName = FrameSlot | `${string}.${string}`;

export interface ScreenDecl<Id extends string = string> {
  readonly id: Id;
  /**
   * Where the screen is served. RELATIVE (`board/:card`) is per daemon, at `/d/<daemon>/board/<card>`; ABSOLUTE
   * (`/join`) is daemon-less and must also say `daemonless: true` (the `screen-paths` check refuses it otherwise).
   */
  readonly path: string;
  /** On purpose, the screen belongs to no daemon (a share link's landing page, first-run setup). Absolute paths only. */
  readonly daemonless?: true;
  /** What the screen is called where the shell names the page (the phone's title bar, the command bar) when it is not a nav place: the plugin's title when left off. */
  readonly title?: string;
  readonly nav?: {
    readonly label: string;
    readonly icon?: string;
    readonly order: number;
    /**
     * Another plugin's place (`<plugin>.<screen>`, as a layout names it) that already holds this one: the entry stands where that place
     * stands and shows only on a machine where its plugin is off.
     */
    readonly insteadOf?: `${string}.${string}`;
  };
  /** `none`: the screen is drawn WITHOUT the shell's chrome (no drawer, bottom nav, side column, title bar or command bar); first-run setup. */
  readonly chrome?: 'none';
  /**
   * `overlay`: the screen keeps its address but is drawn OVER the page the person was on (a panel when wide, a sheet on a phone), which stays
   * mounted with its scroll place, draft and voice; the machine's home page stands under it when there was no page (a link opened cold).
   * Back, Escape and the close button close it.
   */
  readonly layer?: 'overlay';
}

export interface PanelDecl<Id extends string = string> {
  readonly id: Id;
  readonly slot: SlotName;
  readonly order: number;
}

export interface SettingsTabDecl<Id extends string = string> {
  readonly id: Id;
  readonly label: string;
  readonly order: number;
  /**
   * The tab's icon: a name in the app's one icon set (`packages/app/src/shell/icons.tsx` is the vocabulary), drawn beside its
   * label in the Settings list. Optional in the type so older manifests still load; the app's test fails a tab without one.
   */
  readonly icon?: string;
  /** The heading the Settings page lists this tab under (`settings-groups.ts`); a tab that names none is listed last. */
  readonly group?: SettingsGroupId;
  /** Words the command bar finds this tab by, beyond its label (the settings it holds). */
  readonly keywords?: readonly string[];
  /**
   * WHERE this tab's settings are kept: `machine` (the default) on the daemon, for every device paired to it; `device` in this
   * browser only. The Settings page lists each in its own block and says so on the tab.
   */
  readonly scope?: 'device' | 'machine';
  /**
   * `false`: the tab says where each change is saved ITSELF (a switch on the page), so the shell shows no scope chip for it
   * rather than a fixed word the switch can contradict (Layout: "Same on all my devices" / "Just this device"). Default: shown.
   */
  readonly scopeChip?: boolean;
}

/** Renderers are provide hooks of the app (§5.2): one per ask source, one per reference prefix. */
export type RendererDecl<Key extends string = string> =
  | { readonly kind: 'ask'; readonly source: string; readonly key: Key }
  | { readonly kind: 'reference'; readonly prefix: string; readonly key: Key };

/** A layout or theme the plugin brings, as a data file in its package. */
export interface LayoutDecl {
  readonly id: string;
  readonly file: string;
}

// data ─────────────────────────────────────────────────────────────────────────────────────────────────────────────

export type { ItemKind };

export interface ItemDecl {
  readonly kind: ItemKind;
  readonly id: string;
  readonly file: string;
}

export interface DataSection {
  readonly state?: readonly StateFileDef[];
  readonly config?: readonly ConfigDef[];
  /** Queries others and the app may read through the plugin's port. */
  readonly readModels?: readonly string[];
  readonly publishes?: readonly EventDef[];
  readonly subscribes?: readonly EventDef[];
  readonly items?: readonly ItemDecl[];
}

// hooks ────────────────────────────────────────────────────────────────────────────────────────────────────────────

/** Taking a hook is a start-order edge (the offerer is built first). `key` is required for a provide hook. */
export interface HookTake<H extends HookDef = HookDef> {
  readonly hook: H;
  readonly key?: string;
  /** A provide hook whose value is a schema (Asks sources): the schema this taker registers. */
  readonly schema?: z.ZodType;
  readonly priority?: number;
  /** Contribute hooks: the item order. */
  readonly order?: number;
}

export interface HookOffer<H extends HookDef = HookDef> {
  readonly hook: H;
  readonly timeoutMs?: number;
}

// metadata / permissions ───────────────────────────────────────────────────────────────────────────────────────────

export interface InstructionDecl {
  readonly id: string;
  /** A path inside the package: `instructions/board.md`. */
  readonly text: string;
  readonly when?: InstructionWhen;
  /** Where it stands among all texts: lower is read first, default 50; equal ones stand in the order their plugins start. */
  readonly order?: number;
}

/** Which half a step configures: the machine (recorded on the daemon) or this browser (recorded on the device). */
export type OnboardingSide = 'daemon' | 'client';

export interface OnboardingDecl {
  readonly id: string;
  readonly title: string;
  readonly order: number;
  /** Default `daemon`. */
  readonly side?: OnboardingSide;
  /** The segment title in the progress bar; default the plugin's title. */
  readonly group?: string;
  /** True when the step's page is written against `StepHost` (it calls `ready()`/`skip()`): the shell then draws it under a loading cover. A step without it is a legacy page: no cover, Next enabled, recorded done on Next. */
  readonly stepHost?: true;
  /** True when the step only SHOWS something (a tool's Ready page): it never holds the first run open, so adding one to a finished setup never reopens it. */
  readonly informational?: true;
  /**
   * `false` when the step is never ASKED: the setup flow never draws a page for it, answers it with its own default at the
   * closing page (its page is mounted hidden and its registered save runs once), and lists it there as "set for you" with a
   * Change link. Absent means asked.
   */
  readonly asked?: false;
}

/**
 * One `permissions.spawn` / `permissions.network` entry: a program (its name, or the basename of an absolute path) or
 * a host (`*.example.com` for subdomains), or `{ items: kind }` — the programs or hosts NAMED BY the items of that kind
 * (an MCP server's `command` / `url`): the installed, pinned data-plugin items, and the items of the owner's config
 * collection (`itemKind`), read by the kernel when the call is made; refused when no item names it. Only the kind's
 * owner may declare it.
 */
export type PermissionEntry = string | { readonly items: ItemKind } | ResolverEntry;

/**
 * The plugin's own `resolvers[name]()` answers at each call, with no request data. `network` matches exact hosts
 * or host:port; `spawn` matches exact absolute paths or bare basenames. Wildcards and missing/throwing resolvers
 * grant nothing. A name serves only one field. The kernel trusts the plugin's resolver, not its source of answers.
 */
export interface ResolverEntry {
  readonly resolver: string;
}

/** A `permissions.spawn` entry: a program, what installed items name, or what the plugin's own resolver answers. */
export type SpawnEntry = string | { readonly items: ItemKind } | ResolverEntry;

/**
 * `permissions.processes`: the environment variables, by exact name, `kernel.processes.usersOf` may match. A name is
 * a plain variable name (`[A-Za-z_][A-Za-z0-9_]*`); anything else, `'*'` included, matches no variable.
 */
export interface ProcessesPermission {
  readonly environment: readonly string[];
}

/** One entry a history pool may hold: a name in a harness home, and whether the pool keeps it as a folder or a file. */
export interface HistoryPoolEntryDecl {
  /** One plain segment (`projects`, `history.jsonl`): never hidden, never a path, never on the kernel's deny list. */
  readonly name: string;
  /** What the kernel makes in the pool on first use: a `0700` folder, or an empty `0600` file. */
  readonly kind: 'folder' | 'file';
}

/**
 * `permissions.historyPool`: the pool's state tree and the closed list of entries that may be linked to it.
 * `state` is the NAME of one of the plugin's own `data.state` defs, which must be an opaque `<folder>/*` tree
 * (`history-pool/*`); the pool is `state/<plugin>/<folder>`, outside every root, so it is never a credential home.
 */
export interface HistoryPoolPermission {
  readonly state: string;
  readonly entries: readonly HistoryPoolEntryDecl[];
}

/** What it may touch outside its own folder (§3.7). Anything undeclared is refused by the kernel ports. */
export interface Permissions extends PublicDoorPermission {
  /** Only the allow-listed connector may call these declared route templates through Gate. */
  readonly delegate?: readonly RouteKey[];
  readonly roots?: readonly RootName[];
  readonly network?: readonly PermissionEntry[];
  readonly spawn?: readonly SpawnEntry[];
  /**
   * Programs read-only for EVERY invocation (spawn name/path matching; no wildcard or $daemon). Only classifies
   * programs already in spawn; other pinned programs need write authority. An author's contract, not an OS sandbox.
   */
  readonly readOnlySpawn?: readonly ReadOnlySpawnEntry[];
  /** Allows asking for a write pin under the named capability; Gate still checks the caller's own authority. */
  readonly writePins?: readonly WritePinPermission[];
  /** Vault secret names it may use by name (never read). */
  readonly secrets?: readonly string[];
  /**
   * Whole-name PREFIXES for secrets it may use by name through `kernel.secrets` ONLY (Proxies: `PROXY_POOL_`, so each proxy
   * of a pool has its own pair). A prefix is `A-Z`, `0-9` and `_`, starts with a letter, ends in `_` and is at least
   * 3 characters; a name must be longer than it. It widens nothing but the NAME check: the plugin's own configuration
   * must still name the secret as `${secret:NAME}` and the owner must have confirmed that reference. The Vault's
   * reach (`allowedSecretNames`) does NOT read it.
   */
  readonly secretPrefixes?: readonly string[];
  /** Whole-name patterns (no anchors) for secrets this plugin mints, e.g. OAuth tokens.
   * Vault put/remove/list stays limited to these, explicit `secrets`, or its own credential records.
   */
  readonly mintedSecrets?: readonly string[];
  /**
   * It offers the person a PICKER over the names of the secrets this machine holds (Catalogs' install mapping of a
   * `${secret:NAME}` placeholder). The Vault lists it every secret NAME (never a value) and writes it nothing; every
   * other non-core plugin lists only the names it may use or mints.
   */
  readonly secretNamePicker?: true;
  /** It may CREATE a secret under a name the Vault does not hold yet (`VaultApi.putNew`: Runtimes' import); never replace, remove or read one. */
  readonly createSecrets?: true;
  /** Restricts create-only writes (`putNew`) to valid whole-name prefixes; an empty or invalid list grants nothing. */
  readonly createSecretPrefixes?: readonly string[];
  /** It may read back a secret IT MINTED, and only that (the Vault's `mintedValueOf` reader: MCP's and the ChatGPT sign-in's exceptions, docs/secrets.md); the kernel's boot refuses any other plugin that declares it. */
  readonly revealMinted?: true;
  /**
   * It starts a command for a RUNTIME (MCP's check) and may put into that one child exactly the secrets the runtime's
   * profile references (`VaultApi.childEnvironmentForRuntime`; Runtimes answers which). Not a general grant: no other name,
   * no value, only for the call, and only a non-core plugin that declares it is handed the method.
   */
  readonly profileSecrets?: true;
  /** It reads this machine's `/proc` and `/sys` facts through `kernel.hostFacts` (today's Terminals). */
  readonly hostFacts?: true;
  /** It reads THIS process's own `/proc/self/io` and `/proc/self/stat` through `kernel.selfCounters` (Usage's profile), and no other file or pid. */
  readonly selfCounters?: true;
  /** It opens a peer-attested helper channel through `kernel.helperChannel` (Accounts' docker credential helper). Only Accounts may declare it; the boot refuses any other plugin. */
  readonly helperChannel?: true;
  /** It lists the directories the host polls instead of watching through `kernel.fileEvents.polled()` (Usage's profile); it watches none. */
  readonly fileEvents?: true;
  /**
   * It asks `kernel.paths.checkDirectory` whether an owner-named absolute path is a directory (Ferrets' session
   * working directory, today's resolver). The check answers for ANY absolute path with no root and no fence, so a
   * plugin that does not declare it is refused by name.
   */
  readonly checkDirectory?: true;
  /**
   * It resolves a bare executable name to a path through `kernel.paths.which` (Runtimes: whether an MCP server's command
   * and a harness are installed). Bounded and never executing, but it tells what is installed where, so a plugin that
   * does not declare it is refused by name.
   */
  readonly which?: true;
  /**
   * The operator variables `kernel.paths.locate` may read as one command's override (Connections:
   * `['FY_CLOUDFLARED']`), by exact name, each `^FY_[A-Z0-9_]{1,60}$`; `'*'`, a pattern or any other spelling is a
   * name that matches no variable, for a core plugin too. Only with `which`. Absent: every `locate` is refused, and no
   * other variable is ever read.
   */
  readonly whichOverrides?: readonly string[];
  /**
   * The shell variables this plugin's `fy` half may read through `CliContext.readEnvironment` (Logins: the variable
   * names its provider presets declare, for `fy login add --from-env`), by exact name or as one family
   * (`ZAI_*`: a prefix of at least two characters ending in an underscore, then `*`, which answers every set variable
   * of that prefix when it is asked for by that same spelling); a bare `'*'`, any other pattern and every `FY_` name or
   * family match no variable. `CliContext.env` is unchanged. Absent or empty: every read answers nothing, whatever the shell holds.
   */
  readonly cliEnvReads?: readonly string[];
  /**
   * It mints shared trees through `kernel.roots.share` (Skills: one skill folder handed, read-only, to the harness that
   * receives the launch part). It hands another plugin read of a folder it owns, so a plugin that does not declare it
   * is refused by name.
   */
  readonly shareTrees?: true;
  /**
   * The sign-in file basenames it may hand to a receiving plugin through `kernel.roots.shareCredential` (Logins:
   * `['auth.json']`, Codex's sign-in), by exact name, each one plain file name; `'*'`, a pattern or a path matches
   * nothing. Only the plugin that may hold `credentials` can mint, whatever it declares. Absent: every mint is refused.
   */
  readonly shareCredentials?: readonly string[];
  /**
   * It links a harness home's HISTORY entries to ONE shared pool of its own through `RootHandle.linkHistory` on its
   * `agent-homes` handle (Claude Code and Codex: every ferret on the harness reads and continues any other's
   * conversations). The kernel makes `<ferret home>/<entry>` a symlink to the real path of
   * `state/<plugin>/<pool folder>/<entry>`; the list is fixed and closed, and the kernel's own deny list (sign-ins,
   * settings, instruction files, `skills`, `plugins`, any hidden name) holds whatever is declared. See {@link HistoryPoolPermission}.
   */
  readonly historyPool?: HistoryPoolPermission;
  /**
   * It asks `kernel.processes` about this user's live processes and SIGTERMs one that runs from its own folder
   * (Runtimes: an ended Codex ferret's app-server pair). `environment` lists, by exact name, the variables `usersOf`
   * may match (`CODEX_HOME`); nothing else is matched, and `'*'` is a name that matches no variable. Absent: every
   * member is refused naming the plugin.
   */
  readonly processes?: ProcessesPermission;
  /**
   * The basenames `kernel.roots.harnessFile` may open beside a harness home (Runtimes: `['.claude.json']`, the file
   * Claude keeps its user-scope MCP servers in, BESIDE `~/.claude`). Each is matched exactly, as one plain file name;
   * `'*'`, a pattern, a path, `.` or `..` is a name that matches no file. Only with `harness-home` in `roots` and only
   * for the plugin that may hold it. Absent: every `harnessFile` is refused.
   */
  readonly harnessFiles?: readonly string[];
  /**
   * The relative paths a `project-files` handle may reach inside the ONE absolute folder it is scoped to per call (MCP:
   * `['.mcp.json']`; Skills: every skill folder under `.claude/skills` and `.agents/skills`, and everything below it). A pattern is `/`-separated: the first
   * segment a literal name, any other a literal or `*` (exactly one segment), the last may be `**` (everything below the
   * folder before it, at least one entry). Matched case-exactly. Never absolute, never `..`, never a bare `**` or a
   * leading `*` (`plugin-graph` refuses one). Only legal with `project-files` in `roots`. Absent or no match: every name
   * of the root is refused `not_declared`.
   */
  readonly projectFiles?: readonly string[];
  /**
   * It may change the permission bits of an EXISTING name in its writable roots (`RootHandle.setMode`: the harness
   * launch step that makes a copied tool executable). Opt-in: a plugin that holds a writable owner root (`work`,
   * `worktrees`) could otherwise widen an existing folder or file there. `'*'` grants none. Absent: `setMode` is refused
   * with `not_declared`.
   */
  readonly setMode?: true;
  /**
   * The programs `kernel.spawn.start` may start DETACHED (`SpawnOptions.detached`: its own process group, outliving the
   * daemon; Browsers: the platform link opener, `xdg-open` / `open`). Each must also be in `spawn`. Matched as `spawn`
   * matches a name; `'*'` or any pattern names no program, for a core piece too. Absent: every detached start is refused.
   */
  readonly detached?: readonly string[];
  /**
   * The slices of its own below the ferrets' one that `kernel.spawn.start` may start a child in (`SpawnOptions.slice`), by their last
   * word (Voice: `voice`, for `<product>_fleet-voice.slice`). Never a ferret's. Absent: every such start is refused.
   */
  readonly slices?: readonly string[];
  /** It reads the running build's facts and launches the self-update through `kernel.updateHost` (Updates). */
  readonly updateHost?: true;
  readonly publicWeb?: true;
}

/**
 * The plugin a per-needer `provides` entry is built for (§3.7): its id and its EFFECTIVE permissions, the ones the
 * kernel's own ports enforce for it (`effectivePermissions`: a `'*'` in `spawn` or `network` survives for a core id
 * alone). A provider that acts on a caller's behalf narrows what it does to these, so a needer reaches nothing through
 * the provider that its own manifest does not declare. The kernel itself, binding a kernel-bound port, is `kernel`.
 */
export interface Needer {
  readonly id: string;
  readonly permissions: Permissions;
  /**
   * Every `${secret:NAME}` the needer's OWN credential records name (config defs marked `credentialRecords`), as they are IN EFFECT now (asked at each call): a
   * reference added by a plugin or a hand edit is held for the owner and names nothing until the owner confirms it,
   * so only an owner-written reference is here. The needer's records are the needer's to write; a provider may count
   * these names as the needer's own, beside `permissions.secrets`.
   */
  readonly ownedSecretReferences: () => ReadonlySet<string>;
  /**
   * The KERNEL's own answer to "may this plugin reach this host", asked at the call: its `network` entries of every
   * kind (a plain host, an installed item's, a `{ resolver }` answer), exactly what its own `kernel.fetch` allows. A
   * provider that sends a request for the needer asks THIS rather than reading `permissions.network`, which a resolver
   * entry grants nothing through. Absent (a bare needer): only the literal entries count, as `neederMayReach` reads them.
   */
  readonly mayReach?: (hostname: string, host: string) => boolean;
}

/** A state file that names itself like a secret but is not one, with the reason a reviewer can check. */
export interface PublicFileDecl {
  /** Relative to `state/<id>/`, as a `defineState` path is (one `*` at most). */
  readonly path: string;
  readonly reason: string;
}

/**
 * Which of a plugin's state files a ferret must never reach (§7.7, §9.3). The kernel composes every plugin's list into
 * the one list its fence reads (no kernel → plugin import): each `private` entry is pinned by IDENTITY, so a bind mount
 * or alias of it is refused under any name, through any root. A state file named like a secret (key, secret, token,
 * passkey, credential, oauth) must be declared one way or the other, or the manifest is refused.
 *
 * Each `private` entry is pinned by IDENTITY (device and inode) from the first look of the fence index after boot, and
 * a private file CREATED (or replaced) later THROUGH THE DAEMON's state port or internal roots is pinned before that
 * write returns: those writers ask the index to look again first, so a first write has no window. Root calls made
 * after the write returns are covered; a root call already running alongside the write is not. A private file made
 * OUTSIDE the daemon is pinned only at the index's next look, within 250 ms (as in v4): a file a child process makes
 * inside a private folder, unless its owner tells the port with `pinMade` once the child has made it. (A file the CLI's own state port makes is built without the pin, so a private file is never
 * made there: Access's `fy pair --open` redirect page under `pairing-redirects` is made by the daemon,
 * `POST /v1/pair/redirect`.) An entry met through any root under another name, a bind mount included, is refused
 * `fenced` (fail closed). A look that cannot be made fails closed too: the write rejects with `private_unpinned` and
 * every root refuses until a look can be made, and the daemon says once "A private file of <plugin> could not be
 * pinned, so no folder is opened until it can be: <reason>." (again after a private write's look has succeeded in
 * between; the index's own looks do not end the outage for this sentence).
 * There is no second field for this: `private` is the declaration.
 */
export interface PrivacyDecl {
  /** Paths relative to `state/<id>/`: a file, a folder, or a collection (`credentials/*` pins the folder). */
  readonly private?: readonly string[];
  /** Secret-named files that are not secret, each with a written reason. */
  readonly public?: readonly PublicFileDecl[];
}

// the manifest ─────────────────────────────────────────────────────────────────────────────────────────────────────

/** The one declaration (§3.3). Plain data; every field of the "Every field" table. */
export interface Manifest extends ManifestKernelFields {
  // identity
  readonly id: string;
  readonly title: string;
  readonly version: string;
  readonly api: PluginApi;
  readonly core: boolean;
  /**
   * In the fixed chat set (docs/code-plugins.md "Simple mode"): the plugins that stay on when simple mode turns every
   * other plugin off. A chat-set plugin cannot be switched off and may only consume the contracts of core or of other
   * chat-set plugins (`scripts/validate/chat-set-closed.ts`). Absent is false.
   */
  readonly chatSet?: boolean;
  /**
   * A chat-set plugin whose own UI is hidden while simple mode is on (docs/simple-mode.md "What stays on"): the app
   * skips every `ui` contribution of it (screens, panels, settings tabs, renderers, layouts, themes) on a machine that says it runs
   * in simple mode. Its daemon half, its routes and its app half's shell parts (the carriers, the pairing walk) are untouched. Only
   * meaningful with `chatSet: true`. Absent shows the plugin's UI as usual.
   */
  readonly simpleModeUi?: 'hidden';
  /**
   * Off until the owner turns it on: with no line of its own in `config/plugins.yaml` this plugin is OFF, every other one is on.
   * Its `on` line is therefore a loosening (`PluginsConfig`). Never core, in the chat set or needed by a plugin that starts on
   * (`scripts/validate/starts-off-closed.ts`). Absent is false.
   */
  readonly startsOff?: boolean;
  readonly kinds: readonly PluginKind[];
  readonly words?: readonly Word[];

  // listing metadata (optional for an in-tree plugin; an ADDED plugin must give `describe`, and `whatChanged` on every version after its first)
  /** Who wrote it: a name or `name <address>`, shown on the review and in the registry listing. */
  readonly author?: string;
  /** One sentence for the listing: what the plugin does. */
  readonly describe?: string;
  /** What changed since the last version: read at the owner's yes, above the diff. Required on every version of an added plugin after the first. */
  readonly whatChanged?: string;
  /** Optional Linux cgroup and filesystem namespace on the added plugin's process. Off by default, approved per version. */
  readonly osLimits?: boolean;
  /** The requested limits; only legal with `osLimits: true`. Runtime libraries and approved build files are read-only. */
  readonly limits?: PluginOsLimits;
  /** The daemon half may load or run code at run time that was not in the build (`import(name)`, `eval`, a Worker). Default false; true is shown to the owner in red at the yes. */
  readonly loadsCodeAtRunTime?: boolean;
  /** Programs the daemon half may start besides itself (Go, Rust, anything). Declared so the review sheet names them. */
  readonly programs?: readonly string[];
  /** Jobs in an added daemon half. Timers stop when its approved live version is replaced or stopped. */
  readonly jobs?: readonly PluginJobDecl[];

  // dependencies (by token)
  readonly needs?: Readonly<Record<string, PortToken<any>>>;
  readonly uses?: Readonly<Record<string, PortToken<any>>>;
  readonly provides?: Readonly<Record<string, PortToken<any>>>;

  // actions
  readonly actions?: {
    readonly routes?: readonly RouteDecl[];
    readonly sockets?: readonly SocketDecl[];
    readonly memberRoutes?: readonly MemberRouteDecl[];
    readonly cli?: readonly VerbDecl[];
    readonly agentTools?: readonly ToolDecl[];
    readonly app?: readonly AppActionDecl[];
  };

  // ui
  readonly ui?: {
    readonly screens?: readonly ScreenDecl[];
    readonly panels?: readonly PanelDecl[];
    readonly settings?: readonly SettingsTabDecl[];
    /** Settings a person can ask a ferret for in the chat (`settables.ts`): one list, read by `fy setting` and the app. */
    readonly settables?: readonly SettableDecl[];
    readonly renderers?: readonly RendererDecl[];
    readonly layouts?: readonly LayoutDecl[];
    readonly themes?: readonly LayoutDecl[];
    readonly contextMenus?: readonly ContextMenuDecl[];
    readonly postProcessing?: readonly PostProcessingDecl[];
    readonly overlays?: readonly OverlayDecl[];
    readonly layout?: LayoutDataDecl;
  };

  readonly data?: DataSection;

  readonly hooks?: {
    readonly takes?: readonly HookTake[];
    readonly offers?: readonly HookOffer[];
  };

  // order
  readonly order?: { readonly after?: readonly string[]; readonly before?: readonly string[] };
  /** 0–100, default 50: the default for its hook entries. It orders; it never overrides a refusal. */
  readonly priority?: number;

  // metadata (post-build snapshot; no start-order edge)
  readonly instructions?: readonly InstructionDecl[];
  readonly onboarding?: readonly OnboardingDecl[];
  readonly doctor?: readonly string[];

  // `fyd --check` seams (DECISIONS-2 #22). None of them runs at boot.
  /** Ids of PURE descriptive `fyd --check` lines: the half implements `preflight: { [id]: (facts) => lines }`. */
  readonly preflight?: readonly string[];
  /** Ids of bounded probes ONLY `fyd --check` runs: the half implements `selftest: { [id]: { label, run } }`. */
  readonly selftest?: readonly string[];
  /** Ids of the worker thread programs this plugin embeds: the half implements `workers: { [id]: URL }`, which `fyd --check` starts. */
  readonly workers?: readonly string[];

  readonly permissions?: Permissions;

  /** The state files a ferret must never reach, and the secret-named ones that are safe (`PrivacyDecl`). */
  readonly privacy?: PrivacyDecl;

  /** The half the Tail host runs for this plugin. */
  readonly tail?: TailHalfDecl;
}
