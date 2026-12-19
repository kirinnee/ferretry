import { NO_DEVICE_GRANTS } from '@ferretry/core-gate/contract';
import {
  type PairedDevice,
  type PairedDevicesView,
  type PairingCodeMintResponse,
  pairingLinkUrl,
} from '@ferretry/plugin-access/contract';
import { instantFromEpochMs } from '@ferretry/std';
import type { RemoteWorker } from '../../contract/index.ts';

/** Fixtures for the Machines list: registered workers (Access's records), live links (this plugin's), and a minted worker code. */

export const NOW_MS = Date.parse('2026-12-19T10:00:00.000Z');
export const id = (letter: string): string => `fy_device_id_${letter.repeat(22)}`;

export const registered = (
  letter: string,
  name: string,
  platform: PairedDevice['platform'] = 'worker',
  agoMs = 3_600_000,
): PairedDevice => ({
  id: id(letter) as PairedDevice['id'],
  name,
  platform,
  createdAt: instantFromEpochMs(NOW_MS - 86_400_000),
  lastSeenAt: instantFromEpochMs(NOW_MS - agoMs),
  idleExpiresAt: instantFromEpochMs(NOW_MS + 86_400_000),
  grants: NO_DEVICE_GRANTS,
});

export const linked = (letter: string, name: string, capabilities: RemoteWorker['capabilities']): RemoteWorker => ({
  id: id(letter),
  name,
  capabilities,
  linkedAt: instantFromEpochMs(NOW_MS - 60_000),
});

export const devicesView = (devices: readonly PairedDevice[]): PairedDevicesView => ({
  devices,
  hostLocal: false,
  mayWiden: NO_DEVICE_GRANTS,
});

/** A minted worker code with a link: a made-up code, never a real one (a committed fixture must not be a live credential). */
export const mint = (over: Partial<PairingCodeMintResponse> = {}): PairingCodeMintResponse =>
  ({
    pairingId: `fy_pair_${'p'.repeat(22)}`,
    code: 'ABCD-2345',
    ttlSeconds: 120,
    expiresAt: instantFromEpochMs(NOW_MS + 120_000),
    daemonId: `fy_daemon_${'d'.repeat(43)}`,
    daemonName: 'studio',
    daemonUrl: 'https://studio.example.test',
    pairUrl: pairingLinkUrl('https://pwa.example.test/pair', {
      daemonUrl: 'https://studio.example.test',
      code: 'ABCD-2345' as never,
      daemonId: `fy_daemon_${'d'.repeat(43)}` as never,
    }),
    reach: 'any-device',
    grants: 'none',
    kind: 'worker',
    ...over,
  }) as PairingCodeMintResponse;
