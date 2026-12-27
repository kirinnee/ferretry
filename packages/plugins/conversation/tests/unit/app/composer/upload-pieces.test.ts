import { describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { attachmentErrorMessage } from '../../../../app/composer/attachments.ts';
import { DaemonCallError, daemonConnection, daemonFerretScope } from '../../../../app/composer/seam.ts';
import {
  type PieceFile,
  sizeAndRoomLine,
  UPLOAD_CANCEL,
  type UploadReport,
  uploadInPieces,
  uploadNote,
} from '../../../../app/composer/upload-pieces.ts';
import { UploadSentence } from '../../../../app/composer/upload-sentence.ts';
import { fakeClient, refusal } from '../../../support/app/fake-client.ts';

const MIB = 1024 * 1024;
const scope = daemonFerretScope(daemonConnection('up'), 'F1');

/** A file that only knows how to cut a piece: whole-file reads are a failure, because the page must never hold the file. */
function cuttableFile(size: number, name = 'clip.mov'): PieceFile & { readonly slices: number[]; bytes: Uint8Array } {
  const bytes = new Uint8Array(size);
  for (let at = 0; at < size; at += 1) bytes[at] = (at * 7 + 3) & 255;
  const slices: number[] = [];
  return {
    name,
    type: 'video/quicktime',
    size,
    lastModified: 1_760_000_000_000,
    bytes,
    slices,
    slice: (start, end) => {
      slices.push(end - start);
      return { arrayBuffer: async () => bytes.slice(start, end).buffer };
    },
  };
}

const view = {
  id: `att_${'a'.repeat(64)}`,
  filename: 'clip.mov',
  mime: 'video/quicktime',
  size: 3 * MIB,
  sha256: 'b'.repeat(64),
  createdAt: '2026-12-26T00:00:00.000Z',
};
const progress = (over: Record<string, unknown> = {}) => ({
  uploadId: `up_${'1'.repeat(32)}`,
  state: 'receiving',
  next: 0,
  size: 3 * MIB,
  pieceBytes: MIB,
  waitMs: 0,
  ...over,
});

/** A daemon that keeps what it was sent and answers like the real door, so the app is tried against the whole route set. */
function daemon(file: PieceFile, options: { waits?: number[]; pausedAt?: number; beforePiece?: () => void } = {}) {
  const held = { next: 0, finished: false, checks: 0 };
  const state = { deleted: false, begins: 0, paused: options.pausedAt !== undefined };
  const received: { offset: number; length: number }[] = [];
  const client = fakeClient({
    'POST /v1/ferrets/:ferretId/attachments/uploads': () => {
      state.begins += 1;
      return progress({ next: held.next, size: file.size, freeBytes: 118_000_000_000 });
    },
    'POST /v1/ferrets/:ferretId/attachments/uploads/:uploadId/pieces': call => {
      options.beforePiece?.();
      const body = call.body as { offset: number; base64: string };
      const bytes = Buffer.from(body.base64, 'base64');
      expect(bytes.length).toBeLessThanOrEqual(MIB);
      expect(
        Buffer.compare(
          bytes,
          Buffer.from((file as unknown as { bytes: Uint8Array }).bytes.slice(body.offset, body.offset + bytes.length)),
        ),
      ).toBe(0);
      if (body.offset === held.next) {
        held.next += bytes.length;
        received.push({ offset: body.offset, length: bytes.length });
      }
      const waitMs = options.waits?.shift() ?? 0;
      return progress({
        next: held.next,
        size: file.size,
        waitMs,
        ...(state.paused
          ? { pausedUntil: '2026-12-27T00:00:00.000Z', note: 'The relay is nearly full for today.' }
          : {}),
      });
    },
    'GET /v1/ferrets/:ferretId/attachments/uploads/:uploadId': () => {
      if (options.pausedAt !== undefined && state.paused && held.next >= options.pausedAt) {
        state.paused = false;
        return progress({ next: held.next, size: file.size, pausedUntil: '2026-12-27T00:00:00.000Z' });
      }
      state.paused = false;
      if (held.finished) {
        held.checks += 1;
        return held.checks < 2
          ? progress({ state: 'checking', next: file.size, size: file.size })
          : progress({ state: 'done', next: file.size, size: file.size, attachment: view });
      }
      return progress({ next: held.next, size: file.size });
    },
    'POST /v1/ferrets/:ferretId/attachments/uploads/:uploadId/finish': () => {
      held.finished = true;
      return progress({ state: 'checking', next: file.size, size: file.size });
    },
    'DELETE /v1/ferrets/:ferretId/attachments/uploads/:uploadId': () => {
      state.deleted = true;
      return { cancelled: true };
    },
  });
  return { client, held, state, received };
}

const noSleep =
  (log: number[] = []) =>
  async (ms: number) => {
    log.push(ms);
  };

describe('a file above 20 MiB goes in pieces', () => {
  test('the page cuts one piece at a time, begins with the name, size, first piece and last-modified time, and ends with the file', async () => {
    const file = cuttableFile(3 * MIB + 5);
    const { client, held } = daemon(file);
    const waits: number[] = [];
    const answer = await uploadInPieces(client, scope, file, { wait: noSleep(waits) });
    expect(answer as unknown).toEqual(view);
    expect(held.next).toBe(file.size);
    const begin = client.callsTo('POST /v1/ferrets/:ferretId/attachments/uploads')[0]?.body as Record<string, unknown>;
    expect(begin).toEqual({
      filename: 'clip.mov',
      mime: 'video/quicktime',
      size: file.size,
      first: createHash('sha256').update(file.bytes.subarray(0, MIB)).digest('hex'),
      modified: 1_760_000_000_000,
    });
    // Never the whole file: the biggest cut is one piece.
    expect(Math.max(...file.slices)).toBeLessThanOrEqual(MIB);
    expect(client.callsTo('POST /v1/ferrets/:ferretId/attachments/uploads/:uploadId/pieces')).toHaveLength(4);
  });

  test('it waits as long as the daemon says between two pieces', async () => {
    const file = cuttableFile(3 * MIB);
    const { client } = daemon(file, { waits: [250, 700, 0] });
    const waits: number[] = [];
    await uploadInPieces(client, scope, file, { wait: noSleep(waits) });
    expect(waits.slice(0, 2)).toEqual([250, 700]);
  });

  test('a break in the middle goes on where the daemon says it is, and resends nothing it already has', async () => {
    const file = cuttableFile(3 * MIB);
    const { client, received } = daemon(file);
    let calls = 0;
    const original = client.call.bind(client);
    client.call = (async (route: string, init: never) => {
      if (route.endsWith('/pieces') && ++calls === 2) throw new DaemonCallError(503, 'busy', 'unavailable');
      return await original(route, init);
    }) as typeof client.call;
    await uploadInPieces(client, scope, file, { wait: noSleep() });
    expect(received).toEqual([
      { offset: 0, length: MIB },
      { offset: MIB, length: MIB },
      { offset: 2 * MIB, length: MIB },
    ]);
    expect(client.callsTo('POST /v1/ferrets/:ferretId/attachments/uploads').length).toBeGreaterThanOrEqual(2);
  });

  test('chosen again after the page was closed: the daemon says where it is and only the rest is sent', async () => {
    const file = cuttableFile(3 * MIB);
    const { client, held, received } = daemon(file);
    held.next = 2 * MIB;
    await uploadInPieces(client, scope, file, { wait: noSleep() });
    expect(received).toEqual([{ offset: 2 * MIB, length: MIB }]);
  });

  test('when files wait for the day it asks "how far" slowly and sends no piece until it may go on', async () => {
    const file = cuttableFile(3 * MIB);
    const { client, received } = daemon(file, { pausedAt: MIB });
    const waits: number[] = [];
    const reports: UploadReport[] = [];
    await uploadInPieces(client, scope, file, { wait: noSleep(waits), progress: report => reports.push(report) });
    expect(waits).toContain(60_000);
    expect(reports.some(report => report.pausedUntilMs === Date.parse('2026-12-27T00:00:00.000Z'))).toBe(true);
    expect(received.map(piece => piece.offset)).toEqual([0, MIB, 2 * MIB]);
    // After the first piece nothing but "how far" is asked until the answer drops the pause.
    const routes = client.calls.map(
      call => call.route.split(' ')[0] + (call.route.endsWith('/pieces') ? ' piece' : ''),
    );
    expect(routes.indexOf('GET')).toBe(routes.indexOf('POST piece') + 1);
  });

  test('Cancel asks the computer to forget the upload, and the page throws the abort', async () => {
    const file = cuttableFile(3 * MIB);
    const { client, state } = daemon(file);
    const stop = new AbortController();
    const failing = uploadInPieces(client, scope, file, {
      signal: stop.signal,
      wait: noSleep(),
      progress: () => stop.abort(UPLOAD_CANCEL),
    });
    await expect(failing).rejects.toBeDefined();
    expect(state.deleted).toBe(true);
  });

  test('leaving the chat stops the sending but does not tell the computer to forget it, and the same file chosen again goes on where it was', async () => {
    const file = cuttableFile(3 * MIB);
    const { client, state, held } = daemon(file);
    const leave = new AbortController();
    let pieces = 0;
    const leaving = uploadInPieces(client, scope, file, {
      signal: leave.signal,
      wait: noSleep(),
      progress: report => {
        if (report.sent < MIB) return;
        pieces += 1;
        if (pieces === 1) leave.abort('leave');
      },
    });
    await expect(leaving).rejects.toBeDefined();
    expect(state.deleted).toBe(false);
    expect(held.next).toBeGreaterThanOrEqual(MIB);
    const sofar = held.next;
    const before = client.callsTo('POST /v1/ferrets/:ferretId/attachments/uploads/:uploadId/pieces').length;
    const again = await uploadInPieces(client, scope, file, { wait: noSleep() });
    expect(again as unknown).toEqual(view);
    expect(held.next).toBe(file.size);
    // Only what was missing is sent: nothing before `sofar` goes again.
    expect(client.callsTo('POST /v1/ferrets/:ferretId/attachments/uploads/:uploadId/pieces').length - before).toBe(
      3 - sofar / MIB,
    );
  });

  test('a begin that works does not hide a piece that never goes: the upload ends after its breaks, saying why', async () => {
    const file = cuttableFile(2 * MIB);
    const client = fakeClient({
      'POST /v1/ferrets/:ferretId/attachments/uploads': () => progress({ size: file.size }),
      'POST /v1/ferrets/:ferretId/attachments/uploads/:uploadId/pieces': () => {
        throw new DaemonCallError(503, 'disk', 'The disk is full.');
      },
    });
    const waits: number[] = [];
    await expect(uploadInPieces(client, scope, file, { wait: noSleep(waits) })).rejects.toMatchObject({
      message: 'The disk is full.',
    });
    expect(
      client.callsTo('POST /v1/ferrets/:ferretId/attachments/uploads/:uploadId/pieces').length,
    ).toBeLessThanOrEqual(8);
    expect(waits.length).toBeLessThan(40);
  });

  test('a daemon restart or a line lost while a request is on its way is waited out, not failed', async () => {
    const file = cuttableFile(2 * MIB);
    let lost = 3;
    const { client, held } = daemon(file, {
      beforePiece: () => {
        if (lost === 0) return;
        lost -= 1;
        throw new DaemonCallError(
          0,
          'carrier_outage',
          'The connection to this machine was lost before it answered.',
          undefined,
          true,
        );
      },
    });
    const waits: number[] = [];
    const answer = await uploadInPieces(client, scope, file, { wait: noSleep(waits) });
    expect(answer as unknown).toEqual(view);
    expect(held.next).toBe(file.size);
    expect(waits.length).toBeGreaterThanOrEqual(3);
  });

  /** The machine's live feed as the app hears it: `say` is the feed dropping or coming live again. */
  function liveFeed() {
    const listeners = new Set<(live: boolean) => void>();
    const heard = { times: 0 };
    return {
      listeners,
      heard,
      say: (live: boolean) => {
        for (const listener of [...listeners]) listener(live);
      },
      feed: {
        isLive: () => false,
        subscribeLive: (listener: (live: boolean) => void) => {
          heard.times += 1;
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
      },
    };
  }

  test('after a break it goes on when the machine answers again, not at the end of the wait', async () => {
    const file = cuttableFile(2 * MIB);
    let lost = 1;
    const { client, held } = daemon(file, {
      beforePiece: () => {
        if (lost === 0) return;
        lost -= 1;
        throw new DaemonCallError(0, 'carrier_outage', 'The connection to this machine was lost.', undefined, true);
      },
    });
    const live = liveFeed();
    const waiting = Promise.withResolvers<void>();
    let afterTheBreak = true;
    const upload = uploadInPieces({ ...client, feed: live.feed }, scope, file, {
      // Only the wait after the break never ends; the later ones ask whether the file is checked.
      wait: async () => {
        if (!afterTheBreak) return;
        afterTheBreak = false;
        waiting.resolve();
        await new Promise<never>(() => {});
      },
    });
    await waiting.promise;
    live.say(false);
    // No real timer here: it would let a timer an earlier file left behind run out inside this row.
    for (let turn = 0; turn < 50; turn += 1) await Promise.resolve();
    expect(client.callsTo('POST /v1/ferrets/:ferretId/attachments/uploads')).toHaveLength(1);
    live.say(true);
    expect((await upload) as unknown).toEqual(view);
    expect(held.next).toBe(file.size);
    expect(live.listeners.size).toBe(0);
  });

  test('a machine that keeps coming back does not keep a piece that can never go trying for ever', async () => {
    const file = cuttableFile(2 * MIB);
    const client = fakeClient({
      'POST /v1/ferrets/:ferretId/attachments/uploads': () => progress({ size: file.size }),
      'POST /v1/ferrets/:ferretId/attachments/uploads/:uploadId/pieces': () => {
        throw new DaemonCallError(0, 'carrier_outage', 'The connection to this machine was lost.', undefined, true);
      },
    });
    const live = liveFeed();
    const upload = uploadInPieces({ ...client, feed: live.feed }, scope, file, {
      wait: async () => {
        live.say(true);
        await new Promise<never>(() => {});
      },
    });
    // Awaited first: `expect(…).rejects` on an upload that never ends would spin past the test's own time limit.
    const ended = await upload.then(
      () => 'sent',
      (error: DaemonCallError) => error.code,
    );
    expect(ended).toBe('carrier_outage');
    expect(client.callsTo('POST /v1/ferrets/:ferretId/attachments/uploads/:uploadId/pieces')).toHaveLength(8);
    expect(live.heard.times).toBe(1);
    expect(live.listeners.size).toBe(0);
  });

  test('a file the device may wait for puts itself aside after 2 breaks', async () => {
    const file = cuttableFile(2 * MIB);
    const client = fakeClient({
      'POST /v1/ferrets/:ferretId/attachments/uploads': () => progress({ size: file.size }),
      'POST /v1/ferrets/:ferretId/attachments/uploads/:uploadId/pieces': () => {
        throw new DaemonCallError(503, 'disk', 'The disk is full.');
      },
    });
    await expect(uploadInPieces(client, scope, file, { wait: noSleep(), breaks: 2 })).rejects.toBeDefined();
    expect(client.callsTo('POST /v1/ferrets/:ferretId/attachments/uploads/:uploadId/pieces')).toHaveLength(2);
  });

  test('a file that is damaged on the computer says why in the daemon’s own sentence', async () => {
    const file = cuttableFile(MIB);
    const client = fakeClient({
      'POST /v1/ferrets/:ferretId/attachments/uploads': () =>
        progress({
          state: 'failed',
          size: file.size,
          failure: 'The file arrived damaged and was not kept. Send it again.',
        }),
    });
    const error = await uploadInPieces(client, scope, file, { wait: noSleep() }).then(
      () => undefined,
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(UploadSentence);
    expect(attachmentErrorMessage(error)).toBe('The file arrived damaged and was not kept. Send it again.');
  });

  test('a refusal the daemon wrote in words (no room) is not tried again and is shown whole', async () => {
    const file = cuttableFile(MIB);
    const sentence = 'This file needs 12 GB. Only 9 GB are free, and Ferretry keeps 5 GB free.';
    const client = fakeClient({
      'POST /v1/ferrets/:ferretId/attachments/uploads': () => {
        throw refusal(507, 'upload_no_room', sentence);
      },
    });
    const error = await uploadInPieces(client, scope, file, { wait: noSleep() }).then(
      () => undefined,
      (caught: unknown) => caught,
    );
    expect(client.calls).toHaveLength(1);
    expect(attachmentErrorMessage(error)).toBe(sentence);
  });

  test('a file above 1 GB says its size and the free room first, and does not ask', async () => {
    const file = cuttableFile(MIB);
    Object.defineProperty(file, 'size', { value: 4_200_000_000 });
    expect(sizeAndRoomLine(4_200_000_000, 118_000_000_000)).toBe('3.9 GB. 110 GB are free on this computer.');
    expect(sizeAndRoomLine(900_000_000, 118_000_000_000)).toBeUndefined();
    expect(sizeAndRoomLine(4_200_000_000, undefined)).toBeUndefined();
  });

  test('a big file over the relay says so once, in one line, with its size and the room when it is above 1 GB', async () => {
    const file = cuttableFile(MIB);
    Object.defineProperty(file, 'size', { value: 150_000_000 });
    const answers = [progress({ size: 150_000_000, viaRelay: true, freeBytes: 118_000_000_000, next: 150_000_000 })];
    const client = fakeClient({
      'POST /v1/ferrets/:ferretId/attachments/uploads': () => answers[0],
      'POST /v1/ferrets/:ferretId/attachments/uploads/:uploadId/finish': () =>
        progress({ state: 'done', size: 150_000_000, next: 150_000_000, attachment: view }),
    });
    const notes: (string | undefined)[] = [];
    await uploadInPieces(client, scope, file, { wait: noSleep(), progress: report => notes.push(report.note) });
    expect(notes).toContain('This goes over the relay. Another connection can be faster.');
    // Not above 100 MB, or not over the relay: no such line.
    const small = cuttableFile(MIB);
    const quiet = fakeClient({
      'POST /v1/ferrets/:ferretId/attachments/uploads': () => progress({ size: MIB, next: MIB, viaRelay: true }),
      'POST /v1/ferrets/:ferretId/attachments/uploads/:uploadId/finish': () =>
        progress({ state: 'done', size: MIB, next: MIB, attachment: view }),
    });
    const none: (string | undefined)[] = [];
    await uploadInPieces(quiet, scope, small, { wait: noSleep(), progress: report => none.push(report.note) });
    expect(none.join('')).not.toContain('relay');
  });

  test('the words under a chip: how much is sent, why it waits, that it is being checked', () => {
    expect(uploadNote({ state: 'receiving', sent: 3 * MIB, total: 40 * MIB })).toBe('3.0 MB of 40 MB');
    expect(uploadNote({ state: 'checking', sent: 1, total: 1 })).toBe('checking the file');
    expect(uploadNote({ state: 'reading', sent: 1, total: 2 })).toBe('checking what the computer already has');
    const paused = uploadNote(
      {
        state: 'receiving',
        sent: 1,
        total: 2,
        note: 'The relay is nearly full for today.',
        pausedUntilMs: Date.UTC(2026, 11, 27),
      },
      'America/Los_Angeles',
    );
    expect(paused).toBe('The relay is nearly full for today. It goes on at 4:00 PM.');
  });
});
