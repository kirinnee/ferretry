/**
 * A setting a person can ask a ferret for is declared once, in the manifest: a declaration that could not be typed as one
 * word, or that two readers could read differently, is refused where the manifest is built.
 */
import { describe, expect, test } from 'bun:test';
import { definePlugin, settable, type SettableValue } from '../../../manifest/index.ts';

const speed = { kind: 'number', min: 0.8, max: 2, step: 0.1, less: 'slower', more: 'faster' } as const;

const pluginWith = (...settables: readonly ReturnType<typeof declared>[]) =>
  definePlugin({
    id: 'plug',
    title: 'Plug',
    version: '1.0.0',
    api: 5,
    core: false,
    kinds: ['view'],
    ui: { settables },
  });

const declared = (name: string, value: SettableValue) =>
  settable(name, { where: 'device', title: 'A setting', says: ['word'], value });

describe('settable', () => {
  test('keeps its name’s literal, and the manifest keeps the declaration as written', () => {
    const decl = settable('plug.speed', { where: 'device', title: 'Speed', says: ['fast'], value: speed });
    const name: 'plug.speed' = decl.name;
    expect(name).toBe('plug.speed');
    expect(pluginWith(decl).ui?.settables).toEqual([
      { name: 'plug.speed', where: 'device', title: 'Speed', says: ['fast'], value: speed },
    ]);
  });

  test.each([
    ['Speed', speed, 'a name is <area>.<setting>'],
    ['plug.a b', speed, 'a name is <area>.<setting>'],
    ['plug.speed', { ...speed, min: 2 }, 'its range is empty'],
    ['plug.speed', { ...speed, step: 0 }, 'its range is empty'],
    ['plug.speed', { ...speed, more: 'slower' }, 'two different words'],
    ['plug.speed', { ...speed, less: 'a bit less' }, 'two different words'],
    ['plug.mode', { kind: 'choice', options: [{ id: 'dark', label: 'Dark' }] }, 'two or more different words'],
    [
      'plug.mode',
      {
        kind: 'choice',
        options: [
          { id: 'dark', label: 'Dark' },
          { id: 'dark', label: 'Darker' },
        ],
      },
      'two or more different words',
    ],
    ['plug.voice', { kind: 'named', maxLength: 0 }, 'has no length'],
  ] as const)('refuses %s with %o', (name, value, said) => {
    expect(() => pluginWith(declared(name, value))).toThrow(said);
  });

  test('refuses one name declared twice', () => {
    expect(() => pluginWith(declared('plug.on', { kind: 'switch' }), declared('plug.on', { kind: 'switch' }))).toThrow(
      'plugin plug: setting "plug.on": declared twice',
    );
  });
});
