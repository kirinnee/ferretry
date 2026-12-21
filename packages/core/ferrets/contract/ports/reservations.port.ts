import type { FerretId } from '@ferretry/kernel/contract';

/**
 * What one start request id holds, as a READ (never a reservation): the ferret it names, and where that ferret stands. `reserved`: the id
 * is kept but no record exists and none was ever made (the start never ran); `launched`: a record exists and is not stopped;
 * `gone`: the ferret ran, and was stopped or its record removed; `failed`: its record ended `start_failed` with no handle (its launch
 * never ran, and a start under the same id answers that again).
 */
export interface StartReservation {
  readonly requestId: string;
  readonly ferret: FerretId;
  readonly state: 'reserved' | 'launched' | 'gone' | 'failed';
}

/** The two READS of a consumer's own start reservations (the writes are `reserve` and `start`, in the lifecycle slice). */
export interface ReservationsApi {
  /**
   * READ-ONLY: what this caller's `requestId` holds (a request id is a namespace per plugin, so only this consumer's own starts are
   * seen). `undefined`: none was ever made, or it is older than the 7 days a reservation is kept. It never reserves, spawns or
   * changes anything, and it REJECTS when the reservations cannot be read ("nothing" is never guessed).
   */
  reservationOf(requestId: string): Promise<StartReservation | undefined>;
  /**
   * READ-ONLY: every reservation of this caller whose request id starts with `prefix` (a literal start, not a pattern). Same
   * namespace, retention and rejection as {@link ReservationsApi.reservationOf}.
   */
  reservationsWith(prefix: string): Promise<readonly StartReservation[]>;
}
