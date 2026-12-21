import type { DoctorFinding } from '@ferretry/kernel/contract';
import type { DoctorRun } from '@ferretry/kernel/manifest';
import type { KeyReport } from './key-placement.ts';

/**
 * THE VAULT KEY'S DOCTOR ROW: where the key is and the rule that put it there (like the harness paths rows). It reads
 * and changes nothing; it never prints the key.
 *
 * A key in a keychain is `ok`. A key in a file is a warning, with the exact sentence the owner needs: what a file
 * beside the store protects against, and only that.
 */
export function keyDoctor(report: () => Promise<KeyReport>): DoctorRun {
  return async (): Promise<DoctorFinding | undefined> => {
    const base = { name: 'vault key', requirement: 'optional' } as const;
    let found: KeyReport;
    try {
      found = await report();
    } catch (error) {
      return {
        ...base,
        state: 'fail',
        detail: error instanceof Error ? error.message : 'the vault key could not be located',
        fix: 'The store is not empty and nothing was changed. Unlock the keychain, or move the state folder aside and set this machine up again.',
      };
    }
    const where = `${found.protects}  (${found.rule})`;
    if (found.location === 'file')
      return {
        ...base,
        state: 'warn',
        detail: where,
        fix: 'No system keychain was available to hold the key, so it stays in its file.',
      };
    return { ...base, state: 'ok', detail: where };
  };
}
