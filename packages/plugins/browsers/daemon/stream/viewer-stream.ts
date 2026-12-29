import { BROWSER_MAX_PAGE_ID_LENGTH } from '../../contract/wire.ts';
import type {
  BrowserInputEvent,
  BrowserScreencastFrame,
  BrowserStreamPictureStopped,
} from '../../contract/wire/browser.ts';
import { encodeBrowserStreamChunks, nextBrowserStreamSerial } from '../../contract/wire/stream.ts';
import type { FrameClock, FrameTimer } from './contracts.ts';
import { type PictureLayout, pictureLayoutOf } from '../../contract/wire/picture-layout.ts';
import { MAX_FRAME_BYTES, encodeFrameEnvelope } from './envelope.ts';
import { type BrowserKeyInput, keyIdentity, keyReleaseSequence, normalizeBrowserInput } from './input.ts';
import { joinedInput } from './joined-input.ts';
import { HELD_BEHIND_MS, ORDINARY_PICTURE_MS, PicturePace, pictureWishOfMessage } from './picture-pace.ts';
import {
  type BrowserViewerHost,
  VIEWER_CLOSE_INTERNAL,
  VIEWER_CLOSE_NORMAL,
  VIEWER_CLOSE_POLICY,
  VIEWER_CLOSE_TOO_LARGE,
  type ViewerAttachment,
  type ViewerDeliveryGuard,
  type ViewerDownstream,
  ViewerInputRefused,
  type ViewerStreamOptions,
  type ViewerTerminalSignal,
} from './viewer-contracts.ts';
/**
 * Raw bytes one relayed `data` record carries: today's `MAX_TUNNEL_DATA_BYTES`, the kernel session layer's
 * `relayDataByteBudget(MAX_PLAINTEXT_BYTES)` (49 101), so one browser chunk still fits one relayed record.
 */
const MAX_TUNNEL_DATA_BYTES = 49_101;

const MAX_INPUT_MESSAGE_BYTES = 256 * 1024;
const MAX_QUEUED_INPUT_BYTES = 1024 * 1024;
/**
 * Frames are disposable state, not a replay stream: admit no bytes behind an already-buffered
 * socket, and keep exactly one latest envelope so recovery paints the current page.
 */
const MAX_BUFFERED_BYTES = 0;
const FRAME_RECOVERY_POLL_MS = 16;

const sameBytes = (left: Uint8Array, right: Uint8Array): boolean => {
  if (left.byteLength !== right.byteLength) return false;
  for (let index = 0; index < left.byteLength; index += 1) if (left[index] !== right[index]) return false;
  return true;
};

/** What the client sent us, before it is known to be anything. */
export type ViewerInputChunk = string | ArrayBuffer | ArrayBufferView;

function chunkBytes(chunk: ViewerInputChunk): Uint8Array {
  if (typeof chunk === 'string') return new TextEncoder().encode(chunk);
  if (ArrayBuffer.isView(chunk)) return new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength);
  return new Uint8Array(chunk);
}

function decodeBase64(text: string): Uint8Array | undefined {
  let binary: string;
  try {
    binary = atob(text);
  } catch {
    return undefined;
  }
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

/**
 * One authenticated viewer stream: page-id/JPEG envelopes flow down as `FYBC` chunks, bounded JSON
 * input flows up. Neither direction is logged or persisted, and one slow viewer can never affect
 * another — frames are replaced rather than queued, so nothing accumulates per stream.
 *
 * A FRAME IS CHUNKED BECAUSE THE STREAM IS A §14 SESSION ON EVERY CARRIER. One record carries about
 * 48 KiB of raw bytes and a desktop frame is often larger, so the envelope is cut at the record budget
 * (`@ferretry/protocol`'s `browser-stream.ts` owns the layout and why a lost chunk costs one frame).
 *
 * The same two rules the terminal redraw follows (§14) apply here: a frame identical to the last one
 * the transport ACCEPTED is not sent again, and one the transport dropped is retained and resent —
 * whole, under a new serial — because the viewer never had it.
 */
export class BrowserViewerStream {
  private closed = false;
  private queuedInputBytes = 0;
  private serial: Promise<void> = Promise.resolve();
  /** The last input admitted, while it waits for the one in hand: what follows it may be joined to it. */
  private waiting?: {
    input: BrowserInputEvent;
    readonly page: string;
    readonly layout: PictureLayout | undefined;
    readonly document: number | undefined;
  };
  private readonly pressedKeys = new Map<string, BrowserKeyInput>();
  private pendingFrame?: Uint8Array;
  /** What the delivery guard stamped when the pending frame arrived. */
  private pendingStamp?: unknown;
  /** The number of the document the page holds now, until the transport takes it: it goes before any picture of that document, never after. */
  private pendingDocument?: string | undefined;
  /** The word that the picture stopped, until the transport takes it or a newer frame makes it untrue. */
  private pendingNotice?: string;
  private readonly delivery: ViewerDeliveryGuard | undefined;
  /** The last envelope every chunk of which the transport took: what the viewer is showing. */
  private deliveredFrame?: Uint8Array;
  private serialNumber = 0;
  private recoveryTimer?: FrameTimer;
  /** This viewer's own pace (the person's choice of picture for this device): never another viewer's. */
  private readonly pace = new PicturePace();
  private lastSentAt?: number;
  /** When the picture now waiting first found the transport still holding bytes. */
  private heldSince?: number;
  /** The pace the host was last told (the ordinary one before any wish: the page's cast starts there). */
  private toldCastMs = ORDINARY_PICTURE_MS;
  private toldCrisp = false;
  private readonly maxInputMessageBytes: number;
  private readonly maxQueuedInputBytes: number;
  private readonly maxBufferedBytes: number;
  private readonly recoveryPollMs: number;
  private readonly chunkBytes: number;

  private constructor(
    private readonly host: BrowserViewerHost,
    private readonly sessionId: string,
    private readonly downstream: ViewerDownstream,
    private readonly clock: FrameClock,
    private attachment: ViewerAttachment,
    options: ViewerStreamOptions,
  ) {
    this.maxInputMessageBytes = options.maxInputMessageBytes ?? MAX_INPUT_MESSAGE_BYTES;
    this.maxQueuedInputBytes = options.maxQueuedInputBytes ?? MAX_QUEUED_INPUT_BYTES;
    this.maxBufferedBytes = options.maxBufferedBytes ?? MAX_BUFFERED_BYTES;
    this.recoveryPollMs = Math.max(1, options.recoveryPollMs ?? FRAME_RECOVERY_POLL_MS);
    this.chunkBytes = options.chunkBytes ?? MAX_TUNNEL_DATA_BYTES;
    this.delivery = options.delivery;
  }

  /**
   * Attaches to the session and starts streaming. Frames and terminal signals that arrive during the
   * attach round trip are replayed into the finished stream, newest state first.
   */
  static async connect(
    host: BrowserViewerHost,
    sessionId: string,
    downstream: ViewerDownstream,
    clock: FrameClock,
    options: ViewerStreamOptions = {},
  ): Promise<BrowserViewerStream> {
    let stream: BrowserViewerStream | undefined;
    let earlyFrame: BrowserScreencastFrame | undefined;
    let earlyTerminal: ViewerTerminalSignal | undefined;
    let earlyStopped: { readonly pageId: string; readonly why: string | undefined } | undefined;
    let earlyDocument: { readonly pageId: string; readonly document: number } | undefined;
    const attachment = await host.attachViewer(
      sessionId,
      frame => {
        if (stream) stream.acceptFrame(frame);
        else [earlyFrame, earlyStopped] = [frame, undefined];
      },
      terminal => {
        if (stream) stream.acceptTerminal(terminal);
        else earlyTerminal = terminal;
      },
      (pageId, document, why) => {
        if (stream) stream.acceptPictureStopped(pageId, document, why);
        else if (document === undefined) [earlyFrame, earlyStopped] = [undefined, { pageId, why }];
        else [earlyFrame, earlyStopped, earlyDocument] = [undefined, undefined, { pageId, document }];
      },
    );
    stream = new BrowserViewerStream(host, sessionId, downstream, clock, attachment, options);
    // A session that already ended supersedes any frame it produced on the way out.
    if (earlyTerminal === undefined && earlyDocument !== undefined)
      stream.acceptPictureStopped(earlyDocument.pageId, earlyDocument.document);
    if (earlyTerminal) stream.acceptTerminal(earlyTerminal);
    else if (earlyFrame) stream.acceptFrame(earlyFrame);
    else if (earlyStopped !== undefined) stream.acceptPictureStopped(earlyStopped.pageId, undefined, earlyStopped.why);
    return stream;
  }

  /** The id the daemon minted for this display on attach; every input it carries is for this display alone. */
  get viewerId(): string {
    return this.attachment.viewerId;
  }

  /** True once the stream has finished, whichever side ended it. */
  get finished(): boolean {
    return this.closed;
  }

  /** Resolves when every queued input dispatch, including held-key releases, has settled. */
  get settled(): Promise<void> {
    return this.serial;
  }

  /** Handles one client message: bounded, parsed, then dispatched in arrival order. */
  fromClient(chunk: ViewerInputChunk): void {
    if (this.closed) return;
    const bytes = chunkBytes(chunk);
    if (
      bytes.byteLength > this.maxInputMessageBytes ||
      this.queuedInputBytes + bytes.byteLength > this.maxQueuedInputBytes
    ) {
      this.finish(VIEWER_CLOSE_TOO_LARGE, 'browser input queue exceeded');
      return;
    }
    // The one message that is not input: this device's choice of picture (`{"picture":"smooth"}`), taken at once.
    const wish = pictureWishOfMessage(bytes);
    if (wish === 'dropped') return;
    if (wish !== undefined) {
      this.pace.set(wish);
      this.tellPace();
      this.flushPending();
      return;
    }
    const parsed = this.parseInput(bytes);
    if (parsed === undefined) {
      this.finish(VIEWER_CLOSE_POLICY, 'invalid browser input');
      return;
    }
    // Input that does not say which page it was painted over cannot be told apart from input for the page the screen has
    // just been moved to, so it goes nowhere (a screen that is switching is normal, so the stream stays open).
    if (parsed.page === undefined) return;
    const { input: decoded, page, layout, document } = parsed;
    // Held keys are recorded on admission, not on dispatch. kteam recorded them inside the serial
    // task, so a viewer that vanished before its keyDown ran left the page with the key stuck down.
    if (decoded.kind === 'key') {
      const identity = keyIdentity(decoded);
      if (decoded.type === 'keyDown') this.pressedKeys.set(identity, decoded);
      else this.pressedKeys.delete(identity);
    }
    const entry = { input: decoded, page, layout, document };
    const joined = this.waiting === undefined ? undefined : joinedInput(this.waiting, entry);
    if (this.waiting !== undefined && joined !== undefined) {
      this.waiting.input = joined;
      return;
    }
    this.waiting = entry;
    this.queuedInputBytes += bytes.byteLength;
    this.serial = this.serial
      .then(async () => {
        if (this.waiting === entry) this.waiting = undefined;
        if (this.closed) return;
        await this.host.dispatchHumanInput(
          this.sessionId,
          entry.input,
          this.attachment.viewerId,
          page,
          layout,
          document,
        );
      })
      .catch((error: unknown) => {
        if (error instanceof ViewerInputRefused) this.finish(VIEWER_CLOSE_POLICY, 'browser input not permitted');
        else this.finish(VIEWER_CLOSE_INTERNAL, 'browser input failed');
      })
      .finally(() => {
        this.queuedInputBytes = Math.max(0, this.queuedInputBytes - bytes.byteLength);
      });
  }

  /** The viewer went away: release its keys and give up its slot without closing a dead socket. */
  close(): void {
    this.finish(VIEWER_CLOSE_NORMAL, 'browser viewer disconnected', false);
  }

  /** The input a screen sent and the page its frame was painted for (`undefined` when it named none). */
  private parseInput(bytes: Uint8Array):
    | {
        readonly input: BrowserInputEvent;
        readonly page: string | undefined;
        readonly layout: PictureLayout | undefined;
        readonly document: number | undefined;
      }
    | undefined {
    let payload: unknown;
    try {
      payload = JSON.parse(new TextDecoder().decode(bytes));
    } catch {
      return undefined;
    }
    const result = normalizeBrowserInput(payload);
    if (!result.ok) return undefined;
    const claimed = (payload as { readonly pageId?: unknown }).pageId;
    const page =
      typeof claimed === 'string' && claimed.length > 0 && claimed.length <= BROWSER_MAX_PAGE_ID_LENGTH
        ? claimed
        : undefined;
    // The size of the picture a pointer input was made over (an older app names none, and is counted as before).
    const claimedLayout = (payload as { readonly layout?: unknown }).layout;
    const layout = pictureLayoutOf(claimedLayout);
    // The document that picture showed: an app names it once it was told one, so one that is no number says none.
    const claimedDocument = (payload as { readonly document?: unknown }).document;
    const document = Number.isSafeInteger(claimedDocument) ? (claimedDocument as number) : undefined;
    return { input: result.value, page, layout, document };
  }

  private acceptFrame(frame: BrowserScreencastFrame): void {
    if (this.closed) return;
    const bytes = decodeBase64(frame.dataBase64);
    // An undecodable or identity-free frame is one bad frame, not a broken viewer: kteam closed the
    // socket here, taking down a healthy view over a single corrupt payload.
    if (bytes === undefined) return;
    // A frame past the ceiling is a producer that has lost its bounds, not one unlucky payload.
    if (bytes.byteLength > MAX_FRAME_BYTES) {
      this.finish(VIEWER_CLOSE_TOO_LARGE, 'browser frame exceeded');
      return;
    }
    const envelope = encodeFrameEnvelope(frame.pageId, bytes, frame.scale, {
      width: frame.width,
      height: frame.height,
    });
    if (!envelope.ok) return;
    this.pendingNotice = undefined;
    // Replace, never queue: a viewer that fell behind wants the current pixels. Pixels it already
    // holds are not sent again — and supersede a different frame still waiting, which is now stale.
    if (this.deliveredFrame !== undefined && sameBytes(this.deliveredFrame, envelope.value)) {
      this.pendingFrame = undefined;
      this.heldSince = undefined;
      return;
    }
    this.pendingFrame = envelope.value;
    this.pendingStamp = this.delivery?.stamp(frame.pageId);
    this.flushPending();
  }

  /**
   * The page's picture stopped. A frame still held back is older than that and would look like a new one, so it goes; and what the viewer
   * holds is forgotten, because the picture that ends this may be the very same one (a page that did not change) and must be sent.
   * With a number the page holds another document: that is said before anything of it, also when its picture comes at once.
   */
  private acceptPictureStopped(pageId: string, document?: number, why?: string): void {
    if (this.closed) return;
    this.pendingFrame = undefined;
    this.pendingStamp = undefined;
    this.heldSince = undefined;
    this.deliveredFrame = undefined;
    const said: BrowserStreamPictureStopped = {
      pictureStopped: pageId,
      ...(document === undefined ? {} : { document }),
      ...(why === undefined ? {} : { why }),
    };
    this.pendingNotice = document === undefined ? JSON.stringify(said) : undefined;
    if (document !== undefined) this.pendingDocument = JSON.stringify(said);
    this.flushPending();
  }

  /** Asked right before bytes leave: false ends the stream with the guard's sentence, and nothing more is sent. */
  private mayLeave(): boolean {
    const guard = this.delivery;
    if (guard === undefined || guard.mayDeliver(this.pendingStamp)) return true;
    this.finish(VIEWER_CLOSE_POLICY, guard.refusal);
    return false;
  }

  private flushPending(): void {
    if (this.pendingDocument !== undefined) {
      if (!this.flushNotice(this.pendingDocument)) return;
      this.pendingDocument = undefined;
    }
    if (this.pendingNotice === undefined) this.flushPendingFrame();
    else if (this.flushNotice(this.pendingNotice)) this.pendingNotice = undefined;
  }

  /** Whether the transport took it; one it dropped is tried again with the rest. */
  private flushNotice(notice: string): boolean {
    if (this.closed) return false;
    let sent: number | void;
    try {
      sent = this.downstream.send(notice);
    } catch {
      this.finish(VIEWER_CLOSE_INTERNAL, 'browser display send failed');
      return false;
    }
    if (sent === 0) this.scheduleRecovery();
    return sent !== 0;
  }

  private flushPendingFrame(): void {
    if (this.closed || this.pendingFrame === undefined) return;
    // A frame held back for a congested socket is checked again on every retry, not only when it arrived.
    if (!this.mayLeave()) return;
    // This viewer's own pace: a picture that comes too soon waits (the newest replaces it, as ever) and nobody else is held.
    const now = this.clock.now();
    // A viewer whose way came back after being behind says so with the next picture it is sent: the page's cast may go quicker again.
    this.tellPace();
    const interval = this.pace.intervalMs(now);
    const wait = this.lastSentAt === undefined ? 0 : this.lastSentAt + interval - now;
    // One that is less than a quarter of the interval early goes at once: the cast's own tick is a millisecond short of a whole interval.
    if (wait > interval / 4) {
      this.scheduleRecovery(wait);
      return;
    }
    if ((this.downstream.bufferedBytes?.() ?? 0) > this.maxBufferedBytes) {
      // Held bytes only WAIT, as ever. A way that cannot take the picture for HELD_BEHIND_MS is the one that is behind: a short hold is the ordinary way.
      this.heldSince ??= now;
      if (now - this.heldSince >= HELD_BEHIND_MS) {
        this.pace.behind(now);
        this.tellPace();
      }
      this.scheduleRecovery();
      return;
    }
    this.heldSince = undefined;
    const envelope = this.pendingFrame;
    const stamp = this.pendingStamp;
    this.pendingFrame = undefined;
    this.lastSentAt = now;
    const chunks = encodeBrowserStreamChunks(this.serialNumber, envelope, this.chunkBytes);
    this.serialNumber = nextBrowserStreamSerial(this.serialNumber);
    for (const chunk of chunks) {
      // Every chunk is a send: asked again, so nothing a seal began under is sent after it.
      if (!this.mayLeave()) return;
      let sent: number | void;
      // The same guard rides the transport as its send permit, asked synchronously where the bytes go on the wire.
      let withheld = false;
      const guard = this.delivery;
      const permit =
        guard === undefined
          ? undefined
          : (): boolean => {
              const ok = guard.mayDeliver(stamp);
              if (!ok) withheld = true;
              return ok;
            };
      try {
        sent = this.downstream.send(chunk, permit);
      } catch {
        this.finish(VIEWER_CLOSE_INTERNAL, 'browser display send failed');
        return;
      }
      if (withheld && guard !== undefined) {
        this.finish(VIEWER_CLOSE_POLICY, guard.refusal);
        return;
      }
      if (sent === 0) {
        // The transport dropped this chunk rather than accepting it, so the viewer will discard the
        // partial frame. Retain exactly this latest envelope and resend it whole; a negative result is
        // accepted-but-backpressured and must never be resent.
        this.pendingFrame = envelope;
        this.pace.behind(this.clock.now());
        this.tellPace();
        this.scheduleRecovery();
        return;
      }
    }
    // An envelope that yields no chunks (a budget too small for one) was never sent, so it is not
    // what the viewer holds.
    if (chunks.length > 0) this.deliveredFrame = envelope;
  }

  /** Tells the host the time between pictures this viewer wishes the page's cast to keep, and whether crisp in motion, only when either is another than the last told. */
  private tellPace(): void {
    const castMs = this.pace.castMs(this.clock.now());
    const crisp = this.pace.crisp(this.clock.now());
    if (castMs === this.toldCastMs && crisp === this.toldCrisp) return;
    this.toldCastMs = castMs;
    this.toldCrisp = crisp;
    this.host.pictureMode?.(this.sessionId, this.attachment.viewerId, castMs, crisp);
  }

  private scheduleRecovery(delayMs = this.recoveryPollMs): void {
    if (this.closed || this.recoveryTimer !== undefined) return;
    if (this.pendingFrame === undefined && this.pendingNotice === undefined && this.pendingDocument === undefined)
      return;
    this.recoveryTimer = this.clock.schedule(() => {
      this.recoveryTimer = undefined;
      this.flushPending();
    }, delayMs);
  }

  private acceptTerminal(terminal: ViewerTerminalSignal): void {
    this.finish(terminal.code, terminal.reason);
  }

  private finish(code: number, reason: string, closeDownstream = true): void {
    if (this.closed) return;
    this.closed = true;
    this.pendingNotice = undefined;
    this.pendingFrame = undefined;
    this.pendingStamp = undefined;
    this.deliveredFrame = undefined;
    this.recoveryTimer?.cancel();
    this.recoveryTimer = undefined;

    const releases = keyReleaseSequence(this.pressedKeys.values());
    this.pressedKeys.clear();
    if (releases.length > 0) {
      const release = async (): Promise<void> => {
        for (const input of releases) {
          await this.host.dispatchHumanInput(this.sessionId, input, this.attachment.viewerId).catch(() => undefined);
        }
      };
      this.serial = this.serial.then(release, release);
    }
    this.attachment.detach();
    if (!closeDownstream) return;
    try {
      this.downstream.close(code, reason);
    } catch {
      // The socket is already gone; there is nothing left to tell it.
    }
  }
}
