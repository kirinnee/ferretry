/** Project setup left unfinished is read from the device's own ledger and later list (no second store). */
import { describe, expect, it } from 'bun:test';
import { instantFromEpochMs } from '@ferretry/std';
import { rememberLater } from '../../../app/features/setup-flow/client-later.ts';
import {
  forgetProjectDraft,
  markProjectSetupShown,
  settleProjectSetup,
  unfinishedProjectSetup,
} from '../../../app/features/setup-flow/project-resume.ts';
import { readLedger, recordClientStep, type LedgerStorage } from '../../../app/lib/index.ts';

const memory = (): LedgerStorage => {
  const map = new Map<string, string>();
  return { getItem: key => map.get(key) ?? null, setItem: (key, value) => void map.set(key, value) };
};
const at = instantFromEpochMs(1_700_000_000_000);
const A = `fy_daemon_${'a'.repeat(43)}`;

describe('forgetProjectDraft', () => {
  it("removes this machine's folder draft only, and a storage that cannot remove or refuses is left alone", () => {
    const map = new Map([
      [`fy.projects.first-ferret.${A}`, '{}'],
      ['fy.projects.first-ferret.other', '{}'],
    ]);
    const storage: LedgerStorage = {
      getItem: key => map.get(key) ?? null,
      setItem: (key, value) => void map.set(key, value),
      removeItem: key => void map.delete(key),
    };
    forgetProjectDraft(storage, A);
    expect([...map.keys()]).toEqual(['fy.projects.first-ferret.other']);
    expect(() => forgetProjectDraft(memory(), A)).not.toThrow();
    expect(() => forgetProjectDraft(undefined, A)).not.toThrow();
    const refusing: LedgerStorage = {
      ...storage,
      removeItem: () => {
        throw new Error('blocked');
      },
    };
    expect(() => forgetProjectDraft(refusing, A)).not.toThrow();
  });
});

describe('settleProjectSetup (the run ended: no mark outlives it)', () => {
  it('closes an open mark, so the app is not reopened at every start', () => {
    const storage = memory();
    markProjectSetupShown(storage, A, at);
    settleProjectSetup(storage, A, at);
    expect(unfinishedProjectSetup(storage)).toBeUndefined();
  });

  it('writes nothing for a device that was never shown project setup, and nothing for another machine', () => {
    const storage = memory();
    settleProjectSetup(storage, A, at);
    expect(unfinishedProjectSetup(storage)).toBeUndefined();
    expect(readLedger(storage).steps).toEqual({});
    markProjectSetupShown(storage, A, at);
    settleProjectSetup(storage, 'other-daemon', at);
    expect(unfinishedProjectSetup(storage)).toBe(A);
  });
});

describe('unfinishedProjectSetup', () => {
  it('is nothing for a device that was never shown project setup', () => {
    expect(unfinishedProjectSetup(memory())).toBeUndefined();
    expect(unfinishedProjectSetup(undefined)).toBeUndefined();
  });

  it('names the machine once project setup was shown and not answered', () => {
    const storage = memory();
    expect(markProjectSetupShown(storage, A, at)).toBe(true);
    expect(unfinishedProjectSetup(storage)).toBe(A);
  });

  it('is nothing once Next answered it (the ledger) or Skip for now left it (the later list)', () => {
    const answered = memory();
    markProjectSetupShown(answered, A, at);
    recordClientStep(answered, 'projects', 'first-ferret', A, at);
    expect(unfinishedProjectSetup(answered)).toBeUndefined();

    const skipped = memory();
    markProjectSetupShown(skipped, A, at);
    rememberLater(skipped, 'projects.first-ferret', at);
    expect(unfinishedProjectSetup(skipped)).toBeUndefined();
  });
});
