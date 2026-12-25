/**
 * What an AGENT's write of `config/logins/<id>.yaml` is held for: EVERY key except two. A login file decides where a key goes
 * and what runs around it: `env` and the `claude` / `codex` / `copilot` / `opencode` halves (a base address, a proxy,
 * `PATH`, `NODE_OPTIONS`), `codexProvider` (its base address), the provider, the store, a token reference, a preset and a cloud
 * credential. A ferret that changes one of them changes what every NEW ferret on that login starts with, and what its key is
 * sent to, so a new login and any change of a key waits for the owner while the OLD text stays in effect.
 *
 * The two that pass: `label` (the name shown) and a LOWER `budget` (a raised, added or removed limit waits). `disabled` is
 * NOT harmless in either direction: switching a login off can make the saved default fall to another account. Never a list
 * of bad keys: a new harness adds keys, and an unknown key waits. Taking a key out, and deleting the file, wait too.
 *
 * It is the kernel's `heldForAgents`: asked of an agent's write, of a text that reached the disk unacknowledged, and of a
 * plugin write by a caller not proved to be a person; never of the owner's own ways in (the app, `fy` as a person, a
 * sign-in, an import). The words come from `@ferretry/std` (held-words): every changed key with its whole old and new value.
 */
import type { HeldWords } from '@ferretry/kernel/contract';
import { heldUnlessHarmless } from '@ferretry/std';
import type { LoginFile } from './wire.ts';

/** Every number a value holds, by its path (`daily.trigger`); anything that is not a record of numbers has none. */
function numbersOf(value: unknown, at = ''): ReadonlyMap<string, number> | undefined {
  if (typeof value === 'number') return new Map([[at, value]]);
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  const found = new Map<string, number>();
  for (const [key, child] of Object.entries(value)) {
    const inner = numbersOf(child, at === '' ? key : `${at}.${key}`);
    if (inner === undefined) return undefined;
    for (const [path, number] of inner) found.set(path, number);
  }
  return found;
}

/** Whether `now` is a budget with the same limits as `was`, or lower ones, and none that `was` did not have. */
export function budgetOnlyLowered(was: unknown, now: unknown): boolean {
  const before = numbersOf(was);
  const after = numbersOf(now);
  if (before === undefined || after === undefined) return false;
  for (const [path, number] of after) {
    const old = before.get(path);
    if (old === undefined || number > old) return false;
  }
  // A limit taken out lifts it: the new budget must still hold every limit the old one did.
  return [...before.keys()].every(path => after.has(path));
}

/**
 * A label is a name to read: letters, digits, blanks and a few marks, short. A text that could be a command, or that hides a
 * character, is not one, so a label of that kind waits like any other key.
 */
const plainLabel = (value: unknown): boolean =>
  typeof value === 'string' && /^[\p{L}\p{N}][\p{L}\p{N} .,_'-]{0,79}$/u.test(value);

/** The keys of a login an agent may change, each with the check of its value. A key with no line waits. */
const HARMLESS: ReadonlyMap<string, (was: unknown, now: unknown) => boolean> = new Map([
  ['label', (_was, now) => now === undefined || plainLabel(now)],
  ['budget', budgetOnlyLowered],
]);

export const loginFileAgentHeld = (before: LoginFile | undefined, after: LoginFile | undefined): readonly HeldWords[] =>
  heldUnlessHarmless('login', before, after, (key, was, now) => HARMLESS.get(key)?.(was, now) === true);
