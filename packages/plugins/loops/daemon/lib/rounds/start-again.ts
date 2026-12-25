/**
 * A START THAT FAILED IS TRIED AGAIN, NOT MISSED. A launch whose program showed no box in 27.5 s ends `start_failed` and uses up its request id: every
 * later ask of that id answers `over` (the launch never ran). The seat then goes on under a NEW id, which lives where the old one lived, in
 * `round_starts.request_id` (a suffix `:again2`, `:again3`), so the number of launches survives a restart and no new column is needed.
 */

/** How often one seat is really launched before it is given up. */
export const MAX_LAUNCH_FAILURES = 3;

const AGAIN = /:again(\d+)$/u;

/** The id a seat was first launched under: the same for every launch of the seat. */
export const firstLaunchId = (requestId: string): string => requestId.replace(AGAIN, '');

/** Which real launch of its seat a request id is: the plain id is the first, `:again2` the second. */
export const launchNumber = (requestId: string): number => Number(AGAIN.exec(requestId)?.[1] ?? '1');

/** The id of the launch after `requestId`'s, or `undefined` when that was the last allowed one. */
export const idOfNextLaunch = (requestId: string): string | undefined => {
  const number = launchNumber(requestId);
  return number >= MAX_LAUNCH_FAILURES ? undefined : `${firstLaunchId(requestId)}:again${String(number + 1)}`;
};
