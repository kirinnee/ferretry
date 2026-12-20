import { describe, expect, it } from 'bun:test';
import { viewerTime } from '@ferretry/app';
import { AUDIT_KIND_NAMES, FULL_DEVICE_GRANTS } from '@ferretry/core-gate/contract';
import type { Instant } from '@ferretry/std';
import type { PairedDevice, PairedDevicesView } from '../../../contract/index.ts';
import {
  AUDIT_EVENT_WORDS,
  absoluteWords,
  allSeen,
  auditActorWords,
  auditDetailWords,
  auditEventWords,
  auditOutcomeBadge,
  deviceLabel,
  devicesNotSeen,
  firstLookSeen,
  newDeviceNoticeText,
  relativeWords,
  removedDeviceText,
  securityLogGapWarning,
} from '../../../app/lib/security-log.ts';

const NOW = Date.parse('2026-10-13T12:00:00.000Z');
const ago = (ms: number): string => new Date(NOW - ms).toISOString();
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const device = (id: string, createdAt: string, name = id): PairedDevice => ({
  id,
  name,
  platform: 'browser',
  createdAt: createdAt as Instant,
  lastSeenAt: createdAt as Instant,
  idleExpiresAt: createdAt as Instant,
  grants: FULL_DEVICE_GRANTS,
});

describe('security log words for a plugin own kinds', () => {
  it('has a sentence for every Claude connector kind, and shows an unheard-of kind by its raw name', () => {
    for (const kind of [
      'connector.client-registered',
      'connector.grant-approved',
      'connector.grant-denied',
      'connector.grant-revoked',
      'connector.refresh-reused',
      'connector.tool',
    ]) {
      expect(auditEventWords(kind), kind).not.toBe(kind);
      expect(auditEventWords(kind), kind).toMatch(/^A (used )?Claude connector /u);
    }
    expect(auditEventWords('device.paired')).toBe('A device was paired');
    expect(auditEventWords('connector.unheard-of')).toBe('connector.unheard-of');
  });
});

describe('security log words', () => {
  it('has a plain sentence for every event the wire can carry', () => {
    expect(Object.keys(AUDIT_EVENT_WORDS).toSorted()).toEqual([...AUDIT_KIND_NAMES].toSorted());
    expect(AUDIT_EVENT_WORDS['device.paired']).toBe('A device was paired');
    expect(AUDIT_EVENT_WORDS['step-up.failed']).toBe('Passkey confirmation failed');
    expect(AUDIT_EVENT_WORDS['step-up.succeeded']).toBe('Passkey confirmation passed');
    expect(AUDIT_EVENT_WORDS['registry.share.minted']).toBe('A registry share code was made');
    expect(AUDIT_EVENT_WORDS['registry.share.ended']).toBe('A registry share code was ended');
    expect(AUDIT_EVENT_WORDS['registry.member.revoked']).toBe('A person who reads shared registries was removed');
    expect(AUDIT_EVENT_WORDS['registry.member.key-removed']).toBe(
      'One browser of a person who reads shared registries was removed',
    );
    expect(AUDIT_EVENT_WORDS['registry.member.registry-removed']).toBe(
      'A shared registry was taken away from a person',
    );
    expect(AUDIT_EVENT_WORDS['registry.share.cross-member']).toBe(
      "A share code made for one person was used by another person's browser",
    );
    expect(AUDIT_EVENT_WORDS['registry.member.join-proved']).toBe(
      'A new browser joined a person after one of their passkeys proved it',
    );
    expect(AUDIT_EVENT_WORDS['registry.member.join-proof-refused']).toBe(
      "A browser was turned away because it could not prove the person's passkey",
    );
    expect(AUDIT_EVENT_WORDS['registry.member.new-passkey-used']).toBe(
      'A browser joined a person on an invite approved for a new passkey',
    );
    expect(AUDIT_EVENT_WORDS['registry.share.new-passkey-marked']).toBe(
      'An invite was approved to let a person set up a new passkey',
    );
    expect(AUDIT_EVENT_WORDS['registry.share.new-passkey-cleared']).toBe(
      'The approval for a new passkey was taken off an invite',
    );
    expect(Object.values(AUDIT_EVENT_WORDS).join(' ')).not.toContain('Password confirmation');
  });

  it('names a Tail host on another machine as a linked host, never as this computer', () => {
    expect(auditActorWords({ kind: 'linked-host', deviceId: 'host-abcdef123456', deviceName: 'build box' })).toBe(
      'linked host “build box” (…123456)',
    );
    expect(auditActorWords({ kind: 'linked-host', deviceId: 'host-abcdef123456' })).toBe('a linked host (…123456)');
    expect(auditActorWords({ kind: 'linked-host' })).toBe('a linked host');
  });

  it('names who did it the way a person would', () => {
    expect(auditActorWords({ kind: 'host' })).toBe('this computer');
    expect(auditActorWords({ kind: 'warden' })).toBe('a supervising agent');
    expect(auditActorWords({ kind: 'anonymous' })).toBe('someone who is not paired');
    const id = 'fy_device_id_abcdef123456';
    expect(auditActorWords({ kind: 'device', deviceId: id, deviceName: 'Pixel 8' })).toBe('device “Pixel 8” (…123456)');
    expect(auditActorWords({ kind: 'device', deviceId: id })).toBe('device …123456');
    expect(auditActorWords({ kind: 'device', deviceName: 'Pixel 8' })).toBe('device “Pixel 8”');
    expect(auditActorWords({ kind: 'device' })).toBe('a paired device');
  });

  it('never lets a chosen name read as this computer', () => {
    const words = auditActorWords({
      kind: 'device',
      deviceId: 'fy_device_id_abcdef123456',
      deviceName: 'this computer',
    });
    expect(words).not.toBe(auditActorWords({ kind: 'host' }));
    expect(words).toBe('device “this computer” (…123456)');
  });

  it('reads a record detail as sorted short facts', () => {
    const base = {
      at: ago(0),
      event: 'terminal.input',
      outcome: 'succeeded',
      actor: { kind: 'host' },
    } as unknown as Parameters<typeof auditDetailWords>[0];
    expect(auditDetailWords(base)).toBe('');
    expect(auditDetailWords({ ...base, detail: { count: 3, carrier: 'relay' } })).toBe(
      'reached over the relay · 3 times',
    );
  });

  it('says every detail in plain words: never a key beside its value, never an internal id', () => {
    const at = (detail: Record<string, string | number | boolean>) =>
      auditDetailWords({
        at: ago(0),
        event: 'x',
        outcome: 'succeeded',
        actor: { kind: 'host' },
        detail,
      } as unknown as Parameters<typeof auditDetailWords>[0]);
    expect(at({ pairedOver: 'relay' })).toBe('paired over the relay');
    expect(at({ pairedOver: 'direct' })).toBe('paired on the local network');
    expect(at({ ferret: 'zoe' })).toBe('for ferret zoe');
    expect(at({ by: 'zoe' })).toBe('for zoe');
    expect(at({ capabilities: 'fleet.use', kept: false })).toBe('agent fleet (use) · not kept');
    expect(at({ action: 'account-rename' })).toBe('account rename');
    expect(at({ memberLabel: 'Old iPad', keyId: 'k1', shareId: 's1' })).toBe('Browser key k1 · for “Old iPad”');
    expect(at({ keyId: 'fy_key_abcdefghijkl' })).toBe('Browser key …ghijkl');
    expect(at({ reason: 'duplicate-name', memberId: 'm1' })).toBe('because duplicate name');
    expect(at({ somethingNew: 'abc' })).toBe('something new abc');
    expect(at({ somethingNew: 'abc' })).not.toContain(':');
  });

  it('words every detail key it knows, and the revoked browser key or registry is named, not dropped', () => {
    const at = (detail: Record<string, string | number | boolean>) =>
      auditDetailWords({
        at: ago(0),
        event: 'x',
        outcome: 'succeeded',
        actor: { kind: 'host' },
        detail,
      } as unknown as Parameters<typeof auditDetailWords>[0]);
    expect(at({ registryId: 'cat_1' })).toBe('Registry cat_1');
    expect(at({ registryId: 'registry_abcdefghij' })).toBe('Registry …efghij');
    expect(at({ carrier: 'tunnel' })).toBe('reached tunnel');
    expect(at({ count: 1 })).toBe('1 time');
    expect(at({ count: 'many' })).toBe('');
    expect(at({ repeats: 1 })).toBe('repeated 1 time');
    expect(at({ repeats: 4 })).toBe('repeated 4 times');
    expect(at({ repeats: 'lots' })).toBe('');
    expect(at({ scope: 'device' })).toBe('for one device');
    expect(at({ scope: 'team-wide' })).toBe('for team wide');
    expect(at({ mode: 'dialog' })).toBe('answered a dialog');
    expect(at({ mode: 'other-mode' })).toBe('other mode');
    expect(at({ by: 'agent' })).toBe('done by an agent');
    expect(at({ by: 'member' })).toBe('done by a person who reads shared registries');
    expect(at({ proof: 'passkey-tap' })).toBe('proved with a passkey tap');
    expect(at({ clientName: 'Pixel 8' })).toBe('from “Pixel 8”');
    expect(at({ capabilities: 'terminal.configure, mystery.use,filesystem,,' })).toBe(
      'session terminals (configure), mystery (use), project filesystem',
    );
    expect(at({ keptAllowanceSpent: true })).toBe('the daily allowance for this kind of record ran out');
    expect(at({ keptAllowanceSpent: false })).toBe('');
    expect(at({ somethingOn: true })).toBe('something on');
    expect(at({ somethingOff: false })).toBe('not something off');
    expect(at({ sequence: 4, otherLength: 9 })).toBe('');
  });

  it('badges only what was refused or failed', () => {
    expect(auditOutcomeBadge('succeeded')).toBeNull();
    expect(auditOutcomeBadge('refused')).toBe('Refused');
    expect(auditOutcomeBadge('failed')).toBe('Failed');
  });

  it('says a damaged log has gaps, in the singular and the plural', () => {
    expect(securityLogGapWarning(1)).toBe('1 entry in this log could not be read. The history has gaps.');
    expect(securityLogGapWarning(3)).toBe('3 entries in this log could not be read. The history has gaps.');
  });

  it('says how long ago in words', () => {
    expect(relativeWords(ago(10_000), NOW)).toBe('just now');
    expect(relativeWords(ago(-30_000), NOW)).toBe('just now');
    expect(relativeWords(ago(MINUTE), NOW)).toBe('1 minute ago');
    expect(relativeWords(ago(5 * MINUTE), NOW)).toBe('5 minutes ago');
    expect(relativeWords(ago(HOUR), NOW)).toBe('1 hour ago');
    expect(relativeWords(ago(3 * HOUR), NOW)).toBe('3 hours ago');
    expect(relativeWords(ago(DAY), NOW)).toBe('yesterday');
    expect(relativeWords(ago(4 * DAY), NOW)).toBe('4 days ago');
    expect(relativeWords('not a time', NOW)).toBe('at an unknown time');
  });

  it('gives the exact instant, or the raw text when it is unreadable', () => {
    expect(absoluteWords(ago(0))).toBe(viewerTime(new Date(NOW)));
    expect(absoluteWords(ago(0))).toMatch(/ [A-Z]{2,5}$|GMT[+-]\d+$/u);
    expect(absoluteWords('garbled')).toBe('garbled');
  });
});

describe('devices this browser has not seen', () => {
  const view: PairedDevicesView = {
    devices: [
      device('old', ago(2 * DAY)),
      device('yesterday', ago(DAY)),
      device('me', ago(MINUTE)),
      device('newer', ago(2 * MINUTE)),
      device('newest', ago(MINUTE)),
    ],
    hostLocal: false,
    thisDeviceId: 'me',
    mayWiden: FULL_DEVICE_GRANTS,
  };

  it('lists only unseen devices, newest first, never this one', () => {
    expect(devicesNotSeen(view, new Set(['old'])).map(entry => entry.id)).toEqual(['newest', 'newer', 'yesterday']);
    expect(devicesNotSeen(view, allSeen(view))).toEqual([]);
    expect([...allSeen(null)]).toEqual([]);
  });

  it('on a first look, sees only what was paired over a day before the newest, by the daemon clock', () => {
    expect([...firstLookSeen(view)]).toEqual(['old']);
    // A browser clock a year off changes nothing: only the createdAt values on the list are compared.
    const later: PairedDevicesView = {
      ...view,
      devices: view.devices.map(entry => ({
        ...entry,
        createdAt: new Date(Date.parse(entry.createdAt) + 365 * DAY).toISOString() as Instant,
      })),
    };
    expect([...firstLookSeen(later)]).toEqual(['old']);
    expect([...firstLookSeen({ ...view, devices: [device('bad', 'x')] })]).toEqual(['bad']);
  });

  it('says what happened, over what, when, and what removing it did', () => {
    const pixel = { ...device('fy_device_id_abcdef123456', ago(5 * MINUTE), 'Pixel 8'), pairedOver: 'relay' as const };
    expect(deviceLabel(pixel)).toBe('“Pixel 8” (…123456)');
    expect(newDeviceNoticeText(pixel, 'workstation', NOW)).toBe(
      `A device calling itself “Pixel 8” (…123456) was paired with workstation over the relay 5 minutes ago (${absoluteWords(pixel.createdAt)}).`,
    );
    const { pairedOver: _, ...unknown } = pixel;
    expect(newDeviceNoticeText(unknown, 'workstation', NOW)).toBe(
      `A device calling itself “Pixel 8” (…123456) was paired with workstation 5 minutes ago (${absoluteWords(pixel.createdAt)}).`,
    );
    expect(newDeviceNoticeText({ ...pixel, pairedOver: 'direct' }, 'w', NOW)).toContain('on the local network');
    expect(removedDeviceText(pixel, 'workstation')).toBe(
      '“Pixel 8” (…123456) was removed. It can no longer reach workstation.',
    );
  });
});
