/**
 * The passkey sheet of a copy says WHICH machine the accounts came from by the name THIS DEVICE gave it (looked up by the
 * exact daemon id in this device's own list), never by a name either machine sent, and keeps the id when the device does not
 * know it. Only the words change: the subject the passkey signs is built on the daemon and is not touched here.
 */
import { describe, expect, it } from 'bun:test';
import { machineNamedLine, nameKnownMachines } from '../../../app/lib/name-machines.ts';
import { stepUpAct } from '../../../app/lib/grants.ts';

const HOME = 'fy_daemon_ugA_1THY953Ix0HUK3vboYhWTP3kEydUdRzKhtApzJs';
const OTHER = 'fy_daemon_PGtnqHUA66rIyomwG4Ua75f6WJlQB6zkAgVMBoVlEaI';
const known = new Map([[HOME, 'Alpha']]);
const IMPORT_ACT = stepUpAct({ capability: 'secrets', axis: 'configure', act: 'import-accounts' });

describe('the machine a copy came from, by the name this device gave it', () => {
  it('replaces the id of a machine this device lists with its name', () => {
    expect(nameKnownMachines(`Save 1 account copied from ${HOME}, without 2FA keys`, known)).toBe(
      'Save 1 account copied from Alpha, without 2FA keys',
    );
  });

  it('keeps an id this device does not list, and never guesses from a prefix', () => {
    expect(nameKnownMachines(`Save 1 account copied from ${OTHER}, without 2FA keys`, known)).toBe(
      `Save 1 account copied from ${OTHER}, without 2FA keys`,
    );
    expect(nameKnownMachines(`copied from ${HOME}x`, known)).toBe(`copied from ${HOME}x`);
  });

  it('says the import act so it is true for a file import and for a machine copy', () => {
    expect(IMPORT_ACT).toBe('save these logins on this machine');
  });

  it('names the source only on the import act’s own line; the first sheet keeps its id to compare', () => {
    const describe = machineNamedLine(known);
    expect(describe(`${IMPORT_ACT}. Save 1 account copied from ${HOME}, without 2FA keys`)).toBe(
      `${IMPORT_ACT}. Save 1 account copied from Alpha, without 2FA keys`,
    );
    const first = `copy exactly these accounts, and whether their 2FA keys go, to the one machine shown. Copy 1 account and 0 secrets, without 2FA keys, to ${HOME}`;
    expect(describe(first)).toBe(first);
    expect(describe(`${IMPORT_ACT}. Save 3 logins from the file you picked`)).toBe(
      `${IMPORT_ACT}. Save 3 logins from the file you picked`,
    );
  });
});
