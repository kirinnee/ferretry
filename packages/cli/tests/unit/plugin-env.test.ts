import { expect, test } from 'bun:test';
import { openSync } from 'node:fs';
import { hasNoTerminal } from '../../src/adapters/terminal/controlling-terminal.ts';
import { pluginEnvironment } from '../../src/lib/plugin-env.ts';

test('a helper keeps FY_SUB_FERRET, so `fy instructions` can tell a helper its Agenda line', () => {
  const kept = pluginEnvironment({ FY_SUB_FERRET: '1', FY_AGENDA: '1', FY_TOKEN: 'never' }, '/work');

  expect(kept).toEqual({ FY_SUB_FERRET: '1', FY_AGENDA: '1', PWD: '/work' });
});

test('a half reads the name of the terminal `fy` was typed in, which a start sends', () => {
  expect(pluginEnvironment({ FY_TERMINAL: 'kai-1/0123', FY_SESSION_TOKEN: 'never' }, '/work')).toEqual({
    FY_TERMINAL: 'kai-1/0123',
    PWD: '/work',
  });
});

test('a half is told when nobody can have typed the command, by the shell alone and never by a variable', () => {
  expect(pluginEnvironment({}, '/work', true)).toEqual({ FY_UNATTENDED: '1', PWD: '/work' });
  expect(pluginEnvironment({ FY_UNATTENDED: '1' }, '/work')).toEqual({ PWD: '/work' });
});

test('only a process with no terminal at all has none', () => {
  const failing = (code: string) => () => {
    throw Object.assign(new Error(code), { code });
  };
  expect(hasNoTerminal(failing('ENXIO'))).toBe(true);
  // Anything else says nothing about a terminal.
  expect(hasNoTerminal(failing('EACCES'))).toBe(false);
  expect(hasNoTerminal(() => openSync('/dev/null', 'r'))).toBe(false);
});
