/**
 * The browser entry for Add a device over FAKE data (no daemon): the REAL `AddDeviceCard`, with "Phone or laptop?", a
 * live phone code, and one unlock switch on each paired-device row.
 *
 *   ?theme=<family>-<mode>
 *   &code=1       a code is on screen (a phone's), so the question is replaced by the answer said back
 *   &remote=1     seen from a paired device, not the machine: another device's switch is dead and says so
 */
import { InstantSchema } from '@ferretry/std';
import { CAPABILITY_NAMES, type CapabilityGrants } from '@ferretry/core-gate/contract';
import { createRoot } from 'react-dom/client';
import { AddDeviceCard } from '../../../../app/features/settings/add-device-settings.tsx';
import type { DeviceForm, PairedDevice, PairedDevicesView } from '../../../../contract/index.ts';
import { daemonConnection } from '../../../../app/shell-pairing.ts';
import { useState } from 'react';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';

const DAEMON = `fy_daemon_${'a'.repeat(43)}`;
const connection = daemonConnection({
  daemonId: DAEMON,
  baseUrl: 'https://scene.example.test',
  deviceId: 'device-scene',
});
const grants = Object.fromEntries(
  CAPABILITY_NAMES.map(capability => [capability, { use: capability === 'fleet', configure: false }]),
) as CapabilityGrants;

const device = (id: string, name: string, overrides: Partial<PairedDevice>): PairedDevice => ({
  id: `fy_device_id_${id.repeat(22)}`,
  name,
  platform: 'browser',
  createdAt: InstantSchema.parse('2026-12-15T09:00:00.000Z'),
  lastSeenAt: InstantSchema.parse('2026-12-17T11:00:00.000Z'),
  idleExpiresAt: InstantSchema.parse('2027-01-31T00:00:00.000Z'),
  grants,
  ...overrides,
});

const devices = [
  device('c', 'Pixel 8 with a rather long name that has to wrap', { form: 'phone', unlock: false }),
  device('d', 'Work laptop', { form: 'laptop', unlock: true }),
  device('e', 'Old iPad', {}),
];
const view: PairedDevicesView = {
  devices,
  hostLocal: params.get('remote') !== '1',
  thisDeviceId: devices[0]?.id,
  mayWiden: grants,
};
const NOW = Date.parse('2026-12-17T12:01:00.000Z');
const invite = {
  pairingId: `fy_pair_${'b'.repeat(22)}`,
  code: '7F3K-Q2ND',
  ttlSeconds: 120,
  expiresAt: InstantSchema.parse('2026-12-17T12:02:00.000Z'),
  daemonId: DAEMON,
  daemonName: 'workstation',
  grants: 'full',
  form: 'phone',
  daemonUrl: 'https://workstation.example.test',
  pairUrl: `https://ferretry.pages.dev/pair#v1;url=https%3A%2F%2Fworkstation.example.test;code=FAKE-0000;fp=${DAEMON}`,
  reach: 'any-device',
} as never;

function Scene() {
  const [form, setForm] = useState<DeviceForm>('phone');
  return (
    <AddDeviceCard
      connection={connection}
      view={view}
      invite={params.get('code') === '1' ? invite : null}
      nowMs={NOW}
      form={form}
      onChooseForm={setForm}
      onMint={() => {}}
      onDiscardInvite={() => {}}
      onRevokeCode={() => {}}
      onRevokeDevice={() => {}}
      onChangeDeviceGrants={() => {}}
      onChangeDeviceUnlock={() => {}}
    />
  );
}

const root = document.getElementById('root');
if (root !== null)
  createRoot(root).render(
    <div data-scene-scroll="" style={{ height: '100dvh', overflowY: 'auto' }} data-scene-ready="">
      <div className="mx-auto max-w-[720px] p-4">
        <Scene />
      </div>
    </div>,
  );
