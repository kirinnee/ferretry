import { describe, expect, it } from 'bun:test';
import * as kit from '../../../../../app/features/import-kit/index.ts';

describe('the import kit public entry point', () => {
  it('loads and exports everything the plugins build on, including every file it re-exports', () => {
    for (const name of [
      'forgetSetupScanAhead',
      'readSetupScanAhead',
      'useScan',
      'useScanAhead',
      'InstalledDemo',
      'PermissionDemo',
      'StepActions',
      'StepBody',
      'StepCommand',
      'StepLine',
    ] as const)
      expect(kit[name]).toBeDefined();
  });
});
