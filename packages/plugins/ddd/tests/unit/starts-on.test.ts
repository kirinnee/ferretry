import { describe, expect, test } from 'bun:test';
import { pluginsYamlSaysOn } from '@ferretry/kernel/plugin';
import manifest from '../../manifest.ts';

/** DDD IS ON FOR EVERYBODY WHO NEVER TOUCHED ITS SWITCH (docs/ddd.md): on a new computer and after an update, and a hand-written `off` stays. */

const says = (plugins: Record<string, 'on' | 'off'>): boolean =>
  pluginsYamlSaysOn({ work: 'on', plugins }, 'ddd', false, manifest.startsOff === true);

describe('the switch of ddd', () => {
  test('it does not start off', () => {
    expect(manifest.startsOff).toBeUndefined();
  });
  test('a home that never named it has it on: a new computer, and the file of the version before', () => {
    expect(says({})).toBe(true);
    expect(pluginsYamlSaysOn(undefined, 'ddd', false, manifest.startsOff === true)).toBe(true);
  });
  test('a home that switched it off by hand has it off, and one that wrote on has it on', () => {
    expect(says({ ddd: 'off' })).toBe(false);
    expect(says({ ddd: 'on' })).toBe(true);
  });
  test('another plugin that was switched off does not take it along', () => {
    expect(says({ ul: 'off' })).toBe(true);
  });
});
