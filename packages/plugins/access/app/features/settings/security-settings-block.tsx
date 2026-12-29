/**
 * THE SECURITY SETTINGS BLOCK: the six knobs one machine keeps for the unlock, the per-act passkey
 * confirmation, a device key and an unused device (`docs/design/zero-trust.md` B6).
 *
 * ## EVERY SETTING SHOWS ITS VALUE AND ITS BOUNDS
 *
 * The bounds are the protocol's own (`SECURITY_SETTING_BOUNDS`), so the sentence a person reads and the
 * number the machine refuses can never disagree. A number outside them is not sent: the Save button
 * stays off and one sentence says the range.
 *
 * ## A CHANGE THAT WOULD BE REFUSED IS NOT OFFERED
 *
 * Tightening is allowed from a paired device with a passkey confirmation, which the carrier raises by
 * itself when the machine asks. LOOSENING is allowed only at the machine, so when this caller may not
 * (`view.mayWiden`) the loosening direction is switched off and ONE sentence names the command to run
 * there. Nothing is drawn that would only fail on press. The one exception is how long an unlock lasts
 * (`widensWithPasskey`): a device may raise it with a passkey proved for that change, so its Save stays
 * on and one sentence says the passkey will be asked for.
 *
 * ## EVERY FAILURE IS ONE SENTENCE
 *
 * No status, code or error name reaches the screen; see `securityFailureSentence`.
 */

import { Loading } from '@ferretry/app/ui';
import {
  SECURITY_SETTING_BOUNDS,
  type SecuritySettingField,
  type SecuritySettingsPatch,
  type SecuritySettingsView,
  type SecuritySwitchField,
  SETTING_MOVED_CODE,
  SETTING_MOVED_SENTENCE,
  widensSecurity,
  widensWithPasskey,
} from '@ferretry/core-gate/contract';
import { SettingGroup, SettingRow, SettingSaveBar, SettingStatus, Segmented } from '@ferretry/app';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { useQuietRead } from '../../hooks/use-quiet-read.ts';
import { type DaemonConnection, FyHttpError } from '../../shell-grants.ts';
import { AccessTab, LabelledSwitch, Notice, StateBlock } from './access-kit.tsx';
import {
  boundsLabel,
  boundsSentence,
  changeSecuritySettings,
  DAMAGED_SETTINGS_SENTENCE,
  describeSettingValue,
  devicesExpiringSentence,
  fetchSecuritySettings,
  type NumericSecuritySetting,
  parseSettingDraft,
  SECURITY_LOAD_FAILURE,
  SECURITY_SETTING_COPY,
  SECURITY_SETTING_PRESETS,
  type SecuritySettingsClient,
  ALWAYS_ASK_LINES,
  securityFailureSentence,
  WIDEN_WITH_PASSKEY_SENTENCE,
  widenAtMachineSentence,
} from '../../lib/security-settings-client.ts';

type SecuritySettingsClientFactory = (connection: DaemonConnection) => Promise<SecuritySettingsClient>;

/**
 * Two groups, because they save differently: the switch takes effect NOW; the numbers are one form with ONE Save bar.
 * The numbers follow the order the design lists them in. The time one passkey covers is ALWAYS shown (owner order, point
 * 170): it governs every act that asks for a passkey, whether or not the machine asks per act.
 */
const SWITCH_FIELDS = ['stepUpOnActions'] as const satisfies readonly SecuritySwitchField[];
const NUMBER_FIELDS: readonly NumericSecuritySetting[] = [
  'stepUpWindowMinutes',
  'unlockValidityHours',
  'deviceKeyRotationDays',
  'idleExpiryDays',
];

interface NumberRowProps {
  readonly field: NumericSecuritySetting;
  readonly view: SecuritySettingsView;
  /** What is typed but not saved; `undefined` while the input shows the saved value. */
  readonly draft: string | undefined;
  readonly busy: boolean;
  readonly onDraft: (draft: string) => void;
}

/** What one typed number comes to: changed or not, the number it parses to, and the sentence that stops or qualifies it. */
function judgeNumber(field: NumericSecuritySetting, view: SecuritySettingsView, draft: string | undefined) {
  const current = view.settings[field];
  const dirty = draft !== undefined && draft !== String(current);
  const parsed = draft === undefined ? null : parseSettingDraft(field, draft);
  const outOfBounds = dirty && draft !== undefined ? boundsSentence(field, draft) : null;
  // A change that widens (loosens) security is held at the machine unless it can ride a passkey.
  const widens = parsed !== null && widensSecurity(field, current, parsed) && !view.mayWiden;
  const withPasskey = widens && widensWithPasskey(field);
  const blocked = widens && !withPasskey;
  const note =
    outOfBounds ??
    (blocked && parsed !== null
      ? widenAtMachineSentence(view.widenCommand, { field, value: parsed })
      : withPasskey
        ? WIDEN_WITH_PASSKEY_SENTENCE
        : null);
  return { current, dirty, parsed, outOfBounds, withPasskey, blocked, note };
}

/** The id the "other value" segment carries when what is typed is not one of the common choices. */
const CUSTOM_CHOICE = 'custom';

/**
 * A number with its common choices: a `Segmented` for the presets, a number box and its unit. It is a FIELD of the Limits form: a
 * preset only fills the box, and the form's one Save bar sends what changed. The saved value, the bounds and any limit sit under the row.
 */
function NumberRow({ field, view, draft, busy, onDraft }: NumberRowProps) {
  const inputId = useId();
  const noteId = useId();
  const copy = SECURITY_SETTING_COPY[field];
  const bounds = SECURITY_SETTING_BOUNDS[field];
  const { current, outOfBounds, blocked, note } = judgeNumber(field, view, draft);
  const shown = draft ?? String(current);
  const presets = SECURITY_SETTING_PRESETS[field] ?? [];
  const onPreset = presets.some(value => String(value) === shown);
  return (
    <SettingRow
      name={copy.label}
      hint={copy.explanation}
      wide
      dataAttributes={{ 'data-security-setting': field }}
      control={() => (
        <div className="fy-acc-number">
          {presets.length === 0 ? null : (
            <Segmented
              label={`${copy.label}: common choices`}
              value={onPreset ? shown : CUSTOM_CHOICE}
              disabled={busy}
              options={[
                ...presets.map(value => ({
                  id: String(value),
                  label:
                    field === 'stepUpWindowMinutes' && value === 0 ? 'Always ask' : describeSettingValue(field, value),
                })),
                ...(onPreset ? [] : [{ id: CUSTOM_CHOICE, label: 'Other' }]),
              ]}
              onChange={next => {
                if (next !== CUSTOM_CHOICE) onDraft(next);
              }}
            />
          )}
          <input
            id={inputId}
            type="number"
            inputMode="numeric"
            min={bounds.min}
            max={bounds.max}
            step={1}
            value={shown}
            disabled={busy}
            aria-label={copy.label}
            aria-describedby={note === null ? undefined : noteId}
            aria-invalid={outOfBounds === null ? undefined : true}
            data-security-input={field}
            onChange={event => onDraft(event.currentTarget.value)}
            className="kt-input !min-h-[44px] !w-24 min-w-0"
          />
          <span className="text-meta text-muted" aria-hidden="true">
            {copy.unit?.many}
          </span>
        </div>
      )}
    >
      <div className="fy-acc-body">
        <p className="fy-acc-fine">
          Now{' '}
          <span className="font-semibold text-fg" data-security-value={field}>
            {describeSettingValue(field, current)}
          </span>
          {' · '}
          <span data-security-bounds={field}>{boundsLabel(field)}</span>
        </p>
        {field === 'stepUpWindowMinutes' ? (
          <div className="fy-acc-fine" data-security-always-ask="">
            <p>These always ask for a passkey, whatever this says:</p>
            <ul className="list-disc pl-5">
              {ALWAYS_ASK_LINES.map(line => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          </div>
        ) : null}
        {note === null ? null : (
          <Notice
            tone={outOfBounds === null ? 'info' : 'err'}
            id={noteId}
            marks={{
              'data-security-note-kind': outOfBounds === null ? (blocked ? 'at-machine' : 'passkey') : 'bounds',
              'data-security-note': field,
            }}
          >
            {note}
          </Notice>
        )}
      </div>
    </SettingRow>
  );
}

/** The sentence a switch row shows under itself: it is now on or off, or why it did not change. */
interface SwitchStatus {
  readonly tone: 'ok' | 'err';
  readonly text: string;
}

interface SwitchRowProps {
  readonly field: SecuritySwitchField;
  readonly view: SecuritySettingsView;
  readonly busy: boolean;
  /** What the last change to THIS switch came to, said in its own row (never elsewhere on the page). */
  readonly status: SwitchStatus | null;
  readonly onSave: (value: boolean) => void;
}

/** A switch. Turning it on tightens; turning it off loosens, so it is dead without `mayWiden`. */
function SwitchRow({ field, view, busy, status, onSave }: SwitchRowProps) {
  const copy = SECURITY_SETTING_COPY[field];
  const on = view.settings[field];
  const dead = on && !view.mayWiden;
  return (
    <SettingRow
      name={copy.label}
      hint={copy.explanation}
      dataAttributes={{ 'data-security-setting': field }}
      control={() => (
        <>
          <span className="text-ui text-fg" data-security-value={field}>
            {on ? 'On' : 'Off'}
          </span>
          <LabelledSwitch
            label={on ? 'On' : 'Off'}
            showLabel={false}
            accessibleName={`${copy.label}${dead ? `. ${widenAtMachineSentence(view.widenCommand, { field, value: false })}` : ''}`}
            checked={on}
            disabled={busy || dead}
            onChange={next => onSave(next)}
            marks={{ 'data-security-switch': field }}
          />
        </>
      )}
    >
      {dead ? (
        <div className="fy-acc-body">
          <Notice tone="info" marks={{ 'data-security-note': field }}>
            {widenAtMachineSentence(view.widenCommand, { field, value: false })}
          </Notice>
        </div>
      ) : null}
      {status === null ? null : (
        <SettingStatus
          tone={status.tone}
          marks={status.tone === 'err' ? { 'data-security-failure-settings': '' } : { 'data-security-notice': '' }}
        >
          {status.text}
        </SettingStatus>
      )}
    </SettingRow>
  );
}

type Loaded =
  | { readonly kind: 'loading' }
  | { readonly kind: 'failed' }
  | { readonly kind: 'ready'; readonly client: SecuritySettingsClient; readonly view: SecuritySettingsView };

export interface SecuritySettingsBlockProps {
  readonly connection: DaemonConnection;
  readonly createClient: SecuritySettingsClientFactory;
}

/** The live block for one machine. Reads once, never polls, and sends only the field that changed. */
export function SecuritySettingsBlock({ connection, createClient }: SecuritySettingsBlockProps) {
  const [drafts, setDrafts] = useState<Readonly<Partial<Record<NumericSecuritySetting, string>>>>({});
  const [busy, setBusy] = useState(false);
  /** What the last instant switch change came to, kept with the switch it belongs to so its own row can say it. */
  const [switchStatus, setSwitchStatus] = useState<(SwitchStatus & { readonly field: SecuritySwitchField }) | null>(
    null,
  );
  const [notice, setNotice] = useState<string | null>(null);
  const [formFailure, setFormFailure] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  // Read on the triggers it always was, BEHIND what stands: typed numbers, notes and the shown values are kept while the
  // machine is asked again (another machine gets a fresh block: the caller keys it on its daemon id).
  const read = useCallback(async () => {
    const client = await createClient(connection);
    return { client, view: await fetchSecuritySettings(client) };
  }, [connection, createClient]);
  // The page sends only the value a person typed, never the one they saw, so a typed number over a value that moved
  // elsewhere would be written blindly. A quiet answer that brings another value for a field with a typed number drops
  // THAT number and says so, as the refusal of a save does; a re-read with the same value changes nothing, and the page's
  // own save never trips it: EVERY answer that lands (a read, a save's answer, the re-read after a refusal) goes through
  // this one compare, and a save only exempts the fields it sent, from the moment it starts until its answer or refusal is in.
  const seen = useRef<SecuritySettingsView | undefined>(undefined);
  const out = useRef<readonly SecuritySettingField[]>([]);
  const draftsNow = useRef(drafts);
  draftsNow.current = drafts;
  const answered = useCallback((answer: { readonly view: SecuritySettingsView }) => {
    const before = seen.current;
    seen.current = answer.view;
    if (before === undefined) return;
    const differs = (field: SecuritySettingField): boolean =>
      !out.current.includes(field) && before.settings[field] !== answer.view.settings[field];
    const changedElsewhere = (Object.keys(answer.view.settings) as SecuritySettingField[]).some(differs);
    if (changedElsewhere) {
      // What the last save said ("now on") is about a value that has since changed.
      setSwitchStatus(null);
      setNotice(null);
      setSaved(false);
    }
    const moved = (Object.keys(draftsNow.current) as NumericSecuritySetting[]).filter(
      field => draftsNow.current[field] !== undefined && differs(field),
    );
    if (moved.length === 0) return;
    setDrafts(current =>
      Object.fromEntries(Object.entries(current).filter(([key]) => !moved.includes(key as NumericSecuritySetting))),
    );
    setFormFailure(SETTING_MOVED_SENTENCE);
    setSaved(false);
  }, []);
  const page = useQuietRead(String(connection.daemonId), read, answered);
  const { begin, commit } = page;
  // A machine that locked itself takes what was typed here with it: the page is a loader until it is unlocked and read.
  const locked = page.locked;
  useEffect(() => {
    if (!locked) return;
    setDrafts({});
    setFormFailure(null);
  }, [locked]);
  const loaded: Loaded =
    page.state.kind === 'ready'
      ? { kind: 'ready', client: page.state.value.client, view: page.state.value.view }
      : page.state.kind === 'failed'
        ? { kind: 'failed' }
        : { kind: 'loading' };

  if (loaded.kind === 'loading')
    return (
      <Loading
        kind="page"
        label="Reading this machine’s security settings…"
        marks={{ 'data-security-settings-state': 'loading' }}
      />
    );
  if (loaded.kind !== 'ready')
    return (
      <StateBlock
        title="Security settings"
        label="Security settings"
        marks={{ 'data-security-settings-state': loaded.kind }}
      >
        <p className="fy-acc-fine">{SECURITY_LOAD_FAILURE}</p>
      </StateBlock>
    );

  const { client, view } = loaded;

  /** Sends one patch (a switch's one field, or every changed number of the form) and says what the machine now holds. */
  const save = async (
    patch: SecuritySettingsPatch,
    fields: readonly SecuritySettingField[],
    from: 'switch' | 'form',
  ): Promise<void> => {
    const ticket = begin();
    // What the machine held when this save started: a refusal compares the fields it sent against it, once.
    const began = seen.current;
    out.current = [...out.current, ...fields];
    const release = (): void => {
      const rest = [...out.current];
      for (const field of fields) rest.splice(rest.indexOf(field), 1);
      out.current = rest;
    };
    setBusy(true);
    setSwitchStatus(null);
    setFormFailure(null);
    setNotice(null);
    setSaved(false);
    try {
      const change = await changeSecuritySettings(client, patch);
      answered({ view: change.view });
      release();
      commit(ticket, { client, view: change.view });
      setDrafts(current =>
        Object.fromEntries(Object.entries(current).filter(([key]) => !fields.includes(key as SecuritySettingField))),
      );
      const now = (field: SecuritySettingField): string => {
        const value = change.view.settings[field];
        return typeof value === 'boolean'
          ? value
            ? 'on'
            : 'off'
          : describeSettingValue(field as NumericSecuritySetting, value);
      };
      const sentence = [
        ...fields.map(field => `${SECURITY_SETTING_COPY[field].label}: now ${now(field)}.`),
        devicesExpiringSentence(change.devicesExpiring),
      ]
        .filter((sentence): sentence is string => sentence !== null)
        .join(' ');
      if (from === 'switch') setSwitchStatus({ field: fields[0] as SecuritySwitchField, tone: 'ok', text: sentence });
      else setNotice(sentence);
      if (from === 'form') setSaved(true);
    } catch (reason) {
      release();
      const field = fields[0] ?? 'unlockOnOpen';
      const asked = (patch as Readonly<Record<string, string | number | boolean>>)[field];
      const sentence = securityFailureSentence(reason, view.widenCommand, { field, value: asked ?? '' });
      if (from === 'form') setFormFailure(sentence);
      else setSwitchStatus({ field: field as SecuritySwitchField, tone: 'err', text: sentence });
      // The fields this save sent were exempt from the compare while it was out, so a read that brought a value moved
      // elsewhere meanwhile was taken in silently: whatever the reason it was refused for, compare them once, now.
      const now = seen.current;
      const movedUnderneath =
        began === undefined || now === undefined
          ? []
          : fields.filter(
              sent =>
                draftsNow.current[sent as NumericSecuritySetting] !== undefined &&
                began.settings[sent] !== now.settings[sent] &&
                now.settings[sent] !== (patch as Readonly<Record<string, unknown>>)[sent],
            );
      if (movedUnderneath.length > 0) {
        setDrafts(current =>
          Object.fromEntries(
            Object.entries(current).filter(([key]) => !movedUnderneath.includes(key as SecuritySettingField)),
          ),
        );
        setFormFailure(SETTING_MOVED_SENTENCE);
      }
      // The setting changed: read it again, so the page shows what holds before Save is pressed.
      if (reason instanceof FyHttpError && reason.code === SETTING_MOVED_CODE) {
        const again = begin();
        await fetchSecuritySettings(client).then(
          fresh => {
            answered({ view: fresh });
            // The compare clears what an earlier answer said about a value; the refusal of THIS switch is still true.
            if (from === 'switch')
              setSwitchStatus({ field: field as SecuritySwitchField, tone: 'err', text: sentence });
            commit(again, { client, view: fresh }, false);
            setDrafts(current =>
              Object.fromEntries(
                Object.entries(current).filter(([key]) => !fields.includes(key as SecuritySettingField)),
              ),
            );
          },
          () => undefined,
        );
      }
    }
    setBusy(false);
  };

  // The Limits form: what is typed, judged field by field; Save sends every changed number as ONE patch and stays off while any is refused.
  const judged = NUMBER_FIELDS.map(field => ({ field, ...judgeNumber(field, view, drafts[field]) }));
  const changed = judged.filter(row => row.dirty);
  const formBlocked = changed.some(row => row.parsed === null || row.blocked || row.outOfBounds !== null);
  const formPatch = Object.fromEntries(
    changed.flatMap(row => (row.parsed === null ? [] : [[row.field, row.parsed]])),
  ) as SecuritySettingsPatch;

  return (
    <AccessTab name="security-settings">
      <div data-security-settings="">
        <SettingGroup label="Prompts" saves="now">
          {view.source === 'damaged' ? (
            <li className="min-w-0">
              <Notice tone="err" role="alert" marks={{ 'data-security-damaged': '' }}>
                {DAMAGED_SETTINGS_SENTENCE}
              </Notice>
            </li>
          ) : null}
          {SWITCH_FIELDS.map(field => (
            <SwitchRow
              key={field}
              field={field}
              view={view}
              busy={busy}
              status={switchStatus?.field === field ? switchStatus : null}
              onSave={value => void save({ [field]: value }, [field], 'switch')}
            />
          ))}
        </SettingGroup>
        <SettingGroup
          label="Limits"
          saves="on-save"
          foot={
            <SettingSaveBar
              dirty={changed.length > 0}
              saving={busy}
              saved={saved}
              error={formFailure}
              blocked={formBlocked}
              saveLabel="Save limits"
              saveMarks={{ 'data-security-save': 'form' }}
              onSave={() =>
                void save(
                  formPatch,
                  changed.map(row => row.field),
                  'form',
                )
              }
              onDiscard={() => {
                setDrafts({});
                setFormFailure(null);
                setSaved(false);
              }}
            />
          }
        >
          {NUMBER_FIELDS.map(field => (
            <NumberRow
              key={field}
              field={field}
              view={view}
              draft={drafts[field]}
              busy={busy}
              onDraft={draft => {
                setSaved(false);
                setDrafts(current => ({ ...current, [field]: draft }));
              }}
            />
          ))}
        </SettingGroup>
        {notice === null ? null : (
          <Notice tone="info" role="status" marks={{ 'data-security-notice': '' }}>
            {notice}
          </Notice>
        )}
      </div>
    </AccessTab>
  );
}
