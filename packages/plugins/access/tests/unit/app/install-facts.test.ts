import { describe, expect, it } from 'bun:test';

import {
  detectInstallChannel,
  installChannel,
  installChannels,
  installerCommand,
} from '../../../app/lib/install-facts.ts';

describe('the install lines of a 5.x build', () => {
  const lines = (version: string | undefined): string =>
    installChannels(version)
      .map(channel => channel.command)
      .join('\n');

  it('give this version: the 5.x cask and the versioned installer, never latest or the plain cask', () => {
    const all = lines('5.0.1');
    expect(all).toContain('brew install --cask ferretry@5');
    expect(all).toContain(
      'https://github.com/kirinnee/ferretry/releases/download/v5.0.1/install.sh | VERSION=v5.0.1 bash',
    );
    expect(all).not.toContain('releases/latest');
    expect(all).not.toMatch(/--cask ferretry$/mu);
    expect(all).not.toContain('apt');
    expect(all).not.toContain('dnf');
  });

  it('leave the script out with no version, rather than point at latest', () => {
    expect(installChannels(undefined).map(channel => channel.id)).toEqual(['brew', 'nix']);
    expect(lines(undefined)).not.toContain('releases/latest');
    expect(installChannel('curl', undefined)).toBeUndefined();
    expect(detectInstallChannel('Mozilla/5.0 (X11; Linux x86_64)', undefined)).toBe('nix');
  });

  it('pick brew on a Mac and the script elsewhere', () => {
    expect(detectInstallChannel('Mozilla/5.0 (Macintosh)', '5.0.0')).toBe('brew');
    expect(detectInstallChannel('Mozilla/5.0 (X11; Linux)', '5.0.0')).toBe('curl');
    expect(installerCommand('5.0.0')).toContain('VERSION=v5.0.0');
  });
});
