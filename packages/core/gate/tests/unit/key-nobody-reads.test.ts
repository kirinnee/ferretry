import { expect, test } from 'bun:test';
import { GateConfigFile } from '../../contract/index.ts';

test('gate.yaml: security.memberUnlockDays warns that it does nothing here and where it is read', () => {
  const [note] = GateConfigFile.notes?.({ security: { memberUnlockDays: 60 } }) ?? [];
  expect(note).toMatchObject({ fix: 'Set it in registries.yaml, then take it out of gate.yaml.' });
  expect(JSON.stringify(note)).toContain('registries.yaml');
  expect(GateConfigFile.notes?.({ security: {} })).toEqual([]);
  expect(GateConfigFile.notes?.(null)).toEqual([]);
});
