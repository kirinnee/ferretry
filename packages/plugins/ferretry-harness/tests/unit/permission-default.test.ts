import { describe, expect, test } from 'bun:test';
import { FERRETRY_HARNESS_CONFIG, HarnessConfigSchema } from '../../contract/ids.ts';

describe('the built-in agents start on "allow once": nobody is asked until they write "ask"', () => {
  const written = (permissions?: 'default' | 'ask' | 'allow-once') =>
    HarnessConfigSchema.parse(permissions === undefined ? {} : { permissions });

  test('a file that says nothing is "default", and a file that never existed loosens nothing', () => {
    expect(written().permissions).toBe('default');
    expect(FERRETRY_HARNESS_CONFIG.loosens(undefined, written())).toEqual([]);
  });

  test('going from "default" to "allow-once" changes nothing, so nothing is held', () => {
    expect(FERRETRY_HARNESS_CONFIG.loosens(written(), written('allow-once'))).toEqual([]);
    expect(FERRETRY_HARNESS_CONFIG.loosens(written('default'), written('allow-once'))).toEqual([]);
  });

  test('taking away a written "ask" is what loosens', () => {
    const said = ['agents now run every tool without asking'];
    expect(FERRETRY_HARNESS_CONFIG.loosens(written('ask'), written('allow-once'))).toEqual(said);
    expect(FERRETRY_HARNESS_CONFIG.loosens(written('ask'), written())).toEqual(said);
    expect(FERRETRY_HARNESS_CONFIG.loosens(written(), written('ask'))).toEqual([]);
  });
});
