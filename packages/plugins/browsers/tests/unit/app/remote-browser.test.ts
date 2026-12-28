import { describe, expect, it } from 'bun:test';
import { FY_REQUEST_ID_HEADER } from '@ferretry/app';
import {
  decodeRemoteBrowserFrame,
  fetchRemoteBrowserStatus,
  isLocalPasteChord,
  isRemoteCompositionKey,
  nextRemoteClickRun,
  REMOTE_MAX_CLICK_COUNT,
  type RemoteBrowserSocket,
  type RemoteKeyEvent,
  remoteBrowserSocketFactory,
  remoteCanvasPoint,
  remoteContainedRect,
  remoteInputModifiers,
  remoteKeyInput,
  remoteKeyRelease,
  remoteKeyText,
  remotePageLabel,
  remotePointerButton,
  remoteScaleForDevice,
  remoteViewportForContainer,
  runRemoteBrowserAction,
  streamWantsConfirmation,
} from '../../../app/lib/remote-browser.ts';
import type { BrowserStatus } from '../../../contract/wire/browser.ts';
import { encodeBrowserStreamChunks } from '../../../contract/wire/stream.ts';
import { browserDaemon, daemonConnection, recordingClient, refusal, socketClient } from '../../support/app/client.ts';
import { daemonSessionScope } from '../../support/app/scope.ts';
import { browserViewerSlot } from '../../../app/lib/scope.ts';

const status = {
  sessionId: 'same/session',
  state: 'stopped',
  pages: [],
  viewport: { width: 320, height: 240 },
  viewers: 0,
  persistentProfile: true,
  idleTimeoutSeconds: 60,
  capacity: { running: 0, maximum: 3 },
} satisfies BrowserStatus;

const STATUS = 'GET /v1/ferrets/:ferretId/browser';
const ACT = 'POST /v1/ferrets/:ferretId/browser';
const STREAM = 'GET /v1/ferrets/:ferretId/browser/stream';

/** Every event a display socket raised, in order. */
const recordEvents = (socket: RemoteBrowserSocket) => {
  const types: string[] = [];
  const messages: unknown[] = [];
  const closes: { code: number; reason: string }[] = [];
  for (const type of ['open', 'message', 'close', 'error'] as const)
    socket.addEventListener(type, event => {
      types.push(type);
      if (event instanceof MessageEvent) messages.push(event.data);
      if (event instanceof CloseEvent) closes.push({ code: event.code, reason: event.reason });
    });
  return { types, messages, closes };
};

const scripted = () => recordingClient(route => (route === STATUS ? status : { status }));

describe('remote browser transport', () => {
  it('binds status and actions to the daemon’s own client and rejects a crossed scope', async () => {
    const { client, calls } = scripted();
    const daemon = browserDaemon(client);
    const scope = daemonSessionScope(daemon, 'same/session');
    expect(await fetchRemoteBrowserStatus(daemon, scope)).toEqual(status);
    expect(await runRemoteBrowserAction(daemon, scope, { action: 'start' })).toEqual({ status });
    expect(calls[0]).toEqual({ route: STATUS, init: { params: { ferretId: 'same/session' }, quiet: true } });
    expect(calls[1]?.route).toBe(ACT);
    expect(calls[1]?.init?.params).toEqual({ ferretId: 'same/session' });
    expect(calls[1]?.init?.body).toEqual({ action: 'start' });
    const other = daemonSessionScope(daemonConnection({ daemonId: 'daemon-b' }), 'same/session');
    await expect(fetchRemoteBrowserStatus(daemon, other)).rejects.toThrow('browser scope must belong');
    expect(calls).toHaveLength(2);
  });

  it('keeps failure detail and schema validation honest', async () => {
    const refused = browserDaemon(recordingClient(() => refusal(404, 'no browser', 'missing')).client);
    const scope = daemonSessionScope(refused, 'same/session');
    await expect(fetchRemoteBrowserStatus(refused, scope)).rejects.toMatchObject({ status: 404, code: 'missing' });
    const nonsense = browserDaemon(recordingClient(() => ({ nope: true })).client);
    await expect(fetchRemoteBrowserStatus(nonsense, daemonSessionScope(nonsense, 'same/session'))).rejects.toThrow();
    const bad = browserDaemon(recordingClient(() => ({ status: { ...status, state: 'bad' } })).client);
    await expect(
      runRemoteBrowserAction(bad, daemonSessionScope(bad, 'same/session'), { action: 'stop' }),
    ).rejects.toThrow();
  });

  it('resizes without a scale a daemon refuses, once, and asks it for none until the connection is made afresh', async () => {
    // Arrange: a daemon older than this app, whose strict action schema refuses a field it does not know
    const asks: unknown[] = [];
    const older = recordingClient((route, init) => {
      if (route !== ACT) return status;
      asks.push(init?.body);
      if ((init?.body as { scale?: number } | undefined)?.scale !== undefined)
        throw refusal(400, 'the request body is invalid', 'invalid_request');
      return { status };
    });
    const daemon = browserDaemon(older.client);
    const scope = daemonSessionScope(daemon, 'same/session');

    // Act
    const first = await runRemoteBrowserAction(daemon, scope, { action: 'resize', width: 390, height: 700, scale: 2 });
    const second = await runRemoteBrowserAction(daemon, scope, { action: 'resize', width: 390, height: 640, scale: 2 });

    // Assert: refused once, retried without it at once, and never asked again on this connection
    expect(first).toEqual({ status });
    expect(second).toEqual({ status });
    expect(asks).toEqual([
      { action: 'resize', width: 390, height: 700, scale: 2 },
      { action: 'resize', width: 390, height: 700 },
      { action: 'resize', width: 390, height: 640 },
    ]);

    // A newer daemon on a new connection is asked with it again, and any other refusal is still a failure.
    const newer = recordingClient(() => ({ status }));
    const fresh = browserDaemon(newer.client);
    await runRemoteBrowserAction(fresh, daemonSessionScope(fresh, 'same/session'), {
      action: 'resize',
      width: 390,
      height: 700,
      scale: 2,
    });
    expect(newer.calls[0]?.init?.body).toEqual({ action: 'resize', width: 390, height: 700, scale: 2 });
    const forbidden = browserDaemon(
      recordingClient(() => {
        throw refusal(403, 'no', 'forbidden');
      }).client,
    );
    await expect(
      runRemoteBrowserAction(forbidden, daemonSessionScope(forbidden, 'same/session'), {
        action: 'resize',
        width: 390,
        height: 700,
        scale: 2,
      }),
    ).rejects.toMatchObject({ status: 403 });
    const dead = browserDaemon(
      recordingClient(() => {
        throw new Error('gone');
      }).client,
    );
    await expect(
      runRemoteBrowserAction(dead, daemonSessionScope(dead, 'same/session'), {
        action: 'resize',
        width: 390,
        height: 700,
        scale: 2,
      }),
    ).rejects.toThrow('gone');
  });

  it('stamps the request id on the action mutation only', async () => {
    const { client, calls } = scripted();
    const daemon = browserDaemon(client);
    const scope = daemonSessionScope(daemon, 'same/session');
    await fetchRemoteBrowserStatus(daemon, scope);
    await runRemoteBrowserAction(daemon, scope, { action: 'start' });
    expect(calls[0]?.init?.headers).toBeUndefined();
    expect(calls[1]?.init?.headers?.[FY_REQUEST_ID_HEADER]).toMatch(/^[0-9a-f-]{36}$/u);
  });

  it('rejects a server response that describes another session before publication', async () => {
    const crossed = { ...status, sessionId: 'other/session' };
    const daemon = browserDaemon(recordingClient(route => (route === STATUS ? crossed : { status: crossed })).client);
    const scope = daemonSessionScope(daemon, 'same/session');
    await expect(fetchRemoteBrowserStatus(daemon, scope)).rejects.toThrow('daemon returned another session');
    await expect(runRemoteBrowserAction(daemon, scope, { action: 'start' })).rejects.toThrow(
      'daemon returned another session',
    );
  });

  it('B1 names its screen on its calls only while the daemon has told its stream who it is, and never makes an id up', async () => {
    // Arrange — one screen: its scope and the slot its stream's id is kept in.
    const { client, calls } = scripted();
    const sockets = socketClient();
    const daemon = browserDaemon(client);
    const slot = browserViewerSlot();
    const screen = daemonSessionScope(daemon, 'same/session', slot);

    // Act — a call before any stream; the stream opens and is told its id; two calls; the stream ends; a call.
    await fetchRemoteBrowserStatus(daemon, screen);
    const socket = remoteBrowserSocketFactory(browserDaemon(sockets.client), screen);
    recordEvents(socket);
    sockets.daemon.open();
    sockets.daemon.frame(JSON.stringify({ viewer: 'minted-by-the-daemon' }));
    await fetchRemoteBrowserStatus(daemon, screen);
    await runRemoteBrowserAction(daemon, screen, { action: 'activate-page', pageId: 'p2' });
    sockets.daemon.close('gone', 1006);
    await fetchRemoteBrowserStatus(daemon, screen);

    // Assert — the stream asked for no id, the calls carried the daemon's while it lived, and none before or after.
    expect(sockets.opened).toEqual([{ key: STREAM, params: { ferretId: 'same/session' } }]);
    expect(calls[0]?.init).not.toHaveProperty('query');
    expect(calls[1]?.init?.query).toEqual({ viewer: 'minted-by-the-daemon' });
    expect(calls[2]?.init?.query).toEqual({ viewer: 'minted-by-the-daemon' });
    expect(calls[3]?.init).not.toHaveProperty('query');
    expect(slot.current()).toBeUndefined();
  });

  it('sends the picture wish only after the daemon has said it understands it, again when it changes, and stops with the stream', () => {
    // Arrange — a source with one message that changes, and a stream
    const sockets = socketClient();
    const daemon = browserDaemon(sockets.client);
    let current = '{"picture":"automatic","fps":15}';
    const listeners = new Set<() => void>();
    const source = {
      message: () => current,
      subscribe: (listener: () => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    };
    const socket = remoteBrowserSocketFactory(
      daemon,
      daemonSessionScope(daemon, 's1', browserViewerSlot()),
      undefined,
      source,
    );
    recordEvents(socket);

    // Act / Assert
    sockets.daemon.open();
    sockets.daemon.frame('{"viewer":"first"}');
    expect(sockets.sent).toEqual([]);
    sockets.daemon.frame('{"pictureWish":1}');
    expect(sockets.sent).toEqual(['{"picture":"automatic","fps":15}']);
    sockets.daemon.frame('{"pictureWish":1}');
    expect(sockets.sent).toHaveLength(1);
    current = '{"picture":"save","fps":5}';
    for (const listener of listeners) listener();
    expect(sockets.sent).toEqual(['{"picture":"automatic","fps":15}', '{"picture":"save","fps":5}']);
    sockets.daemon.close('gone', 1006);
    expect(listeners.size).toBe(0);
  });

  it('sends no wish to a daemon that never says it understands one', () => {
    const sockets = socketClient();
    const daemon = browserDaemon(sockets.client);
    const source = { message: () => '{"picture":"save","fps":5}', subscribe: () => () => undefined };
    remoteBrowserSocketFactory(daemon, daemonSessionScope(daemon, 's1', browserViewerSlot()), undefined, source);
    sockets.daemon.open();
    sockets.daemon.frame('{"viewer":"first"}');
    expect(sockets.sent).toEqual([]);
  });

  it('hands on the word that a picture stopped, and no other text', () => {
    const sockets = socketClient();
    const daemon = browserDaemon(sockets.client);
    const slot = browserViewerSlot();
    const socket = remoteBrowserSocketFactory(daemon, daemonSessionScope(daemon, 's1', slot));
    const heard: unknown[] = [];
    socket.addEventListener('message', event => heard.push((event as MessageEvent).data));
    sockets.daemon.open();
    for (const text of ['{"viewer":"first"}', '{"pictureStopped":""}', '{"pictureStopped":"p1","x":1}', 'not json'])
      sockets.daemon.frame(text);
    expect(heard).toEqual([]);

    sockets.daemon.frame('{"pictureStopped":"p1"}');

    expect(heard).toEqual(['{"pictureStopped":"p1"}']);
    expect(slot.current()).toBe('first');
  });

  it('B1 ignores a hello that is not the daemon’s shape, and an ended stream never clears a newer stream’s id', () => {
    // Arrange
    const sockets = socketClient();
    const daemon = browserDaemon(sockets.client);
    const slot = browserViewerSlot();
    const scope = daemonSessionScope(daemon, 'same/session', slot);
    const first = remoteBrowserSocketFactory(daemon, scope);
    recordEvents(first);

    // Act
    sockets.daemon.frame('not json');
    sockets.daemon.frame(JSON.stringify({ viewer: 'a/../b' }));
    sockets.daemon.frame(JSON.stringify({ viewer: 'first', extra: true }));
    const unheard = slot.current();
    sockets.daemon.frame(JSON.stringify({ viewer: 'first' }));
    const second = remoteBrowserSocketFactory(daemon, scope);
    recordEvents(second);
    sockets.daemon.frame(JSON.stringify({ viewer: 'second' }));
    first.close();

    // Assert — only a well-formed hello is believed; the first stream ending leaves the second's id in place.
    expect(unheard).toBeUndefined();
    expect(slot.current()).toBe('second');
    second.close();
    expect(slot.current()).toBeUndefined();
  });

  it('R548 opens the display on the guarded socket and rebuilds whole frames from contiguous chunks', () => {
    const sockets = socketClient();
    const daemon = browserDaemon(sockets.client);
    const scope = daemonSessionScope(daemon, 'same/session');
    const socket = remoteBrowserSocketFactory(daemon, scope);
    const events = recordEvents(socket);
    expect(sockets.opened).toEqual([{ key: STREAM, params: { ferretId: 'same/session' } }]);
    sockets.daemon.open();
    expect(socket.readyState).toBe(1);

    // A frame cut into chunks arrives as one whole envelope; text from the daemon is ignored.
    const envelope = Uint8Array.of(0x46, 0x59, 0x42, 0x46, 1, 0, 1, 0x70, 9, 8, 7);
    sockets.daemon.frame('not a frame');
    for (const chunk of encodeBrowserStreamChunks(3, envelope, 25)) sockets.daemon.frame(chunk);
    expect(events.types).toEqual(['open', 'message']);
    expect([...new Uint8Array(events.messages[0] as ArrayBuffer)]).toEqual([...envelope]);
  });

  it('R548 ends a stream whose framing broke with 1003 instead of painting it', () => {
    const sockets = socketClient();
    const daemon = browserDaemon(sockets.client);
    const socket = remoteBrowserSocketFactory(daemon, daemonSessionScope(daemon, 'same/session'));
    const events = recordEvents(socket);
    sockets.daemon.frame(new Uint8Array(30));
    expect(events.closes).toEqual([{ code: 1003, reason: 'browser stream chunk magic does not match' }]);
    expect(sockets.closes).toHaveLength(1);
    sockets.daemon.frame(new Uint8Array(30));
    expect(events.types.filter(type => type === 'close')).toHaveLength(1);
  });

  it('R549 sends browser input as one whole JSON text record per event, never split', () => {
    const sockets = socketClient();
    const daemon = browserDaemon(sockets.client);
    const socket = remoteBrowserSocketFactory(daemon, daemonSessionScope(daemon, 'same/session'));
    const long = JSON.stringify({ kind: 'insertText', text: 'é'.repeat(5_000) });
    sockets.daemon.open();
    socket.send('{"kind":"insertText","text":"hi"}');
    socket.send(long);
    expect(sockets.sent).toEqual(['{"kind":"insertText","text":"hi"}', long]);
    // A viewer leaving closes the guarded socket once; a late send or close says nothing.
    socket.close(1000, 'viewer detached');
    expect(sockets.closes).toHaveLength(1);
    expect(socket.readyState).toBe(3);
    socket.send('late');
    socket.close();
    expect(sockets.sent).toHaveLength(2);
    expect(sockets.closes).toHaveLength(1);
  });

  it('reports the close the daemon sealed once, and ignores a second', () => {
    const sockets = socketClient();
    const daemon = browserDaemon(sockets.client);
    const socket = remoteBrowserSocketFactory(daemon, daemonSessionScope(daemon, 'same/session'));
    const events = recordEvents(socket);
    for (const chunk of encodeBrowserStreamChunks(0, Uint8Array.of(1, 2, 3), 100)) sockets.daemon.frame(chunk);
    sockets.daemon.close('browser viewer fell behind');
    expect(events.types).toEqual(['open', 'message', 'close']);
    expect(events.closes).toEqual([{ code: 1006, reason: 'browser viewer fell behind' }]);
    sockets.daemon.close('twice');
    expect(events.closes).toHaveLength(1);
  });

  it('SF1 is not open, and reports no input as delivered, until the daemon accepts the stream', () => {
    const sockets = socketClient();
    const daemon = browserDaemon(sockets.client);
    const socket = remoteBrowserSocketFactory(daemon, daemonSessionScope(daemon, 'same/session'));
    const events = recordEvents(socket);
    expect(socket.readyState).toBe(0);
    socket.send('{"kind":"insertText","text":"early"}');
    expect(sockets.sent).toEqual([]);
    expect(events.types).toEqual([]);
    sockets.daemon.open();
    expect(socket.readyState).toBe(1);
    expect(events.types).toEqual(['open']);
    socket.send('{"kind":"insertText","text":"late"}');
    expect(sockets.sent).toEqual(['{"kind":"insertText","text":"late"}']);
  });

  it('SF1 passes the daemon’s close code through: 1008 stops with its reason, 1013 may be asked again', () => {
    const closeWith = (code: number, reason: string) => {
      const sockets = socketClient();
      const daemon = browserDaemon(sockets.client);
      const socket = remoteBrowserSocketFactory(daemon, daemonSessionScope(daemon, 'same/session'));
      const events = recordEvents(socket);
      sockets.daemon.open();
      sockets.daemon.close(reason, code);
      return events;
    };
    expect(closeWith(1008, 'invalid browser input').closes).toEqual([{ code: 1008, reason: 'invalid browser input' }]);
    expect(closeWith(1013, 'browser viewer fell behind').closes).toEqual([
      { code: 1013, reason: 'browser viewer fell behind' },
    ]);
  });

  it('SF1 keeps the viewer’s own close code and reason on its way to the daemon', () => {
    const sockets = socketClient();
    const daemon = browserDaemon(sockets.client);
    const socket = remoteBrowserSocketFactory(daemon, daemonSessionScope(daemon, 'same/session'));
    sockets.daemon.open();
    socket.close(1001, 'page hidden');
    expect(sockets.closes).toEqual([{ code: 1001, reason: 'page hidden' }]);
  });

  it('tells a refusal it may retry from one it may not, and a carrier that failed from both', () => {
    const closeFor = (reason: string) => {
      const sockets = socketClient();
      const daemon = browserDaemon(sockets.client);
      const socket = remoteBrowserSocketFactory(daemon, daemonSessionScope(daemon, 'same/session'));
      const events = recordEvents(socket);
      sockets.daemon.close(reason);
      return events;
    };
    const forbidden = closeFor('the daemon refused this stream: 403');
    expect(forbidden.types).toEqual(['error', 'close']);
    expect(forbidden.closes[0]?.code).toBe(1008);
    expect(closeFor('the daemon refused this stream: 401').closes[0]?.code).toBe(1008);
    expect(closeFor('the daemon refused this stream: 409').closes[0]?.code).toBe(1011);
    expect(closeFor('no carrier reached the daemon').closes).toEqual([
      { code: 1006, reason: 'no carrier reached the daemon' },
    ]);
  });

  it('says so when the client cannot stream, and when the socket cannot open', () => {
    const plain = browserDaemon(recordingClient(() => undefined).client);
    const noSocket = remoteBrowserSocketFactory(plain, daemonSessionScope(plain, 'same/session'));
    expect(noSocket.readyState).toBe(3);
    const throwing = browserDaemon({
      ...socketClient().client,
      socket: () => {
        throw new Error('plugin_paused');
      },
    });
    const refused = remoteBrowserSocketFactory(throwing, daemonSessionScope(throwing, 'same/session'));
    expect(refused.readyState).toBe(3);
  });

  it('swallows an input send the ended stream refuses', () => {
    const sockets = socketClient();
    const daemon = browserDaemon({
      ...sockets.client,
      socket: (key, params, listeners) => {
        sockets.client.socket(key, params, listeners);
        return {
          send: () => {
            throw new Error('this stream is closed');
          },
          close: () => undefined,
        };
      },
    });
    const socket = remoteBrowserSocketFactory(daemon, daemonSessionScope(daemon, 'same/session'));
    sockets.daemon.open();
    expect(socket.readyState).toBe(1);
    expect(() => socket.send('{}')).not.toThrow();
  });

  it('refuses a scope that belongs to another daemon', () => {
    const daemon = browserDaemon(socketClient().client);
    expect(() => remoteBrowserSocketFactory(daemon, daemonSessionScope({ daemonId: 'other' }, 'x'))).toThrow(
      'browser scope must belong to the requested daemon',
    );
  });
});

/**
 * The daemon's frame envelope, encoded exactly the way the daemon's own codec
 * does (`packages/daemon/src/lib/browser/transport/envelope.ts`): ASCII `FYBF`,
 * one version byte, a big-endian uint16 UTF-8 page-id byte length, the page id,
 * then the JPEG bytes. Written out here rather than imported so this suite stays
 * inside its own package while still asserting the real wire shape — if the two
 * ever disagree again, this is the test that says so.
 */
const daemonFrameEnvelope = (pageId: string, jpeg: readonly number[]): ArrayBuffer => {
  const id = new TextEncoder().encode(pageId);
  const bytes = new Uint8Array(7 + id.length + jpeg.length);
  bytes.set([0x46, 0x59, 0x42, 0x46, 1]);
  new DataView(bytes.buffer).setUint16(5, id.length, false);
  bytes.set(id, 7);
  bytes.set(jpeg, 7 + id.length);
  return bytes.buffer;
};

describe('D-87 which stream refusals a passkey can answer', () => {
  it('preserves typed passkey refusals through the browser adapter and keeps hard denials generic', () => {
    for (const body of [
      { code: 'grant_step_up_required' },
      { code: 'unlock_required' },
      { code: 'http_403' },
      null,
      'forbidden',
    ]) {
      const sockets = socketClient();
      const reason = 'the daemon refused this stream: 403';
      const daemon = browserDaemon({
        ...sockets.client,
        socket: (key, params, given) => {
          const handle = sockets.client.socket(key, params, given);
          given.onClose(reason, undefined, { status: 403, body });
          return handle;
        },
      });
      const socket = remoteBrowserSocketFactory(daemon, daemonSessionScope(daemon, 'same/session'));
      const events = recordEvents(socket);
      const confirmable = body !== null && typeof body === 'object' && body.code !== 'http_403';
      expect(events.closes).toEqual([{ code: 1008, reason: confirmable ? body.code : reason }]);
      expect(streamWantsConfirmation(events.closes[0]?.reason ?? '')).toBe(confirmable);
    }
  });

  it('takes typed passkey refusals and sealed admission loss, never a generic HTTP denial', () => {
    expect(streamWantsConfirmation('grant_step_up_required')).toBe(true);
    expect(streamWantsConfirmation('unlock_required')).toBe(true);
    expect(streamWantsConfirmation('this stream is no longer allowed')).toBe(true);
    expect(streamWantsConfirmation('the daemon refused this stream: 403')).toBe(false);
    expect(streamWantsConfirmation('the daemon refused this stream: 401')).toBe(false);
    expect(streamWantsConfirmation('the daemon refused this stream: 404')).toBe(false);
    expect(streamWantsConfirmation('the daemon refused this stream: 4030')).toBe(false);
    expect(streamWantsConfirmation('browser use is not granted')).toBe(false);
    expect(streamWantsConfirmation('')).toBe(false);
  });
});

describe('remote browser frame and geometry helpers', () => {
  it('decodes a frame in the daemon wire shape, keeping only the JPEG payload', () => {
    const message = daemonFrameEnvelope('page-a', [1, 2]);
    expect(decodeRemoteBrowserFrame(message)).toEqual({
      kind: 'tagged',
      pageId: 'page-a',
      jpegBytes: message.slice(13),
      scale: 1,
      layout: undefined,
    });
    // A multi-byte page id is measured in BYTES, not code units, on both sides.
    const wide = daemonFrameEnvelope('päge', [9]);
    expect(decodeRemoteBrowserFrame(wide)).toEqual({
      kind: 'tagged',
      pageId: 'päge',
      jpegBytes: wide.slice(12),
      scale: 1,
      layout: undefined,
    });
  });

  it('reads the scale a version-2 frame was drawn at, and refuses one it cannot trust', () => {
    const id = new TextEncoder().encode('page-a');
    const scaled = (quarters: number, version = 2): ArrayBuffer => {
      const bytes = new Uint8Array(8 + id.length + 2);
      bytes.set([0x46, 0x59, 0x42, 0x46, version]);
      new DataView(bytes.buffer).setUint16(5, id.length, false);
      bytes[7] = quarters;
      bytes.set(id, 8);
      bytes.set([7, 8], 8 + id.length);
      return bytes.buffer;
    };
    const frame = decodeRemoteBrowserFrame(scaled(8));
    expect(frame).toMatchObject({ pageId: 'page-a', scale: 2 });
    expect([...new Uint8Array(frame?.jpegBytes ?? new ArrayBuffer(0))]).toEqual([7, 8]);
    expect(decodeRemoteBrowserFrame(scaled(10))?.scale).toBe(2.5);
    expect(decodeRemoteBrowserFrame(scaled(12))?.scale).toBe(3);
    // A scale outside 1..3, or a version nobody wrote, is no frame at all rather than a picture shown at a wrong size.
    for (const quarters of [0, 3, 13, 255]) expect(decodeRemoteBrowserFrame(scaled(quarters))).toBeNull();
    expect(decodeRemoteBrowserFrame(scaled(8, 3))).toBeNull();
    expect(decodeRemoteBrowserFrame(new Uint8Array([0x46, 0x59, 0x42, 0x46, 2, 0, 1]).buffer)).toBeNull();
  });

  it('rejects the pre-Ferretry magic instead of serving its header as pixels', () => {
    // The port shipped with this magic while the daemon emits `FYBF`. Decoding it
    // as an untagged JPEG is what made the drift invisible, so it must fail
    // closed: no frame, no page id, nothing painted.
    const id = new TextEncoder().encode('page-a');
    const stale = new Uint8Array(7 + id.length + 2);
    stale.set([0x4b, 0x42, 0x52, 0x46, 1, 0, id.length]);
    stale.set(id, 7);
    stale.set([1, 2], 7 + id.length);
    expect(decodeRemoteBrowserFrame(stale.buffer)).toBeNull();
  });

  it('refuses every message it cannot attribute to a page', () => {
    const magic = [0x46, 0x59, 0x42, 0x46];
    // No magic at all: a bare JPEG is no longer downgraded to an untagged frame.
    expect(decodeRemoteBrowserFrame(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]).buffer)).toBeNull();
    expect(decodeRemoteBrowserFrame(new Uint8Array([]).buffer)).toBeNull();
    // Truncated: the magic alone is not a header.
    expect(decodeRemoteBrowserFrame(new Uint8Array(magic).buffer)).toBeNull();
    // One wrong magic byte.
    expect(decodeRemoteBrowserFrame(new Uint8Array([0x46, 0x59, 0x42, 0x47, 1, 0, 1, 97, 1]).buffer)).toBeNull();
    // Unsupported version.
    expect(decodeRemoteBrowserFrame(new Uint8Array([...magic, 2, 0, 1, 97, 1]).buffer)).toBeNull();
    // Zero-length page id, and a length that runs past the message.
    expect(decodeRemoteBrowserFrame(new Uint8Array([...magic, 1, 0, 0, 97, 1]).buffer)).toBeNull();
    expect(decodeRemoteBrowserFrame(new Uint8Array([...magic, 1, 0, 0xff, 97, 1]).buffer)).toBeNull();
    // A declared page id that consumes the whole message leaves no JPEG.
    expect(decodeRemoteBrowserFrame(new Uint8Array([...magic, 1, 0, 2, 97, 98]).buffer)).toBeNull();
    // Invalid UTF-8 in the page id.
    expect(decodeRemoteBrowserFrame(new Uint8Array([...magic, 1, 0, 1, 0xff, 1]).buffer)).toBeNull();
  });

  it('refuses a page id that is only a byte-order mark, over-long, or whose length disagrees with its bytes', () => {
    const magic = [0x46, 0x59, 0x42, 0x46];
    // The decoder drops a leading byte-order mark, so these bytes name no page at all.
    expect(decodeRemoteBrowserFrame(new Uint8Array([...magic, 1, 0, 3, 0xef, 0xbb, 0xbf, 1]).buffer)).toBeNull();
    // The mark is dropped from the text but still counted in the declared length: the two disagree.
    expect(decodeRemoteBrowserFrame(new Uint8Array([...magic, 1, 0, 4, 0xef, 0xbb, 0xbf, 97, 1]).buffer)).toBeNull();
    // One character past the page-id limit, though still inside the byte allowance.
    expect(decodeRemoteBrowserFrame(daemonFrameEnvelope('a'.repeat(129), [1]))).toBeNull();
    expect(decodeRemoteBrowserFrame(daemonFrameEnvelope('a'.repeat(128), [1]))).toEqual({
      kind: 'tagged',
      pageId: 'a'.repeat(128),
      jpegBytes: new Uint8Array([1]).buffer,
      scale: 1,
      layout: undefined,
    });
  });

  it('maps responsive and desktop viewports plus edge canvas points', () => {
    // Under the 320x240 floor both sides grow together: the shape is the panel's, so there is no grey to fill.
    expect(remoteViewportForContainer(283, 700, 'responsive')).toEqual({ width: 320, height: 792 });
    expect(remoteViewportForContainer(100, 100, 'responsive')).toEqual({ width: 320, height: 320 });
    expect(remoteViewportForContainer(600, 200, 'responsive')).toEqual({ width: 720, height: 240 });
    expect(remoteViewportForContainer(320, 240, 'responsive')).toEqual({ width: 320, height: 240 });
    // Over the cap a panel is laid out at the cap in ITS OWN shape, so a picture of it has no grey bars to fill.
    expect(remoteViewportForContainer(3000, 3000, 'responsive')).toEqual({ width: 1200, height: 1200 });
    expect(remoteViewportForContainer(3840, 1200, 'responsive')).toEqual({ width: 1920, height: 600 });
    expect(remoteViewportForContainer(1280, 1500, 'responsive')).toEqual({ width: 1024, height: 1200 });
    expect(remoteViewportForContainer(1920, 1200, 'responsive')).toEqual({ width: 1920, height: 1200 });
    expect(remoteViewportForContainer(10, 10, 'desktop')).toEqual({ width: 1280, height: 800 });
    // A screen asks for its device pixel ratio in quarters, from 1 to 2 (a 3x phone asks for 2); a ratio it cannot read asks for 1.
    expect([1, 1.5, 2, 2.625, 3.4, 0.5, Number.NaN, Number.POSITIVE_INFINITY].map(remoteScaleForDevice)).toEqual([
      1, 1.5, 2, 2, 2, 1, 1, 1,
    ]);
    expect(remoteViewportForContainer(Number.NaN, 1, 'responsive')).toBeNull();
    // The picture of the page's old size (351x423) fills a 628x826 panel as far as its shape allows, centred; the click maps through it.
    const box = { left: 10, top: 20, width: 628, height: 826 };
    const fitted = remoteContainedRect(box, { width: 351, height: 423 });
    expect(fitted.width).toBeCloseTo(628, 6);
    expect(fitted.height).toBeCloseTo((423 * 628) / 351, 6);
    expect(fitted.left).toBe(10);
    expect(fitted.top).toBeCloseTo(20 + (826 - fitted.height) / 2, 6);
    expect(remoteContainedRect(box, { width: 1000, height: 100 })).toEqual({
      left: 10,
      top: 20 + (826 - 62.8) / 2,
      width: 628,
      height: 62.8,
    });
    // Nothing is known of an unloaded picture: it is its box.
    expect(remoteContainedRect(box, { width: 0, height: 0 })).toBe(box);
    expect(remoteCanvasPoint({ left: 10, top: 10, width: 100, height: 50 }, 200, 100, 200, -2)).toEqual({
      x: 199,
      y: 0,
    });
  });
});

const keyEvent = (overrides: Partial<RemoteKeyEvent> = {}): RemoteKeyEvent => ({
  key: 'a',
  code: 'KeyA',
  keyCode: 65,
  location: 0,
  repeat: false,
  altKey: false,
  ctrlKey: false,
  metaKey: false,
  shiftKey: false,
  ...overrides,
});

describe('remote browser input translation', () => {
  it('continues a click run only inside the time and distance window', () => {
    const first = nextRemoteClickRun(null, { x: 10, y: 10 }, 1_000);
    expect(first).toEqual({ count: 1, at: 1_000, x: 10, y: 10 });
    const second = nextRemoteClickRun(first, { x: 14, y: 6 }, 1_400);
    expect(second.count).toBe(2);
    const third = nextRemoteClickRun(second, { x: 14, y: 6 }, 1_500);
    expect(third.count).toBe(3);
    // The run is capped, so a fourth rapid press stays a triple-click.
    expect(nextRemoteClickRun(third, { x: 14, y: 6 }, 1_600).count).toBe(REMOTE_MAX_CLICK_COUNT);
    // Too slow restarts the run; so does drifting past the slop box on either axis.
    expect(nextRemoteClickRun(third, { x: 14, y: 6 }, 2_500).count).toBe(1);
    expect(nextRemoteClickRun(third, { x: 40, y: 6 }, 1_650).count).toBe(1);
    expect(nextRemoteClickRun(third, { x: 14, y: 40 }, 1_650).count).toBe(1);
  });

  it('recognises only the local paste chord', () => {
    expect(isLocalPasteChord({ key: 'v', ctrlKey: true, metaKey: false })).toBe(true);
    expect(isLocalPasteChord({ key: 'V', ctrlKey: false, metaKey: true })).toBe(true);
    expect(isLocalPasteChord({ key: 'v', ctrlKey: false, metaKey: false })).toBe(false);
    expect(isLocalPasteChord({ key: 'c', ctrlKey: true, metaKey: false })).toBe(false);
  });

  it('maps pointer buttons and packs modifier flags', () => {
    expect([0, 1, 2, 3, 4].map(remotePointerButton)).toEqual(['left', 'middle', 'right', 'back', 'forward']);
    expect(remotePointerButton(9)).toBe('none');
    expect(remotePointerButton(-1)).toBe('none');
    expect(remoteInputModifiers({ altKey: false, ctrlKey: false, metaKey: false, shiftKey: false })).toBe(0);
    expect(remoteInputModifiers({ altKey: true, ctrlKey: true, metaKey: true, shiftKey: true })).toBe(15);
    expect(remoteInputModifiers({ altKey: false, ctrlKey: true, metaKey: false, shiftKey: true })).toBe(10);
  });

  it('attaches text only to an unmodified printable key-down', () => {
    expect(remoteKeyInput(keyEvent({ shiftKey: true, key: 'A' }), 'keyDown')).toMatchObject({
      kind: 'key',
      type: 'keyDown',
      text: 'A',
      unmodifiedText: 'A',
      modifiers: 8,
    });
    // A chord must not also insert its character, and a key-up never carries text.
    expect(remoteKeyInput(keyEvent({ ctrlKey: true }), 'keyDown')).not.toHaveProperty('text');
    expect(remoteKeyInput(keyEvent({ metaKey: true }), 'keyDown')).not.toHaveProperty('text');
    expect(remoteKeyInput(keyEvent({ altKey: true }), 'keyDown')).not.toHaveProperty('text');
    expect(remoteKeyInput(keyEvent({ key: 'Enter', code: 'Enter' }), 'keyDown')).toMatchObject({ text: '\r' });
    expect(remoteKeyInput(keyEvent(), 'keyUp')).not.toHaveProperty('text');
    expect(remoteKeyInput(keyEvent({ location: 3, repeat: true }), 'keyDown')).toMatchObject({
      isKeypad: true,
      autoRepeat: true,
    });
  });

  it('types every printable ASCII character, shifted and unshifted, as its own text', () => {
    const shifted = '~!@#$%^&*()_+{}|:"<>?ABCDEFGHIJKLMNOPQRSTUVWXYZ';
    for (let code = 0x20; code <= 0x7e; code += 1) {
      const key = String.fromCharCode(code);
      const input = remoteKeyInput(keyEvent({ key, shiftKey: shifted.includes(key) }), 'keyDown');
      expect(input).toMatchObject({ key, text: key, unmodifiedText: key });
    }
  });

  it('types a layout character that Alt, AltGr or an astral code point produced', () => {
    // macOS Option+O is "ø": a non-ASCII character is the layout's own text, not a shortcut.
    expect(remoteKeyText(keyEvent({ key: 'ø', altKey: true }))).toBe('ø');
    // Alt+F on Windows/Linux is a menu/shortcut, so it carries no text.
    expect(remoteKeyText(keyEvent({ key: 'f', altKey: true }))).toBeNull();
    // German AltGr+Q is "@", reported as Ctrl+Alt on Windows; it is text, not a chord.
    const altGr = keyEvent({ key: '@', code: 'KeyQ', altKey: true, ctrlKey: true, altGraph: true });
    expect(remoteKeyText(altGr)).toBe('@');
    expect(remoteKeyInput(altGr, 'keyDown')).toMatchObject({ text: '@', modifiers: 0 });
    expect(remoteKeyText(keyEvent({ key: 'q', altKey: true, ctrlKey: true }))).toBeNull();
    expect(remoteKeyText(keyEvent({ key: '😀' }))).toBe('😀');
    expect(remoteKeyText(keyEvent({ key: '😀', metaKey: true }))).toBeNull();
    expect(remoteKeyText(keyEvent({ key: 'Enter' }))).toBe('\r');
    expect(remoteKeyText(keyEvent({ key: 'Enter', shiftKey: true }))).toBe('\r');
    for (const chord of [{ ctrlKey: true }, { metaKey: true }, { altKey: true }])
      expect(remoteKeyText(keyEvent({ key: 'Enter', ...chord }))).toBeNull();
    expect(remoteKeyText(keyEvent({ key: 'Tab' }))).toBeNull();
    expect(remoteKeyText(keyEvent({ key: '' }))).toBeNull();
  });

  it('recognises composition keys that must not be sent as key presses', () => {
    expect(isRemoteCompositionKey({ key: 'a', keyCode: 229 })).toBe(true);
    expect(isRemoteCompositionKey({ key: 'Dead', keyCode: 192 })).toBe(true);
    expect(isRemoteCompositionKey({ key: 'Process', keyCode: 0 })).toBe(true);
    expect(isRemoteCompositionKey({ key: 'Unidentified', keyCode: 0 })).toBe(true);
    expect(isRemoteCompositionKey({ key: 'a', keyCode: 65 })).toBe(false);
  });

  it('releases a retained key without its text or stale modifiers', () => {
    expect(remoteKeyRelease(remoteKeyInput(keyEvent({ shiftKey: true }), 'keyDown'))).toEqual({
      kind: 'key',
      type: 'keyUp',
      key: 'a',
      code: 'KeyA',
      windowsVirtualKeyCode: 65,
      nativeVirtualKeyCode: 65,
      modifiers: 0,
      autoRepeat: false,
      isKeypad: false,
    });
    // Only key events are ever retained, so nothing else can be released.
    expect(remoteKeyRelease({ kind: 'insertText', text: 'hi' })).toBeNull();
  });

  it('labels a page from the real title, then its host, then its url', () => {
    expect(remotePageLabel({ id: '1', url: 'https://example.test/a', title: '  Docs  ' })).toBe('Docs');
    expect(remotePageLabel({ id: '1', url: 'https://example.test/a', title: '' })).toBe('example.test');
    expect(remotePageLabel({ id: '1', url: 'about:blank', title: '' })).toBe('New tab');
    expect(remotePageLabel({ id: '1', url: '', title: '' })).toBe('New tab');
    expect(remotePageLabel({ id: '1', url: 'not a url', title: '' })).toBe('not a url');
    expect(remotePageLabel({ id: '1', url: 'file:///tmp/x', title: '' })).toBe('file:///tmp/x');
  });
});
