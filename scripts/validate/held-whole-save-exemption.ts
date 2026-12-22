import { dirname, resolve } from 'node:path';
import type { ImportEdge } from '../gen/lib/imports.ts';

/** The one Gate test that may reach exactly these five files, by path; no glob. */
const TEST = 'tests/integration/daemon/held-whole-save.test.ts';
const FILES: readonly (readonly [string, string])[] = [
  // Access's real passkey ceremonies: the unlock on opening and a proof stamped for an act, as the app makes them.
  ['@ferretry/plugin-access', 'daemon/lib/proof/binary.ts'],
  ['@ferretry/plugin-access', 'tests/support/daemon/passkey-authenticator.ts'],
  // The code of the two savers a held change must not slip through: `fy`'s own setter and the Agent permissions form.
  ['fy', 'src/lib/machine/gateway.ts'],
  // The verb itself, so what it SAYS about a held switch is proved against the real daemon's answers.
  ['fy', 'src/lib/commands/machine.ts'],
  ['@ferretry/plugin-runtimes', 'app/lib/harness-permission-files.ts'],
];

/**
 * Exemption of `context-imports`: that a waiting config change is not put into effect by somebody else's WHOLE-text save
 * exists only where the REAL route, Gate's PRODUCTION admission, Access's REAL step-up service and the real saver code meet:
 * a stand-in for the unlock, the proof or the setter proved each half and left the hole open (`held-save-fix.md`).
 * Only Gate's one named integration test may import exactly these five files.
 */
export function heldWholeSaveExemption(edge: ImportEdge): boolean {
  const { fromPkg, toPkg } = edge;
  return (
    edge.fromArea === 'tests' &&
    toPkg !== undefined &&
    fromPkg.name === '@ferretry/core-gate' &&
    edge.from.slice(fromPkg.dir.length + 1) === TEST &&
    FILES.some(
      ([name, file]) => toPkg.name === name && resolve(dirname(edge.from), edge.specifier) === resolve(toPkg.dir, file),
    )
  );
}
