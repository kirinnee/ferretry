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
