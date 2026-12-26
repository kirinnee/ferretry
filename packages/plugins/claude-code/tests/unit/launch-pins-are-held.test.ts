import { describe, expect, test } from 'bun:test';
import { isConnectionVariableName, isKeyVariableName } from '@ferretry/std';
import { TOKEN_LAUNCH_SETTINGS_ENV } from '../../daemon/lib/harness/launch.ts';

describe('the variables a token launch pins are all names a key-route judge holds', () => {
  test('every pinned variable is read by std as an address, a connection setting or a key variable', () => {
    const missing = Object.keys(TOKEN_LAUNCH_SETTINGS_ENV).filter(
      name => !isConnectionVariableName(name) && !isKeyVariableName(name),
    );

    if (missing.length > 0)
      throw new Error(`std/key-address.ts does not hold these launch pins by name: ${missing.join(', ')}`);
    expect(missing).toEqual([]);
  });
});
