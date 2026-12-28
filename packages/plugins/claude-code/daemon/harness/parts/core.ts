import type { Harness, RunnerReplyPane } from '@ferretry/core-ferrets/contract';
import type {
  FerretId,
  Clock,
  ConfigPort,
  Redaction,
  RootHandle,
  RootsPort,
  SpawnPort,
  StatePort,
} from '@ferretry/kernel/contract';
import type { LoginStanding } from '@ferretry/plugin-logins/contract';
import type { SelectedComponents } from '@ferretry/plugin-runtimes/contract';
import type { PaneDirectory } from '../../adapters/tmux-pane.ts';
import type { DialogAnswerService } from '../../lib/dialog/service.ts';
import { isConversationId } from '../../lib/harness/claude-path.ts';
import type { PermissionAnswerService } from '../../lib/permission/service.ts';
import type { LocationSource, Probe } from '../../lib/update/ports.ts';
import type { HarnessUpdateSubsystem } from '../../lib/update/service.ts';
import { fenced } from '../../lib/harness/home-files.ts';

export interface ClaudeHarnessDeps {
  readonly roots: RootsPort;
  readonly config: ConfigPort;
  /** This plugin's own state: what each ferret was last launched under (`launch-settings/<ferret>.json`). */
  readonly state: Pick<StatePort, 'read' | 'write' | 'remove' | 'version'>;
  readonly spawn: SpawnPort;
  readonly clock: Clock;
  readonly redaction: Redaction;
  readonly location: LocationSource;
  readonly probe: Probe;
  readonly update: HarnessUpdateSubsystem & { settled(): Promise<void> };
  readonly panes: PaneDirectory;
  /**
   * ONE masked capture of the ferret's pane for a pane draft (`docs/reply-streaming.md`), through Ferrets' harness seam so
   * the runner's own read guards apply; `undefined` when the ferret has no live pane to read. Absent: no draft is offered.
   */
  readonly replyPane?: (ferret: FerretId) => Promise<RunnerReplyPane | undefined>;
  readonly permission: PermissionAnswerService;
  readonly dialog: DialogAnswerService;
  /**
   * The settings and hooks components the launching runtime's profile selects (`selectedComponents`): only those items
   * reach its home, as v4's profile resolution gave `adaptProfile` only the resolved profile's. No runtime selects none.
   */
  readonly selected: (runtime: string | undefined) => Promise<SelectedComponents>;
  /**
   * Where the launch's login sends its key by itself, read fresh at every launch: what of the profile does not count beside it is left
   * out of the home (`contract/one-pair.ts`). Absent: nobody says, and nothing is left out.
   */
  readonly loginStanding?: (launch: {
    readonly login: string | undefined;
    readonly runtime: string | undefined;
  }) => Promise<LoginStanding>;
  /**
   * Whether this host has `/proc` (a Linux kernel fact): a Claude 1-year token launch hands the token over an fd Claude opens as
   * `/proc/self/fd/N`, so on a host without it the launch is refused BEFORE the runner starts and the token never leaves the
   * Vault (security review 2, LOW 1). Absent means "not known to have it": a token launch is refused.
   */
  readonly hasProc?: () => Promise<boolean>;
  /** A fresh conversation id: Claude takes `--session-id`, so the daemon assigns it. */
  readonly newConversationId: () => string;
  /** The user's documented Claude history home; only its projects subtree is read. */
  readonly historyHome: () => Promise<string>;
  /** The `fy` the Ferretry tools server runs as when a ferret gets the channel (default `fy`, found on the ferret's PATH). */
  readonly fyCommand?: string;
  /**
   * Where a link really leads (its fully resolved path), or `undefined` when it leads nowhere. The kernel's roots refuse to
   * follow a link, so this is the one question about a home's `projects` link they cannot answer. Default: `readlink -f` through the spawn port.
   */
  readonly resolveLink?: (path: string) => Promise<string | undefined>;
  /** Says one plain sentence in the daemon log (a pooling that was skipped, a file kept aside); absent: nothing is said. */
  readonly warn?: (message: string) => void;
}

/** One copy `importConversation` made: its name in the pool, and the size and time it had then (another write to it makes it somebody's own). */
interface ImportedCopy {
  readonly relative: string;
  readonly size: number;
  readonly modified: string;
}

/**
 * What every part of the Claude harness is built from: the plugin's wiring and the one piece of state the harness holds
 * (the message ids already typed into a pane). A part reads it; nothing else is shared between parts but the helpers a
 * part exports for another to import.
 */
export interface ClaudeCore {
  readonly deps: ClaudeHarnessDeps;
  readonly delivered: Set<string>;
  /** The pool copies copy-on-link made since boot that no launch has resumed yet, by conversation id: the only ones `takeBackImport` may remove. */
  readonly imported: Map<string, ImportedCopy>;
}

export const TMUX_TIMEOUT_MS = 5_000;
export const FIRST_RECORDS_BYTES = 16 * 1024;

/** The ferret's home handle, through this plugin's own `agent-homes` root. */
export function claudeHome(core: ClaudeCore, ferret: FerretId): RootHandle {
  if (!isConversationId(ferret)) throw new Error('the ferret id must be one plain name');
  return core.deps.roots.root('agent-homes', { ferret, subfolder: ferret });
}

export { fenced };

/** One part's share of `Harness`: the members it serves, every one of them present. */
export type Serves<K extends keyof Harness> = Required<Pick<Harness, K>>;
