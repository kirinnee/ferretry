import type { SpawnPort } from './ports/spawn.ts';
import type { BuildHash, HelloFrame, HelloRefusalCode, HostPrincipal, WelcomeFrame } from './bus/index.ts';
import type { LinkOpen } from './session.ts';

/**
 * THE KERNEL-BOUND PORT FOR A HOST LINK (Gate provides it): who may link, and what a hello from a linked Tail host is
 * answered with. It lives here, and not in Gate's contract, because the kernel builds the link's bus and imports no core
 * contract (§7.4). Gate's own `HostsApi.admission` has this shape, so Gate re-offers it as is.
 */

/** The answer to a linked host's hello: its welcome and who it is, or the refusal code. */
export type HostLinkHello =
  | { readonly ok: true; readonly welcome: WelcomeFrame; readonly principal: HostPrincipal }
  | { readonly ok: false; readonly code: HelloRefusalCode };

/** What the kernel decides for the link it builds: the one build this daemon runs, and what a linked host is welcomed with. */
export interface HostLinkOptions {
  readonly build: () => BuildHash;
  readonly welcome: (hostId: string) => WelcomeFrame;
}

/** The two decisions a link needs from Gate. */
export interface HostLinkAdmission {
  /** Whether this proven holder may open a link now: the one refusal an unknown or revoked host gets. */
  admit(open: LinkOpen): Promise<boolean>;
  /** Judges the bus hello of a link. Identity comes from the host key the link proved, never from the hello. */
  hello(open: LinkOpen, hello: HelloFrame): Promise<HostLinkHello>;
}

export interface HostLinkAdmitter {
  admission(options: HostLinkOptions): HostLinkAdmission;
}

/** What a host machine learns from the hosted relay directory: an address to dial now, or why there is none. */
export type LinkRelayAdvertised =
  | { readonly kind: 'available'; readonly relayUrl: string }
  | { readonly kind: 'none'; readonly sentence: string };

/** Asks the directory, fresh each time. */
export type LinkRelayDirectory = (signal?: AbortSignal) => Promise<LinkRelayAdvertised>;

/**
 * How the plugin that owns the directory hands its reader to `fyd tails link`: through the generated hosted registry
 * (`<package>/tail/link-relay.ts`), so the kernel imports no plugin. The fetch is the kernel's.
 */
export type LinkRelayDirectoryFactory = (
  fetcher: (url: string, init?: RequestInit) => Promise<Response>,
) => LinkRelayDirectory;

/** A folder the owner of a linked machine allowed, as that machine tells it: never its path. */
export interface LinkOfferedFolder {
  readonly name: string;
  readonly harness: readonly string[];
  /** Whether an unattended (`auto`) ferret may start there. */
  readonly auto: boolean;
}

/** A harness sign-in that lives on the linked machine: its name, never a credential. */
export interface LinkHostLogin {
  readonly harness: string;
  readonly name: string;
  readonly signedIn: boolean;
}

/** A folder a linked machine's owner allowed, as that machine resolves it now. Never sent to the daemon. */
export interface LinkAllowedFolder {
  readonly path: string;
  /** Changes when another folder is put at the path. */
  readonly identity: string;
  readonly harness: readonly string[];
  readonly auto: boolean;
}

/** What a linked host says it offers: what its owner typed there (`fyd tails allow`) and the logins it has. */
export interface LinkHostOffer {
  readonly folders: readonly LinkOfferedFolder[];
  readonly logins: readonly LinkHostLogin[];
}

/** One ferret's pane on a linked machine, as the kernel asks for it: the command was built there, from named choices. */
export interface LinkedPane {
  readonly ferret: string;
  readonly command: readonly string[];
  /** The folder consent allowed, as that machine resolved it. */
  readonly cwd: string;
  /** The programs the command execs through at the pane's one pid, ending in the harness. */
  readonly execChain: readonly string[];
  readonly harness: string;
  /** Typed into the pane once the harness is ready, never an argument. */
  readonly prompt?: string;
}

/** What a start came to when a pane runs. `failed` only when it is certain that nothing runs; anything else is thrown. */
export interface LinkedStarted {
  readonly failed?: string;
  /**
   * The ferret runs, and its first prompt is not known to have reached it. `not-typed`: certain, so it may be sent.
   * `unknown`: it may be in the pane already, so nothing sends it again by itself. Absent: typed, or there was none.
   */
  readonly prompt?: 'not-typed' | 'unknown';
}

/** The tmux acts a linked machine does for its daemon, and no other. Each names a ferret, never a pane. */
export interface LinkedPanes {
  readonly start: (pane: LinkedPane) => Promise<LinkedStarted>;
  /** That ferret's own session; true once nothing of it runs, also when nothing did. */
  readonly stop: (ferret: string, how: 'polite' | 'now') => Promise<boolean>;
  /** `true`: its pane runs. `false`: proved that nothing of it does. `undefined`: cannot be told now. */
  readonly alive: (ferret: string) => Promise<boolean | undefined>;
}

/** How the plugin that owns the tmux runner hands it to a linked machine (`<package>/tail/runner.ts`). */
export type LinkedPanesFactory = (ports: {
  /** Runs programs with the pane environment and nothing else. */
  readonly spawn: SpawnPort;
  /** The private tmux socket, in this host's state folder. */
  readonly socketPath: string;
  /** The names of the environment `spawn` gives, never a value. */
  readonly environmentNames: readonly string[];
  readonly now: () => number;
  readonly sleep: (ms: number) => Promise<void>;
}) => LinkedPanes;

/** What a harness plugin is given to build one launch on a linked machine (`<package>/tail/launch.ts`). */
export interface LinkedLaunchInput {
  /** The ferret's private folder, made empty by the kernel (0700). */
  readonly home: string;
  readonly cwd: string;
  readonly model?: string;
  readonly effort?: string;
  readonly mode: 'auto' | 'interactive';
  readonly conversation: { readonly kind: 'new' | 'resume'; readonly id: string };
  readonly instructions: string;
  /** Writes one file into the home (0600). */
  readonly write: (name: string, text: string) => Promise<void>;
  /** The program's absolute path on this machine, or nothing. */
  readonly which: (program: string) => string | undefined;
  /** This machine's own environment, to read where its sign-in is kept. Never passed on as it is. */
  readonly hostEnvironment: Readonly<Record<string, string | undefined>>;
}

export type LinkedLaunch =
  | { readonly command: readonly string[]; readonly execChain: readonly string[] }
  | { readonly failed: string };

export interface LinkedLaunchHalf {
  readonly harness: string;
  /** The names in a home that hold the conversation: all that is left of a home once its ferret is gone, for a resume. */
  readonly keeps: readonly string[];
  readonly build: (input: LinkedLaunchInput) => Promise<LinkedLaunch>;
}
