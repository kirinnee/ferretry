import { ok, type Instant } from '@ferretry/std';
import { startAttempt, type SendEntry } from './rules.ts';
import { wordKey } from './words.ts';

export const FULL_SENTENCE =
  'too many long unanswered messages are waiting for this ferret; wait for them to be answered, then send again';

/** A capacity refusal writes nothing; the coordinator can keep the row held while older work progresses. */
export class AttemptStoreFull extends Error {
  constructor() {
    super(FULL_SENTENCE);
    this.name = 'AttemptStoreFull';
  }
}

/** The JSONL bytes the store actually writes, including the line ending. */
export const encodedBytes = (value: unknown): number => Buffer.byteLength(JSON.stringify(value), 'utf8') + 1;

/** The same prepared entry is used for admission sizing and the first durable write. */
export function prepareEntry(entry: SendEntry, at: Instant) {
  const started = startAttempt(entry, at);
  return started.ok ? ok({ ...started.value, words: entry.matchWords ?? wordKey(entry.text ?? '') }) : started;
}
