import { forSubject, provideToShell, type ShellProvides } from '@ferretry/app';
import { implementApp } from '@ferretry/kernel/manifest';
import manifest from '../manifest.ts';
import { ACCESS_HOW_TO_ENABLE_LOCATION_HOOK } from '../contract/index.ts';
import { accessClaims, accessForget } from './connect.ts';
import { agendaItemOpenedHook, pageRegistration } from './lib/item-opened-hook.ts';
import { howToEnableLocationHook } from './lib/location-steps-hook.ts';
import { accessPasskey } from './step-up-shell.tsx';
import { EndMascotPanel } from './features/onboarding/end-mascot-panel.tsx';
import { passkeyStepPanel } from './features/onboarding/passkey-step-panel.tsx';
import { PairedToast } from './features/pairing/paired-toast.tsx';
import { daemonlessPlaceholder, PAIR_SCREEN_ID, pairPage } from './pair-page.tsx';
import { pairPhoneCommands } from './pair-phone-host.tsx';
import {
  agendaNotificationsOffPanel,
  devicesTab,
  grantsTab,
  newDevicesPanel,
  NotificationsDevicePanel,
  notificationsOffPanel,
  securityLogTab,
  securityTab,
  unlockPanel,
} from './surfaces.tsx';

/**
 * Access's app half (§2.3): Devices settings, the unlock nudge, this device's notification permission and this
 * machine's Web Push (its switch, its registered devices and the "Notifications are off" banner), and — beside them —
 * the device claims the app shell signs every session with (`connect.ts`) and the ONE passkey prompt every daemon
 * call's unlock or step-up refusal raises (`step-up-shell.tsx`). Only Access may provide either.
 */
export default provideToShell(
  implementApp(manifest, {
    build: ({ client }) => ({
      // `pair` is daemon-less: the shell draws it from `shell.daemonless`, never from a machine's half.
      screens: { pair: daemonlessPlaceholder },
      settings: {
        devices: devicesTab(client),
        grants: grantsTab(client),
        security: securityTab(client),
        audit: securityLogTab(client),
      },
      panels: {
        'new-devices': newDevicesPanel(client),
        unlock: unlockPanel(client),
        // Drawn from `shell.deviceSettings` below (no machine), never from a machine's half.
        notifications: () => null,
        'notifications-off': notificationsOffPanel(client),
        'agenda-notifications-off': agendaNotificationsOffPanel(client),
        // Draws only for its own step (`access.passkey`); any other step's subject is nothing.
        'onboarding-passkey': forSubject('access.passkey', passkeyStepPanel(client)),
        // The cheering ferret on Onboarding's last page (its `onboarding.end` slot).
        'end-mascot': EndMascotPanel,
      },
    }),
  }),
  {
    claims: ports => accessClaims(ports),
    // "Connected to <machine>": the toast that replaced the bare Connected page, mounted once at the frame root so it shows on
    // the page a pairing lands on (the line is left by `/pair` in session storage, `lib/paired-toast.ts`).
    device: { 'paired-toast': PairedToast as unknown as NonNullable<ShellProvides['device']>[string] },
    // Unpairing a machine also drops this browser's push device id for it (S12).
    forget: accessForget(),
    passkey: ports => accessPasskey(ports),
    commands: pairPhoneCommands,
    // A pairing link's fragment on `/pair` is a live credential: the shell takes it off the address bar and the history
    // entry before the first render and before this half's lazy chunk (shell contract S3); `/pair` takes it from there.
    fragments: [{ form: 'path', screen: PAIR_SCREEN_ID }],
    daemonless: ports => ({ pair: pairPage(ports) }),
    // Settings › This device: this browser's permissions and each machine's Web Push, one section per machine (S4).
    deviceSettings: { notifications: NotificationsDevicePanel },
    // Agenda's `agenda.item-opened`: opening an ask closes this device's alert lines for it and tells the machine.
    hooks: {
      'agenda.item-opened': agendaItemOpenedHook(pageRegistration),
      // S15: the per-device steps to switch location back on, for Conversation's location chip (and any other).
      [ACCESS_HOW_TO_ENABLE_LOCATION_HOOK]: howToEnableLocationHook(),
    },
  },
);

/**
 * The ferret, for any screen that wants the mascot (the onboarding End page draws it waving). One component, one pose
 * prop; it reacts to a hover or a tap on its own (see `ferret-mascot.tsx`).
 */
export { FerretMascot, type FerretMascotProps, type FerretPose } from './features/pairing/ferret-mascot.tsx';
