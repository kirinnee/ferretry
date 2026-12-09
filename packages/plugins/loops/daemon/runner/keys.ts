/**
 * TRIGGER KEYS AND WAITS (PLAN §5 step 1). Pure. A run is unique on `(loop, trigger_key, round)`: the key says WHAT the run is
 * about, the round says which try of it this is. A cron slot is its local time and offset (`cron.ts`); an event's key is its
 * entity (`pr:2871`); a manual run is `manual:<n>`.
 */
import { err, ok, type Result } from '@ferretry/std';
import { formatRunId, type LoopFile, parseRunId } from '../../contract/index.ts';

const WAIT = /^(0|[1-9][0-9]{0,5})([smhd])$/u;
const UNIT_MS = { s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 } as const;

/** `10m` → milliseconds. The loop file's own schema already bounds the text; a text that is not a wait is an error. */
export const parseWait = (text: string): Result<number, string> => {
  const match = WAIT.exec(text);
  const count = match?.[1];
  const unit = match?.[2] as keyof typeof UNIT_MS | undefined;
  return count === undefined || unit === undefined ? err(`"${text}" is not a wait`) : ok(Number(count) * UNIT_MS[unit]);
};

/** A manual run is keyed by the request that asked for it (at most 128 characters of it): a retry is the same run. */
export const manualKey = (requestId: string): string => `manual:${requestId.slice(0, 128)}`;

/** One event a source reports: what happened (`pr.opened`), to what (`pr:2871`), with the facts a `filter:` may name. */
export interface LoopEvent {
  readonly source: string;
  /** The source's own id for this event: a repeat of it is the SAME run (`(loop, source_event)` is unique). */
  readonly eventId: string;
  readonly name: string;
  readonly entity: string;
  readonly facts: Readonly<Record<string, string | number | boolean>>;
}

/** The run's source-event column: the source and its event id, so two sources never collide. */
export const sourceEventOf = (event: Pick<LoopEvent, 'source' | 'eventId'>): string =>
  `${event.source}:${event.eventId}`;

/** Whether a loop's trigger names this event: the same event name, and every `filter:` fact equal. */
export const eventMatches = (trigger: LoopFile['on'], event: LoopEvent): boolean => {
  if (!('event' in trigger) || trigger.event !== event.name) return false;
  return Object.entries(trigger.filter ?? {}).every(([key, expected]) => event.facts[key] === expected);
};

/** The id of a run's retry: the same sequence, the next attempt (`L12:r7` → `L12:r7.2`). `undefined` for text that is not a run id. */
export const retryRunId = (runId: string): string | undefined => {
  const parsed = parseRunId(runId);
  return parsed.ok ? formatRunId({ ...parsed.value, attempt: parsed.value.attempt + 1 }) : undefined;
};
