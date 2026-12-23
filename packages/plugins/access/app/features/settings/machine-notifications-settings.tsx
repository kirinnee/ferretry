/**
 * This machine's Web Push, drawn: the permission and device list, the per-machine switch, and the banner that says
 * a machine reaches nobody. Both read the machine through the half's own client; the browser's side (permission, the
 * service-worker enrolment, the device memory) comes from `lib/push-host.ts`.
 */
import type { PluginClient } from '@ferretry/kernel/manifest';
import { daemonOfClient, NeedLine, SettingGroup, useBanner, useNeeds } from '@ferretry/app';
import { Button } from '@ferretry/app/ui';
import { BellOff } from 'lucide-react';
import { type ReactNode, useMemo } from 'react';
import { machinesOffEverywhere } from '../../lib/machine-notifications.ts';
import { type MachineNotification, useMachineNotification } from '../../hooks/use-machine-notification.ts';
import { type MachineSource, useMachinesNotifications } from '../../hooks/use-machines-notifications.ts';
import { clientPushService } from '../../lib/push-client-service.ts';
import { browserPushHost, type PushHost } from '../../lib/push-host.ts';
import { MachineNotificationList, NotificationsOffBanner } from './notification-machines.tsx';
import { NotificationSettingsView, PushDeviceList } from './notification-settings.tsx';

/** On a machine's own screens it is just "This machine"; the device-level list names each machine. */
export const THIS_MACHINE = 'This machine';

export interface MachineNotificationsProps {
  readonly client: PluginClient;
  /** What the machine is called in the rows and the banner; "This machine" when absent. */
  readonly label?: string;
  /** The browser's push facilities; the page's own unless a suite hands one in. */
  readonly host?: PushHost;
}

function Bound({
  client,
  host,
  label,
  daemon,
  children,
}: MachineNotificationsProps & {
  readonly daemon: string;
  readonly children: (notification: MachineNotification) => ReactNode;
}) {
  const service = useMemo(() => clientPushService(client), [client]);
  const pushHost = useMemo(() => host ?? browserPushHost(), [host]);
  return <>{children(useMachineNotification({ daemon, label: label ?? THIS_MACHINE, service, host: pushHost }))}</>;
}

/** The notifications of the machine `client` talks to; nothing for a client the shell did not make. */
function ForMachine({
  client,
  host,
  label,
  children,
}: MachineNotificationsProps & { readonly children: (notification: MachineNotification) => ReactNode }) {
  const daemon = daemonOfClient(client);
  if (daemon === undefined) return null;
  return (
    <Bound
      client={client}
      {...(host === undefined ? {} : { host })}
      {...(label === undefined ? {} : { label })}
      daemon={daemon}
    >
      {children}
    </Bound>
  );
}

export interface MachinesNotificationsProps {
  /** Every machine the panel reaches, each with its OWN client (from `useEveryDaemon`). */
  readonly sources: readonly MachineSource[];
  /** The browser's push facilities; the page's own unless a suite hands one in. */
  readonly host?: PushHost;
}

/**
 * `device.settings` › notifications: the "Notifications are off" banner first (a machine with no device enrolled
 * anywhere, one Enable each), then ONE permission block (the browser's permission, its notes), then ONE list of the
 * machines this device reaches — each row a switch that enrols this browser with THAT machine through its own client,
 * its status and its registered devices — and "Turn on for all machines". A machine that wants its unlock says so and
 * offers Unlock.
 */
export function MachinesNotificationsSettings({ sources, host }: MachinesNotificationsProps) {
  const pushHost = useMemo(() => host ?? browserPushHost(), [host]);
  const notifications = useMachinesNotifications({ sources, host: pushHost });
  const unlocks = useMemo(
    () => new Map(sources.filter(source => source.locked).map(source => [source.daemon, () => void source.unlock()])),
    [sources],
  );
  return (
    <div className="pb-4" data-machine-notifications="">
      <SettingGroup label="Notifications">
        <li className="flex min-w-0 flex-col gap-3 px-panel py-3">
          <NotificationsOffBanner
            rows={notifications.rows}
            canEnrol={notifications.canEnrol}
            busy={notifications.busy}
            onEnable={notifications.enable}
          />
          <NotificationSettingsView permission={notifications.permission} />
          <MachineNotificationList
            rows={notifications.rows}
            canEnrol={notifications.canEnrol}
            busy={notifications.busy}
            failures={notifications.failures}
            onEnable={notifications.enable}
            onDisable={notifications.disable}
            onTurnOnAll={notifications.turnOnAll}
            unlocks={unlocks}
            detail={row => (
              <PushDeviceList
                devices={notifications.devicesOf(row.daemonId)}
                currentDeviceId={notifications.currentDeviceId(row.daemonId)}
                onRevokeDevice={deviceId => notifications.revokeDevice(row.daemonId, deviceId)}
              />
            )}
          />
        </li>
      </SettingGroup>
    </div>
  );
}

/**
 * The banner, once it has its turn: it asks the banner queue (`@ferretry/app`) and draws only while it is the one banner
 * showing on this machine. Its X puts it away on this device, so the next banner waits no longer.
 */
function OffBannerWhenItsTurn({
  daemon,
  notification,
}: {
  readonly daemon: string;
  readonly notification: MachineNotification;
}) {
  const { turn, dismiss } = useBanner(daemon, 'notifications', machinesOffEverywhere(notification.rows).length > 0);
  if (!turn) return null;
  return (
    <NotificationsOffBanner
      rows={notification.rows}
      canEnrol={notification.canEnrol}
      busy={notification.busy}
      onEnable={notification.enable}
      onDismiss={dismiss}
    />
  );
}

/** `daemon.status` › notifications-off: one line when this machine has no device enrolled anywhere. */
export function NotificationsOffPanel(props: MachineNotificationsProps) {
  const daemon = daemonOfClient(props.client);
  return (
    <ForMachine {...props}>
      {notification =>
        daemon === undefined ? null : <OffBannerWhenItsTurn daemon={daemon} notification={notification} />
      }
    </ForMachine>
  );
}

/** A page that is told there is nothing to say, so it does not go on waiting for this plugin. */
function NothingToSay() {
  useNeeds('access.notifications-off', 0);
  return null;
}

/**
 * The same fact as a LINE in "Needs you" on a computer's first page (`home.needs`): no device is enrolled anywhere to be pushed
 * to. It claims no turn in the banner queue, but it respects the banner's own dismissal ("Not now" here is the banner's X
 * there), so putting it away in either place puts it away in both. Silent exactly when the banner is: while the machine has
 * not answered, when it refuses this device, and when some device is enrolled. A machine that could not be asked is NOT
 * "nothing": the page is told it could not check notifications.
 */
function OffNeed({ daemon, notification }: { readonly daemon: string; readonly notification: MachineNotification }) {
  const { dismissed, dismiss } = useBanner(daemon, 'notifications', false);
  const checking = notification.rows.some(row => row.status === 'checking');
  const off = machinesOffEverywhere(notification.rows).length > 0;
  // A machine that could not be asked is "could not check"; one that refuses this device, or predates push, is none.
  const failed = notification.rows.some(row => row.status === 'offline') && !notification.readRefused;
  useNeeds(
    'access.notifications-off',
    checking ? undefined : failed ? { failed: 'notifications' } : dismissed || !off ? 0 : 1,
  );
  if (checking || dismissed || !off) return null;
  return (
    <NeedLine
      icon={<BellOff size={17} />}
      title="Notifications are off"
      tone="quiet"
      why="You only hear from your ferrets while Ferretry is open."
    >
      <Button
        data-notifications-off-enable=""
        disabled={notification.busy.has(daemon) || !notification.canEnrol}
        onClick={notification.enable}
      >
        Turn on
      </Button>
      <Button data-notifications-off-dismiss="" onClick={dismiss} variant="quiet">
        Not now
      </Button>
    </NeedLine>
  );
}

/** `home.needs` › notifications-off. */
export function NotificationsOffNeed(props: MachineNotificationsProps) {
  const daemon = daemonOfClient(props.client);
  if (daemon === undefined) return <NothingToSay />;
  return <ForMachine {...props}>{notification => <OffNeed daemon={daemon} notification={notification} />}</ForMachine>;
}
