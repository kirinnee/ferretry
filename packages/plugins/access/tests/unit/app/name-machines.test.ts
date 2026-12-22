/**
 * The passkey sheet of a copy says WHICH machine the accounts came from: the name the paired list holds for that EXACT daemon
 * id, and always the full id beside it. The name is only what that machine calls itself (free text, not something this device
 * chose), so it never replaces the id: the person compares the id with the one the copy panel shows. An id the list does not
 * hold stays as it is. Only the words change: the subject the passkey signs is built on the daemon and is not touched here.
 */
import { describe, expect, it } from 'bun:test';
import { stepUpAct } from '../../../app/lib/grants.ts';
import { machineNamedLine, nameKnownMachines } from '../../../app/lib/name-machines.ts';

const HOME = 'fy_daemon_ugA_1THY953Ix0HUK3vboYhWTP3kEydUdRzKhtApzJs';
const OTHER = 'fy_daemon_PGtnqHUA66rIyomwG4Ua75f6WJlQB6zkAgVMBoVlEaI';
const known = new Map([[HOME, 'Alpha']]);
const IMPORT_ACT = stepUpAct({ capability: 'secrets', axis: 'configure', act: 'import-accounts' });

describe('the machine a copy came from, by name and full id', () => {
  it('shows the name AND the full id of a machine the list holds', () => {
    expect(nameKnownMachines(`Save 1 account copied from ${HOME}, without 2FA codes`, known)).toBe(
      `Save 1 account copied from Alpha (${HOME}), without 2FA codes`,
    );
  });

  it('keeps an id the list does not hold, and never guesses from a prefix', () => {
    expect(nameKnownMachines(`Save 1 account copied from ${OTHER}, without 2FA codes`, known)).toBe(
      `Save 1 account copied from ${OTHER}, without 2FA codes`,
    );
    expect(nameKnownMachines(`copied from ${HOME}x`, known)).toBe(`copied from ${HOME}x`);
  });

  it('a name that holds another machine’s id neither is replaced again nor hides the real id', () => {
    const both = new Map([
      [HOME, `Nasty ${OTHER}`],
      [OTHER, 'Beta'],
    ]);
    expect(nameKnownMachines(`copied from ${HOME}`, both)).toBe(`copied from Nasty ${OTHER} (${HOME})`);
  });

  it('says the import act so it is true for a file import and for a machine copy', () => {
    expect(IMPORT_ACT).toBe('save these logins on this machine');
  });

  it('names the source only on the import act’s own line; the first sheet keeps its id to compare', () => {
    const describe = machineNamedLine(known);
    expect(describe(`${IMPORT_ACT}. Save 1 account copied from ${HOME}, without 2FA codes`)).toBe(
      `${IMPORT_ACT}. Save 1 account copied from Alpha (${HOME}), without 2FA codes`,
    );
    const first = `copy exactly these accounts, and whether their 2FA codes go, to the one machine shown. Copy 1 account and 0 secrets, without 2FA codes, to ${HOME}`;
    expect(describe(first)).toBe(first);
    expect(describe(`${IMPORT_ACT}. Save 3 logins from the file you picked`)).toBe(
      `${IMPORT_ACT}. Save 3 logins from the file you picked`,
    );
  });
});
