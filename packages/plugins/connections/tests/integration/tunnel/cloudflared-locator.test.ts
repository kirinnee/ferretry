import { describe, expect, test } from 'bun:test';
import type { CommandLocation } from '@ferretry/kernel/contract';
import { KernelCloudflaredLocator } from '../../../daemon/adapters/tunnel/cloudflared-locator.ts';
import type { FerretryCopy } from '../../../daemon/adapters/tunnel/ferretry-cloudflared.ts';

/** The kernel's `locate`, answering what it is told to and remembering what it was asked. */
function locator(answer: CommandLocation, copy?: FerretryCopy) {
  const asked: unknown[] = [];
  const subject = new KernelCloudflaredLocator(
    {
      locate: async (name, options) => {
        asked.push([name, options]);
        return answer;
      },
    },
    copy === undefined ? undefined : async () => copy,
  );
  return { asked, subject };
}

describe('where cloudflared is, as the kernel finds it (the real adapter)', () => {
  test('asks for cloudflared with the one override variable, and passes a found binary on with how it was found', async () => {
    const { asked, subject } = locator({ kind: 'found', path: '/usr/bin/cloudflared', via: 'path' });

    expect(await subject.locate()).toEqual({ kind: 'found', path: '/usr/bin/cloudflared', via: 'path' });
    expect(asked).toEqual([['cloudflared', { override: 'FY_CLOUDFLARED' }]]);
  });

  test('says a named path that runs nothing is refused in its own sentence, never swapped for another binary', async () => {
    const { subject } = locator({ kind: 'override_unusable', variable: 'FY_CLOUDFLARED', path: '/opt/nope' });

    expect(await subject.locate()).toEqual({
      kind: 'absent',
      named: '/opt/nope',
      reason: 'FY_CLOUDFLARED names /opt/nope, which is not an executable file',
    });
  });

  test('says cloudflared is not on the daemon PATH when the search finds nothing', async () => {
    const { subject } = locator({ kind: 'absent' });

    expect(await subject.locate()).toEqual({ kind: 'absent', reason: 'cloudflared is not on this daemon’s PATH' });
  });

  describe('with a copy Ferretry installed', () => {
    const OURS: FerretryCopy = { kind: 'here', path: '/fy/cloudflared/2026.12.2/cloudflared', version: '2026.12.2' };

    test('uses it only when the search found nothing', async () => {
      expect(await locator({ kind: 'absent' }, OURS).subject.locate()).toEqual({
        kind: 'found',
        path: '/fy/cloudflared/2026.12.2/cloudflared',
        via: 'ferretry',
      });
    });

    test('the person’s own on the search path goes first', async () => {
      const own = { kind: 'found', path: '/usr/bin/cloudflared', via: 'path' } as const;
      expect(await locator(own, OURS).subject.locate()).toEqual(own);
    });

    test('a named path that runs nothing is said, and Ferretry’s copy is not taken instead', async () => {
      const broken = { kind: 'override_unusable', variable: 'FY_CLOUDFLARED', path: '/opt/nope' } as const;
      expect(await locator(broken, OURS).subject.locate()).toMatchObject({ kind: 'absent', named: '/opt/nope' });
    });

    test('a copy that was changed is not used, and that is the reason given', async () => {
      const changed: FerretryCopy = { kind: 'changed', reason: 'it was changed' };
      expect(await locator({ kind: 'absent' }, changed).subject.locate()).toEqual({
        kind: 'absent',
        reason: 'it was changed',
      });
    });
  });
});
