/**
 * What an AGENT's write of `config/logins/<id>.yaml` is held for: EVERY key except a short harmless list (`label`, `disabled`,
 * `budget`; a raised limit is held by `loginLoosening` as before). A login file decides where a key goes and what runs
 * around it: `env` and `claude.env` / `codex.env` (a base address, a proxy, `PATH`, `NODE_OPTIONS`), `codexProvider`
 * (its base address), the provider, the store (`store: host` points at the machine's own sign-in), a token reference and a
 * cloud credential. So a new login and any change of those wait. Never a list of bad keys: a new harness adds keys, and an
 * unknown one waits. Deleting a login waits for nobody (it takes no program or address away). The owner's own ways in
 * (the app, `fy`, sign-in, import) are not held: this rule is the kernel's `heldForAgents`, asked only of an agent's
 * write, a text that arrived unacknowledged, and a plugin write by a caller not proved to be a person.
 *
 * The words name the key, an address as scheme and host only, an environment variable by name and a `${secret:NAME}` by
 * its name, never a value (`@ferretry/std/held-words`).
 */
import type { HeldWords } from '@ferretry/kernel/contract';
import { heldUnlessHarmless } from '@ferretry/std/held-words';
import type { LoginFile } from './wire.ts';

/** The keys of a login an agent may change, each with the one line why. A key with no line waits. */
const HARMLESS: ReadonlyMap<string, string> = new Map([
  ['label', 'the name shown'],
  ['disabled', 'switching OFF only (switching a login ON again waits)'],
  ['budget', 'a lower limit only; a raised or removed one is held by `loginLoosening` as before'],
]);

export const loginFileAgentHeld = (before: LoginFile | undefined, after: LoginFile | undefined): readonly HeldWords[] =>
  after === undefined
    ? []
    : heldUnlessHarmless(
        'login',
        before,
        after,
        (key, was, now) => HARMLESS.has(key) && (key !== 'disabled' || now !== undefined || was === undefined),
      );
