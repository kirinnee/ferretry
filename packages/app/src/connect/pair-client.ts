/**
 * THE PAIRING CLIENT, WITHOUT THE APP: the few pieces a program that is not a browser (the worker, `fyw`) needs to redeem a
 * pairing code over a sealed `pair` session. A leaf entry, not the barrel: the barrel carries the whole shell, and a worker
 * binary must not compile it in. Nothing here is new; each line re-exports what the browser's own pairing walk already uses,
 * so there is one `pair` client and two programs that run it.
 */
export { PairingOutcomeUnknownError, pairOnLeg } from './connector.ts';
export { directDial, type SocketLike } from '../session/direct-dial.ts';
export { RelayPairingRefusedError, RelaySessionError, type RelayPairingOutcome } from '../session/session-client.ts';
export { WebCryptoRelayCrypto } from '../session/webcrypto.ts';
export type { PairDirectInput, PairingKey, PairingLeg } from './provides.ts';
export { HEARTBEAT_REQUEST, type PrivateKeyHandle, RELAY_CLOSE_CODES } from '../session/wire/index.ts';
export type { CarrierDial } from '../session/session-transport.ts';

/**
 * The same seam also carries what a registered worker needs to STAY connected: the app's own session transport (stream
 * sessions, the key-rotation port and its pending-key recovery), so `fyw run` opens its link with the code the browser's
 * streams run, not a second reading of the protocol.
 */
export {
  type AmendedRotation,
  type RotatingSession,
  type RotationRequest,
  SessionTransport,
  type SessionKeyRotation,
} from '../session/session-transport.ts';
export type { SocketListeners, TransportSocket } from '../client/transport.ts';
