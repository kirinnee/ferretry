import { dirname, resolve } from 'node:path';
import type { ImportEdge } from '../gen/lib/imports.ts';

/** The Gate tests that may reach exactly these files, by path; no glob. */
const TESTS: readonly string[] = [
  'tests/integration/daemon/held-whole-save.test.ts',
  // The route that saves ONE agent-control switch (`PATCH /v1/ferrets/agent-control`): its own handler, over the same real Gate.
  'tests/integration/daemon/agent-control-field-save.test.ts',
  // The route that saves ONE login's budget (`PATCH /v1/usage/budget`): its own handler, over the same real Gate.
  'tests/integration/daemon/budget-field-save.test.ts',
  // A device's permissions judged from what is true when the change is made, over the same real Gate.
  'tests/integration/daemon/device-grants-in-turn.test.ts',
  // The owner's press in Settings › Plugins (`POST /v1/plugins/switch`): its own handler, over the same real Gate.
  'tests/integration/daemon/plugin-switch-passkey.test.ts',
  // One passkey touch for a LIST of held changes (`POST /v1/config/confirm-set`): the real step-up bound to the list, over the same real Gate.
  'tests/integration/daemon/confirm-set-passkey.test.ts',
];
const FILES: readonly (readonly [string, string])[] = [
  // Access's real passkey ceremonies: the unlock on opening and a proof stamped for an act, as the app makes them.
  ['@ferretry/plugin-access', 'daemon/lib/proof/binary.ts'],
  ['@ferretry/plugin-access', 'tests/support/daemon/passkey-authenticator.ts'],
  // The code of the two savers a held change must not slip through: `fy`'s own setter and the Agent permissions form.
  ['fy', 'src/lib/machine/gateway.ts'],
  // The verb itself, so what it SAYS about a held switch is proved against the real daemon's answers.
  ['fy', 'src/lib/commands/machine.ts'],
  ['@ferretry/plugin-runtimes', 'app/lib/harness-permission-files.ts'],
  // The agent-control route's handler (its test only): the real code the person's save runs.
  ['@ferretry/core-ferrets', 'daemon/lib/agent-control/save.ts'],
  // The budget route's handler (its test only): the real code the person's save runs.
  ['@ferretry/plugin-usage', 'daemon/lib/budget-save.ts'],
  // The real definition of `plugins.yaml` (the plugin switch's test only): what turning a plugin on loosens.
  ['@ferretry/kernel', 'plugin.ts'],
  // The device-grants route, its services and the device records, for the one test that asks them through Gate's admission.
  ['@ferretry/plugin-access', 'daemon/adapters/pairing/state-pairing-repository.ts'],
  ['@ferretry/plugin-access', 'daemon/lib/grants/devices.ts'],
  ['@ferretry/plugin-access', 'daemon/lib/grants/unlock.ts'],
  ['@ferretry/plugin-access', 'daemon/lib/pairing/index.ts'],
  ['@ferretry/plugin-access', 'daemon/lib/routes/pairing.ts'],
  ['@ferretry/plugin-access', 'daemon/lib/wire.ts'],
];

/**
 * Exemption of `context-imports`: that a waiting config change is not put into effect by somebody else's WHOLE-text save
 * exists only where the REAL route, Gate's PRODUCTION admission, Access's REAL step-up service and the real saver code meet:
 * a stand-in for the unlock, the proof or the setter proved each half and left the hole open (`held-save-fix.md`).
 * Only Gate's named integration tests may import exactly these files.
 */
export function heldWholeSaveExemption(edge: ImportEdge): boolean {
  const { fromPkg, toPkg } = edge;
  return (
    edge.fromArea === 'tests' &&
    toPkg !== undefined &&
    fromPkg.name === '@ferretry/core-gate' &&
    TESTS.includes(edge.from.slice(fromPkg.dir.length + 1)) &&
    FILES.some(
      ([name, file]) => toPkg.name === name && resolve(dirname(edge.from), edge.specifier) === resolve(toPkg.dir, file),
    )
  );
}
