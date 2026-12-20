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
