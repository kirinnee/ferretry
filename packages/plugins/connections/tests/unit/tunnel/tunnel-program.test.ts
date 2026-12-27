/** What Onboarding is told of the tunnel's program, and that nobody else is told anything. */
import { describe, expect, test } from 'bun:test';
import { TunnelProgramPort, type TunnelStatusView } from '../../../contract/index.ts';
import type { FerretryCloudflared } from '../../../daemon/adapters/tunnel/ferretry-cloudflared.ts';
import { tunnelProgramApi } from '../../../daemon/compose-b.ts';
import {
  CLOUDFLARED_CHANGED,
  CLOUDFLARED_NOT_ON_PATH,
  type CloudflaredLocation,
} from '../../../daemon/lib/tunnel/connector.ts';

const RELEASE = { version: '9.9.9', url: 'https://github.com/x', sizeMb: 40 };
const status = (enabled: boolean, state: TunnelStatusView['state']) => () =>
  ({ enabled, state, sentence: 'x' }) as unknown as TunnelStatusView;

const api = (
  found: CloudflaredLocation,
  own: { readonly release?: typeof RELEASE | undefined; readonly version?: string } | undefined = { release: RELEASE },
  now = status(false, 'off'),
) =>
  tunnelProgramApi(
    {
      cloudflared: { locate: async () => found },
      ...(own === undefined
        ? {}
        : {
            own: {
              release: async () => own.release,
              copy: async () => ({ kind: 'here', path: '/own/cloudflared', version: own.version ?? '1' }),
              install: async () => ({ installed: true }),
            } as unknown as FerretryCloudflared,
          }),
    },
    now,
  );

describe('the tunnel program, as its one taker is told it', () => {
  test('only Onboarding may hold the port: the kernel does not start another plugin that asks', () => {
    expect([...(TunnelProgramPort.takers ?? [])]).toEqual(['onboarding']);
  });

  test('no method takes an address, a version or a path', () => {
    const made = api(CLOUDFLARED_NOT_ON_PATH);
    expect([made.read.length, made.install.length]).toEqual([0, 0]);
  });

  test('the person’s own is used as it is: no version asked, no update offered', async () => {
    expect(await api({ kind: 'found', path: '/usr/bin/cloudflared', via: 'path' }).read()).toEqual({
      state: 'here',
      waiting: false,
      path: '/usr/bin/cloudflared',
      source: 'own',
    });
    expect(await api({ kind: 'found', path: '/x', via: 'override' }).read()).toMatchObject({ source: 'named' });
  });

  test('Ferretry’s own: its version, and an update only when this Ferretry carries another release', async () => {
    const found = { kind: 'found', path: '/own/cloudflared', via: 'ferretry' } as const;
    expect(await api(found, { release: RELEASE, version: '1.0.0' }).read()).toMatchObject({
      source: 'ferretry',
      version: '1.0.0',
      update: RELEASE,
    });
    expect(await api(found, { release: RELEASE, version: '9.9.9' }).read()).not.toHaveProperty('update');
  });

  test('missing: what would be loaded, whether the tunnel waits for it, and whether our copy was changed', async () => {
    expect(await api(CLOUDFLARED_NOT_ON_PATH, undefined, status(true, 'unavailable')).read()).toMatchObject({
      state: 'missing',
      waiting: true,
      release: RELEASE,
    });
    expect(await api({ kind: 'absent', reason: CLOUDFLARED_CHANGED }).read()).toMatchObject({
      state: 'missing',
      changed: CLOUDFLARED_CHANGED,
    });
    expect(await api(CLOUDFLARED_NOT_ON_PATH, { release: undefined }).read()).toEqual({
      state: 'missing',
      waiting: false,
    });
  });

  test('FY_CLOUDFLARED that cannot run is said and nothing is used instead', async () => {
    expect(await api({ kind: 'absent', reason: 'x', named: '/nope' }).read()).toEqual({
      state: 'unusable',
      waiting: false,
      path: '/nope',
    });
  });
});
