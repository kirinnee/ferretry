/**
 * The host link (FT-4, docs/relay-protocol.md §18): the process bus over a sealed session to a process the daemon did not
 * launch. Library code that no boot step calls yet: the Tail host (FT-7b) and the gate's host identity (FT-5) are what do.
 */
export { dialDirect, directLinkUrl, type DirectSocket } from './adapters/direct-carrier.ts';
export {
  createLinkDispatch,
  linkEnd,
  type AcceptedLink,
  type LinkDispatchOptions,
  type LinkEnd,
} from './lib/daemon-end.ts';
export {
  Forwarder,
  FORWARD_HELD_FRAMES,
  prefixed,
  rewrite,
  splitId,
  type ForwardScope,
  type ForwardTransport,
} from './lib/forward.ts';
export {
  DEFAULT_LINK_BACKOFF,
  HostLink,
  LINK_ATTEMPT_DEADLINE_MS,
  LINK_MAX_FRAME_BYTES,
  type Backoff,
  type HostLinkOptions,
  type LinkCarrierName,
  type LinkDial,
  type LinkState,
} from './lib/host-link.ts';
export { openHostLink, type HostKeySigner, type LinkClient, type OpenedLink } from './lib/open-link.ts';
export {
  SessionClient,
  type CarrierEnd,
  type ClientCarrier,
  type SessionClientDeps,
} from '../session/client/lib/client.ts';
export { HostKeyFile, HostKeyUnusable } from './adapters/host-key-file.ts';
export { redeemHostCode, type HostKeyPair, type RedeemClient, type Redeemed } from './lib/redeem.ts';
export { hostLinksAtBoot } from './lib/boot.ts';
export { realTailsLinkPorts } from './adapters/tails-link-real.ts';
export { runTailsLink, type TailsLinkPorts } from './lib/tails-link.ts';
export {
  createHostLinks,
  linkedKind,
  linkWelcome,
  LINK_HOST_METHODS,
  type HostLinks,
  type HostLinksOptions,
} from './lib/link-bus.ts';
