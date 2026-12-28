/**
 * THE BROWSER'S HALF OF ONE MACHINE'S SECURITY SETTINGS (`docs/design/zero-trust.md` B6).
 *
 * `GET /v1/security` reads them and `PATCH /v1/security` changes some. Nothing here asks for a passkey:
 * the carrier raises that prompt itself when the machine answers `grant_step_up_required` and sends the
 * change again once, so a refusal that reaches {@link securityFailureSentence} is one the person
 * dismissed or one the machine really made.
 *
 * Every failure becomes ONE plain sentence. No status, code or error name reaches the screen.
 */

import {
  SECURITY_SETTING_BOUNDS,
  SECURITY_WIDEN_REFUSED_CODE,
  type SecuritySettingField,
  SETTING_MOVED_CODE,
  SETTING_MOVED_SENTENCE,
  type SecuritySettingsPatch,
  type SecuritySettingsView,
  SecuritySettingsViewSchema,
  STEP_UP_REQUIRED_CODE,
} from '@ferretry/core-gate/contract';
import {
  FyHttpError,
  type IFyApiClient,
  type SecurityNumberField,
  type SecuritySettingsChange,
  SecuritySettingsChangeSchema,
} from '../shell-grants.ts';

export type NumericSecuritySetting = SecurityNumberField;

/** The only client capability this surface uses. */
export type SecuritySettingsClient = Pick<IFyApiClient, 'request'>;

/** The settings in force, where they came from, and whether this caller may loosen one. */
export async function fetchSecuritySettings(client: SecuritySettingsClient): Promise<SecuritySettingsView> {
  return await client.request('/v1/security', SecuritySettingsViewSchema, { method: 'GET' });
}

/** Changes some settings. Send only the field that changed: a request is judged field by field. */
export async function changeSecuritySettings(
  client: SecuritySettingsClient,
  patch: SecuritySettingsPatch,
): Promise<SecuritySettingsChange> {
  return await client.request('/v1/security', SecuritySettingsChangeSchema, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(patch),
  });
}

/** The line under an unlock prompt: how long the unlock lasts, in the machine's own number. */
export function unlockStaysSentence(hours: number): string {
  return `It stays unlocked on this device for ${describeSettingValue('unlockValidityHours', hours)}.`;
}

/**
 * The line under a step-up prompt: how long one confirmation covers changes, in the machine's own
 * `stepUpWindowMinutes` (0: every change asks, so this one covers only itself).
 */
export function stepUpStaysSentence(minutes: number): string {
  return minutes === 0
    ? 'This covers this change only. This machine asks again for the next one.'
    : `After this, nothing else asks for a passkey on this device for ${describeSettingValue('stepUpWindowMinutes', minutes)}. Closing the app ends it.`;
}

/** The line for an act that takes this one passkey once and then lets the minute cover the rest (point 170; "Always ask" keeps today's). */
export const STEP_UP_ONCE_SENTENCE =
  'This confirms this one change. The next change like it asks for your passkey again.';

/**
 * The line under a prompt for ONE ordinary change (an act that rides the minute): the passkey it asks for starts the minute, so what
 * follows asks nothing for that long, except what always asks. With "Always ask" (0) it is today's one-change line.
 */
export function stepUpMinuteSentence(minutes: number): string {
  return minutes === 0
    ? STEP_UP_ONCE_SENTENCE
    : `Then nothing else asks for ${describeSettingValue('stepUpWindowMinutes', minutes)}, except what always asks.`;
}

/** What always asks for a passkey, whatever the time above says (owner order, point 170): shown under that setting. */
export const ALWAYS_ASK_LINES: readonly string[] = [
  'letting a new device in, or giving a device more',
  'adding or removing a passkey',
  'showing, exporting or copying a secret or an account',
  'making this time longer, or switching the unlock off',
  'a standing sign-in rule',
];

/** The same line when the machine's number could not be read. */
export const UNLOCK_STAYS_FALLBACK = 'It stays unlocked on this device for a few hours, as this machine is set.';

/** What one setting is called, what it does, and the unit its number is in. */
export interface SecuritySettingCopy {
  readonly label: string;
  readonly explanation: string;
  /** `null` for the one setting that is a switch. */
  readonly unit: { readonly one: string; readonly many: string } | null;
  /**
   * A larger unit a whole multiple is said in instead — `168` hours reads as `7 days`. Absent for a
   * setting whose numbers stay readable in their own unit.
   */
  readonly larger?: { readonly per: number; readonly one: string; readonly many: string };
}

export const SECURITY_SETTING_COPY: Readonly<Record<SecuritySettingField, SecuritySettingCopy>> = {
  stepUpWindowMinutes: {
    label: 'One passkey covers the next',
    explanation:
      'After you use your passkey, nothing else asks for it for this long, on this device: changes, terminals, merges and tools. Closing the app ends it. Always ask means every time.',
    unit: { one: 'minute', many: 'minutes' },
  },
  deviceKeyRotationDays: {
    label: 'Device key is replaced every',
    explanation: 'Once this long has passed, a device’s key is replaced at its next passkey confirmation.',
    unit: { one: 'day', many: 'days' },
  },
  unlockOnOpen: {
    label: 'Unlock with a passkey on opening',
    explanation: 'A device must unlock this machine with its passkey before it can do anything.',
    unit: null,
  },
  unlockValidityHours: {
    label: 'An unlock lasts',
    explanation: 'How long one unlock lasts for a device, across page loads.',
    unit: { one: 'hour', many: 'hours' },
    larger: { per: 24, one: 'day', many: 'days' },
  },
  stepUpOnActions: {
    label: 'Ask for a passkey on changes too',
    explanation:
      'Ask for a passkey for changes, terminals and other sensitive acts too, even while unlocked: at most once in the time set under Limits.',
    unit: null,
  },
  idleExpiryDays: {
    label: 'Unused devices stay paired for',
    explanation: 'A device nobody uses for this long is unpaired.',
    unit: { one: 'day', many: 'days' },
  },
};

/** The larger unit `value` is said in, or nothing when it is said in the setting's own unit. */
function largerUnitOf(field: NumericSecuritySetting, value: number): SecuritySettingCopy['larger'] {
  const larger = SECURITY_SETTING_COPY[field].larger;
  return larger !== undefined && value >= larger.per && value % larger.per === 0 ? larger : undefined;
}

/** `15 minutes`, `1 hour`, `7 days`: the value with its unit in the right number. */
export function describeSettingValue(field: NumericSecuritySetting, value: number): string {
  const larger = largerUnitOf(field, value);
  const count = larger === undefined ? value : value / larger.per;
  const unit = larger ?? SECURITY_SETTING_COPY[field].unit;
  return `${count} ${count === 1 ? unit?.one : unit?.many}`;
}

/** `Allowed: 0 to 60 minutes.`, or `Allowed: 1 hour to 7 days.` when the two ends are said in different units. */
export function boundsLabel(field: NumericSecuritySetting): string {
  const { min, max } = SECURITY_SETTING_BOUNDS[field];
  const sameUnit = largerUnitOf(field, min) === largerUnitOf(field, max);
  return `Allowed: ${sameUnit ? String(min) : describeSettingValue(field, min)} to ${describeSettingValue(field, max)}.`;
}

/**
 * The choices offered beside a number, so the common values are one press away. Every one is inside the
 * protocol's bounds; a value between them can still be typed.
 */
export const SECURITY_SETTING_PRESETS: Readonly<Partial<Record<NumericSecuritySetting, readonly number[]>>> = {
  unlockValidityHours: [1, 8, 24, 72, 168],
  stepUpWindowMinutes: [0, 1, 5, 15],
};

/** The change a person was refused: the field and the value they asked for. */
export interface RefusedChange {
  readonly field: SecuritySettingField;
  readonly value: string | number | boolean;
}

/**
 * The command that makes ONE change at the machine, whole: the daemon's `widenCommand` is the verb (`fy daemon security set`), and
 * the row's own field and the value asked for complete it. Anything after the verb that is placeholder syntax (`<field> <value>`)
 * is dropped, so a person never reads a template they would have to fill in.
 */
export function widenCommandFor(widenCommand: string, change: RefusedChange): string {
  const verb = widenCommand.replace(/\s*<.*$/u, '').trim();
  return `${verb} ${change.field} ${change.value}`;
}

/** The one sentence for a change the caller may not make from here. */
export function widenAtMachineSentence(widenCommand: string, change: RefusedChange): string {
  return `Loosening this can only be done at the machine: run ${widenCommandFor(widenCommand, change)}.`;
}

/** The one sentence for a loosening this device may make, with a passkey proved for it. */
export const WIDEN_WITH_PASSKEY_SENTENCE = 'Raising this asks for your passkey, then takes effect at once.';

/** How many devices a shortened idle period will unpair, or nothing when it unpairs none. */
export function devicesExpiringSentence(count: number): string | null {
  if (count <= 0) return null;
  const devices = count === 1 ? '1 device' : `${count} devices`;
  return `This will unpair ${devices} that ${count === 1 ? 'has' : 'have'} not been used within the new period.`;
}

/** What a machine that could not read its own settings tells the person. */
export const DAMAGED_SETTINGS_SENTENCE =
  'This machine could not read its security settings and is using its strictest reading until they are fixed at the machine.';

export const SECURITY_LOAD_FAILURE =
  'This machine did not answer its security settings. Reload the page, or try again in a moment.';

/** The sentence for a number the person typed that no setting can hold, or `null` when it is fine. */
export function boundsSentence(field: NumericSecuritySetting, draft: string): string | null {
  const bounds = SECURITY_SETTING_BOUNDS[field];
  const value = Number(draft);
  if (draft.trim() !== '' && Number.isInteger(value) && value >= bounds.min && value <= bounds.max) return null;
  return `Enter a whole number from ${bounds.min} to ${bounds.max}.`;
}

/** The new value of a numeric field, or `null` when what was typed is not a value this field can hold. */
export function parseSettingDraft(field: NumericSecuritySetting, draft: string): number | null {
  return boundsSentence(field, draft) === null ? Number(draft) : null;
}

/** The one sentence for a change that did not happen. */
export function securityFailureSentence(reason: unknown, widenCommand: string, change: RefusedChange): string {
  if (reason instanceof FyHttpError) {
    if (reason.code === SECURITY_WIDEN_REFUSED_CODE) return widenAtMachineSentence(widenCommand, change);
    if (reason.code === SETTING_MOVED_CODE) return SETTING_MOVED_SENTENCE;
    if (reason.code === STEP_UP_REQUIRED_CODE)
      return 'This change needs your passkey, and it was not confirmed. Nothing was changed.';
    if (reason.status === 503)
      return 'This machine could not read its security settings, so it cannot change them from here.';
    if (reason.status === 400) return 'This machine does not accept that value. Nothing was changed.';
  }
  return 'The setting was not changed. Try again.';
}
