/** Settings › Budgets: what each login may spend per day and week, written to usage.yaml with its etag. */
import { SettingGroup, SettingRow, SettingSaveBar, viewerZoneLabel } from '@ferretry/app';
import { Button, cn, Loading } from '@ferretry/app/ui';
import {
  type LoginBudget,
  type LoginBudgetLevel,
  type LoginBudgetPeriodView,
  LoginListSchema,
} from '@ferretry/plugin-logins/contract';
import { readConfigText, setConfigKey } from '@ferretry/std/yaml';
import { useRef, useState } from 'react';
import { z } from 'zod';
import { BudgetsViewSchema, usdWords } from '../../../contract/index.ts';
import { useRead } from '@ferretry/app';
import { DaemonCallError, type DaemonConnection, type UsageClient } from '../../shell.ts';

const USAGE_FILE = 'usage.yaml';
const PERIODS = { daily: '$/day', weekly: '$/week' } as const;
type Period = keyof typeof PERIODS;
type Levels = { readonly trigger?: number; readonly hard?: number };
export type BudgetLimits = Partial<Record<Period, Levels>>;
type DraftKey = 'dailyTrigger' | 'dailyHard' | 'weeklyTrigger' | 'weeklyHard';
type Draft = Record<DraftKey, string>;

const zoneWords = (zone: string): string => {
  const label = viewerZoneLabel({ timeZone: zone });
  return label === '' || label === zone ? zone : `${label}, ${zone}`;
};

// ── The meter: spend against the trigger and hard marks, on a bar with 20% headroom.
const resetWords = (resetsAt: string, zone: string): string =>
  `resets ${new Intl.DateTimeFormat('en-US', {
    timeZone: zone,
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  })
    .format(Date.parse(resetsAt))
    .replace(/ 00:00$/u, '')}`;

interface MeterRow {
  readonly label: string;
  readonly words: string;
  readonly fill: number;
  readonly trigger: number | null;
  readonly hard: number | null;
  readonly level: LoginBudgetLevel;
}
const meterRows = (budget: LoginBudget): readonly MeterRow[] =>
  (Object.keys(PERIODS) as Period[]).flatMap(period => {
    const view: LoginBudgetPeriodView | undefined = budget[period];
    if (view === undefined) return [];
    const scale = Math.max(view.trigger ?? 0, view.hard ?? 0) * 1.2;
    const percent = (amount: number): number => Math.min(100, Math.round((amount / scale) * 100));
    const of = view.trigger === undefined ? `of ${usdWords(view.hard as number)} hard` : `of ${usdWords(view.trigger)}`;
    return [
      {
        label: PERIODS[period],
        words: `${usdWords(view.spentUsd)} ${of} · ${resetWords(view.resetsAt, budget.timeZone)}`,
        fill: percent(view.spentUsd),
        trigger: view.trigger === undefined ? null : percent(view.trigger),
        hard: view.hard === undefined ? null : percent(view.hard),
        level: view.level,
      },
    ];
  });

const scopeNote = (budget: LoginBudget, machineName: string): string =>
  [
    `Spent on ${machineName} only`,
    ...(budget.unpriced > 0
      ? [`${budget.unpriced} ${budget.unpriced === 1 ? 'request' : 'requests'} without a price`]
      : []),
    ...(budget.measured ? [] : ['Counting…']),
    ...(budget.partial === true ? ['may be low: a transcript is too large to read in full'] : []),
  ].join(' · ');

export function BudgetMeter({ budget, machineName }: { readonly budget: LoginBudget; readonly machineName: string }) {
  return (
    <div className="fy-meter flex flex-col gap-1" data-credential-budget="">
      {meterRows(budget).map(row => (
        <div key={row.label} className="fy-meter-row flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-meta">
          <span className="w-12 shrink-0 whitespace-nowrap text-muted">{row.label}</span>
          <span
            role="img"
            aria-label={row.words}
            className="fy-meter-bar relative order-last h-1.5 min-w-0 flex-1 basis-full rounded-full bg-surface-2"
            data-budget-bar={row.label}
          >
            <span
              className={cn(
                'absolute inset-y-0 left-0 rounded-full',
                row.level === 'over_hard' ? 'bg-err' : row.level === 'over_trigger' ? 'bg-warn' : 'bg-accent',
              )}
              style={{ width: `${row.fill}%` }}
            />
            {row.trigger === null ? null : (
              <span
                data-budget-trigger=""
                className="absolute -inset-y-0.5 w-0.5 -translate-x-1/2 rounded-full bg-warn ring-1 ring-surface"
                style={{ left: `${row.trigger}%` }}
              />
            )}
            {row.hard === null ? null : (
              <span
                data-budget-hard=""
                className="absolute -inset-y-1 w-1 -translate-x-1/2 rounded-full bg-err ring-1 ring-surface"
                style={{ left: `${row.hard}%` }}
              />
            )}
          </span>
          <span className="fy-meter-words min-w-0 flex-1 basis-0 text-right text-muted">{row.words}</span>
        </div>
      ))}
      <p className="m-0 text-meta leading-base text-muted" data-budget-scope="">
        {scopeNote(budget, machineName)}
      </p>
    </div>
  );
}

// ── The draft: four text fields ⇄ limits.
const KEYS: Record<Period, readonly [DraftKey, DraftKey]> = {
  daily: ['dailyTrigger', 'dailyHard'],
  weekly: ['weeklyTrigger', 'weeklyHard'],
};
const text = (amount: number | undefined): string => (amount === undefined ? '' : String(amount));
const draftOf = (budget: LoginBudget | undefined): Draft => ({
  dailyTrigger: text(budget?.daily?.trigger),
  dailyHard: text(budget?.daily?.hard),
  weeklyTrigger: text(budget?.weekly?.trigger),
  weeklyHard: text(budget?.weekly?.hard),
});
/** Dollars above 0 (a leading `$` is fine); `undefined` when empty, NaN when it is not that. */
const amount = (input: string): number | undefined => {
  const trimmed = input.trim().replace(/^\$/u, '');
  if (trimmed === '') return undefined;
  const value = Number(trimmed);
  return Number.isFinite(value) && value > 0 ? value : Number.NaN;
};
const levels = (draft: Draft, period: Period): Levels => {
  const [trigger, hard] = KEYS[period].map(key => amount(draft[key]));
  return { ...(trigger === undefined ? {} : { trigger }), ...(hard === undefined ? {} : { hard }) };
};
const problemOf = (draft: Draft): string | null => {
  for (const period of Object.keys(PERIODS) as Period[]) {
    const { trigger, hard } = levels(draft, period);
    if (Number.isNaN(trigger) || Number.isNaN(hard)) return 'Give every limit as dollars above 0, like 40 or 12.50.';
    if (trigger !== undefined && hard !== undefined && hard < trigger)
      return `The ${period} hard limit must not be below its trigger.`;
  }
  return null;
};
const limitsOf = (draft: Draft): BudgetLimits | undefined => {
  const limits: BudgetLimits = {};
  for (const period of Object.keys(PERIODS) as Period[]) {
    const set = levels(draft, period);
    if (Object.keys(set).length > 0) limits[period] = set;
  }
  return Object.keys(limits).length === 0 ? undefined : limits;
};

const zoneNote = (budget: LoginBudget | undefined, device: string): string =>
  budget === undefined
    ? `Days reset at midnight, weeks on Monday — counted in your zone (${zoneWords(device)}) once you save; it is written to usage.yaml.`
    : budget.timeZoneSet
      ? `Days reset at midnight, weeks on Monday, in ${budget.timeZone} (written in usage.yaml).`
      : `Days reset at midnight, weeks on Monday, in ${budget.timeZone} — this machine’s own zone. Saving here writes yours (${zoneWords(device)}).`;

// ── The file: usage.yaml is edited as text, key by key, so comments survive.
const edit = (source: string, key: string, value: unknown): string | null => {
  try {
    return setConfigKey(source, key, value);
  } catch {
    return null;
  }
};
const mapping = (source: string): Record<string, unknown> | null => {
  const read = readConfigText(source);
  const value = read.ok ? read.read.value : null;
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null;
};
/** The zone the machine counts days in: `null` when the file is not a mapping, `undefined` when it names none. */
export const readMachineTimeZone = (source: string): string | undefined | null => {
  const zone = mapping(source)?.timeZone;
  return mapping(source) === null ? null : typeof zone === 'string' && zone !== '' ? zone : undefined;
};
export const withMachineTimeZone = (source: string, zone: string): string | null => edit(source, 'timeZone', zone);

/** `usage.yaml` with this login's budget set (or removed); `null` when the file is not a mapping or cannot be edited. */
export const withLoginBudget = (source: string, login: string, limits: BudgetLimits | undefined): string | null => {
  const file = mapping(source);
  if (file === null) return null;
  const budgets =
    typeof file.budgets === 'object' && file.budgets !== null ? (file.budgets as Record<string, unknown>) : {};
  const { [login]: _removed, ...others } = budgets;
  const next = limits === undefined ? others : { ...others, [login]: limits };
  return edit(source, 'budgets', Object.keys(next).length === 0 ? undefined : next);
};

const Name = z.string().min(1);
const FileViewSchema = z.looseObject({ text: z.string(), etag: Name });
const PutResultSchema = z.looseObject({
  etag: Name,
  outcome: z.enum(['applied', 'pending']),
  pending: z.looseObject({ changes: z.array(Name).min(1) }).optional(),
});
const ConfirmSchema = z.looseObject({ confirmed: z.boolean() });

const reasonOf = (cause: unknown): string =>
  (cause instanceof Error ? cause.message.trim() : '') || 'This machine did not answer.';

interface Held {
  readonly etag: string;
  readonly changes: readonly string[];
}
interface Save {
  readonly status: 'idle' | 'saving' | 'applied' | 'pending' | 'invalid' | 'conflict' | 'failed';
  readonly sentence?: string;
  /** A write the machine holds until its owner confirms it. */
  readonly held?: Held;
}
const IDLE: Save = { status: 'idle' };

function PeriodRow({
  period,
  legend,
  hint,
  draft,
  disabled,
  onField,
}: {
  readonly period: Period;
  readonly legend: string;
  readonly hint: string;
  readonly draft: Draft;
  readonly disabled: boolean;
  readonly onField: (key: DraftKey, value: string) => void;
}) {
  return (
    <SettingRow
      name={legend}
      hint={hint}
      wide
      dataAttributes={{ 'data-budget-period': period, 'data-usage-stack': '' }}
      control={() => (
        <span className="fy-usage-budget-fields">
          {KEYS[period].map((key, index) => {
            const label = index === 0 ? 'Trigger' : 'Hard limit';
            return (
              <label key={key} className="flex min-w-0 flex-col gap-1">
                <span className="text-meta text-muted">{label}</span>
                <input
                  className="kt-input w-full min-w-0"
                  type="text"
                  inputMode="decimal"
                  autoComplete="off"
                  spellCheck={false}
                  aria-label={`${legend} ${label}, in dollars`}
                  placeholder="none"
                  disabled={disabled}
                  value={draft[key]}
                  data-budget-input={key}
                  onChange={event => onField(key, event.target.value)}
                />
              </label>
            );
          })}
        </span>
      )}
    />
  );
}

const note = 'flex min-w-0 flex-col gap-1 px-panel py-3';

function BudgetEditor({
  login,
  budget,
  label,
  machineName,
  client,
  onChanged,
  deviceTimeZone,
}: {
  readonly login: string;
  readonly budget: LoginBudget | undefined;
  readonly label: string;
  readonly machineName: string;
  readonly client: UsageClient;
  readonly onChanged: () => unknown;
  readonly deviceTimeZone: string;
}) {
  const [draft, setDraft] = useState<Draft | null>(null);
  const [save, setSave] = useState<Save>(IDLE);
  const [confirming, setConfirming] = useState<'idle' | 'busy' | { readonly failed: string }>('idle');
  const confirmRunning = useRef(false);
  const current = draft ?? draftOf(budget);
  const problem = problemOf(current);
  const next = limitsOf(current);
  const changed =
    JSON.stringify(next ?? null) !== JSON.stringify(budget === undefined ? null : (limitsOf(draftOf(budget)) ?? null));
  const saving = save.status === 'saving';
  const level = budget?.level;
  const stopped =
    level === 'over_hard'
      ? { label: 'Hard limit — ferrets stopped', cls: 'text-err' }
      : level === 'over_trigger'
        ? { label: 'Over budget — not routing', cls: 'text-warn' }
        : null;
  const reset = (): void => {
    setSave(IDLE);
    setConfirming('idle');
  };

  const saveBudget = async (): Promise<void> => {
    if (problem !== null || !changed || saving) return;
    setSave({ status: 'saving' });
    const fail = (sentence: string): void => setSave({ status: 'failed', sentence });
    try {
      const file = FileViewSchema.parse(await client.call('GET /v1/config/file', { query: { path: USAGE_FILE } }));
      const zone = readMachineTimeZone(file.text);
      if (zone === null) return fail(`${USAGE_FILE} does not parse; fix it by hand first.`);
      const zoned = zone === undefined ? withMachineTimeZone(file.text, deviceTimeZone) : file.text;
      const body = zoned === null ? null : withLoginBudget(zoned, login, next);
      if (body === null) return fail(`${USAGE_FILE} could not be edited; fix it by hand first.`);
      const put = PutResultSchema.parse(
        await client.call('PUT /v1/config/file', { body: { path: USAGE_FILE, text: body, etag: file.etag } }),
      );
      const held: Held | undefined =
        put.outcome === 'pending'
          ? { etag: put.etag, changes: put.pending?.changes ?? [`${USAGE_FILE} loosens what this login may spend`] }
          : undefined;
      try {
        if (held === undefined) {
          setSave({ status: 'applied' });
          setDraft(null);
        } else setSave({ status: 'pending', held });
        await onChanged();
      } catch (cause) {
        setSave({ status: 'failed', sentence: reasonOf(cause), ...(held === undefined ? {} : { held }) });
      }
    } catch (cause) {
      const code = cause instanceof DaemonCallError ? cause.code : undefined;
      if (code === 'config_conflict') setSave({ status: 'conflict' });
      else setSave({ status: code === 'config_invalid' ? 'invalid' : 'failed', sentence: reasonOf(cause) });
    }
  };

  const held = save.held;
  const confirm = async (): Promise<void> => {
    if (held === undefined || confirmRunning.current) return;
    confirmRunning.current = true;
    setConfirming('busy');
    try {
      const sentence = await client
        .call('POST /v1/config/confirm', { body: { path: USAGE_FILE, etag: held.etag } })
        .then(
          answer =>
            ConfirmSchema.parse(answer).confirmed
              ? null
              : 'That edit is no longer the one waiting — the file changed since. Review it again before confirming.',
          reasonOf,
        );
      if (sentence !== null) return setConfirming({ failed: sentence });
      setConfirming('idle');
      if (save.status === 'pending') {
        setSave({ status: 'applied' });
        setDraft(null);
      } else setSave({ ...save, held: undefined });
      await onChanged();
    } finally {
      confirmRunning.current = false;
    }
  };

  const setField = (key: DraftKey, value: string): void => {
    setDraft({ ...current, [key]: value });
    reset();
  };
  const alert = (cls: string, mark: string, words: string, attr = 'data-budget-save') => (
    <p role="alert" className={`m-0 text-cell leading-base ${cls}`} {...{ [attr]: mark }}>
      {words}
    </p>
  );
  return (
    <div className="min-w-0" data-budget-editor={login}>
      <SettingGroup
        label={label}
        saves="on-save"
        foot={
          <SettingSaveBar
            dirty={changed && save.status !== 'pending'}
            saving={saving}
            saved={save.status === 'applied' && !changed}
            blocked={problem !== null}
            saveLabel={changed && next === undefined ? 'Remove budget' : 'Save budget'}
            discardLabel="Undo"
            savedWords="In effect"
            saveMarks={{ 'data-change-submit': '' }}
            discardMarks={{ 'data-budget-undo': '' }}
            wordsMarks={save.status === 'applied' && !changed ? { 'data-budget-save': 'applied' } : {}}
            onSave={() => void saveBudget()}
            onDiscard={() => {
              setDraft(null);
              reset();
            }}
          />
        }
      >
        {stopped === null && budget === undefined ? null : (
          <li className="flex min-w-0 flex-col gap-2 px-panel py-3">
            {stopped === null ? null : (
              <p
                role="status"
                className={`m-0 text-cell font-semibold leading-base ${stopped.cls}`}
                data-budget-held=""
              >
                {stopped.label}
              </p>
            )}
            {budget === undefined ? null : <BudgetMeter budget={budget} machineName={machineName} />}
          </li>
        )}
        <PeriodRow
          period="daily"
          legend="Daily"
          hint="Dollars spent per day"
          draft={current}
          disabled={saving}
          onField={setField}
        />
        <PeriodRow
          period="weekly"
          legend="Weekly"
          hint="Dollars spent per week"
          draft={current}
          disabled={saving}
          onField={setField}
        />
        <li className={note}>
          <p className="m-0 text-meta leading-base text-muted" data-budget-hint="">
            Dollars, above 0. Leave a field empty for no limit; the hard limit is never below the trigger.
          </p>
          <p className="m-0 text-meta leading-base text-muted" data-budget-zone="">
            {zoneNote(budget, deviceTimeZone)}
          </p>
        </li>
        {problem !== null || ['invalid', 'conflict', 'failed'].includes(save.status) ? (
          <li className={note}>
            {problem === null ? null : alert('text-err', '', problem, 'data-budget-problem')}
            {save.status === 'invalid' ? alert('text-err', 'invalid', save.sentence ?? '') : null}
            {save.status === 'conflict'
              ? alert(
                  'text-warn',
                  'conflict',
                  'The budgets file changed on the machine while it was being saved, so nothing was. Try again.',
                )
              : null}
            {save.status === 'failed'
              ? alert(
                  'text-err',
                  'failed',
                  `${held === undefined ? 'Nothing was saved.' : 'The budget was not saved.'} ${save.sentence}`,
                )
              : null}
          </li>
        ) : null}
        {held === undefined ? null : (
          <li role="status" className="flex min-w-0 flex-col gap-2 bg-warn-bg px-panel py-3" data-budget-save="pending">
            <span className="text-ui leading-base text-fg">
              {save.status === 'pending' ? 'Saved' : 'Written'} — waiting for your confirmation:{' '}
              {held.changes.join('; ')}
            </span>
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="primary"
                className="min-h-[44px]"
                data-budget-confirm=""
                busy={confirming === 'busy'}
                busyLabel="Confirming…"
                onClick={() => void confirm()}
              >
                Confirm
              </Button>
              {typeof confirming === 'object' ? (
                <span
                  role="alert"
                  className="min-w-0 break-words text-cell leading-base text-err"
                  data-budget-confirm-failed=""
                >
                  {confirming.failed}
                </span>
              ) : null}
            </div>
          </li>
        )}
      </SettingGroup>
    </div>
  );
}

export function BudgetsSettings({
  connection,
  client,
  deviceTimeZone = Intl.DateTimeFormat().resolvedOptions().timeZone,
}: {
  readonly connection: DaemonConnection;
  readonly client: UsageClient;
  readonly deviceTimeZone?: string;
}) {
  const read = useRead(
    async () => ({
      logins: LoginListSchema.parse(await client.call('GET /v1/logins')),
      standing: BudgetsViewSchema.parse(await client.call('GET /v1/usage/budgets')),
    }),
    [client, connection.daemonId],
  );
  const { error } = read;
  // A read that failed after a save must not show the budget from before it as the one in effect.
  const value = error === undefined ? read.value : undefined;
  return (
    <section
      className="fy-usage-settings flex min-w-0 flex-col gap-8"
      aria-label="Budgets"
      data-budgets-daemon={connection.daemonId}
    >
      <p className="m-0 text-cell leading-base text-muted">
        A cap on what each login may spend here. Past its trigger nothing new starts on the login; past its hard limit
        its ferrets are stopped.
      </p>
      {value === undefined && error === undefined ? <Loading kind="bar" label="Reading budgets…" /> : null}
      {error !== undefined ? (
        <p role="alert" className="m-0 text-cell text-err" data-budgets-failed="">
          Budgets could not load:{' '}
          {error instanceof Error && error.message.trim() !== ''
            ? error.message
            : 'The daemon did not answer this request.'}
        </p>
      ) : null}
      {value !== undefined && value.logins.logins.length === 0 ? (
        <p className="m-0 text-cell text-muted" data-budgets-empty="">
          No logins yet, so nothing to cap.
        </p>
      ) : null}
      {value === undefined || value.logins.logins.length === 0 ? null : (
        <div className="grid min-w-0 grid-cols-1 gap-8">
          {value.logins.logins.map(login => (
            <div key={login.id} className="min-w-0" data-budgets-login={login.id}>
              <BudgetEditor
                login={login.id}
                label={login.label ?? login.email ?? login.id}
                budget={value.standing.budgets.find(entry => entry.login === login.id)?.budget ?? login.budget}
                machineName={value.logins.machine}
                client={client}
                onChanged={read.reload}
                deviceTimeZone={deviceTimeZone}
              />
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
