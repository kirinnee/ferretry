/**
 * PUTTING A FILE OF ANY SIZE ONTO THE DAEMON THAT OWNS THE FERRET, in pieces.
 *
 * The page never holds the whole file: it cuts one piece at a time with `File.slice`, so a file of 40 GB costs one piece of
 * memory. The DAEMON sets the pace (every answer says when the next piece may come, and over the relay it counts all
 * devices together), and it says where it is ("next"), so a break of any length goes on where it stopped: the same file
 * chosen again (same name, size, first piece and last-modified time) finds the upload it was. Cancel removes it.
 *
 * Nothing here knows a size limit or a list of kinds: an unknown kind goes as `application/octet-stream`.
 */

import type { PluginClient } from '@ferretry/kernel/manifest';
import {
  type AttachmentView,
  type UploadBeginRequest,
  type UploadProgress,
  UploadProgressSchema,
} from '../../contract/index.ts';
import { formatAttachmentSize, isTransientUploadFailure, normalizeAttachmentMime } from './attachments.ts';
import { bytesToBase64 } from './bytes-base64.ts';
import { type ConversationCaller, DaemonCallError, type DaemonFerretScope } from './seam.ts';
import { assertClientDaemon } from './seam-attachments.ts';
import { UploadSentence } from './upload-sentence.ts';

/** The file as the pieces need it: a name, a declared type, a size, a last-modified time and a way to cut a piece. */
export interface PieceFile {
  readonly name: string;
  readonly type: string;
  readonly size: number;
  readonly lastModified: number;
  slice(start: number, end: number): { arrayBuffer(): Promise<ArrayBuffer> };
}

/** What the chip is told as an upload goes. */
export interface UploadReport {
  readonly state: UploadProgress['state'];
  readonly sent: number;
  readonly total: number;
  /** One plain sentence about why it waits, when it does. */
  readonly note?: string;
  /** When files wait for the day (epoch ms): the chip names it in the person's own time. */
  readonly pausedUntilMs?: number;
  /** On the first answer: the room left on the computer. */
  readonly freeBytes?: number;
}

/** The reason of an abort that is the person's own Cancel: only this one tells the computer to forget the upload. Leaving the chat aborts without it. */
export const UPLOAD_CANCEL = 'cancel';

/** The calls, and the machine's live feed where the client has one: it says when the machine answers again after a break. */
export type UploadCaller = ConversationCaller & Pick<PluginClient, 'feed'>;

export interface UploadHooks {
  readonly signal?: AbortSignal;
  /** Breaks in a row on one call before the upload fails (and the composer puts the file aside); the default is 8. */
  readonly breaks?: number;
  readonly progress?: (report: UploadReport) => void;
  /** How the upload waits; a test passes one that does not sleep. */
  readonly wait?: (milliseconds: number) => Promise<void>;
}

/** The wait before the next try after a break of the connection, then the same every time. */
const RETRY_DELAYS_MS: readonly number[] = [1_000, 3_000, 8_000, 15_000, 30_000];
/** Breaks in a row before the chip shows a failure with a Retry (which goes on where it was). */
const BREAKS_BEFORE_FAILING = 8;
/** While files wait for the day, or the daemon checks the file, the app asks "how far" this seldom. */
const ASK_SLOWLY_MS = 60_000;
const ASK_QUICKLY_MS = 1_000;
/** Above this a file shows its size and the free room before it starts. */
const SIZE_AND_ROOM_BYTES = 1_000_000_000;
/** Above this a file that goes over the relay says so, once, in one line. */
const RELAY_LINE_BYTES = 100_000_000;
const RELAY_LINE = 'This goes over the relay. Another connection can be faster.';

const sleep = async (milliseconds: number): Promise<void> => await new Promise(done => setTimeout(done, milliseconds));

const sha256Hex = async (bytes: ArrayBuffer): Promise<string> =>
  Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), byte =>
    byte.toString(16).padStart(2, '0'),
  ).join('');

const codeOf = (error: unknown): string | undefined =>
  error !== null && typeof error === 'object' && typeof (error as { code?: unknown }).code === 'string'
    ? (error as { code: string }).code
    : undefined;

/** A break of the connection or a busy daemon is tried again; a refusal the daemon wrote in words (`upload_*`) is not. */
const transient = (error: unknown): boolean =>
  isTransientUploadFailure(error) && !(codeOf(error) ?? '').startsWith('upload_');

/** The words under a chip while the file goes: what is sent, why it waits, or that it is being checked. */
export function uploadNote(report: UploadReport, timeZone?: string): string {
  if (report.pausedUntilMs !== undefined) {
    const when = new Date(report.pausedUntilMs).toLocaleTimeString([], {
      hour: 'numeric',
      minute: '2-digit',
      ...(timeZone === undefined ? {} : { timeZone }),
    });
    return `${report.note ?? 'Files wait for the day.'} It goes on at ${when}.`;
  }
  if (report.note !== undefined) return report.note;
  if (report.state === 'checking') return 'checking the file';
  if (report.state === 'reading') return 'checking what the computer already has';
  return `${formatAttachmentSize(report.sent)} of ${formatAttachmentSize(report.total)}`;
}

/** "4.2 GB. 118 GB are free on this computer." for a file above 1 GB; nothing for a smaller one or when the room is not known. */
export function sizeAndRoomLine(size: number, freeBytes: number | undefined): string | undefined {
  if (size <= SIZE_AND_ROOM_BYTES || freeBytes === undefined) return undefined;
  return `${formatAttachmentSize(size)}. ${formatAttachmentSize(freeBytes)} are free on this computer.`;
}

export async function uploadInPieces(
  client: UploadCaller,
  scope: DaemonFerretScope,
  file: PieceFile,
  hooks: UploadHooks = {},
): Promise<AttachmentView> {
  assertClientDaemon(client, scope, 'attachment');
  const wait = hooks.wait ?? sleep;
  const params = { ferretId: scope.ferretId };
  let uploadId = '';
  let breaks = 0;
  const mostBreaks = hooks.breaks ?? BREAKS_BEFORE_FAILING;

  const parse = (answer: unknown): UploadProgress => {
    const parsed = UploadProgressSchema.safeParse(answer);
    if (!parsed.success) throw new DaemonCallError(502, '', 'the daemon answered the upload with no progress');
    return parsed.data;
  };
  const call = async (route: string, body?: unknown): Promise<UploadProgress> =>
    parse(
      await client.call(route, {
        params: uploadId === '' ? params : { ...params, uploadId },
        ...(body === undefined ? {} : { body }),
        ...(hooks.signal === undefined ? {} : { signal: hooks.signal }),
      }),
    );

  const first = await sha256Hex(await file.slice(0, 1024 * 1024).arrayBuffer());
  const beginBody: UploadBeginRequest = {
    filename: file.name,
    mime: normalizeAttachmentMime(file.type) || 'application/octet-stream',
    size: file.size,
    first,
    modified: file.lastModified,
  };
  const begin = async (): Promise<UploadProgress> => {
    uploadId = '';
    const answer = await call('POST /v1/ferrets/:ferretId/attachments/uploads', beginBody);
    uploadId = answer.uploadId;
    return answer;
  };

  let answersAgain = (): void => {};
  /** The wait after a break, which ends early when the machine answers again. */
  const waitAfterBreak = async (milliseconds: number): Promise<void> => {
    const back = new Promise<void>(done => {
      answersAgain = done;
    });
    await Promise.race([wait(milliseconds), back]);
  };

  /** One call, tried again after a break; a daemon that forgot the upload is begun again (it finds it, or starts a new one). */
  const ask = async (run: () => Promise<UploadProgress>): Promise<UploadProgress> => {
    for (;;) {
      hooks.signal?.throwIfAborted();
      try {
        const answer = await run();
        // Breaks are counted per call: a begin that works inside a piece that keeps failing must not start the count again.
        if (run !== begin) breaks = 0;
        return answer;
      } catch (error) {
        if (hooks.signal?.aborted === true) throw error;
        if (codeOf(error) === 'upload_not_found' && run !== begin) {
          const again = await ask(begin);
          if (again.state === 'done') return again;
          continue;
        }
        breaks += 1;
        if (!transient(error) || breaks >= mostBreaks) throw error;
        await waitAfterBreak(RETRY_DELAYS_MS[Math.min(breaks, RETRY_DELAYS_MS.length) - 1] ?? 30_000);
        // After a break nobody knows how far the daemon got: begin finds the same upload and says.
        if (run !== begin && uploadId !== '') {
          const where = await ask(begin).catch(() => undefined);
          if (where !== undefined && where.state !== 'receiving') return where;
        }
      }
    }
  };

  const report = (progress: UploadProgress, extra: Partial<UploadReport> = {}): void => {
    hooks.progress?.({
      state: progress.state,
      sent: progress.next,
      total: progress.size,
      ...(progress.note === undefined ? {} : { note: progress.note }),
      ...(progress.pausedUntil === undefined ? {} : { pausedUntilMs: Date.parse(progress.pausedUntil) }),
      ...extra,
    });
  };

  // Heard once for the whole upload, never once per wait: a feed may tell a new listener "live" at once, and a piece that can
  // never go would then be sent again without a pause. For the same reason the breaks are not counted anew.
  const stopHearing = client.feed?.subscribeLive(live => {
    if (live) answersAgain();
  });
  try {
    let progress = await ask(begin);
    const line = [
      sizeAndRoomLine(file.size, progress.freeBytes),
      progress.viaRelay === true && file.size > RELAY_LINE_BYTES ? RELAY_LINE : undefined,
    ]
      .filter(part => part !== undefined)
      .join(' ');
    report(progress, progress.freeBytes === undefined ? {} : { freeBytes: progress.freeBytes });
    // A file above 1 GB shows its size and the free room before it starts; it does not ask.
    if (line !== '' && progress.state === 'receiving') {
      hooks.progress?.({ state: 'receiving', sent: progress.next, total: progress.size, note: line });
      await wait(1_500);
    }
    for (;;) {
      hooks.signal?.throwIfAborted();
      if (progress.state === 'done') {
        if (progress.attachment === undefined) throw new DaemonCallError(502, '', 'the daemon finished with no file');
        return progress.attachment;
      }
      if (progress.state === 'failed') throw new UploadSentence(progress.failure ?? 'The file could not be kept.');
      if (progress.state === 'checking' || progress.state === 'reading' || progress.pausedUntil !== undefined) {
        const slow = progress.pausedUntil !== undefined;
        await wait(slow ? ASK_SLOWLY_MS : Math.max(ASK_QUICKLY_MS, progress.waitMs));
        progress = await ask(() => call('GET /v1/ferrets/:ferretId/attachments/uploads/:uploadId'));
        report(progress);
        continue;
      }
      if (progress.next >= progress.size) {
        progress = await ask(() => call('POST /v1/ferrets/:ferretId/attachments/uploads/:uploadId/finish'));
        report(progress);
        continue;
      }
      const start = progress.next;
      const bytes = new Uint8Array(
        await file.slice(start, Math.min(file.size, start + progress.pieceBytes)).arrayBuffer(),
      );
      progress = await ask(() =>
        call('POST /v1/ferrets/:ferretId/attachments/uploads/:uploadId/pieces', {
          offset: start,
          base64: bytesToBase64(bytes),
        }),
      );
      report(progress);
      // The daemon says when the next piece may come: nothing waits over a connection that is not the relay.
      if (progress.waitMs > 0 && progress.state === 'receiving' && progress.pausedUntil === undefined)
        await wait(progress.waitMs);
    }
  } catch (error) {
    // Cancel: the upload is removed from the computer, and the page forgets it. Best effort: a sweep removes what is left.
    if (hooks.signal?.aborted === true && hooks.signal.reason === UPLOAD_CANCEL && uploadId !== '')
      await client
        .call('DELETE /v1/ferrets/:ferretId/attachments/uploads/:uploadId', { params: { ...params, uploadId } })
        .catch(() => undefined);
    throw error;
  } finally {
    stopHearing?.();
  }
}
