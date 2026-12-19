/**
 * One answer as the sealed records that carry it, each with its PERMIT: the synchronous final check the
 * session layer asks inside `next()`, after queueing and sealing and immediately before the carrier takes the
 * bytes (§7.3, guarded publication).
 *
 * A response with `late` can change between the moment it was spelled and the moment it leaves. The permit
 * asks `finalised` again and re-renders: a record whose bytes are no longer what the answer says now is
 * dropped unsent and its session ends (R516, R517). A response with no `late` has no permit; it cannot change.
 */

import { type ApiResponse, finalised } from '../../../contract/http.ts';
import { isPublishedResponse } from './publication.ts';
import { MAX_PLAINTEXT_BYTES } from './constants.ts';
import { answerFits, cutAnswer, encodeDaemonRecord, partEnd, spellAnswer } from './records.ts';

export interface AnswerRecord {
  readonly plaintext: Uint8Array;
  readonly part?: true;
  readonly permit?: () => boolean;
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a === b) return true;
  if (a.byteLength !== b.byteLength) return false;
  // Every byte is compared, whatever the first difference: the comparison takes the same time for a changed
  // and an unchanged answer of one length (R516).
  let difference = 0;
  for (let index = 0; index < a.byteLength; index += 1) difference |= (a[index] ?? 0) ^ (b[index] ?? 0);
  return difference === 0;
}

/** A private copy, so edits through a returned map or byte array cannot alter what was rendered. */
function snapshot(response: ApiResponse): ApiResponse {
  return {
    status: response.status,
    headers: new Map(response.headers),
    body: response.body,
    ...(response.gzip === undefined ? {} : { gzip: response.gzip.slice() }),
    ...(response.bytes === undefined ? {} : { bytes: response.bytes.slice() }),
  };
}

function sameAnswer(left: ApiResponse, right: ApiResponse): boolean {
  if (left.status !== right.status || left.body !== right.body) return false;
  if (
    left.bytes === undefined
      ? right.bytes !== undefined
      : right.bytes === undefined || !sameBytes(left.bytes, right.bytes)
  )
    return false;
  // Header order affects the wire envelope. A plain source may own and mutate its backing map.
  const entries = [...right.headers];
  return (
    left.headers.size === entries.length &&
    [...left.headers].every(([key, value], index) => entries[index]?.[0] === key && entries[index]?.[1] === value)
  );
}

/**
 * One answer, cut into records one at a time. The size of each record is chosen when it is cut — by the session
 * that is about to send it, from what its own link has delivered — so a part never has to be spelled before it is
 * wanted. Each record's PERMIT remembers where its part began and ended, and asks whether the answer as it
 * stands now would cut that same part to the same bytes: a changed answer ends the session exactly as before.
 */
export interface AnswerCursor {
  /** The whole answer is one record of at most {@link MAX_PLAINTEXT_BYTES} (so it is also a single frame). */
  readonly fitsOneRecord: boolean;
  /** Every record has been cut. */
  readonly done: boolean;
  /** The bytes of the answer not cut yet; an estimate for a backlog gauge, never a limit. */
  readonly remainingBytes: number;
  /** Cut the next record to at most `limitBytes` (the first record keeps its envelope; see `partEnd`). */
  next(limitBytes: number): AnswerRecord;
}

export function answerCursor(id: number, response: ApiResponse): AnswerCursor {
  const initial = finalised(response);
  let source = response.late === undefined || isPublishedResponse(initial) ? initial : snapshot(initial);
  // Every record is cut from the answer as it was first spelled, so the parts of one answer always join into one
  // answer; `now` is only what a permit compares a cut part against, and never what a later part is cut from.
  const spelled = spellAnswer(id, snapshot(source));
  let now = spelled;
  let from = 0;
  let done = false;
  return {
    fitsOneRecord: answerFits(spelled, MAX_PLAINTEXT_BYTES),
    get done(): boolean {
      return done;
    },
    get remainingBytes(): number {
      return done ? 0 : spelled.kind === 'body' ? spelled.body.length - from : 0;
    },
    next(limitBytes: number): AnswerRecord {
      const start = from;
      const end = partEnd(spelled, start, limitBytes);
      const plaintext = encodeDaemonRecord(cutAnswer(spelled, start, end));
      from = end;
      done = spelled.kind === 'refused' || end >= spelled.body.length;
      return {
        plaintext,
        ...(start === 0 ? {} : { part: true as const }),
        ...(response.late === undefined
          ? {}
          : {
              permit: (): boolean => {
                try {
                  const next = finalised(response);
                  // Only a nominal kernel publication proves immutability. Copy and compare plain sources,
                  // including a source that returns the same object after editing its headers (R515–R517).
                  if (
                    next !== source &&
                    (isPublishedResponse(source) || isPublishedResponse(next) || !sameAnswer(source, next))
                  ) {
                    source = isPublishedResponse(next) ? next : snapshot(next);
                    now = spellAnswer(id, snapshot(source));
                  }
                  return sameBytes(encodeDaemonRecord(cutAnswer(now, start, end)), plaintext);
                } catch {
                  // A throw in the final check withholds (§7.3).
                  return false;
                }
              },
            }),
      };
    },
  };
}

/**
 * Every record of one answer at once, each part cut to the largest size a record may be. The session layer uses
 * {@link answerCursor} instead; this is the answer as a client with no link to measure would be sent it.
 */
export function answerRecords(id: number, response: ApiResponse): readonly AnswerRecord[] {
  const cursor = answerCursor(id, response);
  const records: AnswerRecord[] = [];
  do records.push(cursor.next(MAX_PLAINTEXT_BYTES));
  while (!cursor.done);
  return records;
}
