import {
  type Arrival,
  ApiError,
  type ApiResponse,
  decodeParameter,
  headerValue,
  jsonResponse,
  type RouteHandler,
} from '@ferretry/kernel/contract';
import { mediaRangeAnswer, parseMediaRange } from '@ferretry/core-ferrets/contract';
import { UploadBeginRequestSchema, UploadPieceRequestSchema, UploadIdSchema } from '../../../contract/index.ts';
import { parseBody } from '../../reader/lib/http.ts';
import { AttachmentError } from '../lib/ferret-attachments.ts';
import type { Carrier, Uploads } from './uploads.ts';

type Call = Parameters<RouteHandler>[0];

/** A piece is at most 1 MiB, sent as text: about 1.4 MiB, with its envelope. */
const PIECE_BODY_BYTES = 2 * 1024 * 1024;
const BEGIN_BODY_BYTES = 16 * 1024;

const param = (call: Call, name: string): string => {
  const value = decodeParameter(call.params.get(name) ?? '');
  if (value === undefined || value === '')
    throw new ApiError(400, `the ${name} in the path is not usable`, 'invalid_path');
  return value;
};
const uploadId = (call: Call): string => {
  const parsed = UploadIdSchema.safeParse(param(call, 'uploadId'));
  if (!parsed.success) throw new ApiError(400, 'the upload id in the path is not usable', 'invalid_upload_id');
  return parsed.data;
};

/**
 * Whether this call came over the relay: only a local arrival and a carrier that says it is not the relay (`direct`,
 * `webrtc`, `tunnel`, the tunnel door) have no pace. Anything the daemon cannot tell is the relay.
 */
export function carrierOf(arrival: Arrival): Carrier {
  if (arrival.kind === 'local') return 'free';
  if (arrival.kind === 'carried') return ['direct', 'webrtc', 'tunnel'].includes(arrival.carrier) ? 'free' : 'relay';
  if (arrival.kind === 'door' && arrival.door === 'tunnel') return 'free';
  return 'relay';
}

const reraise = (error: unknown): never => {
  if (error instanceof AttachmentError) {
    const status =
      error.failure === 'not_found'
        ? 404
        : error.failure === 'too_large'
          ? 413
          : error.failure === 'invalid'
            ? 400
            : 500;
    throw new ApiError(status, error.message, `attachment_${error.failure}`);
  }
  throw error;
};

/** The pace is part of every answer a piece or a read gives: the next one may come after this many milliseconds. */
const WAIT_HEADER = 'x-ferretry-wait-ms';

export const beginRoute =
  (uploads: Uploads): RouteHandler =>
  async (call): Promise<ApiResponse> =>
    jsonResponse(
      await uploads
        .begin(
          param(call, 'ferretId'),
          await parseBody(call.request, UploadBeginRequestSchema, BEGIN_BODY_BYTES),
          carrierOf(call.request.arrival),
        )
        .catch(reraise),
      201,
    );

export const pieceRoute =
  (uploads: Uploads): RouteHandler =>
  async (call): Promise<ApiResponse> =>
    jsonResponse(
      await uploads
        .piece(
          param(call, 'ferretId'),
          uploadId(call),
          await parseBody(call.request, UploadPieceRequestSchema, PIECE_BODY_BYTES),
          carrierOf(call.request.arrival),
        )
        .catch(reraise),
    );

export const howRoute =
  (uploads: Uploads): RouteHandler =>
  async (call): Promise<ApiResponse> =>
    jsonResponse(
      await uploads.how(param(call, 'ferretId'), uploadId(call), carrierOf(call.request.arrival)).catch(reraise),
    );

export const finishRoute =
  (uploads: Uploads): RouteHandler =>
  async (call): Promise<ApiResponse> =>
    jsonResponse(await uploads.finish(param(call, 'ferretId'), uploadId(call)).catch(reraise));

export const cancelRoute =
  (uploads: Uploads): RouteHandler =>
  async (call): Promise<ApiResponse> => {
    await uploads.cancel(param(call, 'ferretId'), uploadId(call)).catch(reraise);
    return jsonResponse({ cancelled: true });
  };

export const listRoute =
  (uploads: Uploads): RouteHandler =>
  async (call): Promise<ApiResponse> =>
    jsonResponse({ files: await uploads.list(param(call, 'ferretId')).catch(reraise) });

/**
 * One range of a file as raw bytes, the way a ferret's own media is served (`media-bytes.ts`), with one difference: it is
 * ALWAYS `application/octet-stream` and `attachment`, whatever the name says, because a file a person sent must never be
 * served as a page or a script from the daemon's origin. The app decides what to show from the file, never from this type.
 */
export const readRoute =
  (uploads: Uploads): RouteHandler =>
  async (call): Promise<ApiResponse> => {
    const ferret = param(call, 'ferretId');
    const id = param(call, 'attachmentId');
    const head = await uploads.stat(ferret, id).catch(reraise);
    const range = parseMediaRange(headerValue(call.request, 'range'), head.size);
    if (range.kind === 'unsatisfiable')
      return mediaRangeAnswer(range, head.size, new Uint8Array(0), 'application/octet-stream', 'the file');
    const start = range.kind === 'part' ? range.start : 0;
    const length = range.kind === 'part' ? range.end - range.start + 1 : head.size;
    if (range.kind === 'whole' && head.size > 4 * 1024 * 1024)
      throw new ApiError(413, 'This file is read in ranges of at most 4 MiB.', 'range_required');
    // The pace is asked BEFORE the read (nothing has crossed yet, so this is the one place a file is refused for it).
    const wait = await uploads
      .paceRead(carrierOf(call.request.arrival), Math.min(length, 4 * 1024 * 1024))
      .catch(reraise);
    const piece = await uploads.read(ferret, id, start, length).catch(reraise);
    const answer = mediaRangeAnswer(range, piece.size, piece.bytes, 'application/octet-stream', 'the file');
    const headers = new Map(answer.headers);
    headers.set('content-disposition', 'attachment');
    headers.set(WAIT_HEADER, String(wait));
    return { ...answer, headers };
  };

/** The most a one-request answer is held for the pace: the bytes have crossed already, so the wait only spaces what comes next. */
export const HOLD_ANSWER_MAX_MS = 5_000;

/**
 * Counts `bytes` that crossed the relay in one request (a small upload, or an old one-request download) and holds the answer for
 * the wait the pace names, at most {@link HOLD_ANSWER_MAX_MS}. A connection that is not the relay is not counted and not held.
 */
export const countAndHold =
  (uploads: Uploads, sleep: (ms: number) => Promise<void>) =>
  async (carrier: Carrier, bytes: number): Promise<void> => {
    if (carrier === 'free' || bytes <= 0) return;
    const verdict = await uploads.countRequest(bytes);
    const held = Math.min(Math.max(0, verdict.waitMs), HOLD_ANSWER_MAX_MS);
    if (held > 0) await sleep(held);
  };
