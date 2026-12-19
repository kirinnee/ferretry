/**
 * HOW A LOOP AND ITS RUNS ARE NAMED. A loop is `L12` (cited `~L12`, one machine counter); a run is `L12:r7` — the loop and
 * the run's sequence in it (`L12:r7.2` for a retry's second attempt). The run id is DETERMINISTIC: it is the start request id of the run's ferret, so a daemon that
 * restarts mid-start re-attaches to the same ferret instead of starting a second (PLAN §4). A leaf: zod and std only.
 */
import { err, ok, type Result } from '@ferretry/std';
import { z } from 'zod';

/** The sigil of the `~L` loop reference kind (`docs/reference-standard.md`). */
export const LOOP_REF_SIGIL = '~';

/** `L` and a positive number of at most nine digits, no leading zero: the same bound the board's ids use. */
export const LOOP_ID_PATTERN = /^L[1-9][0-9]{0,8}$/u;
export const LoopIdSchema = z.string().regex(LOOP_ID_PATTERN);
export type LoopId = z.infer<typeof LoopIdSchema>;

/** How a loop is cited everywhere: `~L12`. */
export const formatLoopRef = (id: LoopId): string => `${LOOP_REF_SIGIL}${id}`;

export type LoopIdParseError = { readonly code: 'malformed'; readonly input: string };

/** Reads a loop reference a person or ferret typed: `~L12` or a bare `L12`. Case matters; anything else is `malformed`. */
export const parseLoopRef = (input: string): Result<LoopId, LoopIdParseError> => {
  const bare = input.startsWith(LOOP_REF_SIGIL) ? input.slice(1) : input;
  return LOOP_ID_PATTERN.test(bare) ? ok(bare) : err({ code: 'malformed', input });
};

const RUN_ID_PATTERN = /^(L[1-9][0-9]{0,8}):r([1-9][0-9]{0,8})(?:\.([2-9]|[1-9][0-9]{1,2}))?$/u;

/**
 * A run: the loop it belongs to, its sequence in that loop (1, 2, 3, …) and its attempt. A retry after a dead worker
 * (PLAN §14 rule 1) is the SAME round and sequence with the next attempt; a run's unique key is
 * `(loop, trigger_key, round, attempt)`.
 */
export interface RunKey {
  readonly loop: LoopId;
  readonly seq: number;
  /** 1 for the first try; a retry is 2, 3, … */
  readonly attempt: number;
}

/** `L12:r7` (attempt 1) or `L12:r7.2` (the second attempt). `.1` is not a spelling: attempt 1 has no suffix. */
export const RunIdSchema = z.string().regex(RUN_ID_PATTERN);
export type RunId = z.infer<typeof RunIdSchema>;

export const formatRunId = (key: RunKey): RunId =>
  key.attempt === 1 ? `${key.loop}:r${key.seq}` : `${key.loop}:r${key.seq}.${key.attempt}`;

export type RunIdParseError = { readonly code: 'malformed'; readonly input: string };

export const parseRunId = (input: string): Result<RunKey, RunIdParseError> => {
  const match = RUN_ID_PATTERN.exec(input);
  const loop = match?.[1];
  const seq = match?.[2];
  const attempt = match?.[3];
  return loop === undefined || seq === undefined
    ? err({ code: 'malformed', input })
    : ok({ loop, seq: Number(seq), attempt: attempt === undefined ? 1 : Number(attempt) });
};
