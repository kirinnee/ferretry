import { describe, expect, it } from 'bun:test';

import {
  NotificationFilterDocumentSchema,
  readNotificationFilterDocument,
  shouldShowPush,
} from '@ferretry/kernel/contract/notification-filter';
import {
  ALL_NOTIFICATION_KINDS,
  DEFAULT_NOTIFICATION_FILTER_PREFERENCES,
  DEFAULT_QUIET_HOURS,
  type DeviceNotificationFilterPreferences,
  filterDocumentOf,
  NOTIFICATION_CATEGORIES,
  NOTIFICATION_CATEGORY_COPY,
  notificationCategoryFor,
  parseNotificationFilterPreferences,
  shouldShowNotification,
} from '../../../app/lib/notification-filter.ts';

const NOON = new Date(2026, 11, 28, 12, 0);
const prefs = (
  categories: Partial<Record<(typeof NOTIFICATION_CATEGORIES)[number], boolean>>,
): DeviceNotificationFilterPreferences => ({
  categories: { ...DEFAULT_NOTIFICATION_FILTER_PREFERENCES.categories, ...categories },
  quietHours: { ...DEFAULT_QUIET_HOURS },
  machines: {},
});

describe('the Requests switch (point 180)', () => {
  it('is the sixth switch, and a request push is in its category', () => {
    expect(NOTIFICATION_CATEGORIES).toHaveLength(6);
    expect(NOTIFICATION_CATEGORIES.at(-1)).toBe('requests');
    expect(ALL_NOTIFICATION_KINDS).toContain('request');
    expect(notificationCategoryFor('request')).toBe('requests');
  });

  it('is ON for a device whose stored record is of today (it has no sixth key), the other five stay as they stood', () => {
    const stored = JSON.stringify({
      version: 1,
      categories: { 'needs-you': false, finished: true, failed: false, 'new-device': true, 'prs-ci': true },
      quietHours: { enabled: false, startMinute: 0, endMinute: 0 },
      machines: {},
    });
    const read = parseNotificationFilterPreferences(stored);
    expect(read.categories.requests).toBe(true);
    expect(read.categories['needs-you']).toBe(false);
    expect(read.categories.failed).toBe(false);
    expect(read.categories.finished).toBe(true);
  });

  it('Needs you OFF before the update: a Request still rings after it (the new switch takes nothing over)', () => {
    const p = prefs({ 'needs-you': false });
    expect(shouldShowNotification({ kind: 'request', daemonId: 'd1' }, p, NOON)).toBe(true);
    expect(filterDocumentOf(p).hiddenKinds).not.toContain('request');
    // and Needs you itself still hides its own
    expect(shouldShowNotification({ kind: 'agenda', daemonId: 'd1' }, p, NOON)).toBe(false);
  });

  it('Requests OFF by an own press: only the request kind is hidden, nothing else', () => {
    const p = prefs({ requests: false });
    expect(filterDocumentOf(p).hiddenKinds).toEqual(['request']);
    expect(shouldShowNotification({ kind: 'request', daemonId: 'd1' }, p, NOON)).toBe(false);
    for (const kind of ['agenda', 'question', 'failed', 'completed', 'device-paired', 'pr', 'ci'] as const)
      expect(shouldShowNotification({ kind, daemonId: 'd1' }, p, NOON)).toBe(true);
  });

  it('keeps the document at version 2 and a word the worker (old or new) accepts, so it never throws the document away', () => {
    const doc = filterDocumentOf(prefs({ requests: false, finished: false }));
    expect(doc.version).toBe(2);
    expect(NotificationFilterDocumentSchema.safeParse(doc).success).toBe(true);
    expect(readNotificationFilterDocument(JSON.stringify(doc))).toEqual(doc);
  });

  it('a damaged document reads as the default: everything is shown, a request too', () => {
    const damaged = readNotificationFilterDocument(
      '{"version":2,"hiddenKinds":["request",5],"mutedDaemons":[],"quietHours":{}}',
    );
    expect(shouldShowPush(damaged, { kind: 'request', daemon: 'd1' }, NOON)).toBe(true);
  });

  it('quiet hours and a muted machine still hide a Request, as today', () => {
    const quiet = { ...prefs({}), quietHours: { enabled: true, startMinute: 0, endMinute: 1_439 } };
    expect(shouldShowNotification({ kind: 'request', daemonId: 'd1' }, quiet, NOON)).toBe(false);
    const muted = { ...prefs({}), machines: { d1: false } };
    expect(shouldShowNotification({ kind: 'request', daemonId: 'd1' }, muted, NOON)).toBe(false);
  });

  it('both switches say what IS, and no switch speaks of a next update', () => {
    expect(NOTIFICATION_CATEGORY_COPY.requests.label).toBe('Requests');
    expect(NOTIFICATION_CATEGORY_COPY.requests.description).toBe(
      'A ferret needs your approval: a code, a sign-in, a command or a setting.',
    );
    expect(NOTIFICATION_CATEGORY_COPY['needs-you'].description).toBe('A plan, a question or a result waits for you.');
    for (const category of NOTIFICATION_CATEGORIES)
      expect(NOTIFICATION_CATEGORY_COPY[category].description.toLowerCase()).not.toContain('update');
  });
});
