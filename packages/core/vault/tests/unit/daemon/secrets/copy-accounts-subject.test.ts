import { describe, expect, test } from 'bun:test';
import {
  cloneImportSubject,
  type CopyAccountsTarget,
  copyAccountsSubject,
} from '../../../../daemon/lib/secrets/copy-accounts-subject.ts';

const copy: CopyAccountsTarget = {
  importId: 'imp-one',
  targetDaemonId: 'daemon-one',
  publicKey: 'key-one',
  names: ['A', 'B'],
  accounts: ['one', 'two'],
  seeds: false,
};
const changed = (part: Partial<CopyAccountsTarget>): CopyAccountsTarget => ({ ...copy, ...part });

describe('the subject of a copy-accounts passkey', () => {
  test('is a whole SHA-256: the target picks part of what is hashed, so a shortened one could be searched for a twin', () => {
    expect(copyAccountsSubject(copy)).toMatch(/^cpa_[0-9a-f]{64}$/u);
  });

  test('changes when any single field changes', () => {
    const others = [
      changed({ importId: 'imp-two' }),
      changed({ targetDaemonId: 'daemon-two' }),
      changed({ publicKey: 'key-two' }),
      changed({ names: ['A', 'C'] }),
      changed({ accounts: ['one', 'three'] }),
      changed({ seeds: true }),
    ];
    expect(new Set([copy, ...others].map(copyAccountsSubject)).size).toBe(others.length + 1);
  });

  test('is unambiguous: moving a word across a boundary, or joining two, is another copy', () => {
    const others = [
      changed({ names: ['A'], accounts: ['B', 'one', 'two'] }),
      changed({ names: ['A,B'] }),
      changed({ names: ['A","B'] }),
      changed({ importId: 'imp-onedaemon-one', targetDaemonId: '' }),
    ];
    expect(new Set([copy, ...others].map(copyAccountsSubject)).size).toBe(others.length + 1);
  });

  test('is the same for the same set in another order', () => {
    expect(copyAccountsSubject(changed({ names: ['B', 'A'], accounts: ['two', 'one'] }))).toBe(
      copyAccountsSubject(copy),
    );
  });
});

describe('the subject of an import-accounts passkey for a copy', () => {
  const arriving = { importId: 'imp-one', accounts: ['one', 'two'], seeds: false };

  test('is a whole SHA-256: the source picks the list, so a shortened one could be searched for a twin', () => {
    expect(cloneImportSubject(arriving)).toMatch(/^imp_[0-9a-f]{64}$/u);
  });

  test('changes when any single field changes, and is the same for the same set in another order', () => {
    const others = [
      { ...arriving, importId: 'imp-two' },
      { ...arriving, accounts: ['one', 'three'] },
      { ...arriving, accounts: ['one,two'] },
      { ...arriving, seeds: true },
    ];
    expect(new Set([arriving, ...others].map(cloneImportSubject)).size).toBe(others.length + 1);
    expect(cloneImportSubject({ ...arriving, accounts: ['two', 'one'] })).toBe(cloneImportSubject(arriving));
  });
});
