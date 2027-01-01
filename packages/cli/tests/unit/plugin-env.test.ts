import { expect, test } from 'bun:test';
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
