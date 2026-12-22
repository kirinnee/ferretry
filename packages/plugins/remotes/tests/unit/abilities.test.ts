import { describe, expect, test } from 'bun:test';
import { KEYS as ANDROID_KEYS } from '../../agent/drivers/android/input.ts';
import {
  KEY_REASONS,
  PHONE_ABILITIES,
  PHONE_KEYS,
  PHONE_KINDS,
  type PhoneKey,
  keyAbility,
} from '../../contract/index.ts';

describe('what each kind of phone can do is named once, and the halves agree', () => {
  test('every key is either pressable or has a reason, for every kind, and never both', () => {
    for (const kind of PHONE_KINDS) {
      const can: readonly PhoneKey[] = PHONE_ABILITIES[kind].keys;
      const reasons = Object.keys(KEY_REASONS[kind]);
      expect([...can, ...reasons].sort()).toEqual([...PHONE_KEYS].sort());
      for (const key of PHONE_KEYS) {
        const ability = keyAbility(kind, key);
        expect(ability.can).toBe(can.includes(key));
        if (!ability.can) expect(ability.reason.length).toBeGreaterThan(10);
      }
    }
  });

  test('the Android driver presses exactly the keys the contract says Android can', () => {
    for (const key of PHONE_ABILITIES.android.keys) expect(ANDROID_KEYS).toHaveProperty(key);
    for (const key of PHONE_KEYS) if (!keyAbility('android', key).can) expect(ANDROID_KEYS).not.toHaveProperty(key);
    expect(ANDROID_KEYS.backspace).toBe(ANDROID_KEYS.delete);
  });

  test('a watch takes taps only: no keys, no text, no tree', () => {
    expect(PHONE_ABILITIES.watchos).toEqual({ keys: [], touch: 'tap', text: false, tree: false });
  });
});
