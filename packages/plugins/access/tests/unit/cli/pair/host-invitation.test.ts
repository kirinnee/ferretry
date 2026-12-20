import { describe, expect, test } from 'bun:test';
import { hostCanRedeem, renderHostInvitation } from '../../../../cli/lib/pair/host-invitation.ts';
import type { PairingCodeMintResponse } from '../../../../contract/index.ts';

const mint = (more: Partial<PairingCodeMintResponse> = {}) =>
  ({
    code: 'ABCD1234',
    daemonId: 'daemon-one',
    daemonUrl: 'https://box.example.test',
    reach: 'any-device',
    ...more,
  }) as PairingCodeMintResponse;

describe('the command `fy pair --host` prints to be pasted into a shell', () => {
  test('quotes every value, so an apostrophe or a substitution in one stays text', () => {
    const screen = renderHostInvitation(
      mint({ daemonUrl: "https://box.example.test/a'b", daemonId: "d'$(id)" }),
      60_000,
      "wss://own.example/it's/$(reboot)",
    );
    expect(screen).toContain(
      "--url 'https://box.example.test/a'\\''b' --relay 'wss://own.example/it'\\''s/$(reboot)' --fingerprint 'd'\\''$(id)'",
    );
  });

  test.each([
    ['the address', { daemonUrl: 'https://box.example.test/\n' }, undefined],
    ['the fingerprint', { daemonId: 'daemon\u001b[2J' }, undefined],
    ['the relay', {}, 'wss://own.example/\u202e'],
  ])('shows no command and no code when %s holds a control character', (_what, more, relay) => {
    const screen = renderHostInvitation(mint(more), 60_000, relay);
    expect(hostCanRedeem(mint(more), relay)).toBe(false);
    expect(screen).not.toContain('fyd tails link');
    expect(screen).not.toContain('ABCD1234');
    expect(screen).toContain('control character');
  });
});
