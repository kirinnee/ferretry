/**
 * Agenda's side of `fy setting` (`ui.settables` in `manifest/actions/85-settables.actions.ts`): how this device's notice
 * settings are read, written and put back. Every one lives in `DeviceNotificationFilterStore`, the ONE store Settings writes
 * and the worker's document is made from, so a card and the Settings page can never hold two answers.
 *
 * That store does not follow other tabs by itself, so every write and every Undo reads the storage first: a card pressed in
 * one tab must not write an older copy of the other keys back over a change made in another.
 */
import type { SettingBinding } from '@ferretry/app';
import { clockOfMinute, minutesOfTimes } from '@ferretry/kernel/manifest';
import {
  type DeviceNotificationFilterStore,
  NOTIFICATION_FILTER_PREFERENCES_KEY,
  type NotificationCategory,
  type QuietHours,
} from '../../lib/notification-filter.ts';

/** The window as the setting's one text: `22:00-07:00`, or `off`. */
const quietHoursText = ({ enabled, startMinute, endMinute }: QuietHours): string =>
  enabled ? `${clockOfMinute(startMinute)}-${clockOfMinute(endMinute)}` : 'off';

/** One minute of the day as this device writes a time (the same way its own time fields do): "10:00 PM", or "22:00" where that is the habit. */
const deviceClock = (minute: number): string =>
  new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit', timeZone: 'UTC' }).format(
    Date.UTC(2000, 0, 1, 0, minute),
  );

/** The window the way the person reads it on this device, so the heading, the button and the fields all say one thing. */
const quietHoursLabel = (value: string): string => {
  const span = minutesOfTimes(value);
  return span === undefined ? 'Off' : `${deviceClock(span.start)} to ${deviceClock(span.end)}`;
};

const KINDS: Readonly<Record<string, NotificationCategory>> = {
  'notify.needs-you': 'needs-you',
  'notify.finished': 'finished',
  'notify.failed': 'failed',
  'notify.new-device': 'new-device',
  'notify.prs': 'prs-ci',
  'notify.requests': 'requests',
};

const isQuiet = (value: unknown): value is QuietHours =>
  typeof value === 'object' &&
  value !== null &&
  typeof (value as QuietHours).enabled === 'boolean' &&
  Number.isInteger((value as QuietHours).startMinute) &&
  Number.isInteger((value as QuietHours).endMinute);

export function notifySettingBindings(store: DeviceNotificationFilterStore): Readonly<Record<string, SettingBinding>> {
  const subscribe = (changed: () => void): (() => void) => {
    // Another tab may have written while nobody listened here.
    store.reload();
    const stop = store.subscribe(changed);
    const target = typeof window === 'undefined' ? undefined : window;
    const onStorage = (event: StorageEvent): void => {
      if (event.key === null || event.key === NOTIFICATION_FILTER_PREFERENCES_KEY) store.reload();
    };
    target?.addEventListener('storage', onStorage);
    return () => {
      stop();
      target?.removeEventListener('storage', onStorage);
    };
  };

  const kinds = Object.fromEntries(
    Object.entries(KINDS).map(([name, category]): [string, SettingBinding] => [
      name,
      {
        read: () => (store.get().categories[category] ? 'on' : 'off'),
        write: value => {
          store.reload();
          store.set({ categories: { [category]: value === 'on' } });
        },
        subscribe,
        kept: () => store.persisted,
        // A person who turns this off must know what they stop hearing, before the press and not after it.
        warning: value =>
          category === 'needs-you' && value === 'off'
            ? 'This device will not ring for plans, questions and results any more. A request still rings (it has its own switch). You still see all of them under Needs you in Agenda.'
            : undefined,
      },
    ]),
  );

  const quiet: SettingBinding = {
    read: () => quietHoursText(store.get().quietHours),
    write: value => {
      store.reload();
      const span = minutesOfTimes(value);
      // `off` keeps the two times it had, so turning it on again by hand finds them.
      store.set({
        quietHours:
          span === undefined ? { enabled: false } : { enabled: true, startMinute: span.start, endMinute: span.end },
      });
    },
    // All three fields, so Undo gives back exactly what was there, also a window that was switched off.
    mark: () => {
      store.reload();
      return JSON.stringify(store.get().quietHours);
    },
    restore: mark => {
      const parsed: unknown = JSON.parse(mark);
      if (!isQuiet(parsed)) throw new Error('this device cannot tell what it was');
      store.reload();
      store.set({ quietHours: parsed });
    },
    label: quietHoursLabel,
    subscribe,
    kept: () => store.persisted,
  };

  return { 'notify.quiet-hours': quiet, ...kinds };
}
