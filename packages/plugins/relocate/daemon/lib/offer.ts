import type { Clock, IdentitySigner } from '@ferretry/kernel/contract';
import type { Instant } from '@ferretry/std';
import { type CloneCrypto, type PrivateKeyHandle, toBase64Url } from '@ferretry/std/sealing';
import {
  type BeginRequest,
  type BundleHeader,
  RELOCATE_FORMAT,
  RELOCATE_MAX_BUNDLE_BYTES,
  RELOCATE_CHUNK_BYTES,
  RELOCATE_MAX_OPEN_OFFERS,
  RELOCATE_OFFER_TTL_MS,
  RELOCATE_TRANSFER_IDLE_MS,
  RELOCATE_TRANSFER_MAX_MS,
  type RelocateOffer,
  type TransferStatus,
} from '../../contract/index.ts';
import { BundleRefused, bindBundle, openChunk } from './open-bundle.ts';

/** A refusal with a closed code the route answers with and the app words. */
export class OfferError extends Error {
  constructor(
    readonly status: 400 | 403 | 404 | 409 | 410,
    message: string,
    readonly code: string,
  ) {
    super(message);
    this.name = 'OfferError';
  }
}

/**
 * Who a transfer belongs to: the paired device a session proved (its id), or the machine's own host. Stamped by the
 * route layer from the session, never read from a body. An offer is opened by one holder and only that holder may
 * begin, feed, read, cancel or spend it: a chunk is never resumed by a different device.
 */
export type Holder = string;
/** The machine's own host (loopback, admin): what a caller that is not a paired device is. */
export const HOST_HOLDER: Holder = 'host';

/**
 * What one offer can hold in memory is bounded by these two caps together (about the bundle cap, plus the per-chunk
 * framing): a chunk is at most one chunk's worth and an index is below the chunk count. Nothing else is counted.
 */
/** The most chunks one bundle can have: the cap's worth of chunks, plus one for the manifest's framing. */
const MAX_CHUNKS = Math.ceil(RELOCATE_MAX_BUNDLE_BYTES / RELOCATE_CHUNK_BYTES) + 1;
/** Each sealed chunk is its plaintext plus a nonce and a tag. */
const MAX_CHUNK_BYTES = RELOCATE_CHUNK_BYTES + 64;
/** How long a spent offer is remembered after it would have expired, so a replay reads "already used", not "unknown". */
const SPENT_GRACE_MS = 60_000;

/** A refusal's own sentence when it is one, else the fallback: what a person reads is never a stack. */
const wordsOf = (error: unknown, fallback: string): string =>
  error instanceof BundleRefused ? error.message : fallback;

/** The transfer an offer is bound to once the target has checked the source's header against it. */
interface Transfer {
  readonly header: BundleHeader;
  readonly sourceDaemonId: string;
  /** The bundle key, derived once and held in memory only (like the offer's private key): a chunk is opened on arrival. */
  readonly key: Uint8Array;
  readonly startedAtMs: number;
}

interface OpenOffer {
  readonly offer: RelocateOffer;
  readonly privateKey: PrivateKeyHandle;
  readonly holder: Holder;
  /** When the offer is forgotten: its five minutes until a transfer begins, then the transfer's idle lease. */
  expiresAtMs: number;
  transfer?: Transfer;
  readonly chunks: Map<number, Uint8Array>;
}

/** What `take` hands the importer: the one-time private key and the chunks that were uploaded, once, ever. */
export interface SpentOffer {
  readonly offer: RelocateOffer;
  readonly privateKey: PrivateKeyHandle;
  readonly chunks: ReadonlyMap<number, Uint8Array>;
  /** The header the transfer was bound to; the import must present exactly this one. */
  readonly header?: BundleHeader;
}

export const sameHeader = (a: BundleHeader, b: BundleHeader): boolean =>
  JSON.stringify(sorted(a)) === JSON.stringify(sorted(b));
const sorted = (header: BundleHeader): [string, unknown][] =>
  Object.entries(header).sort(([x], [y]) => (x < y ? -1 : 1));

/**
 * The one-time offers this machine has opened (the TARGET end). Each holds an X25519 private key and the ciphertext
 * uploaded for it, in memory only: nothing here is written to disk, a restart forgets every offer, and an offer is spent
 * by its FIRST import attempt, whether or not that attempt succeeds, so one offer can never open a bundle twice.
 *
 * An offer lives as long as its transfer: five minutes to begin one, then an idle lease that every good chunk renews
 * (never past {@link RELOCATE_TRANSFER_MAX_MS}). It ends when the import spends it, when the person cancels it, or when
 * it sits idle: its key and ciphertext are then forgotten.
 */
export class OfferBook {
  readonly #open = new Map<string, OpenOffer>();
  readonly #spent = new Map<string, number>();

  constructor(
    private readonly deps: {
      readonly crypto: CloneCrypto;
      readonly signer: Pick<IdentitySigner, 'signRelocateOffer'>;
      readonly clock: Pick<Clock, 'now' | 'nowMs'>;
    },
  ) {}

  /** Opens a new offer for `holder`, signed with this daemon's identity. Refuses while another is open: each can buffer a whole bundle. */
  async open(holder: Holder = HOST_HOLDER): Promise<RelocateOffer> {
    this.expire();
    if (this.#open.size >= RELOCATE_MAX_OPEN_OFFERS)
      throw new OfferError(409, 'another move is already being received on this machine', 'offer_busy');
    const keys = await this.deps.crypto.generateEphemeralKeyPair();
    const offerId = `fy_relocate_offer_${toBase64Url(this.deps.crypto.randomBytes(16))}`;
    const expiresAtMs = this.deps.clock.nowMs() + RELOCATE_OFFER_TTL_MS;
    const expiresAt = new Date(expiresAtMs).toISOString() as Instant;
    const publicKey = toBase64Url(keys.publicKey);
    const signed = await this.deps.signer.signRelocateOffer({ v: RELOCATE_FORMAT, offerId, publicKey, expiresAt });
    // The signature is awaited above: a second open could have been admitted meanwhile, so the bound is checked again.
    if (this.#open.size >= RELOCATE_MAX_OPEN_OFFERS)
      throw new OfferError(409, 'another move is already being received on this machine', 'offer_busy');
    const offer: RelocateOffer = {
      v: RELOCATE_FORMAT,
      offerId,
      daemonId: signed.daemonId,
      identityKey: signed.identityKey,
      publicKey,
      expiresAt,
      signature: signed.signature,
    };
    this.#open.set(offerId, { offer, privateKey: keys.privateKey, holder, expiresAtMs, chunks: new Map() });
    return offer;
  }

  /** Whether the offer is open now for `holder`, without spending it. Refuses with a sentence a person can read. */
  check(offerId: string, holder: Holder = HOST_HOLDER): void {
    this.#find(offerId, holder);
  }

  /**
   * Binds the offer to the source's signed header, once: every chunk is authenticated against it from here on. The same
   * header again (a retry after a lost answer) is the same transfer; another header is refused. Starts the transfer's lease.
   */
  async begin(offerId: string, request: BeginRequest, holder: Holder = HOST_HOLDER): Promise<TransferStatus> {
    const open = this.#find(offerId, holder);
    if (open.transfer !== undefined) {
      if (!sameHeader(open.transfer.header, request.header) || open.transfer.sourceDaemonId !== request.sourceDaemonId)
        throw new OfferError(409, 'this offer is already bound to another transfer', 'transfer_bound');
      return this.#status(open);
    }
    let key: Uint8Array;
    try {
      key = await bindBundle({
        crypto: this.deps.crypto,
        offer: open.offer,
        privateKey: open.privateKey,
        header: request.header,
        ownDaemonId: open.offer.daemonId,
        sourceDaemonId: request.sourceDaemonId,
      });
    } catch (error) {
      throw new OfferError(400, wordsOf(error, 'the header could not be checked'), 'bundle_refused');
    }
    let retained = false;
    try {
      if (request.header.chunks > MAX_CHUNKS)
        throw new OfferError(400, 'that is more chunks than a move can have', 'chunk_index');
      // The key was derived across an await: the offer may have been cancelled, spent or bound meanwhile.
      const again = this.#find(offerId, holder);
      if (again.transfer !== undefined) return await this.begin(offerId, request, holder);
      const now = this.deps.clock.nowMs();
      again.transfer = { header: request.header, sourceDaemonId: request.sourceDaemonId, key, startedAtMs: now };
      retained = true;
      again.expiresAtMs = this.#lease(again.transfer, now);
      return this.#status(again);
    } finally {
      if (!retained) key.fill(0);
    }
  }

  /** The indices of the good chunks held, so an interrupted carrier resumes at the first gap. Does not renew the lease. */
  status(offerId: string, holder: Holder = HOST_HOLDER): TransferStatus {
    const open = this.#find(offerId, holder);
    if (open.transfer === undefined)
      throw new OfferError(409, 'no transfer has begun on this offer', 'transfer_not_begun');
    return this.#status(open);
  }

  /**
   * Keeps one uploaded chunk, once it has authenticated against the bound header at its own index (so a tampered chunk, a
   * chunk of another transfer or a chunk moved to another place is refused here, not at import). A good chunk renews the
   * lease. A chunk may be uploaded again (a retry) and replaces the earlier one.
   */
  async receive(offerId: string, index: number, chunk: Uint8Array, holder: Holder = HOST_HOLDER): Promise<void> {
    const open = this.#find(offerId, holder);
    const transfer = open.transfer;
    if (transfer === undefined)
      throw new OfferError(409, 'begin the transfer before sending its chunks', 'transfer_not_begun');
    if (index >= transfer.header.chunks)
      throw new OfferError(400, 'that is more chunks than a move can have', 'chunk_index');
    if (chunk.length > MAX_CHUNK_BYTES || chunk.length === 0)
      throw new OfferError(400, 'a chunk is not larger than the move’s chunk size', 'chunk_size');
    try {
      await openChunk(this.deps.crypto, transfer.key, transfer.header, index, chunk);
    } catch (error) {
      throw new OfferError(400, wordsOf(error, 'the chunk could not be checked'), 'chunk_refused');
    }
    // Authenticating took an await: the offer may have been cancelled, spent or have timed out meanwhile.
    const still = this.#find(offerId, holder);
    still.chunks.set(index, chunk);
    still.expiresAtMs = this.#lease(transfer, this.deps.clock.nowMs());
  }

  /**
   * Spends the offer and hands it over: from here it is never open again. The key and the chunks leave the book, so a
   * second `take` (a replayed import) finds it spent.
   */
  take(offerId: string, holder: Holder = HOST_HOLDER): SpentOffer {
    const open = this.#find(offerId, holder);
    this.#spent.set(offerId, open.expiresAtMs + SPENT_GRACE_MS);
    if (open.transfer !== undefined) open.transfer.key.fill(0);
    this.#open.delete(offerId);
    return {
      offer: open.offer,
      privateKey: open.privateKey,
      chunks: open.chunks,
      ...(open.transfer === undefined ? {} : { header: open.transfer.header }),
    };
  }

  /** The person gives the transfer up: its key and ciphertext are forgotten now, and the offer is spent. */
  cancel(offerId: string, holder: Holder = HOST_HOLDER): void {
    const open = this.#find(offerId, holder);
    this.#spent.set(offerId, open.expiresAtMs + SPENT_GRACE_MS);
    this.#forget(offerId, open);
  }

  /** Forgets every offer whose time is up, with the keys and ciphertext they held. */
  expire(): void {
    const nowMs = this.deps.clock.nowMs();
    for (const [id, open] of this.#open) if (open.expiresAtMs <= nowMs) this.#forget(id, open);
    for (const [id, until] of this.#spent) if (until <= nowMs) this.#spent.delete(id);
  }

  /** Drops an offer: its key is wiped FIRST, then its ciphertext, then the offer itself, so no chunk ever outlives the key that opens it. */
  #forget(id: string, open: OpenOffer): void {
    if (open.transfer !== undefined) open.transfer.key.fill(0);
    open.chunks.clear();
    this.#open.delete(id);
  }

  /** The end of the idle lease a chunk at `now` buys, never past the transfer's own ceiling. */
  #lease(transfer: Transfer, now: number): number {
    return Math.min(now + RELOCATE_TRANSFER_IDLE_MS, transfer.startedAtMs + RELOCATE_TRANSFER_MAX_MS);
  }

  #status(open: OpenOffer): TransferStatus {
    const header = open.transfer?.header;
    if (header === undefined) throw new Error('no transfer has begun');
    return {
      have: [...open.chunks.keys()].sort((a, b) => a - b),
      of: header.chunks,
      endsAt: new Date(open.expiresAtMs).toISOString() as Instant,
    };
  }

  #find(offerId: string, holder: Holder): OpenOffer {
    this.expire();
    if (this.#spent.has(offerId))
      throw new OfferError(409, 'this offer was already used; open a new one on this machine', 'offer_spent');
    const open = this.#open.get(offerId);
    if (open === undefined)
      throw new OfferError(
        404,
        'no such offer here: it timed out or was never opened; open a new one',
        'offer_unknown',
      );
    if (open.holder !== holder)
      throw new OfferError(403, 'this move belongs to another device; open a new one from this one', 'wrong_device');
    return open;
  }
}
