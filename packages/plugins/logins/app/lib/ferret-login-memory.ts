/**
 * WHAT A TAB REMEMBERS OF ONE FERRET WHOSE LOGIN WAITED: that the login waited, that the person let the ferret go on, and the
 * message a restarted ferret is still owed. It outlives leaving the chat and a reload, so neither loses a step nor does one
 * twice. Names, instants and counts only: no code, no key, nothing from a transcript.
 */
import { daemonOfClient } from '@ferretry/app';
import { z } from 'zod';

const KeptSchema = z.strictObject({
  /** The login that was seen waiting, and since when the ferret had stood still then. */
  sawNeed: z.strictObject({ login: z.string(), at: z.string() }).optional(),
  /** "Go on" was pressed; `moved` once the ferret did something after it. */
  pressed: z.strictObject({ moved: z.boolean() }).optional(),
  /**
   * A restart was asked for: the id of the message that follows it, how often the ferret had been launched before, and the login
   * and its recovery the message is about. It goes by itself only while both are still the same.
   */
  owed: z
    .strictObject({ sendId: z.string(), launches: z.number(), login: z.string(), recovery: z.string() })
    .optional(),
});
type Kept = z.infer<typeof KeptSchema>;

export interface Memory extends Kept {
  /** This page waits for the restart the person asked for here, so the message goes when it is done. A reload ends that. */
  watching?: boolean | undefined;
  /** How many restarts asked for here came to nothing, so asking again is a new request. */
  gaveUp?: number | undefined;
}

const MEMORIES = new WeakMap<object, Map<string, Memory>>();

const keyOf = (client: object, ferret: string): string | undefined => {
  const daemon = daemonOfClient(client);
  return daemon === undefined ? undefined : `fy:logins:chat-sign-in:${daemon}:${ferret}`;
};

const loaded = (client: object, ferret: string): Memory => {
  const key = keyOf(client, ferret);
  if (key === undefined) return {};
  try {
    return KeptSchema.parse(JSON.parse(globalThis.sessionStorage.getItem(key) ?? '{}'));
  } catch {
    return {};
  }
};

export const memoryOf = (client: object, ferret: string): Memory => {
  const mine = MEMORIES.get(client) ?? new Map<string, Memory>();
  MEMORIES.set(client, mine);
  const known = mine.get(ferret) ?? loaded(client, ferret);
  mine.set(ferret, known);
  return known;
};

/** Changes what is remembered, here and for a reload of this tab. */
export const remember = (client: object, ferret: string, change: Memory): void => {
  const memory = Object.assign(memoryOf(client, ferret), change);
  const key = keyOf(client, ferret);
  if (key === undefined) return;
  const { sawNeed, pressed, owed } = memory;
  try {
    if (sawNeed === undefined && pressed === undefined && owed === undefined) globalThis.sessionStorage.removeItem(key);
    else globalThis.sessionStorage.setItem(key, JSON.stringify({ sawNeed, pressed, owed }));
  } catch {
    // A tab that keeps nothing asks again after a reload; the daemon still takes the same message once.
  }
};
