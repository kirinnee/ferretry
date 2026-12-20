import type { DoctorFinding } from '@ferretry/kernel/contract';
import type { DoctorRun } from '@ferretry/kernel/manifest';
import type { KeyReport } from './key-placement.ts';

/**
 * THE VAULT KEY'S DOCTOR ROW: where the key is and the rule that put it there (like the harness paths rows). It reads
 * the marker and the keychain's answer and changes nothing; it never prints the key.
 *
 * A key in a keychain is `ok`. A key in a file is `ok` when the owner chose it (`key: file`) and a warning otherwise,
 * with the exact sentence the owner needs: what a file beside the store protects against, and only that.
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
        fix: 'The store is not empty and nothing was changed. Unlock the keychain, or restore the key, and look again.',
      };
    }
    const where = `${found.protects}  (${found.rule})`;
    if (found.problem !== undefined)
      return {
        ...base,
        state: 'warn',
        detail: where,
        fix: `Moving the key into the keychain did not complete: ${found.problem}`,
      };
    if (found.location === 'file' && !found.rule.startsWith('config/vault.yaml'))
      return {
        ...base,
        state: 'warn',
        detail: where,
        fix: 'No system keychain was available to hold the key, so it stays in its file.',
      };
    return { ...base, state: 'ok', detail: where };
  };
}
