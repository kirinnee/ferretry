/** The link modes lifecycle and bounded byte writer. Proof, lease and channel sequences stay with the session. */
import type { LinkDispatch, LinkEndpoint, LinkOpen } from '../../contract/session.ts';
import { LINK_MAX_BUFFERED_BYTES } from './limits.ts';
import {
  AEAD_TAG_BYTES,
  FRAME_HEADER_BYTES,
  type ClientRecord,
  encodeDaemonRecord,
  fromBase64Url,
  MAX_DATA_BYTES,
  RELAY_SESSION_CONCLUDED_CLOSE_CODE,
  RELAY_SESSION_CONCLUDED_CLOSE_REASON,
  SESSION_CLOSE_CODES,
  toBase64Url,
} from './wire/index.ts';

/** One renewal may be queued while payload is full; its fixed nonce and ISO expiry fit in this allowance. */
const LINK_CONTROL_RESERVE_BYTES = 256;

/** Per-record wire overhead, paid even by a one-byte payload. */
export const LINK_RECORD_OVERHEAD_BYTES = FRAME_HEADER_BYTES + AEAD_TAG_BYTES;

interface HostLinkDeps {
  readonly live: () => boolean;
  readonly buffered: () => number;
  readonly queue: (plaintext: Uint8Array) => void;
  readonly opened: () => void;
  readonly refuse: (reason: string, linkId: string) => void;
  readonly end: (code: number, reason: string) => void;
}

export class SessionHostLink {
  private readonly admission = new AbortController();
  private endpoint: LinkEndpoint | undefined;
  private linked = false;
  private blocked = false;
  private notificationPending = false;
  private readonly writable = new Set<() => void>();

  constructor(private readonly deps: HostLinkDeps) {}

  async open(dispatch: LinkDispatch | undefined, open: LinkOpen): Promise<void> {
    if (dispatch === undefined) {
      this.deps.refuse('no host link is served on this daemon', open.linkId);
      return;
    }
    const endpoint = await dispatch
      .accept(open, {
        signal: this.admission.signal,
        write: bytes => this.write(bytes),
        onWritable: listener => {
          this.writable.add(listener);
          return () => this.writable.delete(listener);
        },
        close: () => this.deps.end(RELAY_SESSION_CONCLUDED_CLOSE_CODE, RELAY_SESSION_CONCLUDED_CLOSE_REASON),
      })
      .catch((): undefined => undefined);
    if (!this.deps.live()) {
      endpoint?.closed();
      return;
    }
    if (endpoint === undefined) {
      this.deps.refuse('the link was not accepted', open.linkId);
      return;
    }
    this.endpoint = endpoint;
    this.linked = true;
    this.deps.opened();
    this.handedOff();
  }

  receive(message: ClientRecord): void {
    const bytes = message.t === 'data' && 'bytes' in message ? fromBase64Url(message.bytes) : null;
    if (bytes === null) {
      this.deps.end(SESSION_CLOSE_CODES.protocolError, 'a host link carries bytes only');
      return;
    }
    this.endpoint?.receive(bytes);
  }

  /** Budget the complete sealed frame, including JSON, base64, header and authentication tag. */
  private write(bytes: Uint8Array): number {
    if (bytes.length === 0 || !this.deps.live()) return 0;
    if (!this.linked) {
      this.blocked = true;
      return 0;
    }
    const taken = bytes.subarray(0, MAX_DATA_BYTES);
    const plaintext = encodeDaemonRecord({ t: 'data', bytes: toBase64Url(taken) });
    if (
      this.deps.buffered() + plaintext.byteLength + LINK_RECORD_OVERHEAD_BYTES >
      LINK_MAX_BUFFERED_BYTES - LINK_CONTROL_RESERVE_BYTES
    ) {
      this.blocked = true;
      return 0;
    }
    // A partial write also needs a wake: the framing writer holds the rest until onWritable.
    if (taken.length < bytes.length) this.blocked = true;
    this.deps.queue(plaintext);
    return taken.length;
  }

  /** A pull must return its record before application callbacks can close or revoke this session. */
  handedOff(): void {
    if (this.notificationPending || !this.blocked) return;
    this.notificationPending = true;
    queueMicrotask(() => {
      this.notificationPending = false;
      if (!this.deps.live() || !this.linked || !this.blocked || this.deps.buffered() >= LINK_MAX_BUFFERED_BYTES / 2)
        return;
      this.blocked = false;
      for (const listener of [...this.writable]) {
        if (!this.deps.live()) break;
        listener();
      }
    });
  }

  release(): void {
    this.admission.abort();
    const endpoint = this.endpoint;
    this.endpoint = undefined;
    this.linked = false;
    this.blocked = false;
    this.writable.clear();
    endpoint?.closed();
  }
}
