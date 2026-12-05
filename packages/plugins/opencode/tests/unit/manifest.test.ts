import { describe, expect, test } from 'bun:test';
import { OPENCODE_RELEASE_HOST } from '../../contract/index.ts';
import { isolatedCommand } from '../../daemon/lib/environment.ts';
import manifest from '../../manifest.ts';

describe('what the OpenCode plugin may reach', () => {
  test('the registry is the only network, and the install needs only downloads, tar and uname', () => {
    expect(manifest.permissions?.network).toEqual([OPENCODE_RELEASE_HOST]);
    expect(OPENCODE_RELEASE_HOST).toBe('registry.npmjs.org');
    expect(manifest.permissions?.roots).toContain('downloads');
    expect(manifest.permissions?.spawn).toEqual(expect.arrayContaining(['tar', 'uname']));
    expect(manifest.permissions?.spawn).not.toContain('npm');
    expect(manifest.permissions?.spawn).not.toContain('node');
  });
  test('every launch of the pinned program is told not to replace itself', () => {
    expect(isolatedCommand('/fixture/home/a', '/bin/opencode', [])).toContain('OPENCODE_DISABLE_AUTOUPDATE=1');
  });
});
