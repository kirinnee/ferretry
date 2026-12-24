import { expect, test } from 'bun:test';
import {
  DEFAULT_GATE_SECURITY,
  GateConfigFile,
  MEMBER_UNLOCK_DAYS_DEFAULT,
  securitySettingsOf,
} from '../../contract/index.ts';

/**
 * `security.memberUnlockDays` in gate.yaml: nothing reads it. PROOF (a): the value ends in `securitySettingsOf`, which strips it, and the
 * registry reads its own `memberUnlockDays` from registries.yaml (no other reader in packages/). PROOF (b): changing it changes nothing
 * that is passed on. So the file warns once, by name, and says where the setting really lives.
 */
test('(b) a changed gate.yaml memberUnlockDays changes nothing that is passed on', () => {
  const settings = securitySettingsOf(DEFAULT_GATE_SECURITY);
  expect(securitySettingsOf({ ...DEFAULT_GATE_SECURITY, memberUnlockDays: 90 })).toEqual(settings);
  expect(securitySettingsOf({ ...DEFAULT_GATE_SECURITY, memberUnlockDays: 1 })).toEqual(settings);
  expect(settings).not.toHaveProperty('memberUnlockDays');
});

test('the file warns once for a changed value, not for the default, and not for a file that names none', () => {
  const [note] = GateConfigFile.notes?.({ security: { memberUnlockDays: 60 } }) ?? [];
  expect(note).toMatchObject({
    message:
      'Not in effect yet: how many days a member unlock lasts (security.memberUnlockDays). This version does not use it; a later update may, with the value that stands here. The value that counts is memberUnlockDays in registries.yaml.',
  });
  expect(GateConfigFile.notes?.({ security: { memberUnlockDays: MEMBER_UNLOCK_DAYS_DEFAULT } })).toEqual([]);
  expect(GateConfigFile.notes?.({ security: {} })).toEqual([]);
  expect(GateConfigFile.notes?.(null)).toEqual([]);
});
