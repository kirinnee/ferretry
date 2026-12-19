import { session } from '@ferretry/kernel/host';
import type { CarrierLink, HolderId, HolderWatch, ModeProof, SessionMode } from '@ferretry/kernel/contract';

const crypto = new session.WebCryptoSessionCrypto();

/** A `device` session mode over an in-memory key table: the only fake, standing where Access's device records stand. */
export class FakeDeviceMode implements SessionMode {
  readonly principalKind = 'device' as const;
  readonly keys = new Map<string, string>();
  readonly watches = new Map<string, HolderWatch[]>();

  async holder(proof: ModeProof): Promise<{ holder: HolderId; key: string } | undefined> {
    const deviceId = (proof.body as { deviceId: string }).deviceId;
    const key = this.keys.get(deviceId);
    return key === undefined ? undefined : { holder: deviceId as HolderId, key };
  }

  watch(holder: HolderId, watch: HolderWatch): () => void {
    this.watches.set(holder, [...(this.watches.get(holder) ?? []), watch]);
    return () =>
      this.watches.set(
        holder,
        (this.watches.get(holder) ?? []).filter(item => item !== watch),
      );
  }

  seen(): void {}

  /** What Access does on a revoke: tells every watch of the device. */
  revoke(deviceId: string): void {
    for (const watch of this.watches.get(deviceId) ?? []) watch.revoked();
  }
}

export async function daemonIdentity() {
  const pair = (await globalThis.crypto.subtle.generateKey({ name: 'Ed25519' }, true, [
    'sign',
    'verify',
  ])) as unknown as CryptoKeyPair;
  const der = new Uint8Array(await globalThis.crypto.subtle.exportKey('pkcs8', pair.privateKey));
  const base64 = btoa(String.fromCharCode(...der)).match(/.{1,64}/gu) ?? [];
  const pem = ['-----BEGIN PRIVATE KEY-----', ...base64, '-----END PRIVATE KEY-----', ''].join('\n');
  const identity = await crypto.importDaemonIdentity(pem);
  return { ...identity, sign: session.signingKey(crypto, identity).sign };
}

export interface WorkerKey {
  readonly deviceId: string;
  readonly appSession: string;
  readonly privateKey: CryptoKey;
  readonly publicKey: string;
}

export async function enrol(mode: FakeDeviceMode, name: string): Promise<WorkerKey> {
  const key = await crypto.generateDeviceKey();
  const deviceId = `fy_device_id_${name.padEnd(22, 'x')}`;
  const publicKey = session.toBase64Url(key.publicKeySpki);
  mode.keys.set(deviceId, publicKey);
  return { deviceId, appSession: session.toBase64Url(crypto.randomBytes(16)), privateKey: key.privateKey, publicKey };
}

const settle = async (): Promise<void> => {
  for (let round = 0; round < 6; round += 1) await new Promise(resolve => setTimeout(resolve, 2));
};

/** The worker's end of one stream session: handshake, a device-proved `stream`, then text and bytes in `data` records. */
/** What the daemon sends inside the channel that these tests read. */
export interface StreamRecord {
  readonly t: string;
  readonly text?: string;
  readonly bytes?: string;
  readonly code?: number;
  readonly reason?: string;
}

export class WorkerClient {
  readonly records: StreamRecord[] = [];
  end: { code: number; reason: string } | undefined;
  #channel: ReturnType<typeof session.openChannel> | undefined;
  #transcript: Uint8Array | undefined;
  readonly #sessionId = session.sessionIdFromBytes(crypto.randomBytes(16)) as NonNullable<
    ReturnType<typeof session.sessionIdFromBytes>
  >;

  constructor(private readonly link: CarrierLink) {}

  async open(daemonId: string, worker: WorkerKey, path: string): Promise<void> {
    const pending = await session.startClientHandshake(crypto, this.#sessionId, daemonId);
    this.link.inbound(
      session.encodeFrame({
        kind: session.FRAME_KINDS.handshake,
        sessionId: this.#sessionId,
        sequence: 0,
        payload: session.utf8Bytes(JSON.stringify(pending.hello)),
      }),
    );
    const reply = await this.#pull(frame => frame.kind === session.FRAME_KINDS.handshake);
    const hello = session.decodeDaemonHello(reply.payload);
    if (hello === null) throw new Error('the daemon hello was unreadable');
    const done = await session.completeClientHandshake(crypto, pending, hello);
    if (!done.ok) throw new Error(done.reason);
    this.#channel = session.openChannel(this.#sessionId, done.keys, 'client');
    this.#transcript = done.keys.transcriptHash;
    const proof = await session.signDeviceProof(
      crypto,
      crypto.deviceKeyHandle(worker.privateKey),
      session.deviceAuthMessage(this.#transcript, 'stream', worker.deviceId, worker.appSession),
    );
    await this.#send(
      JSON.stringify({
        t: 'stream',
        protocol: session.SESSION_PROTOCOL_ID,
        deviceId: worker.deviceId,
        appSession: worker.appSession,
        proof,
        path,
      }),
    );
    await this.pump();
  }

  /** Sends one `data` record: text, or bytes (the bus). */
  async data(payload: string | Uint8Array): Promise<void> {
    await this.#send(
      JSON.stringify(
        typeof payload === 'string' ? { t: 'data', text: payload } : { t: 'data', bytes: session.toBase64Url(payload) },
      ),
    );
    await this.pump();
  }

  /** Every record the daemon sent since the last call, as text or bytes. */
  async pump(): Promise<void> {
    await settle();
    for (;;) {
      const next = this.link.outbound.next();
      if (next === undefined) return;
      if ('code' in next && !('bytes' in next)) {
        this.end ??= next as { code: number; reason: string };
        return;
      }
      const decoded = session.decodeFrame((next as { bytes: Uint8Array }).bytes);
      if (!decoded.ok || decoded.frame.kind === session.FRAME_KINDS.credit) continue;
      await this.#receive(decoded.frame);
    }
  }

  texts(): unknown[] {
    return this.records.filter(r => r.t === 'data' && r.text !== undefined).map(r => JSON.parse(String(r.text)));
  }

  byteChunks(): Uint8Array[] {
    return this.records
      .filter(r => r.t === 'data' && r.bytes !== undefined)
      .map(r => session.fromBase64Url(String(r.bytes)) as Uint8Array);
  }

  async #send(text: string): Promise<void> {
    if (this.#channel === undefined) throw new Error('not keyed');
    const sealed = await session.sealRecord(crypto, this.#channel, session.utf8Bytes(text));
    if (!sealed.ok) throw new Error(sealed.reason);
    this.#channel = sealed.state;
    this.link.inbound(session.encodeFrame(sealed.frame));
  }

  async #pull(want: (frame: { kind: number; payload: Uint8Array }) => boolean) {
    for (let attempt = 0; attempt < 50; attempt += 1) {
      await settle();
      for (;;) {
        const next = this.link.outbound.next();
        if (next === undefined) break;
        const decoded = session.decodeFrame((next as { bytes: Uint8Array }).bytes);
        if (decoded.ok && want(decoded.frame)) return decoded.frame;
      }
    }
    throw new Error('the daemon did not answer');
  }

  async #receive(frame: Parameters<typeof session.openRecord>[2]): Promise<void> {
    if (this.#channel === undefined) throw new Error('record before keys');
    const opened = await session.openRecord(crypto, this.#channel, frame);
    if (!opened.ok) throw new Error(opened.reason);
    this.#channel = opened.state;
    const record = JSON.parse(session.utf8Text(opened.plaintext) ?? '{}') as StreamRecord;
    if (record.t === 'session-end') this.end = { code: Number(record.code), reason: String(record.reason) };
    else this.records.push(record);
  }
}

export { crypto as sessionCrypto };
