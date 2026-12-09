import { afterEach, describe, expect, test } from 'bun:test';
import { hostNamedEnvironment } from '../../../../daemon/adapters/host/fs.ts';

/** The user-manager names the ferret-limits wrapper is started with: only the NAMED ones, only when set and non-empty. */
const touched = new Map<string, string | undefined>();
function setEnv(name: string, value: string | undefined): void {
  if (!touched.has(name)) touched.set(name, process.env[name]);
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}
afterEach(() => {
  for (const [name, before] of touched) {
    if (before === undefined) delete process.env[name];
    else process.env[name] = before;
  }
  touched.clear();
});

describe('the daemon’s own value of each named environment variable', () => {
  test('is every named variable that is set and non-empty, and nothing else of the environment', () => {
    setEnv('FYT_NAMED_ONE', '/run/user/1000');
    setEnv('FYT_NAMED_TWO', 'unix:path=/run/user/1000/bus');
    setEnv('FYT_NAMED_EMPTY', '');
    setEnv('FYT_NAMED_UNSET', undefined);
    setEnv('FYT_NOT_ASKED_FOR', 'secret');

    const picked = hostNamedEnvironment(['FYT_NAMED_ONE', 'FYT_NAMED_TWO', 'FYT_NAMED_EMPTY', 'FYT_NAMED_UNSET']);

    expect(picked).toEqual({ FYT_NAMED_ONE: '/run/user/1000', FYT_NAMED_TWO: 'unix:path=/run/user/1000/bus' });
  });

  test('is empty when no name is asked for', () => {
    expect(hostNamedEnvironment([])).toEqual({});
  });
});
