import { describe, it } from 'bun:test';
import should from 'should';
import { ORDINARY_PICTURE_MS } from '../../../daemon/stream/picture-pace.ts';
import { assembleBrowserStream, EMPTY_BROWSER_STREAM_ASSEMBLY } from '../../../contract/wire/stream.ts';
import { readPictureLayout } from '../../../contract/wire/picture-layout.ts';
import type { BrowserInputEvent, BrowserScreencastFrame } from '../../../contract/wire/browser.ts';
import { BrowserViewerStream } from '../../../daemon/stream/viewer-stream.ts';
import type {
  BrowserViewerHost,
  ViewerAttachment,
  ViewerDownstream,
  ViewerStreamOptions,
  ViewerTerminalSignal,
} from '../../../daemon/stream/viewer-contracts.ts';
import type { FrameClock, FrameTimer } from '../../../daemon/stream/contracts.ts';
import { decodeFrameEnvelope } from '../../support/frame-envelope.ts';

/** Every whole envelope a run of sent chunks carries, read exactly as a viewer reads the stream. */
const envelopesIn = (sent: readonly Uint8Array[]): Uint8Array[] => {
  let assembly = EMPTY_BROWSER_STREAM_ASSEMBLY;
  const envelopes: Uint8Array[] = [];
  for (const chunk of sent) {
    const step = assembleBrowserStream(assembly, chunk);
    if (!step.ok) throw new Error(step.message);
    assembly = step.assembly;
    envelopes.push(...step.envelopes);
  }
  return envelopes;
};

const jpegTextOf = (envelope: Uint8Array | undefined): string | false => {
  const decoded = decodeFrameEnvelope(envelope as Uint8Array);
  return decoded.ok && new TextDecoder().decode(decoded.value.jpegBytes);
};

class FakeClock implements FrameClock {
  private current = 0;
  private due?: { readonly at: number; readonly callback: () => void };
  cancellations = 0;

  now(): number {
    return this.current;
  }

  schedule(callback: () => void, delayMs: number): FrameTimer {
    this.due = { at: this.current + delayMs, callback };
    return {
      cancel: () => {
        this.cancellations += 1;
        this.due = undefined;
      },
    };
  }

  get armed(): boolean {
    return this.due !== undefined;
  }

  advance(ms: number): void {
    this.current += ms;
    const due = this.due;
    if (due === undefined || due.at > this.current) return;
    this.due = undefined;
    due.callback();
  }
}

class FakeDownstream implements ViewerDownstream {
  sent: Uint8Array[] = [];
  /** Every text frame, with how many chunks were sent before it. */
  texts: { readonly text: string; readonly after: number }[] = [];
  closes: Array<{ code: number; reason: string }> = [];
  result: number | void = undefined;
  buffered = 0;
  throwOnSend = false;

  send(envelope: string | Uint8Array, _permit?: () => boolean): number | void {
    if (this.throwOnSend) throw new Error('socket is gone');
    if (typeof envelope === 'string') this.texts.push({ text: envelope, after: this.sent.length });
    else this.sent.push(envelope);
    return this.result;
  }

  throwOnClose = false;

  close(code: number, reason: string): void {
    this.closes.push({ code, reason });
    if (this.throwOnClose) throw new Error('socket is already gone');
  }

  bufferedBytes(): number {
    return this.buffered;
  }
}

class FakeHost implements BrowserViewerHost {
  dispatched: BrowserInputEvent[] = [];
  detachments = 0;
  failNextDispatch = false;
  onFrame?: (frame: BrowserScreencastFrame) => void;
  onTerminal?: (signal: ViewerTerminalSignal) => void;
  onPictureStopped?: (pageId: string, document?: number, why?: string) => void;
  /** Set by a row that wants to hear the pace the cast should keep. */
  pictureMode?: (sessionId: string, viewerId: string, castMs: number, crisp: boolean) => void;
  /** Emitted during the attach round trip, before the stream object exists. */
  early?: {
    readonly frame?: BrowserScreencastFrame;
    readonly terminal?: ViewerTerminalSignal;
    readonly stopped?: string;
    readonly document?: number;
    readonly why?: string;
  };
  /** The viewer id this host minted on attach, and the one each input was dispatched for. */
  readonly minted = 'minted-viewer-1';
  readonly dispatchedAs: string[] = [];
  /** The page each input claimed to be for (`undefined` for the stream's own held-key releases). */
  readonly dispatchedFor: (string | undefined)[] = [];
  /** The size of the picture each input said it was made over (`undefined` when it named none). */
  readonly dispatchedLayout: ({ readonly width: number; readonly height: number } | undefined)[] = [];
  /** The number of the document that picture showed (`undefined` when it named none). */
  readonly dispatchedDocument: (number | undefined)[] = [];

  attachViewer(
    _sessionId: string,
    onFrame: (frame: BrowserScreencastFrame) => void,
    onTerminal: (signal: ViewerTerminalSignal) => void,
    onPictureStopped?: (pageId: string, document?: number, why?: string) => void,
  ): Promise<ViewerAttachment> {
    this.onPictureStopped = onPictureStopped;
    this.onFrame = onFrame;
    this.onTerminal = onTerminal;
    if (this.early?.document !== undefined) onPictureStopped?.('page-1', this.early.document);
    if (this.early?.frame) onFrame(this.early.frame);
    if (this.early?.stopped !== undefined) onPictureStopped?.(this.early.stopped, undefined, this.early.why);
    if (this.early?.terminal) onTerminal(this.early.terminal);
    return Promise.resolve({
      viewerId: this.minted,
      detach: () => {
        this.detachments += 1;
      },
    });
  }

  dispatchHumanInput(
    _sessionId: string,
    input: BrowserInputEvent,
    viewerId: string,
    page?: string,
    layout?: { readonly width: number; readonly height: number },
    document?: number,
  ): Promise<void> {
    this.dispatchedAs.push(viewerId);
    this.dispatchedFor.push(page);
    this.dispatchedLayout.push(layout);
    this.dispatchedDocument.push(document);
    if (this.failNextDispatch) {
      this.failNextDispatch = false;
      return Promise.reject(new Error('page detached'));
    }
    this.dispatched.push(input);
    return Promise.resolve();
  }
}

const frame = (overrides: Partial<BrowserScreencastFrame> = {}): BrowserScreencastFrame => ({
  dataBase64: btoa('jpeg-bytes'),
  width: 800,
  height: 600,
  pageId: 'page-1',
  ...overrides,
});

/** What the screen sends: the input and the page whose frame it is painted over. */
const message = (value: unknown, pageId: string | null = 'page-1'): string =>
  JSON.stringify(pageId === null ? value : { ...(value as object), pageId });

const mouseMove = { kind: 'mouse', type: 'mouseMoved', x: 4, y: 5 } as const;

async function connect(overrides: { readonly host?: FakeHost; readonly options?: ViewerStreamOptions } = {}) {
  const host = overrides.host ?? new FakeHost();
  const downstream = new FakeDownstream();
  const clock = new FakeClock();
  const stream = await BrowserViewerStream.connect(host, 'session-1', downstream, clock, overrides.options);
  return { host, downstream, clock, stream };
}

describe('browser viewer stream — the picture a device asks for', () => {
  it('should take the message as a choice, never as input, and tell the host the pace the cast should keep', async () => {
    // Arrange
    const host = new FakeHost();
    const asked: number[] = [];
    host.pictureMode = (_session, viewerId, castMs) => {
      should(viewerId).equal(host.minted);
      asked.push(castMs);
    };
    const { stream } = await connect({ host });

    // Act
    stream.fromClient('{"picture":"smooth","fps":30}');
    await stream.settled;

    // Assert
    should(host.dispatched).have.length(0);
    should(asked).deepEqual([34]);
  });

  it('should hold a second picture of a Save data viewer for 200 ms and send only the newest then; nobody else is held', async () => {
    // Arrange
    const { host, downstream, clock, stream } = await connect();
    stream.fromClient('{"picture":"save","fps":5}');
    host.onFrame?.(frame({ dataBase64: btoa('first') }));
    should(downstream.sent).have.length(1);

    // Act
    clock.advance(10);
    host.onFrame?.(frame({ dataBase64: btoa('second') }));
    host.onFrame?.(frame({ dataBase64: btoa('third') }));
    should(downstream.sent).have.length(1);
    clock.advance(200);

    // Assert
    should(downstream.sent).have.length(2);
    should(jpegTextOf(envelopesIn(downstream.sent)[1])).equal('third');
  });

  it('should slow a viewer whose transport dropped a picture to 5 a second, then go back after two quiet seconds', async () => {
    // Arrange
    const { host, downstream, clock, stream } = await connect();
    stream.fromClient('{"picture":"smooth","fps":30}');
    downstream.result = 0;
    host.onFrame?.(frame({ dataBase64: btoa('lost') }));
    downstream.result = undefined;

    // Act: the dropped picture is retried at the slow pace, not at 34 ms
    clock.advance(20);
    const before = downstream.sent.length;
    clock.advance(200);

    // Assert
    should(downstream.sent.length).be.aboveOrEqual(before);
    clock.advance(2_000);
    host.onFrame?.(frame({ dataBase64: btoa('fast-again-1') }));
    const count = downstream.sent.length;
    clock.advance(40);
    host.onFrame?.(frame({ dataBase64: btoa('fast-again-2') }));
    should(downstream.sent.length).be.above(count);
  });

  it('should tell the host again when the way falls behind and when it comes back, and say nothing twice', async () => {
    // Arrange
    const { host, downstream, clock, stream } = await connect();
    const asked: number[] = [];
    host.pictureMode = (_session, _viewer, castMs) => {
      asked.push(castMs);
    };
    stream.fromClient('{"picture":"smooth","fps":30}');
    stream.fromClient('{"picture":"smooth","fps":30}');
    should(asked).deepEqual([34]);

    // Act — the transport drops a picture: this viewer is behind
    downstream.result = 0;
    host.onFrame?.(frame({ dataBase64: btoa('lost') }));
    downstream.result = undefined;

    // Assert — the cast is asked to slow down once
    should(asked).deepEqual([34, 200]);

    // Act — two quiet seconds, then the next picture
    clock.advance(2_500);
    host.onFrame?.(frame({ dataBase64: btoa('again') }));

    // Assert — and told that it may go quick again, once
    should(asked).deepEqual([34, 200, 34]);
    host.onFrame?.(frame({ dataBase64: btoa('and-again') }));
    should(asked).deepEqual([34, 200, 34]);
  });

  it('should tell the host that a viewer wishes crisp pictures in motion, take it back when the way falls behind, and ask again only after ten quiet seconds', async () => {
    // Arrange
    const { host, downstream, clock, stream } = await connect();
    const asked: unknown[] = [];
    host.pictureMode = (_session, _viewer, castMs, crisp) => {
      asked.push([castMs, crisp]);
    };
    stream.fromClient('{"picture":"sharp","fps":15,"crisp":true}');
    should(asked).deepEqual([[67, true]]);

    // Act — the transport drops a picture; then two quiet seconds; then ten
    downstream.result = 0;
    host.onFrame?.(frame({ dataBase64: btoa('lost') }));
    downstream.result = undefined;
    clock.advance(2_500);
    host.onFrame?.(frame({ dataBase64: btoa('again') }));
    clock.advance(8_000);
    host.onFrame?.(frame({ dataBase64: btoa('and-again') }));

    // Assert
    should(asked).deepEqual([
      [67, true],
      [200, false],
      [67, false],
      [67, true],
    ]);
  });

  it('should tell the host a viewer is behind when bytes held a picture for 200 ms, never for a shorter hold', async () => {
    // Arrange
    const { host, downstream, clock, stream } = await connect();
    const asked: number[] = [];
    host.pictureMode = (_session, _viewer, castMs) => {
      asked.push(castMs);
    };
    stream.fromClient('{"picture":"smooth","fps":30}');
    downstream.buffered = 1_000;

    // Act — held for less than 200 ms, then for 200 ms
    host.onFrame?.(frame({ dataBase64: btoa('held') }));
    clock.advance(100);
    should(asked).deepEqual([34]);
    clock.advance(150);

    // Assert
    should(asked).deepEqual([34, 200]);
  });

  it('should drop a choice with an unknown mode: no input, and the stream stays open', async () => {
    // Arrange
    const { host, stream } = await connect();

    // Act
    stream.fromClient('{"picture":"turbo"}');
    await stream.settled;

    // Assert
    should(host.dispatched).have.length(0);
    should(stream.finished).equal(false);
  });

  it('should NOT call a viewer behind for bytes held 80 ms after each picture: more than 10 a second still go', async () => {
    // Arrange
    const { host, downstream, clock, stream } = await connect();
    stream.fromClient('{"picture":"smooth","fps":30}');
    let lastSend = -1_000;
    const send = downstream.send.bind(downstream);
    downstream.send = (chunk, permit) => {
      lastSend = clock.now();
      return send(chunk, permit);
    };

    // Act: a new picture every 16 ms for a second, the transport holding bytes for 80 ms after each one
    for (let step = 0; step < 63; step += 1) {
      downstream.buffered = clock.now() - lastSend < 80 ? 1_000 : 0;
      host.onFrame?.(frame({ dataBase64: btoa(`picture-${step}`) }));
      clock.advance(16);
    }

    // Assert
    should(downstream.sent.length).be.aboveOrEqual(10);
  });

  it('should forget how long a picture waited for the way when that picture goes away unsent: the next one starts afresh', async () => {
    // Arrange
    const { host, downstream, clock, stream } = await connect();
    stream.fromClient('{"picture":"smooth","fps":30}');
    host.onFrame?.(frame({ dataBase64: btoa('a') }));
    downstream.buffered = 1_000;
    host.onFrame?.(frame({ dataBase64: btoa('b') }));
    clock.advance(150);

    // Act: the waiting picture goes (the page stopped), then a short hold of the next page
    host.onPictureStopped?.('page-1');
    clock.advance(100);
    host.onFrame?.(frame({ dataBase64: btoa('c') }));
    downstream.buffered = 0;
    clock.advance(20);
    host.onFrame?.(frame({ dataBase64: btoa('d') }));
    clock.advance(40);

    // Assert: a, c and d went; d was not slowed to 5 a second by the old wait
    should(downstream.sent).have.length(3);
  });

  it('should call a viewer behind when a picture waited 200 ms or more for the way: then 5 a second at most', async () => {
    // Arrange
    const { host, downstream, clock, stream } = await connect();
    stream.fromClient('{"picture":"smooth","fps":30}');
    let lastSend = -1_000;
    const send = downstream.send.bind(downstream);
    downstream.send = (chunk, permit) => {
      lastSend = clock.now();
      return send(chunk, permit);
    };

    // Act: the transport holds bytes for 500 ms after each picture
    for (let step = 0; step < 125; step += 1) {
      downstream.buffered = clock.now() - lastSend < 500 ? 1_000 : 0;
      host.onFrame?.(frame({ dataBase64: btoa(`picture-${step}`) }));
      clock.advance(16);
    }

    // Assert: about two seconds went by; the way, not the pace, is what limits it
    should(downstream.sent.length).be.belowOrEqual(5);
    should(downstream.sent.length).be.aboveOrEqual(2);
  });
});

describe('browser viewer stream — downstream frames', () => {
  it('should send a small frame as one chunk carrying one page-id envelope', async () => {
    // Arrange
    const { host, downstream } = await connect();

    // Act
    host.onFrame?.(frame());

    // Assert
    should(downstream.sent).have.length(1);
    const decoded = decodeFrameEnvelope(envelopesIn(downstream.sent)[0] as Uint8Array);
    should(decoded.ok && decoded.value.pageId).equal('page-1');
    should(decoded.ok && new TextDecoder().decode(decoded.value.jpegBytes)).equal('jpeg-bytes');
  });

  it('should say the layout size of each picture, taken from the frame, inside the picture', async () => {
    // Arrange
    const { host, downstream } = await connect();
    const jpeg = Uint8Array.of(0xff, 0xd8, 0xff, 0xd9);

    // Act
    host.onFrame?.(frame({ dataBase64: btoa(String.fromCharCode(...jpeg)), width: 390, height: 844 }));

    // Assert
    const decoded = decodeFrameEnvelope(envelopesIn(downstream.sent)[0] as Uint8Array);
    should(decoded.ok && readPictureLayout(decoded.value.jpegBytes)).deepEqual({ width: 390, height: 844 });
  });

  it('should replay a frame that arrived during the attach round trip', async () => {
    // Arrange
    const host = new FakeHost();
    host.early = { frame: frame({ pageId: 'early' }) };

    // Act
    const { downstream } = await connect({ host });

    // Assert
    should(downstream.sent).have.length(1);
  });

  it('should say why a picture waits, also when that was known before the stream was open', async () => {
    const { host, downstream } = await connect();
    host.onPictureStopped?.('page-1', undefined, 'a reason');
    const said = '{"pictureStopped":"page-1","why":"a reason"}';
    should(downstream.texts.at(-1)?.text).equal(said);
    const early = new FakeHost();
    early.early = { stopped: 'page-1', why: 'a reason' };
    const second = await connect({ host: early });
    should(second.downstream.texts.map(each => each.text)).deepEqual([said]);
  });

  it('should say that the picture stopped, and send the picture that ends it although it is the one shown before', async () => {
    const { host, downstream, clock } = await connect();
    host.onFrame?.(frame());
    // The viewer asked for nothing: it is held to the ordinary 15 a second, so the next picture comes a whole interval later.
    clock.advance(ORDINARY_PICTURE_MS);

    // Act
    host.onPictureStopped?.('page-1');
    host.onFrame?.(frame());

    // Assert
    should(downstream.texts).deepEqual([{ text: '{"pictureStopped":"page-1"}', after: 1 }]);
    should(downstream.sent).have.length(2);
  });

  it('should drop a frame still held back when the picture stops, and hold the word itself until the transport takes it', async () => {
    const { host, downstream, clock } = await connect();
    downstream.buffered = 1;
    host.onFrame?.(frame());
    downstream.result = 0;

    // Act
    host.onPictureStopped?.('page-1');
    downstream.buffered = 0;
    downstream.result = undefined;
    clock.advance(16);

    // Assert: tried twice, and the old frame never went.
    should(downstream.texts).have.length(2);
    should(downstream.sent).be.empty();
    should(clock.armed).be.false();
  });

  it('should never send the word that the picture stopped once a newer picture came before the transport took it', async () => {
    const { host, downstream, clock } = await connect();
    downstream.result = 0;
    host.onPictureStopped?.('page-1');
    downstream.result = undefined;

    // Act: the picture is back before the retry.
    host.onFrame?.(frame());
    clock.advance(16);

    // Assert: the one dropped try and no other, or the message would cover a live picture.
    should(downstream.texts).have.length(1);
    should(downstream.sent).have.length(1);
    should(clock.armed).be.false();
  });

  it('should say the number of a new document before any picture of it, also over a transport that dropped the word at first', async () => {
    const { host, downstream, clock } = await connect();
    host.onFrame?.(frame());
    clock.advance(ORDINARY_PICTURE_MS);
    downstream.result = 0;

    // Act: the word is dropped once, and its picture is there before the retry.
    host.onPictureStopped?.('page-1', 7);
    host.onFrame?.(frame());
    downstream.result = undefined;
    clock.advance(16);

    // Assert
    const said = '{"pictureStopped":"page-1","document":7}';
    should(downstream.texts.map(each => each.text).at(-1)).equal(said);
    should(downstream.texts.at(-1)?.after).equal(1);
    should(downstream.sent).have.length(2);
    host.onPictureStopped?.('page-1');
    should(downstream.texts.map(each => each.text).at(-1)).equal('{"pictureStopped":"page-1"}');
  });

  it('should say the number again when the transport dropped it and nothing else is waiting', async () => {
    const { host, downstream, clock } = await connect();
    downstream.result = 0;
    host.onPictureStopped?.('page-1', 7);
    downstream.result = undefined;
    clock.advance(16);
    should(downstream.texts).have.length(2);
    should(clock.armed).be.false();
  });

  it('should say it to a viewer who joins while the picture is stopped, over an older frame but not over a newer one', async () => {
    const host = new FakeHost();
    host.early = { frame: frame(), stopped: 'page-1' };
    const { downstream } = await connect({ host });
    should(downstream.texts.map(each => each.text)).deepEqual(['{"pictureStopped":"page-1"}']);
    should(downstream.sent).be.empty();
  });

  it('should end the stream when the transport throws on the word that the picture stopped, and say nothing after its end', async () => {
    const { host, downstream } = await connect();
    downstream.throwOnSend = true;
    host.onPictureStopped?.('page-1');
    downstream.throwOnSend = false;
    host.onPictureStopped?.('page-1');
    should(downstream.closes).deepEqual([{ code: 1011, reason: 'browser display send failed' }]);
    should(downstream.texts).be.empty();
  });

  it('should prefer a terminal signal over a frame that arrived during attach', async () => {
    // Arrange
    const host = new FakeHost();
    host.early = { frame: frame(), terminal: { code: 1001, reason: 'browser stopped' } };

    // Act
    const { downstream, stream } = await connect({ host });

    // Assert
    should(downstream.sent).be.empty();
    should(downstream.closes).deepEqual([{ code: 1001, reason: 'browser stopped' }]);
    should(stream.finished).be.true();
  });

  it('R553 should retain only the newest frame while the transport is congested', async () => {
    // Arrange
    const { host, downstream, clock } = await connect();
    downstream.buffered = 1;

    // Act
    host.onFrame?.(frame({ dataBase64: btoa('first') }));
    host.onFrame?.(frame({ dataBase64: btoa('second') }));

    // Assert: nothing was queued behind the congestion.
    should(downstream.sent).be.empty();
    should(clock.armed).be.true();

    // Act
    downstream.buffered = 0;
    clock.advance(16);

    // Assert
    should(downstream.sent).have.length(1);
    should(jpegTextOf(envelopesIn(downstream.sent)[0])).equal('second');
  });

  it('should cut a frame larger than one record into chunks that each fit it', async () => {
    // Arrange: a record of 40 bytes leaves 19 for the payload after the 21-byte chunk header.
    const { host, downstream } = await connect({ options: { chunkBytes: 40 } });
    const pixels = 'x'.repeat(100);

    // Act
    host.onFrame?.(frame({ dataBase64: btoa(pixels) }));

    // Assert
    should(downstream.sent.length).be.above(1);
    should(downstream.sent.every(chunk => chunk.byteLength <= 40)).be.true();
    should(jpegTextOf(envelopesIn(downstream.sent)[0])).equal(pixels);
  });

  it('R553 should not send a frame identical to the last one the transport accepted', async () => {
    // Arrange
    const { host, downstream, clock } = await connect();
    host.onFrame?.(frame());

    // Act: the same pixels for the same page, then a change (a whole ordinary interval after the first).
    host.onFrame?.(frame());
    clock.advance(ORDINARY_PICTURE_MS);
    host.onFrame?.(frame({ dataBase64: btoa('changed') }));

    // Assert
    should(envelopesIn(downstream.sent).map(jpegTextOf)).eql(['jpeg-bytes', 'changed']);
  });

  it('should let pixels the viewer already holds supersede a different frame still waiting', async () => {
    // Arrange
    const { host, downstream, clock } = await connect();
    host.onFrame?.(frame());
    downstream.buffered = 1;
    host.onFrame?.(frame({ dataBase64: btoa('transient') }));

    // Act: the page returns to what the viewer is showing before the waiting frame could go.
    host.onFrame?.(frame());
    downstream.buffered = 0;
    clock.advance(16);

    // Assert
    should(envelopesIn(downstream.sent).map(jpegTextOf)).eql(['jpeg-bytes']);
  });

  it('R553 should resend a frame whole, under a new serial, when the transport drops one of its chunks', async () => {
    // Arrange
    const { host, downstream, clock } = await connect({ options: { chunkBytes: 40 } });
    const pixels = 'y'.repeat(100);
    let calls = 0;
    downstream.send = chunk => {
      calls += 1;
      if (typeof chunk !== 'string') downstream.sent.push(chunk);
      return calls === 2 ? 0 : undefined;
    };

    // Act
    host.onFrame?.(frame({ dataBase64: btoa(pixels) }));

    // Assert: the send stopped at the dropped chunk, and nothing complete reached the viewer yet.
    should(downstream.sent).have.length(2);
    should(envelopesIn(downstream.sent)).have.length(0);

    // Act
    clock.advance(ORDINARY_PICTURE_MS);

    // Assert
    should(envelopesIn(downstream.sent).map(jpegTextOf)).eql([pixels]);
    // A resend of what the viewer still lacks is not "identical to what it holds".
    host.onFrame?.(frame({ dataBase64: btoa(pixels) }));
    should(envelopesIn(downstream.sent)).have.length(1);
  });

  it('should send nothing, and remember nothing as shown, when no chunk fits the record', async () => {
    // Arrange
    const { host, downstream } = await connect({ options: { chunkBytes: 21 } });

    // Act
    host.onFrame?.(frame());
    host.onFrame?.(frame());

    // Assert
    should(downstream.sent).be.empty();
  });

  it('should retain a dropped frame and resend it once the transport recovers', async () => {
    // Arrange
    const { host, downstream, clock } = await connect();
    downstream.result = 0;

    // Act
    host.onFrame?.(frame());

    // Assert
    should(downstream.sent).have.length(1);
    should(clock.armed).be.true();

    // Act
    downstream.result = undefined;
    clock.advance(ORDINARY_PICTURE_MS);

    // Assert
    should(downstream.sent).have.length(2);
  });

  it('should never resend a frame the transport accepted under backpressure', async () => {
    // Arrange
    const { host, downstream, clock } = await connect();
    downstream.result = -1;

    // Act
    host.onFrame?.(frame());
    clock.advance(1_000);

    // Assert: duplicating accepted pixels is worse than dropping the next frame.
    should(downstream.sent).have.length(1);
    should(clock.armed).be.false();
  });

  it('should drop one corrupt or identity-free frame without ending a healthy stream', async () => {
    // Arrange
    const { host, downstream, stream } = await connect();

    // Act
    host.onFrame?.(frame({ dataBase64: 'not base64 at all!' }));
    host.onFrame?.(frame({ dataBase64: '' }));
    host.onFrame?.(frame({ pageId: 'p'.repeat(200) }));

    // Assert: kteam closed the socket over a single bad payload.
    should(downstream.sent).be.empty();
    should(downstream.closes).be.empty();
    should(stream.finished).be.false();
  });

  it('should end the stream when a frame exceeds the byte ceiling', async () => {
    // Arrange
    const { host, downstream } = await connect();
    const oversize = btoa('x'.repeat(8 * 1024 * 1024 + 1));

    // Act
    host.onFrame?.(frame({ dataBase64: oversize }));

    // Assert
    should(downstream.closes).deepEqual([{ code: 1009, reason: 'browser frame exceeded' }]);
  });

  it('should end the stream when the transport throws on send', async () => {
    // Arrange
    const { host, downstream } = await connect();
    downstream.throwOnSend = true;

    // Act
    host.onFrame?.(frame());

    // Assert
    should(downstream.closes).deepEqual([{ code: 1011, reason: 'browser display send failed' }]);
  });

  it('should ignore frames that arrive after the stream ended', async () => {
    // Arrange
    const { host, downstream, stream } = await connect();
    stream.close();

    // Act
    host.onFrame?.(frame());

    // Assert
    should(downstream.sent).be.empty();
  });
});

describe('browser viewer stream — upstream input', () => {
  it('R549 should dispatch normalized input from text and binary messages in arrival order', async () => {
    // Arrange
    const { host, stream } = await connect();

    // Act
    stream.fromClient(message(mouseMove));
    stream.fromClient(new TextEncoder().encode(message({ kind: 'insertText', text: 'hi' })));
    stream.fromClient(new TextEncoder().encode(message({ kind: 'insertText', text: 'there' })).buffer);
    await stream.settled;

    // Assert
    should(host.dispatched).deepEqual([
      { kind: 'mouse', type: 'mouseMoved', x: 4, y: 5, buttons: 0, clickCount: 0, deltaX: 0, deltaY: 0, modifiers: 0 },
      { kind: 'insertText', text: 'hi' },
      { kind: 'insertText', text: 'there' },
    ]);
  });

  it('should hand the host the page each input claims, and drop input that names none without ending the stream', async () => {
    // Arrange
    const { host, downstream, stream } = await connect();

    // Act
    stream.fromClient(message(mouseMove, 'page-7'));
    stream.fromClient(message(mouseMove, null));
    stream.fromClient(message({ kind: 'insertText', text: 'hi' }, 'page-8'));
    await stream.settled;

    // Assert — the bare input never reached the host; the others carry the page they were sent for
    should(host.dispatchedFor).deepEqual(['page-7', 'page-8']);
    should(host.dispatched).have.length(2);
    should(stream.finished).be.false();
    should(downstream.closes).deepEqual([]);
  });

  it('should send a scroll that waits as one with all that came meanwhile, and let nothing pass a press', async () => {
    // Arrange — the page takes its time over the first
    const { host, stream } = await connect();
    const wheel = (deltaY: number) => message({ kind: 'mouse', type: 'mouseWheel', x: 5, y: 6, deltaX: 0, deltaY });
    const press = message({
      kind: 'mouse',
      type: 'mousePressed',
      x: 5,
      y: 6,
      button: 'left',
      buttons: 1,
      clickCount: 1,
    });
    stream.fromClient(wheel(1));
    const first = Promise.withResolvers<void>();
    const send = host.dispatchHumanInput.bind(host);
    let held = true;
    host.dispatchHumanInput = async (...args) => {
      await send(...args);
      if (held) await first.promise;
    };
    await Promise.resolve();
    await Promise.resolve();
    should(host.dispatched).have.length(1);

    // Act
    for (const deltaY of [2, 4, 8]) stream.fromClient(wheel(deltaY));
    stream.fromClient(press);
    for (const deltaY of [16, 32]) stream.fromClient(wheel(deltaY));
    held = false;
    first.resolve();
    await stream.settled;

    // Assert
    const sent = host.dispatched.map(input => (input.kind === 'mouse' ? [input.type, input.deltaY] : input));
    should(sent).deepEqual([
      ['mouseWheel', 1],
      ['mouseWheel', 14],
      ['mousePressed', 0],
      ['mouseWheel', 48],
    ]);
  });

  it('should hand the host the size of the picture a pointer input was made over, and nothing when it names none or nonsense', async () => {
    // Arrange
    const { host, stream } = await connect();
    const over = (layout: unknown) => message({ ...mouseMove, layout });

    // Act
    const all = [{ width: 390, height: 844 }, undefined, { width: '390', height: 844 }, { width: 0, height: 844 }];
    for (const layout of all) {
      stream.fromClient(over(layout));
      await stream.settled;
    }

    // Assert
    should(host.dispatchedLayout).deepEqual([{ width: 390, height: 844 }, undefined, undefined, undefined]);
    should(host.dispatched).have.length(4);
  });

  it('should hand the host the number of the document an input was made over, and nothing when it names none or nonsense', async () => {
    const { host, stream } = await connect();
    for (const document of [7, undefined, '7', 7.5]) {
      stream.fromClient(message({ kind: 'insertText', text: 'a', document }));
      await stream.settled;
    }
    should(host.dispatchedDocument).deepEqual([7, undefined, undefined, undefined]);
    should(host.dispatched).have.length(4);
  });

  it('should tell a viewer who joins which document the page holds, and only then show it', async () => {
    for (const early of [
      { document: 7, frame: frame() },
      { document: 7, stopped: 'page-1' },
    ]) {
      const host = new FakeHost();
      host.early = early;
      const { downstream } = await connect({ host });
      should(downstream.texts[0]).deepEqual({ text: '{"pictureStopped":"page-1","document":7}', after: 0 });
      should([downstream.texts.length, downstream.sent.length]).deepEqual('frame' in early ? [1, 1] : [2, 0]);
    }
  });

  it('B1 should be the viewer the host minted on attach, and type as that viewer alone', async () => {
    // Arrange
    const { host, stream } = await connect();

    // Act
    stream.fromClient(message(mouseMove));
    await stream.settled;

    // Assert — the id is the host's to give; the stream only carries it, to the display's hello and to every input.
    should(stream.viewerId).equal(host.minted);
    should(host.dispatchedAs).deepEqual([host.minted]);
  });

  it('should reject a malformed or unparseable client message as a policy violation', async () => {
    // Arrange
    const { downstream, stream } = await connect();

    // Act
    stream.fromClient('{not json');

    // Assert
    should(downstream.closes).deepEqual([{ code: 1008, reason: 'invalid browser input' }]);
    should(stream.finished).be.true();
  });

  it('should reject an input event the schema does not accept', async () => {
    // Arrange
    const { downstream, stream } = await connect();

    // Act
    stream.fromClient(message({ kind: 'telepathy' }));

    // Assert
    should(downstream.closes).deepEqual([{ code: 1008, reason: 'invalid browser input' }]);
  });

  it('should end the stream when one message is larger than the ceiling', async () => {
    // Arrange
    const { downstream, stream } = await connect();

    // Act
    stream.fromClient(message({ kind: 'insertText', text: 'x'.repeat(300 * 1024) }));

    // Assert
    should(downstream.closes).deepEqual([{ code: 1009, reason: 'browser input queue exceeded' }]);
  });

  it('should end the stream when queued input outgrows its budget', async () => {
    // Arrange
    const host = new FakeHost();
    const downstream = new FakeDownstream();
    const stream = await BrowserViewerStream.connect(host, 'session-1', downstream, new FakeClock(), {
      maxQueuedInputBytes: 100,
    });

    // Act: nothing has drained yet, so the second message exceeds the in-flight budget.
    stream.fromClient(message({ kind: 'insertText', text: 'x'.repeat(40) }));
    stream.fromClient(message({ kind: 'insertText', text: 'y'.repeat(40) }));

    // Assert
    should(downstream.closes).deepEqual([{ code: 1009, reason: 'browser input queue exceeded' }]);
  });

  it('should free the input budget again once a dispatch settles', async () => {
    // Arrange
    const host = new FakeHost();
    const downstream = new FakeDownstream();
    const stream = await BrowserViewerStream.connect(host, 'session-1', downstream, new FakeClock(), {
      maxQueuedInputBytes: 100,
    });

    // Act
    stream.fromClient(message({ kind: 'insertText', text: 'x'.repeat(40) }));
    await stream.settled;
    stream.fromClient(message({ kind: 'insertText', text: 'y'.repeat(40) }));
    await stream.settled;

    // Assert
    should(downstream.closes).be.empty();
    should(host.dispatched).have.length(2);
  });

  it('should end the stream when a dispatch fails', async () => {
    // Arrange
    const { host, downstream, stream } = await connect();
    host.failNextDispatch = true;

    // Act
    stream.fromClient(message(mouseMove));
    await stream.settled;

    // Assert
    should(downstream.closes).deepEqual([{ code: 1011, reason: 'browser input failed' }]);
  });

  it('should ignore client messages after the stream ended', async () => {
    // Arrange
    const { host, stream } = await connect();
    stream.close();

    // Act
    stream.fromClient(message(mouseMove));
    await stream.settled;

    // Assert
    should(host.dispatched).be.empty();
  });

  it('should not dispatch input queued before the stream ended', async () => {
    // Arrange
    const { host, stream } = await connect();

    // Act: the close lands in the same tick, before the serial dispatch runs.
    stream.fromClient(message(mouseMove));
    stream.close();
    await stream.settled;

    // Assert
    should(host.dispatched).be.empty();
  });
});

describe('browser viewer stream — held keys', () => {
  const keyDown = (key: string, code: string) => ({ kind: 'key', type: 'keyDown', key, code });

  it('should release keys still held when the viewer disconnects, newest first', async () => {
    // Arrange
    const { host, stream } = await connect();
    stream.fromClient(message(keyDown('Shift', 'ShiftLeft')));
    stream.fromClient(message(keyDown('a', 'KeyA')));
    await stream.settled;

    // Act
    stream.close();
    await stream.settled;

    // Assert
    should(host.dispatched.slice(2)).deepEqual([
      {
        kind: 'key',
        type: 'keyUp',
        key: 'a',
        code: 'KeyA',
        windowsVirtualKeyCode: 0,
        nativeVirtualKeyCode: 0,
        modifiers: 0,
        autoRepeat: false,
        isKeypad: false,
      },
      {
        kind: 'key',
        type: 'keyUp',
        key: 'Shift',
        code: 'ShiftLeft',
        windowsVirtualKeyCode: 0,
        nativeVirtualKeyCode: 0,
        modifiers: 0,
        autoRepeat: false,
        isKeypad: false,
      },
    ]);
    should(host.detachments).equal(1);
  });

  it('should release a key held by a message that never reached the browser', async () => {
    // Arrange: kteam recorded held keys inside the dispatch task, so this key stayed down forever.
    const { host, stream } = await connect();

    // Act
    stream.fromClient(message(keyDown('Control', 'ControlLeft')));
    stream.close();
    await stream.settled;

    // Assert
    should(host.dispatched).have.length(1);
    should(host.dispatched[0]).match({ type: 'keyUp', code: 'ControlLeft' });
  });

  it('should forget a key the client already released', async () => {
    // Arrange
    const { host, stream } = await connect();
    stream.fromClient(message(keyDown('a', 'KeyA')));
    stream.fromClient(message({ kind: 'key', type: 'keyUp', key: 'a', code: 'KeyA' }));
    await stream.settled;

    // Act
    stream.close();
    await stream.settled;

    // Assert
    should(host.dispatched).have.length(2);
  });

  it('should survive a release that the browser refuses', async () => {
    // Arrange
    const { host, stream } = await connect();
    stream.fromClient(message(keyDown('a', 'KeyA')));
    await stream.settled;
    host.failNextDispatch = true;

    // Act
    stream.close();

    // Assert
    await stream.settled;
    should(host.detachments).equal(1);
  });

  it('should detach exactly once however many times it is closed', async () => {
    // Arrange
    const { host, downstream, stream } = await connect();

    // Act
    stream.close();
    stream.close();

    // Assert
    should(host.detachments).equal(1);
    should(downstream.closes).be.empty();
  });

  it('should tolerate a transport that throws while being closed', async () => {
    // Arrange: a socket that has already gone away throws from close().
    const { host, downstream, stream } = await connect();
    downstream.throwOnClose = true;

    // Act
    host.onTerminal?.({ code: 1011, reason: 'browser crashed' });

    // Assert: the stream still finishes and still releases its viewer slot.
    should(downstream.closes).deepEqual([{ code: 1011, reason: 'browser crashed' }]);
    should(stream.finished).be.true();
    should(host.detachments).equal(1);
  });

  it('should cancel a pending frame retry when the stream ends', async () => {
    // Arrange
    const { host, downstream, clock, stream } = await connect();
    downstream.result = 0;
    host.onFrame?.(frame());

    // Act
    stream.close();
    clock.advance(1_000);

    // Assert
    should(clock.cancellations).equal(1);
    should(downstream.sent).have.length(1);
  });
});
