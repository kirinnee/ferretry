/**
 * The REAL Kernel session layer for carrier tests: real WebCrypto, the real pre-credential bound and the real proof
 * check, with an in-memory device table standing in for Access. Nothing here loosens what the layer asks; it exists so
 * a carrier's admission is proved against the layer it ships with rather than against FakeSessions.
 */
import type { CarrierLink, HolderId, ModeProof, SessionMode } from '@ferretry/kernel/contract';
import { jsonResponse } from '@ferretry/kernel/contract';
import { testIdentity } from '../../../../core/kernel/testing/identity.ts';
import {
  completeClientHandshake,
  createSessionLayer,
  decodeDaemonHello,
  decodeFrame,
  deviceAuthMessage,
  encodeFrame,
  memberAuthMessage,
  FRAME_KINDS,
  openChannel,
  SESSION_PROTOCOL_ID,
  type SessionId,
  type SessionLayerHost,
  sealRecord,
  signDeviceProof,
  startClientHandshake,
  toBase64Url,
  utf8Bytes,
  WebCryptoSessionCrypto,
} from '../../../../core/kernel/host/session/index.ts';

const sessionCrypto = new WebCryptoSessionCrypto();

/** A `device` (holder named by `deviceId`) or `member` (named by `keyId`) mode over an in-memory key table. */
class MemoryKeyMode implements SessionMode {
  readonly keys = new Map<string, string>();
  constructor(
    readonly principalKind: 'device' | 'member',
    private readonly field: 'deviceId' | 'keyId',
  ) {}
  async holder(proof: ModeProof) {
    const id = (proof.body as Record<string, string>)[this.field] ?? '';
    const key = this.keys.get(id);
    return key === undefined ? undefined : { holder: id as HolderId, key };
  }
  watch(): () => void {
    return () => undefined;
  }
}

/** A `guest` mode that admits the one public registry named `public`. */
class PublicGuestMode implements SessionMode {
  readonly principalKind = 'guest' as const;
  async admit(proof: ModeProof) {
    return (proof.body as { registryId: string }).registryId === 'public'
      ? { holder: 'guest:public' as HolderId }
      : undefined;
  }
  watch(): () => void {
    return () => undefined;
  }
}

/** Let every pending seal, open and dispatch settle. */
export async function settle(rounds = 30): Promise<void> {
  for (let round = 0; round < rounds; round += 1) await new Promise(resolve => setImmediate(resolve));
}

export interface RealSessionLayer {
  readonly layer: SessionLayerHost;
  readonly daemonId: string;
  /** Pairs a device with the mode, then runs hs1 → hs2 and a signed `auth` record over `link`, as a browser would. */
  proveDevice(link: CarrierLink, sessionId: SessionId): Promise<void>;
  /** An `auth` record this daemon must refuse: signed with a key that is not the device's, or naming a device it no longer knows. */
  failDevice(link: CarrierLink, sessionId: SessionId, how: 'wrong-key' | 'unknown-device'): Promise<void>;
  /** The same as {@link proveDevice} for a member: a signed `member` record, which a carrier cannot tell from a device's. */
  proveMember(link: CarrierLink, sessionId: SessionId): Promise<void>;
  /** Runs hs1 → hs2 and sends the sealed keyless `guest` claim for registry `public` over `link`, as a browser would. */
  claimGuest(link: CarrierLink, sessionId: SessionId): Promise<void>;
}

export async function realSessionLayer(): Promise<RealSessionLayer> {
  const identity = await testIdentity();
  const device = new MemoryKeyMode('device', 'deviceId');
  const member = new MemoryKeyMode('member', 'keyId');
  const guestMode = new PublicGuestMode();
  const layer = createSessionLayer({
    crypto: sessionCrypto,
    identity: identity.key,
    modes: key => (key === 'device' ? device : key === 'member' ? member : key === 'guest' ? guestMode : undefined),
    dispatch: async request => jsonResponse({ path: request.path }),
    sockets: { upgrade: async () => ({ outcome: 'unclaimed' }), reauthorize: () => true },
    // Timers never fire: no deadline, lease or renewal interferes with the admission under test.
    clock: { nowMs: () => Date.parse('2026-11-07T09:00:00.000Z'), after: () => () => undefined },
  });
  let devices = 0;
  const presentHolder = async (
    link: CarrierLink,
    sessionId: SessionId,
    kind: 'device' | 'member',
    held: 'own-key' | 'wrong-key' | 'unknown-device',
  ): Promise<void> => {
    devices += 1;
    const key = await sessionCrypto.generateDeviceKey();
    const deviceId = `fy_${kind}_id_${String(devices).padEnd(22, 'x')}`;
    const known = held === 'own-key' ? key : await sessionCrypto.generateDeviceKey();
    if (held !== 'unknown-device')
      (kind === 'device' ? device : member).keys.set(deviceId, toBase64Url(known.publicKeySpki));
    const appSession = toBase64Url(sessionCrypto.randomBytes(16));
    const pending = await startClientHandshake(sessionCrypto, sessionId, identity.daemonId);
    link.inbound(
      encodeFrame({
        kind: FRAME_KINDS.handshake,
        sessionId,
        sequence: 0,
        payload: utf8Bytes(JSON.stringify(pending.hello)),
      }),
    );
    const hello = await nextHandshake(link);
    const daemonHello = decodeDaemonHello(hello);
    if (daemonHello === null) throw new Error('the daemon hello is unreadable');
    const done = await completeClientHandshake(sessionCrypto, pending, daemonHello);
    if (!done.ok) throw new Error(done.reason);
    const proof = await signDeviceProof(
      sessionCrypto,
      sessionCrypto.deviceKeyHandle(key.privateKey),
      kind === 'device'
        ? deviceAuthMessage(done.keys.transcriptHash, 'auth', deviceId, appSession)
        : memberAuthMessage(done.keys.transcriptHash, deviceId, appSession),
    );
    const sealed = await sealRecord(
      sessionCrypto,
      openChannel(sessionId, done.keys, 'client'),
      utf8Bytes(
        JSON.stringify(
          kind === 'device'
            ? { t: 'auth', protocol: SESSION_PROTOCOL_ID, deviceId, appSession, proof }
            : { t: 'member', protocol: SESSION_PROTOCOL_ID, keyId: deviceId, appSession, proof },
        ),
      ),
    );
    if (!sealed.ok) throw new Error(sealed.reason);
    const before = layer.report().preCredential;
    link.inbound(encodeFrame(sealed.frame));
    // The proof check is real WebCrypto: wait for the layer to say the session left the pre-credential set.
    for (let attempt = 0; attempt < 200 && layer.report().preCredential >= before; attempt += 1)
      await new Promise(resolve => setTimeout(resolve, 5));
    if (layer.report().preCredential >= before)
      throw new Error(`the device proof was not judged: ${layer.report().lastRefusal ?? 'no refusal reported'}`);
    await settle();
  };
  const proveHolder = (link: CarrierLink, sessionId: SessionId, kind: 'device' | 'member') =>
    presentHolder(link, sessionId, kind, 'own-key');
  const failDevice = (link: CarrierLink, sessionId: SessionId, how: 'wrong-key' | 'unknown-device') =>
    presentHolder(link, sessionId, 'device', how);
  const proveDevice = (link: CarrierLink, sessionId: SessionId) => proveHolder(link, sessionId, 'device');
  const proveMember = (link: CarrierLink, sessionId: SessionId) => proveHolder(link, sessionId, 'member');
  const claimGuest = async (link: CarrierLink, sessionId: SessionId): Promise<void> => {
    const appSession = toBase64Url(sessionCrypto.randomBytes(16));
    const pending = await startClientHandshake(sessionCrypto, sessionId, identity.daemonId);
    link.inbound(
      encodeFrame({
        kind: FRAME_KINDS.handshake,
        sessionId,
        sequence: 0,
        payload: utf8Bytes(JSON.stringify(pending.hello)),
      }),
    );
    const daemonHello = decodeDaemonHello(await nextHandshake(link));
    if (daemonHello === null) throw new Error('the daemon hello is unreadable');
    const done = await completeClientHandshake(sessionCrypto, pending, daemonHello);
    if (!done.ok) throw new Error(done.reason);
    const sealed = await sealRecord(
      sessionCrypto,
      openChannel(sessionId, done.keys, 'client'),
      utf8Bytes(JSON.stringify({ t: 'guest', protocol: SESSION_PROTOCOL_ID, registryId: 'public', appSession })),
    );
    if (!sealed.ok) throw new Error(sealed.reason);
    const before = layer.report().preCredential;
    link.inbound(encodeFrame(sealed.frame));
    // The claim is opened with real WebCrypto: wait for the session to leave the pre-credential set (seated) or end (refused).
    for (let attempt = 0; attempt < 200; attempt += 1) {
      await new Promise(resolve => setTimeout(resolve, 5));
      if (layer.report().preCredential < before) break;
      const next = link.outbound.next();
      if (next !== undefined && 'code' in next) break;
    }
    await settle();
  };
  return { layer, daemonId: identity.daemonId, proveDevice, proveMember, failDevice, claimGuest };
}

/** Pulls from the browser's side of `link` until the daemon's handshake frame arrives. */
async function nextHandshake(link: CarrierLink): Promise<Uint8Array> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    // The daemon's handshake answer is real WebCrypto, so a few event-loop turns are not a bound: wait real time too.
    await settle(2);
    await new Promise(resolve => setTimeout(resolve, 5));
    for (;;) {
      const next = link.outbound.next();
      if (next === undefined) break;
      if ('code' in next) throw new Error(`the session ended before the handshake: ${next.code} ${next.reason}`);
      const decoded = decodeFrame(next.bytes);
      if (decoded.ok && decoded.frame.kind === FRAME_KINDS.handshake) return decoded.frame.payload;
    }
  }
  throw new Error('the daemon never answered the handshake');
}
