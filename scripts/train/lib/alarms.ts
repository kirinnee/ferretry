/**
 * Alarm clocks. Each breach has a key, the time it began and a threshold. ONE alarm is sent per breach, and repeated
 * only if the breach is still there a full threshold later. Waiting and stuck are separate clocks (a PR waiting for a
 * cut is not a train that never started). A breach that ends is forgotten, so the next episode alarms again.
 */
import { minutesBetween } from './time.ts';

export interface Breach {
  /** A stable key, e.g. `green-unmerged:12`. */
  readonly key: string;
  /** When the condition began (ISO). */
  readonly since: string;
  readonly thresholdMinutes: number;
  /** One line, without the PR's own command. */
  readonly message: string;
}

export interface AlarmResult {
  readonly send: readonly Breach[];
  /** The `alarms` map to keep: only keys still breached. */
  readonly sent: Readonly<Record<string, string>>;
}

export function dueAlarms(breaches: readonly Breach[], sent: Readonly<Record<string, string>>, now: Date): AlarmResult {
  const send: Breach[] = [];
  const keep: Record<string, string> = {};
  for (const breach of breaches) {
    const age = minutesBetween(new Date(breach.since), now);
    if (age < breach.thresholdMinutes) continue;
    const last = sent[breach.key];
    const fresh = last === undefined || last < breach.since;
    const again = last !== undefined && minutesBetween(new Date(last), now) >= breach.thresholdMinutes;
    if (fresh || again) {
      send.push(breach);
      keep[breach.key] = now.toISOString();
    } else if (last !== undefined) keep[breach.key] = last;
  }
  return { send, sent: keep };
}
