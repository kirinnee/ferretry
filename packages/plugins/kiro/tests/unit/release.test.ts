import { describe, expect, test } from 'bun:test';
import { KIRO_RELEASE_HOST } from '../../contract/index.ts';
import { KIRO_RELEASES, KIRO_VERSION, releaseFor } from '../../daemon/lib/release.ts';
import manifest from '../../manifest.ts';

describe('the pinned official release', () => {
  test('every pin is an https URL on the one official host with a size and a 64-hex SHA-256, for the pinned version', () => {
    expect(KIRO_RELEASES.length).toBeGreaterThanOrEqual(3);
    for (const release of KIRO_RELEASES) {
      const url = new URL(release.url);
      expect(url.protocol).toBe('https:');
      expect(url.host).toBe(KIRO_RELEASE_HOST);
      expect(url.pathname.startsWith(`/stable/${KIRO_VERSION}/`)).toBe(true);
      expect(release.sha256).toMatch(/^[0-9a-f]{64}$/u);
      expect(Number.isSafeInteger(release.bytes) && release.bytes > 1_000_000).toBe(true);
    }
  });
  test('the manifest declares that host as the only network and never installs through npm', () => {
    expect(manifest.permissions?.network).toEqual([KIRO_RELEASE_HOST]);
    expect(JSON.stringify(KIRO_RELEASES)).not.toContain('npm');
  });
  test('uname picks the matching release, and a machine without one gets none', () => {
    expect(releaseFor('Linux x86_64\n')?.target).toBe('linux-x86_64');
    expect(releaseFor('Linux aarch64')?.target).toBe('linux-aarch64');
    expect(releaseFor('Darwin arm64')?.target).toBe('darwin-universal');
    expect(releaseFor('Darwin x86_64')?.target).toBe('darwin-universal');
    expect(releaseFor('FreeBSD amd64')).toBeUndefined();
    expect(releaseFor('Linux riscv64')).toBeUndefined();
    expect(releaseFor('')).toBeUndefined();
  });
});
