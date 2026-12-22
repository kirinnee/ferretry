/**
 * WHICH keys a waiting change would change (docs/config-files.md rule 3): the key paths whose value differs between the
 * version in effect and the waiting text, compared on the PARSED values (the schema's defaults filled in, so a default the
 * file does not write is still compared), sorted, at most {@link MAX_WAITING_KEYS}, then a count of the rest.
 *
 * An `fy` verb cannot compare by itself (`GET /v1/config/file` and `fy config show` give the text on DISK, never what is in
 * effect), so the daemon says it: `pending.keys` in the answer of `PUT /v1/config/file` and in `GET /v1/config/status`.
 * Paths only — never a value, a line number or a secret. Reading it also answers "is the switch STILL ON": a key in the list
 * is a value whose version in effect is not the waiting one.
 */
import { readConfigText } from '@ferretry/std/yaml';
import { changedKeyPaths } from '../../contract/config-waiting.ts';
import type { ConfigFilesWriter, ConfigTarget } from '../../contract/ports.ts';

/** The most key paths an answer carries; the rest are counted in `keysMore`. */
export const MAX_WAITING_KEYS = 20;

/** What an answer adds to a `pending` entry; every field is absent when there is nothing to say. */
export interface WaitingKeys {
  readonly keys?: readonly string[];
  /** How many more paths differ than `keys` names. */
  readonly keysMore?: number;
  /** The waiting change is the file's removal: the whole file goes back to its defaults. */
  readonly removal?: true;
}

interface Parses {
  readonly schema: { safeParse(value: unknown): { readonly success: boolean; readonly data?: unknown } };
}

/** Never throws: anything it cannot compare is `{}`, and the words then leave the list out. */
export async function waitingKeys(writer: ConfigFilesWriter, target: ConfigTarget): Promise<WaitingKeys> {
  const read = await writer.read(target);
  if (read === undefined) return {};
  if (read.text === undefined) return read.status.state === 'held' ? { removal: true } : {};
  const { schema } = target.def as unknown as Parses;
  const waiting = readConfigText(read.text);
  if (!waiting.ok) return {};
  const after = schema.safeParse(waiting.read.value ?? {});
  // Nothing in effect yet is the schema's defaults, as the judge reads it.
  const before = schema.safeParse(read.written ?? {});
  if (!after.success) return {};
  const found = [...changedKeyPaths(before.success ? before.data : undefined, after.data)].sort();
  if (found.length === 0) return {};
  return {
    keys: found.slice(0, MAX_WAITING_KEYS),
    ...(found.length > MAX_WAITING_KEYS ? { keysMore: found.length - MAX_WAITING_KEYS } : {}),
  };
}
