import { describe, expect, it } from 'bun:test';
import { notifySettingBindings } from '../../../app/features/chat-settings/setting-bindings.ts';
import {
  DeviceNotificationFilterStore,
  NOTIFICATION_FILTER_PREFERENCES_KEY,
  type NotificationFilterStorage,
} from '../../../app/lib/notification-filter.ts';

/**
 * THE NOTICE SETTINGS A PERSON ASKS A FERRET FOR: they are this device's one notification filter, read and written through
 * the store Settings writes, and an Undo or a press reads the storage first so another tab's change is not written over.
 */

const storage = (): NotificationFilterStorage & { readonly raw: () => string | null } => {
  const map = new Map<string, string>();
  return {
    getItem: key => map.get(key) ?? null,
    setItem: (key, value) => void map.set(key, value),
    raw: () => map.get(NOTIFICATION_FILTER_PREFERENCES_KEY) ?? null,
  };
};

const rig = () => {
  const shared = storage();
  const store = new DeviceNotificationFilterStore(shared);
  return { shared, store, bindings: notifySettingBindings(store) };
};

describe('quiet hours', () => {
  it('reads as off until a window is set, and as its two times after', () => {
    const { bindings, store } = rig();
    expect(bindings['notify.quiet-hours']?.read()).toBe('off');
    bindings['notify.quiet-hours']?.write('22:00-07:30');
    expect(bindings['notify.quiet-hours']?.read()).toBe('22:00-07:30');
    expect(store.get().quietHours).toEqual({ enabled: true, startMinute: 1_320, endMinute: 450 });
  });

  it('off keeps the two times it had, and Undo gives back exactly what was there, also a window that was off', () => {
    const { bindings, store } = rig();
    const quiet = bindings['notify.quiet-hours'];
    store.set({ quietHours: { enabled: false, startMinute: 60, endMinute: 120 } });
    const mark = quiet?.mark?.() as string;
    quiet?.write('22:00-07:00');
    quiet?.restore?.(mark);
    expect(store.get().quietHours).toEqual({ enabled: false, startMinute: 60, endMinute: 120 });
    quiet?.write('off');
    expect(store.get().quietHours).toEqual({ enabled: false, startMinute: 60, endMinute: 120 });
  });

  it('says its window as the one text the words make, also from midnight', () => {
    const { bindings, store } = rig();
    store.set({ quietHours: { enabled: true, startMinute: 0, endMinute: 540 } });
    expect(bindings['notify.quiet-hours']?.read()).toBe('00:00-09:00');
    store.set({ quietHours: { enabled: false } });
    expect(bindings['notify.quiet-hours']?.read()).toBe('off');
  });

  it('refuses a note that is not its own', () => {
    const { bindings } = rig();
    expect(() => bindings['notify.quiet-hours']?.restore?.('{"enabled":"yes"}')).toThrow('cannot tell');
  });
});

describe('the kinds of notice', () => {
  it.each([
    ['notify.needs-you', 'needs-you'],
    ['notify.finished', 'finished'],
    ['notify.failed', 'failed'],
    ['notify.new-device', 'new-device'],
    ['notify.prs', 'prs-ci'],
    ['notify.requests', 'requests'],
  ] as const)('%s switches the %s notice of this device and no other', (name, category) => {
    const { bindings, store } = rig();
    expect(bindings[name]?.read()).toBe('on');
    bindings[name]?.write('off');
    expect(bindings[name]?.read()).toBe('off');
    const others = Object.entries(store.get().categories).filter(([each]) => each !== category);
    expect(others.every(([, on]) => on)).toBe(true);
    bindings[name]?.write('on');
    expect(store.get().categories[category]).toBe(true);
  });

  it('warns, before the press, that turning off “needs you” stops the one notice that waits for the person', () => {
    const { bindings } = rig();
    // True words: only the system notification stops; the ask is still in Agenda, under Needs you.
    expect(bindings['notify.needs-you']?.warning?.('off')).toBe(
      'This device will not ring for plans, questions and results any more. A request still rings (it has its own switch). You still see all of them under Needs you in Agenda.',
    );
    expect(bindings['notify.needs-you']?.warning?.('on')).toBeUndefined();
    expect(bindings['notify.finished']?.warning?.('off')).toBeUndefined();
  });
});

describe('quiet hours as this device writes a time', () => {
  const clockOf = (hour: number, minute: number): string =>
    new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit', timeZone: 'UTC' }).format(
      Date.UTC(2000, 0, 1, hour, minute),
    );

  it('names the window with the own clock of the device, never the stored 24-hour text', () => {
    const { bindings } = rig();
    const label = bindings['notify.quiet-hours']?.label;
    expect(label?.('22:00-07:00')).toBe(`${clockOf(22, 0)} to ${clockOf(7, 0)}`);
    expect(label?.('21:30-06:15')).toBe(`${clockOf(21, 30)} to ${clockOf(6, 15)}`);
    expect(label?.('off')).toBe('Off');
  });

  it('leaves the stored value as it was: 24-hour text', () => {
    const { bindings, store } = rig();
    bindings['notify.quiet-hours']?.write('22:00-07:30');
    expect(bindings['notify.quiet-hours']?.read()).toBe('22:00-07:30');
    expect(store.get().quietHours.startMinute).toBe(1_320);
  });
});

describe('a browser that does not keep it', () => {
  it('says so through kept, and holds the only copy: a reload of storage never takes it back', () => {
    const refusing: NotificationFilterStorage = {
      getItem: () => null,
      setItem: () => {
        throw new Error('denied');
      },
    };
    const store = new DeviceNotificationFilterStore(refusing);
    const bindings = notifySettingBindings(store);
    expect(bindings['notify.failed']?.kept?.()).toBe(true);
    bindings['notify.failed']?.write('off');
    expect(Object.values(bindings).map(binding => binding.kept?.())).toEqual([
      false,
      false,
      false,
      false,
      false,
      false,
      false,
    ]);
    store.reload();
    expect(bindings['notify.failed']?.read()).toBe('off');
  });

  it('with no storage at all it never claims to keep anything', () => {
    const bindings = notifySettingBindings(new DeviceNotificationFilterStore(null));
    expect(bindings['notify.finished']?.kept?.()).toBe(false);
  });
});

describe('another tab', () => {
  it('a press reads the storage first, so another tab’s change to another key is not written back over', () => {
    const shared = storage();
    const mine = new DeviceNotificationFilterStore(shared);
    const theirs = new DeviceNotificationFilterStore(shared);
    const bindings = notifySettingBindings(mine);
    theirs.set({ categories: { failed: false } });
    // `mine` has not heard: it still shows the old copy until it reads the storage.
    expect(mine.get().categories.failed).toBe(true);
    bindings['notify.finished']?.write('off');
    const stored = JSON.parse(shared.raw() as string) as { categories: Record<string, boolean> };
    expect(stored.categories).toMatchObject({ finished: false, failed: false });
  });

  it('Undo of quiet hours reads the storage first too', () => {
    const shared = storage();
    const mine = new DeviceNotificationFilterStore(shared);
    const theirs = new DeviceNotificationFilterStore(shared);
    const quiet = notifySettingBindings(mine)['notify.quiet-hours'];
    const mark = quiet?.mark?.() as string;
    quiet?.write('22:00-07:00');
    theirs.reload();
    theirs.set({ categories: { 'prs-ci': false } });
    quiet?.restore?.(mark);
    const stored = JSON.parse(shared.raw() as string) as {
      categories: Record<string, boolean>;
      quietHours: { enabled: boolean };
    };
    expect(stored.quietHours.enabled).toBe(false);
    expect(stored.categories['prs-ci']).toBe(false);
  });

  it('reload takes on what another tab stored, tells its listeners once, and holds what storage cannot give', () => {
    const shared = storage();
    const mine = new DeviceNotificationFilterStore(shared);
    const theirs = new DeviceNotificationFilterStore(shared);
    let told = 0;
    mine.subscribe(() => {
      told += 1;
    });
    theirs.set({ categories: { failed: false } });
    mine.reload();
    mine.reload();
    expect(mine.get().categories.failed).toBe(false);
    expect(told).toBe(1);
    const nothing: NotificationFilterStorage = { getItem: () => null, setItem: () => undefined };
    const forgetful = new DeviceNotificationFilterStore(nothing);
    forgetful.set({ categories: { failed: false } });
    forgetful.reload();
    expect(forgetful.get().categories.failed).toBe(false);
  });
});
