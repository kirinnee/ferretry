import { describe, expect, test } from 'bun:test';
import { type InstallFacts, installSetting, speaksForDevice } from '../../../app/lib/install-prompt.ts';

const facts = (overrides: Partial<InstallFacts> = {}): InstallFacts => ({
  platform: 'browser',
  canPrompt: false,
  ...overrides,
});

describe('what the Settings row says', () => {
  test('the row ignores any answer to the offer, because it takes none, so "not now" is never "never"', () => {
    expect(installSetting(facts({ platform: 'installed' }))).toBe('installed');
    expect(installSetting(facts({ platform: 'installed', canPrompt: true }))).toBe('installed');
    expect(installSetting(facts({ canPrompt: true }))).toBe('prompt');
    expect(installSetting(facts({ platform: 'ios' }))).toBe('ios');
    expect(installSetting(facts())).toBe('manual');
  });
});

describe('speaksForDevice', () => {
  test('only the first paired computer draws the device’s install line, so two computers never stack two', () => {
    expect(speaksForDevice(['fy_daemon_a', 'fy_daemon_b'], 'fy_daemon_a')).toBe(true);
    expect(speaksForDevice(['fy_daemon_a', 'fy_daemon_b'], 'fy_daemon_b')).toBe(false);
    expect(speaksForDevice([], 'fy_daemon_a')).toBe(false);
  });
});
