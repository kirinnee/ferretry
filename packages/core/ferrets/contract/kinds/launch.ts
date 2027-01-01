import type { FencedPath, FerretId, InstructionEntry, SharedCredential, SharedTree } from '@ferretry/kernel/contract';
import type { JsonValue, Result } from '@ferretry/std';
import type { FerretRole, HarnessKey, PackId } from '../ids.ts';
import type { CompactionExtras } from '../compaction-text.ts';
import type { InitialAttachment, StartOptions } from '../port.ts';
import type { LoginAccount } from './login.ts';

// ─── launch ───────────────────────────────────────────────────────────────────────────────────────────────────────

/** Everything one start of one ferret is: identity, where, which harness and login, and what plugins added. */
export interface LaunchSpec {
  readonly ferret: FerretId;
  readonly name: string;
  readonly role: FerretRole;
  readonly parent?: FerretId;
  readonly pack?: PackId;
  readonly harness: HarnessKey;
  readonly runtime?: string;
  readonly login?: string;
  readonly model?: string;
  readonly effort?: string;
  /**
   * The ferret's mode (the record's own): an `interactive` ferret has an owner at the pane and so keeps the harness's
   * question tool; an `auto` one has nobody to answer, so the tool is withheld. ABSENT is unattended (`auto`), the rule
   * the Runtimes wrappers have always applied (`FY_SESSION_MODE` unset). Set by Ferrets from the record on every launch
   * (a start, a resume, Restart CLI, a move, a revive), so every launch of one ferret decides the tool the same way.
   */
  readonly mode?: 'interactive' | 'auto';
  /**
   * This ferret's OWN compaction choice, in tokens or `auto` (its session config, else its start options). A
   * `launch.parts` taker resolves it against the login's default and the model's window; ABSENT means the login's default.
   */
  readonly compactAt?: 'auto' | number;
  /** The work folder, fenced (`WorkFolders`). */
  readonly folder: FencedPath;
  /** The ferret's home under the harness's own `agent-homes` root: the harness's `homeFor` answer, unchanged. */
  readonly home: FencedPath;
  /** Instructions from the post-build snapshot, filtered by `when`, ordered. */
  readonly instructions: readonly InstructionEntry[];
  /**
   * The absolute folders, all inside THIS ferret's own session folder (`FERRET_READABLE_FOLDERS`), its agent is pointed
   * into to read what it was sent. Set by Ferrets only (never a `launch.parts` taker), so no plugin can widen what an
   * agent reads without asking. A harness that asks before reading outside the work folder lets its agent READ these
   * (and only read) without asking, in its own spelling (Claude: `--allowedTools=Read(//<folder>/**)`); one whose
   * sandbox already reads anywhere (Codex) adds nothing. Absent: nothing is pre-allowed.
   */
  readonly readable?: readonly FencedPath[];
  /** What `launch.parts` takers added for this ferret. */
  readonly parts: readonly LaunchPart[];
  /**
   * The login's or machine's sign-in FILE, shared with this harness (`LoginKind.credential`, `MachineCredentials`), which
   * the harness asks the kernel to link into its own home (`RootHandle.linkCredential`). Set by Ferrets from Logins only, never by
   * a `launch.parts` taker, so no plugin can put a credential into another's launch; and a taker is never handed it
   * (`LaunchPartSource.parts` takes the spec without it). It is single-use in the kernel: the one link the harness makes
   * spends it, and each launch mints its own. Absent: nothing to link.
   */
  readonly credential?: SharedCredential;
  /** Optional companion sign-in files from Logins, named by the source. Only the kernel decides each link's destination. Never handed to launch.parts. */
  readonly credentialFiles?: Readonly<Record<string, SharedCredential>>;
  /**
   * The account ids the launch's login signs in as (`LoginKind.account`), set by Ferrets at a RESUME only. Two ids and nothing
   * else; a harness that does not compare conversation owners ignores it.
   */
  readonly account?: LoginAccount;
  /** The first message, when the owner gave one. */
  readonly prompt?: string;
  readonly harnessConversation?: string;
  /**
   * The start's options as they were given (today's start fields: harness flags, fast, remote control, the supervision
   * timers, …), kept in `details.json` so every resume launches with the same ones. `model` and `effort` are also
   * lifted to their own fields above.
   */
  readonly options?: Omit<StartOptions, 'title'>;
}

/** One piece a plugin adds to a launch (`launch.parts`): an MCP server, a skill, a shell, an instruction, env. */
export type LaunchPart =
  | {
      readonly kind: 'mcp';
      readonly name: string;
      readonly config: JsonValue;
      /**
       * Set for a server a project's own configuration file could change key by key (Codex reads `.codex/config.toml` over its
       * home): the harness also passes the server as a top-layer override, so that file cannot turn it on or add to it.
       * A harness with no such layer ignores it.
       */
      readonly pin?: true;
      /** A generated server name yields to a harness settings server of the same name, even if settings changed during launch. */
      readonly yieldsTo?: 'settings';
    }
  | {
      readonly kind: 'skill';
      readonly name: string;
      /**
       * Not used to materialize anything: a skill reaches the home only through {@link tree}, and a part with no tree is
       * skipped (no project skill is copied or linked, owner decision !A466).
       */
      readonly path?: FencedPath;
      /**
       * The skill folder, shared by the plugin that holds it (`kernel.roots.share`, Skills) for the harness that
       * materializes it in the ferret home (`RootHandle.copyShared`). Unforgeable and valid for this launch: it
       * serialises as its folder name only, so a part read back from a record carries no usable tree.
       */
      readonly tree?: SharedTree;
    }
  | { readonly kind: 'shell'; readonly name: string; readonly env: Readonly<Record<string, string>> }
  | {
      readonly kind: 'instruction';
      readonly id: string;
      readonly text: string;
      /** Ferretry's OWN fixed words in `text`, without what was added for this ferret (Pack's routing line): a ferret that runs is told when they change. Never a person's words. */
      readonly rule?: string;
    }
  /** Names and `${secret:NAME}` references only; never a value. */
  | { readonly kind: 'env'; readonly env: Readonly<Record<string, string>> }
  /**
   * Plain variables a plugin gives THIS pane (r9 B4: the ssh-agent socket and git settings of the Git account a project
   * is linked to). Unlike `env` they are judged at launch: a name the launch or login owns (`PATH`, `HOME`, `FY_*`, the
   * token variables) or a `${secret…}` value refuses the launch, naming `plugin`. Values are paths and words, never secrets.
   */
  | {
      readonly kind: 'pane-env';
      readonly plugin: string;
      readonly env: Readonly<Record<string, string>>;
      /**
       * Absolute folders put FIRST on this pane's `PATH` (r9 B10: Ferretry's `gh` shim). The launch composes
       * `PATH = <every prepend, in order>:<the PATH the pane already has (its login's or a shell part's), else the daemon's>`; a relative folder, a `:` or a control character in a
       * folder refuses the launch naming `plugin`. `env` may still never name `PATH`.
       */
      readonly pathPrepend?: readonly string[];
      /**
       * This ferret's Git is an account of Ferretry, or it had one: the person's own ssh keys are not for it. A harness with a sandbox of
       * its own keeps `~/.ssh` unreadable in it. Nothing outside that sandbox changes.
       */
      readonly personSshKeys?: 'hidden-in-sandbox';
    }
  /**
   * The PROJECT settings a harness is pinned to (Registry W1d, docs/repo-trust.md): the repository's own settings files as the
   * owner approved them, read ONCE by the plugin that judged them and handed here as data, so the harness never opens the
   * live files. `documents` are the parsed settings documents, lowest precedence first. A harness that reads project settings
   * from files of its own (Claude: `.claude/settings*.json`) reads only these instead, and still loads the repository's memory
   * files from `directories`; a harness with no such layer ignores it. A launch is refused, never started on the live files,
   * by the same plugin's required source when it cannot be pinned. `content` is set when the repository is TRUSTED by the
   * owner: only then are its own skills, agents and commands (which can run shell lines, skip permission prompts or carry
   * their own tools) loaded for the ferret; absent or false, none of them is.
   */
  | {
      readonly kind: 'project-settings';
      readonly plugin: string;
      readonly documents: readonly JsonValue[];
      readonly directories: readonly string[];
      readonly content?: boolean;
    }
  /**
   * Where the harness squeezes its own conversation, in tokens (a login's `compactAt`, once it is a number: `auto` adds
   * nothing). The Claude harness writes it into its private settings file as `autoCompactWindow`, the Codex harness gives it
   * on the command line. A ferret's own size with no such part beside it was not used, and the launch says so.
   */
  | { readonly kind: 'compact'; readonly at: number }
  /**
   * The runtime's default model: what this harness is to start on when nothing closer names one. The Claude harness writes it
   * as the `model` of the ferret home's own settings, so the ferret's own pick, a project's settings and the model a resumed
   * conversation is on all still win.
   */
  | { readonly kind: 'model'; readonly model: string }
  /**
   * What a plugin adds, in its own words, to what a ferret is told around a compaction (Board's task, the agenda's items), one part
   * for each thing. The harness composes its compaction texts from all of them (`compactionExtrasOf`); none, and the texts name no plugin.
   */
  | ({ readonly kind: 'compaction' } & CompactionExtras)
  /**
   * What the login this ferret spends says about itself, as the login's own non-secret account file records it: the
   * organisation type (`claude_max`, `claude_team`, `claude_enterprise`, …), absent when it names none or cannot be read.
   * The Claude harness decides from it whether to give the ferret Ferretry's message channel by default. Never a token.
   */
  | { readonly kind: 'account'; readonly organizationType?: string };

/** What a `launch.parts` taker contributes: a source asked per launch (a contribute item is static; the parts are not). */
export interface LaunchPartSource {
  /**
   * A launch cannot be judged right without this source's answer (a login's compaction trigger is one): when it throws,
   * the launch is refused with nothing started, instead of the source being skipped. A source that is only an
   * addition (lessons, a skill) leaves this off and is skipped when it fails.
   */
  readonly required?: boolean;
  parts(spec: Omit<LaunchSpec, 'parts' | 'credential' | 'credentialFiles'>): Promise<readonly LaunchPart[]>;
  /**
   * OPTIONAL, for a rule whose words depend on a switch ANOTHER source set (an `env` part such as `FY_PACK`): called once
   * every source has answered, with all of what they said (this source's own first answer included). Its parts stand in
   * this source's place, after its own. It is judged like `parts`: when it throws, an optional source is skipped and a `required` one refuses the launch.
   */
  after?(
    spec: Omit<LaunchSpec, 'parts' | 'credential' | 'credentialFiles'>,
    answered: readonly LaunchPart[],
  ): Promise<readonly LaunchPart[]>;
  /**
   * OPTIONAL, for Ferretry's own rules: their fixed words as a launch would say them NOW to a ferret that runs, from the switches its own launch was given.
   * It reads and changes nothing. A ferret is told when they are others than it has (docs/launch-settings.md).
   */
  rulesNow?(
    ferret: Pick<LaunchSpec, 'role' | 'parent' | 'mode'> & { readonly switches: Readonly<Record<string, string>> },
  ): Promise<readonly { readonly id: string; readonly text: string }[]>;
}

/**
 * A launch refused with the sentence a person reads: thrown by a harness (its home's directory chain is unsafe) or by a
 * required launch-part source. The message must be plain words: never a value read from a file, an environment or a
 * secret. Any other failure on the launch path is refused with a generic sentence instead, because a port's error text
 * can carry launch values.
 */
export class LaunchRefusal extends Error {
  override readonly name: string = 'LaunchRefusal';
}

/** A required {@link LaunchPartSource} refusing the launch (see {@link LaunchRefusal}). */
export class LaunchPartsRefusal extends LaunchRefusal {
  override readonly name = 'LaunchPartsRefusal';
}

/**
 * What a start's opening message does with the files attached to it (`fy start -f`, today's `initialAttachments`).
 * Decoding, bounding, extracting a document's text and wording the section the agent reads belong to the attachment
 * owner (Conversation); Ferrets writes the planned files into the ferret's own `attachments/` folder and appends the
 * section to the task. `directory` is the absolute folder the files will be written into; every planned `file` is in it.
 * A refusal (too many files, too large, an unsafe name, undecodable bytes) is a sentence for the caller, never a throw.
 */
export interface OpeningAttachmentsSource {
  plan(request: {
    readonly attachments: readonly InitialAttachment[];
    readonly directory: string;
  }): Result<OpeningAttachmentsPlan, string>;
}

/** The section to append to the opening message, and every file to write before the agent is told about it. */
export interface OpeningAttachmentsPlan {
  readonly section: string;
  readonly files: readonly { readonly file: string; readonly contents: Uint8Array | string }[];
}
