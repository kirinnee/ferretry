import { z } from 'zod';
import type { TailService, TailServiceContext } from './bus/hosted.ts';
import { defineEvent, defineHook } from './define.ts';
import { PROTOCOL } from './session.ts';
import type { Carrier, SessionMode } from './session.ts';

/** The Kernel's own hooks (§3.5 table). The taker lists are the security-path allowlists; changing one is reviewed. */

export const CarrierKeySchema = z.enum(['direct', 'relay', 'tunnel', 'webrtc']);
export const Carriers = defineHook('carriers', {
  mode: 'provide',
  key: CarrierKeySchema,
  value: z.custom<Carrier>(),
  takers: ['connections'],
});

export const SessionModeKeySchema = z.enum(['device', 'pair', 'member', 'guest', 'link']);
export const SessionModes = defineHook('session.modes', {
  mode: 'provide',
  key: SessionModeKeySchema,
  value: z.custom<SessionMode>(),
  takers: ['access', 'registry', 'gate'],
});

/** One `fy doctor` check. `run` reads only the plugin's own ports; never a secret in `detail`. */
export interface DoctorCheck {
  readonly id: string;
  readonly title: string;
  run(): Promise<DoctorFinding>;
}
export interface DoctorFinding {
  readonly state: 'ok' | 'warn' | 'fail';
  readonly detail: string;
  readonly fix?: string;
  /**
   * The row's name when it is not "<plugin>: <check>" (today's rows were named for the thing checked: `tmux`,
   * `claude`, `loopback firewall`). The report's `name`.
   */
  readonly name?: string;
  /** The kind of consequence a miss has (today's `requirement`); absent: a failure is `required`, a warning `optional`. */
  readonly requirement?: 'required' | 'capability' | 'optional' | 'alternative';
  /** The thing checked does not apply on this host (today's `n/a` row): present and never a warning. */
  readonly notApplicable?: true;
}
export const DoctorChecks = defineHook('doctor.checks', { mode: 'contribute', item: z.custom<DoctorCheck>() });

/** Who measured the memory this computer's ferrets may use (Terminals): the shares and defaults of `limits.yaml` are counted from it. */
export interface MemoryBudget {
  bytes(): Promise<number | undefined>;
}
export const MemoryBudgets = defineHook('memory.budget', { mode: 'contribute', item: z.custom<MemoryBudget>() });

/** The one key `config.ask-title` and `config.ask-list` are provided under: the folder of project settings. */
export const CONFIG_ASK_ITEMS = 'projects';

/**
 * WHAT A PERSON CALLS ONE ITEM of a folder of settings files, whose file is named by a number (a project's settings file), so that a settings ask
 * shows the project by its name and handle and never by its number. The plugin that owns the items gives it (Projects). Alone it is enough for an
 * ask about the file's own settings.
 */
export interface ConfigAskTitle {
  /** The item as a person knows it ("Ferretry (+ferretry)"); `undefined`: nobody knows that item. */
  read(item: string): Promise<string | undefined>;
}
export const ConfigAskTitles = defineHook('config.ask-title', {
  mode: 'provide',
  key: z.literal(CONFIG_ASK_ITEMS),
  value: z.custom<ConfigAskTitle>(),
  takers: ['projects'],
});

/**
 * A LIST KEPT OUTSIDE THE FILE that the same ask may change in the same yes (the Git accounts a project uses), given by the plugin that keeps it
 * (Git accounts). Names for a person, `refs` for the write; no login, key or value of the plugin's own. With no provider an ask that carries such a
 * list is refused in one sentence and nothing is done; an ask about the file alone does not need it.
 */
export interface ConfigAskList {
  /** What the list holds now: the names a person reads, and the refs as they stand (`write` is told them). `undefined`: nobody knows that item. */
  read(item: string): Promise<{ readonly names: readonly string[]; readonly refs: readonly string[] } | undefined>;
  /**
   * What the list would hold if it were set to `wished`: the names it would show, and the `refs` `write` takes; or the one sentence that
   * refuses it (a name nobody knows). Writes nothing.
   */
  after(
    item: string,
    wished: readonly string[],
  ): Promise<
    | { readonly ok: true; readonly names: readonly string[]; readonly refs: readonly string[] }
    | { readonly ok: false; readonly sentence: string }
  >;
  /**
   * Puts `refs` in, ONLY IF the list still holds `was` (the refs `read` gave when the person was shown it): else nothing is written and the
   * sentence says it moved. A refusal is a sentence, never a throw.
   */
  write(
    item: string,
    refs: readonly string[],
    was: readonly string[],
  ): Promise<{ readonly ok: true } | { readonly ok: false; readonly sentence: string }>;
}
export const ConfigAskLists = defineHook('config.ask-list', {
  mode: 'provide',
  key: z.literal(CONFIG_ASK_ITEMS),
  value: z.custom<ConfigAskList>(),
  takers: ['git-accounts'],
});

/** A plugin turned on or off, or the daemon restarted on a new build (§9.6). A core event. */
export const PluginsChanged = defineEvent('kernel.plugins-changed', z.strictObject({ generation: z.number().int() }));

/**
 * One declared config file moved on disk or in state (written, held for the owner, confirmed, discarded, broken,
 * fixed, removed): what an open settings card or file editor re-reads on, over `GET /v1/bus` (it replaces today's
 * `/v1/events?topic=config` stream). The file's path under `config/`, its plugin, its state and its disk etag (the one
 * `GET /v1/config/file` answers) — NEVER its text, a value or a sentence. A frame reaches only a caller whom
 * `GET /v1/config/file` would let read that file. It is the app's: no plugin hears it in-process (a plugin hears its
 * own files through `ConfigPort.watchState`).
 */
export const ConfigChanged = defineEvent(
  'kernel.config-changed',
  z.strictObject({
    plugin: z.string().min(1).max(64),
    path: z.string().min(1).max(512),
    state: z.enum(['absent', 'valid', 'invalid', 'held']),
    etag: z.string().min(1).max(128),
  }),
);

/** What ferrets asked to have turned on or off moved (`GET /v1/config/asks`): how many wait. No name, no reason. */
export const FerretAsksChanged = defineEvent(
  'kernel.ferret-asks-changed',
  z.strictObject({ open: z.number().int().min(0).max(1000) }),
);

/**
 * The feature name `GET /v1/health` lists so that a `fy` released before 5.0 never opens the host's admin token against
 * this daemon. Such a `fy`, in a ferret's pane, presents the ferret's own `fys_` credential only to a daemon whose health
 * lists this name; and after a `401` it reads health again and, when the name is missing, takes that as PROOF of an
 * older daemon and sends the request again with the admin token. A 5.0 daemon always takes the ferret's credential
 * (Gate resolves it on every route), so it always lists the name: its `401` to an unknown or revoked credential is the
 * answer, never a reason to fall back. Only a daemon that really is older (whose health lacks the name) still earns the
 * fallback, and that is the older CLI's own rule.
 */
export const SESSION_CREDENTIAL_FEATURE = 'session.credential.1';

/** `GET /v1/health` (§9.6). `features` is optional to read: only {@link SESSION_CREDENTIAL_FEATURE} is ever listed. */
export const HealthSchema = z.strictObject({
  protocol: z.literal(PROTOCOL),
  version: z.string(),
  /**
   * The commit time (unix seconds) this daemon was built from: orders two builds of one version (`BUILD_TIME`). This
   * daemon always says it; only a reader's test double leaves it out, and an app reads a daemon without it as older.
   */
  build: z.number().int().nonnegative().optional(),
  /** The pull request a TRY build (a fy-try test instance) belongs to; absent from every other build. */
  tryInstance: z.number().int().positive().optional(),
  /**
   * That this daemon is a TEST instance and which kind (`try`: a fy-try pull-request instance; `preview`: the owner's 5.0 preview).
   * Absent from every other build. An app reads it PER MACHINE to skip the passkey prompts for THIS machine alone and to draw the
   * red banner; the daemon is the only one that enforces its own passkey gate, so a daemon saying it waives nothing but its own.
   */
  testInstance: z.enum(['try', 'preview']).optional(),
  features: z.array(z.string()).optional(),
});
export type Health = z.infer<typeof HealthSchema>;

/** At most this many characters of a machine name (today's `PAIRING_DEVICE_NAME_MAX_LENGTH`). */
export const MACHINE_NAME_MAX_LENGTH = 100;

/**
 * The name an owner gives a machine (`config/host.yaml` `name`): trimmed, 1 to 100 characters, any printable Unicode.
 * Control and format characters are REFUSED, not stripped, so what the owner typed is what every device shows. The same
 * rule as the pairing wire's daemon name, so a name that is set always passes it.
 */
export const MachineNameSchema = z
  .string()
  .refine(value => !/[\p{Cc}\p{Cf}]/u.test(value), 'a machine name cannot hold a control or invisible character')
  .transform(value => value.trim())
  .pipe(z.string().min(1, 'a machine name cannot be empty').max(MACHINE_NAME_MAX_LENGTH));

/**
 * `GET /v1/plugins`, projected by Gate per standing (§9.6). `contract` is the effective contract hash. `daemonName` is
 * what this machine is called (the owner's name, else its host name): served here because the inventory is read by an
 * authenticated caller only, where `GET /v1/health` is pre-auth and relay-reachable. Gate's projection never carries
 * it (it projects the plugin list); the route adds it, and a daemon older than the field answers without it.
 */
export const PluginInventorySchema = z.strictObject({
  protocol: z.literal(PROTOCOL),
  daemonName: z.string().optional(),
  /**
   * This daemon runs in simple mode (`simple: on` in `plugins.yaml` at its boot): only the core and the chat set run. Said
   * only when true; the app uses it to hide the UI of a chat-set plugin that asks for that (`Manifest.simpleModeUi`).
   */
  simpleMode: z.literal(true).optional(),
  /**
   * The wire version this daemon speaks (CORE-44): a client that does not speak it shows one sentence and "Update this
   * machine", and no older wire is spoken. Optional until the PR that sets it; a reader treats absent as "not yet named".
   */
  wireVersion: z.number().int().positive().optional(),
  plugins: z.array(z.strictObject({ id: z.string(), on: z.boolean(), contract: z.string() })),
});
export type PluginInventory = z.infer<typeof PluginInventorySchema>;

// ─── manifest declarations the kernel will read instead of hard-coded lists (CORE-56) ─────────────────────────────

/**
 * `agentReach`: the configuration files an AGENT may name for this plugin, replacing the kernel's own list
 * (`host/config/agent-reach.ts`). Each entry names a file or a folder under `config/` and the sentence for what it holds.
 */
export interface AgentReachDecl {
  /** A file (`warden.yaml`) or a named-file folder (`logins/`), relative to `config/`. */
  readonly path: string;
  readonly holds: string;
}

/** `itemKinds`: the kinds of item this plugin owns (a card, an ask), so the kernel names none of them. */
export interface ItemKindDecl {
  readonly kind: string;
  readonly noun: { readonly singular: string; readonly plural: string };
}

/** `workSwitch`: the one setting that turns this plugin's background work on or off, so the kernel names no plugin. */
export interface WorkSwitchDecl {
  /** The config file (relative to `config/`) and the key in it. */
  readonly file: string;
  readonly key: string;
}

/** `signer`: this plugin may ask the daemon to sign a named kind of record with its identity (never a raw payload). */
export interface SignerDecl {
  readonly records: readonly string[];
}

/**
 * The 4 optional manifest fields CORE-56 makes the kernel read. They are grouped here so the manifest takes one
 * `Pick` and the kernel reads one shape; nothing reads them in CORE-0.
 */
export interface ManifestKernelFields {
  readonly agentReach?: readonly AgentReachDecl[];
  readonly itemKinds?: readonly ItemKindDecl[];
  readonly workSwitch?: WorkSwitchDecl;
  readonly signer?: SignerDecl;
}

/**
 * A plugin's `tail` half (ferret tails, CORE-30/31): the Tail host composes it from a generated registry and hands it
 * only roots (read), masks and its own state. Generic over the translator the plugin supplies; the ferrets contract
 * names that type, so this leaf names none of its vocabulary.
 *
 * A half has a `translator` (a harness's transcript reader), a `service` (methods the plugin answers in the Tail host, named
 * `<plugin>.…`: the host merges them and leaves out any that clash or name another plugin), or both. A half with neither is
 * a type error.
 */
export type TailImplementation<Translator = unknown> = {
  readonly half: 'tail';
  /** The plugin's id, as its manifest names it. */
  readonly plugin: string;
  /**
   * The file whose presence says this machine is signed in to the harness: what a linked host says of its own login without
   * launching anything. `directory` is under the user's home unless the environment variable names another. Absent: the
   * harness cannot be offered from a linked host yet.
   */
  readonly hostSignIn?: {
    readonly directory: string;
    readonly directoryVariable?: string;
    readonly file: string;
  };
} & (
  | { readonly translator: Translator; readonly service?: (context: TailServiceContext) => TailService }
  | { readonly translator?: undefined; readonly service: (context: TailServiceContext) => TailService }
);
