/** Settings › Model pricing: the rate catalog, manual overrides, and previewed provider-feed changes applied by choice. */
import { ChoiceCards, SettingGroup, SettingRow, useAction, useRead, viewerTime } from '@ferretry/app';
import {
  ActionButton,
  Badge,
  Button,
  type ButtonProps,
  cn,
  Loading,
  PanelPath,
  readPress,
  SelectBox,
} from '@ferretry/app/ui';
import { RefreshCw } from 'lucide-react';
import { type ReactNode, useEffect, useId, useRef, useState } from 'react';
import {
  ANALYTICS_PRICING_PROVIDERS,
  ANALYTICS_PRICING_RATE_SLOTS,
  type AnalyticsPricingProvider,
  type AnalyticsPricingRate as Rate,
  type AnalyticsPricingRateSlot,
  type AnalyticsPricingRateUnit,
  type AnalyticsPricingRates,
  type AnalyticsPricingSyncChange as Change,
  type AnalyticsPricingSyncPreview as Preview,
  type AnalyticsPricingView as View,
  analyticsPricingRateUnit,
  ManualAnalyticsPricingRateSchema,
} from '../../../contract/index.ts';
import { usageApi, usageRoutes } from '../../api.ts';
import { DaemonCallError, type DaemonConnection, type UsageClient } from '../../shell.ts';

export type AnalyticsPricingClient = UsageClient;

const PROVIDERS: Readonly<Record<AnalyticsPricingProvider, string>> = {
  openai: 'OpenAI',
  anthropic: 'Anthropic',
  deepseek: 'DeepSeek',
  moonshot: 'Moonshot (Kimi)',
  zai: 'Z.ai (GLM)',
  minimax: 'MiniMax',
  alibaba: 'Alibaba (Qwen)',
};
const RATES: Readonly<Record<AnalyticsPricingRateSlot, string>> = {
  input: 'Input',
  output: 'Output',
  cachedInput: 'Cached input',
  cacheWrite: 'Cache write',
  cacheWrite5m: 'Cache write · 5m',
  cacheWrite1h: 'Cache write · 1h',
  reasoning: 'Reasoning',
  image: 'Image',
  tool: 'Tool',
};
const UNITS: Readonly<Record<AnalyticsPricingRateUnit, string>> = {
  million_tokens: 'million tokens',
  image: 'image',
  tool_call: 'tool call',
};
const SAVE_MOVED =
  'The pricing catalog changed after this form opened. Refresh the catalog, review the current row, and retry your save.';
const REMOVE_MOVED =
  'The pricing catalog changed before this removal. Refresh it and confirm the current row before retrying.';
const PREVIEW_MOVED =
  'The catalog or configured source changed before this preview completed. Refresh the catalog, then request a fresh preview.';

const said = (error: unknown): string =>
  error instanceof Error && error.message.trim() !== '' ? error.message : 'The daemon did not answer this request.';
const codeIn = (error: unknown, ...codes: string[]): boolean =>
  error instanceof DaemonCallError && error.code !== undefined && codes.includes(error.code);
const catalogMoved = (error: unknown): boolean => codeIn(error, 'pricing_stale_catalog', 'pricing_stale_sources');
const previewGone = (error: unknown): boolean =>
  catalogMoved(error) ||
  codeIn(error, 'pricing_unknown_preview', 'pricing_expired_preview', 'pricing_preview_mismatch');

/** `$12.5`, never rounded: micros are written out to the last used digit. */
const usd = (micros: number): string => {
  const fraction = String(micros % 1_000_000)
    .padStart(6, '0')
    .replace(/0+$/u, '');
  return `$${Math.floor(micros / 1_000_000)}${fraction === '' ? '' : `.${fraction}`}`;
};

/** USD with at most six decimals to micros; `null` for blank, `undefined` for anything else (never a rounded guess). */
const parseMicros = (value: string): number | null | undefined => {
  const trimmed = value.trim();
  if (trimmed === '') return null;
  const match = /^(\d+)(?:\.(\d{1,6}))?$/u.exec(trimmed);
  if (match === null) return undefined;
  const micros = BigInt(match[1] ?? '0') * 1_000_000n + BigInt((match[2] ?? '').padEnd(6, '0'));
  return micros > BigInt(Number.MAX_SAFE_INTEGER) ? undefined : Number(micros);
};

// ── The form: every field is the text a person types, keyed by `name`; amounts are parsed to micros only on save.
interface Field {
  readonly name: string;
  readonly label: string;
  readonly detail?: string;
  readonly placeholder?: string;
  readonly slot?: AnalyticsPricingRateSlot;
}
const INSTANT = '2026-08-06T00:00:00.000Z';
const FIELDS: readonly Field[] = [
  { name: 'pricingKey', label: 'Pricing key', detail: 'Stable key stored with priced usage.' },
  { name: 'modelId', label: 'Canonical model' },
  { name: 'aliases', label: 'Aliases', detail: 'Comma-separated transcript spellings.' },
  { name: 'provider', label: 'Provider' },
  {
    name: 'validFrom',
    label: 'Effective from',
    detail: 'ISO 8601 instant, including timezone.',
    placeholder: INSTANT,
  },
  {
    name: 'validThrough',
    label: 'Effective through',
    detail: 'Optional; blank keeps this window open.',
    placeholder: 'Open-ended',
  },
  { name: 'verifiedAt', label: 'Verified at', detail: 'When an operator checked these amounts.', placeholder: INSTANT },
  ...ANALYTICS_PRICING_RATE_SLOTS.map(slot => ({
    name: `rates.${slot}`,
    slot,
    label: `${RATES[slot]} · USD / ${UNITS[analyticsPricingRateUnit(slot)]}`,
    detail: 'Blank means not priced where the shared schema permits null.',
  })),
];
type Form = Readonly<Record<string, string>>;
type Errors = Readonly<Record<string, string>>;

const amountText = (micros: number | null): string => (micros === null ? '' : usd(micros).slice(1));
const blankForm = (): Form => ({ ...Object.fromEntries(FIELDS.map(({ name }) => [name, ''])), provider: 'openai' });
const rateForm = (rate: Rate): Form => ({
  pricingKey: rate.pricingKey,
  modelId: rate.modelId,
  aliases: rate.aliases.join(', '),
  provider: rate.provider,
  validFrom: rate.validFrom,
  validThrough: rate.validThrough ?? '',
  verifiedAt: rate.verifiedAt,
  ...Object.fromEntries(ANALYTICS_PRICING_RATE_SLOTS.map(slot => [`rates.${slot}`, amountText(rate.rates[slot])])),
});

/** The rate the form says, checked by the contract's own schema; otherwise one message per field. */
const formRate = (form: Form): { readonly rate?: Rate; readonly errors: Errors } => {
  const errors: Record<string, string> = {};
  const rates = Object.fromEntries(
    ANALYTICS_PRICING_RATE_SLOTS.map(slot => {
      const micros = parseMicros(form[`rates.${slot}`] ?? '');
      if (micros === undefined)
        errors[`rates.${slot}`] = 'Enter a non-negative USD amount with no more than six decimal places.';
      return [slot, micros ?? null];
    }),
  );
  const parsed = ManualAnalyticsPricingRateSchema.safeParse({
    pricingKey: form.pricingKey,
    modelId: form.modelId,
    aliases: (form.aliases ?? '')
      .split(',')
      .map(alias => alias.trim())
      .filter(alias => alias !== ''),
    provider: form.provider,
    currency: 'USD',
    rates,
    source: { kind: 'manual' },
    validFrom: form.validFrom,
    validThrough: (form.validThrough ?? '').trim() === '' ? null : form.validThrough,
    verifiedAt: form.verifiedAt,
    lastSyncedAt: null,
  });
  if (!parsed.success) {
    for (const issue of parsed.error.issues.flatMap(i => (i.code === 'invalid_union' ? (i.errors[0] ?? []) : [i]))) {
      const [head, slot] = issue.path;
      errors[head === 'rates' ? `rates.${String(slot)}` : String(head ?? 'form')] ??= issue.message;
    }
    return { errors };
  }
  return Object.keys(errors).length > 0 ? { errors } : { rate: parsed.data, errors };
};

// ── Shared pieces.
const ROW = 'fy-usage-ledger-row gap-3 px-panel py-3';
const Btn = ({ className, ...props }: ButtonProps) => (
  <Button type="button" className={cn('min-h-[44px]', className)} {...props} />
);
const TONES = {
  err: 'border-err-border bg-err-bg text-err',
  warn: 'border-warn-border bg-warn-bg text-warn',
  ok: 'border-ok-border bg-ok-bg text-ok',
} as const;

function Note({
  tone,
  role,
  className,
  data,
  children,
}: {
  readonly tone: keyof typeof TONES;
  readonly role?: string;
  readonly className?: string;
  readonly data?: Readonly<Record<string, string>>;
  readonly children: ReactNode;
}) {
  const base = 'm-0 min-w-0 rounded-panel border px-panel py-2 text-meta leading-base';
  return (
    <div className={cn(base, TONES[tone], className)} role={role} {...data}>
      {children}
    </div>
  );
}

/** A rate's own address or key, whole and wrapped; a longer path in a narrow place is a `PanelPath`. */
function WrappedPath({
  value,
  className,
  label,
}: {
  readonly value: string;
  readonly className?: string;
  readonly label?: string;
}) {
  return (
    <code
      className={cn('block min-w-0 max-w-full break-all font-mono text-meta leading-base', className)}
      title={value}
      data-wrapped-path=""
      {...(label === undefined ? {} : { 'aria-label': `${label}: ${value}` })}
    >
      {value}
    </code>
  );
}

function When({ value, fallback = 'Open-ended' }: { readonly value: string | null; readonly fallback?: string }) {
  return value === null ? (
    <span className="text-faint">{fallback}</span>
  ) : (
    <time dateTime={value}>{viewerTime(value)}</time>
  );
}

function Amounts({ rates }: { readonly rates: AnalyticsPricingRates }) {
  return (
    <div className="fy-usage-fit">
      <dl className="fy-usage-amounts m-0 gap-x-6 gap-y-1">
        {ANALYTICS_PRICING_RATE_SLOTS.map(slot => {
          const amount = rates[slot];
          return (
            <div
              key={slot}
              className="flex min-w-0 flex-wrap justify-between gap-x-2 text-meta leading-base"
              data-pricing-rate={slot}
            >
              <dt className="text-muted">{RATES[slot]}</dt>
              <dd
                className={cn(
                  'm-0 min-w-0 break-words text-right font-mono',
                  amount === null ? 'text-faint' : 'text-fg',
                )}
              >
                {amount === null ? 'Not set' : `${usd(amount)} USD / ${UNITS[analyticsPricingRateUnit(slot)]}`}
              </dd>
            </div>
          );
        })}
      </dl>
    </div>
  );
}

function Provenance({ rate }: { readonly rate: Rate }) {
  const { source } = rate;
  if (source.kind === 'manual')
    return (
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        <Badge>Manual</Badge>
        <span className="text-meta leading-base text-muted">Entered or overridden by an operator.</span>
      </div>
    );
  const catalog = source.kind === 'model_catalog';
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <div>
        <Badge {...(catalog ? {} : { tone: 'ok' as const })}>
          {catalog ? `Model catalog · ${source.catalog}` : `Provider sync · ${source.provider}`}
        </Badge>
      </div>
      <WrappedPath value={source.sourceUrl} className="text-muted" label="Source" />
      <p className="m-0 text-meta text-faint">
        {catalog ? 'Verified: ' : 'Last sync: '}
        <When value={catalog ? rate.verifiedAt : rate.lastSyncedAt} fallback="Not recorded" />
      </p>
    </div>
  );
}

function Dates({ rate }: { readonly rate: Rate }) {
  const dates = [
    ['Effective', rate.validFrom],
    ['Through', rate.validThrough],
    ['Verified', rate.verifiedAt],
  ] as const;
  return (
    <dl className="m-0 grid gap-1 text-meta leading-base">
      {dates.map(([label, value]) => (
        <div key={label}>
          <dt className="inline text-muted">{label}: </dt>
          <dd className="m-0 inline font-mono text-fg">
            <When value={value} />
          </dd>
        </div>
      ))}
    </dl>
  );
}

function Identity({ rate, brief = false }: { readonly rate: Rate; readonly brief?: boolean }) {
  const line = 'mb-0 mt-1 break-words text-meta leading-base text-faint';
  return (
    <div className="min-w-0">
      <p className="m-0 break-words font-mono text-ui font-semibold text-fg">{rate.modelId}</p>
      <p className="mb-0 mt-1 text-meta text-muted">{brief ? PROVIDERS[rate.provider] : rate.provider}</p>
      {brief ? null : (
        <>
          <p className={line}>Aliases: {rate.aliases.length === 0 ? 'None' : rate.aliases.join(', ')}</p>
          <p className={line}>
            Key: <WrappedPath value={rate.pricingKey} className="text-faint" />
          </p>
        </>
      )}
    </div>
  );
}

/** One rate of the ledger (with its actions as `children`) or of the model catalog (`brief`). */
function RateRow({
  rate,
  mark,
  brief = false,
  children,
}: {
  readonly rate: Rate;
  readonly mark: string;
  readonly brief?: boolean;
  readonly children: ReactNode;
}) {
  return (
    <li className={ROW} {...{ [mark]: rate.pricingKey }}>
      <Identity rate={rate} brief={brief} />
      <div className="flex min-w-0 flex-col gap-3">
        <Amounts rates={rate.rates} />
        {brief ? (
          <Provenance rate={rate} />
        ) : (
          <div className="fy-usage-fit">
            <div className="fy-usage-pair gap-3">
              <Provenance rate={rate} />
              <Dates rate={rate} />
            </div>
          </div>
        )}
      </div>
      {children}
    </li>
  );
}

// ── What insights applies, and the feeds this daemon may check.
function Applicability({ view }: { readonly view: View }) {
  const { image, tool, reasoning } = view.rateApplicability;
  const on = (kind: string): boolean => kind === 'applied_when_evidenced';
  const imageTool =
    on(image) || on(tool)
      ? 'Follows the daemon record shown for this catalog.'
      : 'Recorded, not applied: there is no reliable billable evidence.';
  const reasoningWords = on(reasoning)
    ? 'Applied when transcript evidence exists.'
    : 'Recorded; this daemon does not currently apply them.';
  return (
    <div
      className="min-w-0 [&_[data-setting-hint]]:overflow-visible [&_[data-setting-hint]]:whitespace-normal [&_[data-setting-hint]]:[text-overflow:clip]"
      data-pricing-applicability=""
    >
      <SettingGroup label="What insights applies">
        <SettingRow
          wide
          name="Image and tool rates"
          hint={imageTool}
          explanation={imageTool}
          dataAttributes={{ 'data-rate-applicability': `image:${image},tool:${tool}`, 'data-usage-stack': '' }}
          control={() => (
            <span className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
              {(
                [
                  ['Image', image],
                  ['Tool', tool],
                ] as const
              ).map(([name, kind]) => (
                <Badge key={name} className="max-w-full whitespace-normal" tone={on(kind) ? 'ok' : 'pend'}>
                  {`${name}: ${on(kind) ? 'applied' : 'stored only'}`}
                </Badge>
              ))}
            </span>
          )}
        />
        <SettingRow
          wide
          name="Reasoning rates"
          hint={reasoningWords}
          explanation={reasoningWords}
          dataAttributes={{ 'data-reasoning-applicability': reasoning, 'data-usage-stack': '' }}
          control={() => (
            <Badge tone={on(reasoning) ? 'ok' : 'pend'}>{on(reasoning) ? 'Applied' : 'Stored only'}</Badge>
          )}
        />
      </SettingGroup>
    </div>
  );
}

function Sources({
  sources,
  chosen,
  busy,
  onChoose,
  onCheck,
}: {
  readonly sources: View['sources'];
  readonly chosen: View['sources'][number] | undefined;
  readonly busy: boolean;
  readonly onChoose: (sourceId: string) => void;
  readonly onCheck: () => void;
}) {
  return (
    <div className="min-w-0" data-pricing-sources="">
      <SettingGroup label="Configured pricing feeds">
        <li className="min-w-0 px-panel py-3 text-meta leading-base text-muted">
          Anthropic and OpenAI do not provide a machine-readable first-party pricing API. Ferretry checks only the JSON
          feeds already configured by this daemon’s operator; this screen never submits an arbitrary URL.
        </li>
        {sources.length === 0 ? (
          <li className="px-panel py-3 text-meta text-muted" data-pricing-sources-empty="">
            No pricing feed is configured. Add one in the daemon configuration before checking for updates.
          </li>
        ) : (
          <li className="flex min-w-0 flex-col gap-3 px-panel py-3">
            <ChoiceCards
              label="Feed to check"
              disabled={busy}
              value={chosen?.id ?? null}
              onChange={onChoose}
              options={sources.map(source => ({
                id: source.id,
                title: source.id,
                line: `${source.provider}${source.enabled ? '' : ' · disabled'}`,
                disabled: !source.enabled,
              }))}
            />
            <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-4 gap-y-2">
              <div className="flex min-w-0 flex-1 basis-60 flex-col gap-1" data-pricing-source={chosen?.id}>
                {chosen === undefined ? (
                  <span className="text-meta text-muted">Choose a configured feed to check it for updates.</span>
                ) : (
                  <>
                    <span className="flex flex-wrap items-center gap-2 text-meta text-muted">
                      <Badge tone="ok">Enabled</Badge>
                      Last applied: <When value={chosen.lastSyncedAt} fallback="Never" />
                    </span>
                    <PanelPath value={chosen.url} className="block text-meta leading-base text-muted" label="Feed" />
                  </>
                )}
              </div>
              <Btn variant="primary" disabled={busy || chosen === undefined} data-pricing-preview="" onClick={onCheck}>
                {busy ? 'Checking…' : 'Check for updates'}
              </Btn>
            </div>
          </li>
        )}
      </SettingGroup>
    </div>
  );
}

// ── The editor.
function Editor({
  form,
  editing,
  errors,
  busy,
  failure,
  onChange,
  onCancel,
  onSubmit,
}: {
  readonly form: Form;
  readonly editing: Rate | null;
  readonly errors: Errors;
  readonly busy: boolean;
  readonly failure: string | undefined;
  readonly onChange: (name: string, value: string) => void;
  readonly onCancel: () => void;
  readonly onSubmit: () => void;
}) {
  const formId = useId();
  const panel = useRef<HTMLElement>(null);
  useEffect(() => panel.current?.focus(), []);
  const title = editing === null ? 'Add a manual rate' : `Edit ${editing.modelId}`;
  const field = (spec: Field) => {
    const id = `${formId}-${spec.name}`;
    const error = errors[spec.name];
    const describedBy = error ? `${id}-error` : spec.detail ? `${id}-detail` : undefined;
    const value = form[spec.name] ?? '';
    return (
      <label key={spec.name} className="grid min-w-0 content-start gap-1 text-meta font-semibold text-fg" htmlFor={id}>
        {spec.label}
        {spec.name === 'provider' ? (
          <SelectBox
            id={id}
            className="kt-input !min-h-[44px] min-w-0"
            label={spec.label}
            value={value}
            disabled={busy}
            aria-describedby={describedBy}
            data-pricing-field="provider"
            onChange={next => onChange('provider', next)}
            options={ANALYTICS_PRICING_PROVIDERS.map(provider => ({ value: provider, label: PROVIDERS[provider] }))}
          />
        ) : (
          <input
            id={id}
            className="kt-input !min-h-[44px] min-w-0"
            value={value}
            disabled={busy || (spec.name === 'pricingKey' && editing !== null)}
            placeholder={spec.placeholder}
            aria-invalid={error !== undefined}
            aria-describedby={describedBy}
            onChange={event => onChange(spec.name, event.currentTarget.value)}
            {...(spec.slot === undefined
              ? { 'data-pricing-field': spec.name }
              : { 'data-pricing-rate-field': spec.slot, inputMode: 'decimal' as const })}
          />
        )}
        {spec.detail ? (
          <span id={`${id}-detail`} className="font-normal leading-base text-faint">
            {spec.detail}
          </span>
        ) : null}
        {error ? (
          <span id={`${id}-error`} className="font-normal leading-base text-err" role="alert">
            {error}
          </span>
        ) : null}
      </label>
    );
  };
  return (
    <section
      ref={panel}
      tabIndex={-1}
      className="min-w-0 outline-none"
      aria-label={title}
      data-pricing-editor={editing === null ? 'add' : editing.pricingKey}
    >
      <SettingGroup label={title}>
        <li className="flex min-w-0 flex-col gap-2 px-panel py-3">
          <p className="m-0 text-meta leading-base text-muted">
            This save records manual provenance. Provider-sync provenance can only come from an applied feed preview.
          </p>
          {editing?.source.kind === 'provider_sync' ? (
            <Note tone="warn">
              This provider-synced row will become a manual override. Its source feed and last-sync claim will not be
              carried into the PATCH.
            </Note>
          ) : null}
          {editing !== null ? (
            <Note tone="warn">
              Editing an effective historical rate can reprice rows during later insights reingestion. Create a new
              effective window instead when prior history must keep its original price.
            </Note>
          ) : null}
        </li>
        <li className="min-w-0 px-panel py-3">
          <form
            className="fy-usage-form gap-x-4 gap-y-3"
            noValidate
            data-pricing-form=""
            onSubmit={event => {
              event.preventDefault();
              onSubmit();
            }}
          >
            {FIELDS.filter(spec => spec.slot === undefined).map(field)}
            <fieldset className="fy-usage-form-rates col-span-full m-0 gap-x-4 gap-y-3 border-0 border-t border-border-soft p-0 pt-3">
              <legend className="px-0 pr-2 text-ui font-semibold text-fg">Rates</legend>
              <p className="m-0 col-span-full text-meta leading-base text-muted">
                Currency is fixed to USD. Amounts use the protocol-owned unit shown beside each field.
              </p>
              {FIELDS.filter(spec => spec.slot !== undefined).map(field)}
            </fieldset>
            {failure ? (
              <p className="m-0 col-span-full text-meta leading-base text-err" role="alert">
                {failure}
              </p>
            ) : null}
            <div className="col-span-full flex flex-wrap gap-2">
              <Btn type="submit" variant="primary" disabled={busy} data-pricing-save="">
                {busy ? 'Saving…' : editing === null ? 'Add rate' : 'Save manual override'}
              </Btn>
              <Btn disabled={busy} onClick={onCancel}>
                Cancel
              </Btn>
            </div>
          </form>
        </li>
      </SettingGroup>
    </section>
  );
}

// ── The previewed provider changes.
const CHANGES = { added: ['ok', 'Added'], updated: ['warn', 'Changed'], unchanged: ['pend', 'Unchanged'] } as const;

const sides = (change: Change): readonly (readonly [string, Rate])[] => {
  if (change.kind === 'added') return [['Proposed', change.after]];
  if (change.kind === 'updated')
    return [
      ['Current', change.before],
      ['Proposed', change.after],
    ];
  return [['Current · no change', change.before]];
};

function PreviewChange({
  change,
  checked,
  disabled,
  onCheck,
}: {
  readonly change: Change;
  readonly checked: boolean;
  readonly disabled: boolean;
  readonly onCheck: (checked: boolean) => void;
}) {
  const [tone, words] = CHANGES[change.kind];
  return (
    <li className="flex min-w-0 flex-col gap-3 px-panel py-3" data-pricing-change={change.kind}>
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-col gap-1">
          <span>
            <Badge tone={tone}>{words}</Badge>
          </span>
          <PanelPath value={change.pricingKey} className="block text-ui font-semibold text-fg" />
        </div>
        {change.kind === 'unchanged' ? (
          <span className="text-meta text-faint">No action available</span>
        ) : (
          <label className="flex min-h-[44px] cursor-pointer items-center gap-2 text-ui font-semibold text-fg has-[:focus-visible]:outline-focus">
            <input
              type="checkbox"
              checked={checked}
              disabled={disabled}
              data-pricing-select={change.pricingKey}
              onChange={event => onCheck(event.currentTarget.checked)}
            />
            Apply this entry
          </label>
        )}
      </div>
      <div className={change.kind === 'updated' ? 'grid min-w-0 gap-x-6 gap-y-4 lg:grid-cols-2' : 'grid min-w-0 gap-3'}>
        {sides(change).map(([label, rate]) => (
          <div key={label} className="flex min-w-0 flex-col gap-2">
            <p className="m-0 text-meta font-semibold uppercase tracking-wide text-muted">{label}</p>
            <Identity rate={rate} />
            <Amounts rates={rate.rates} />
            <Provenance rate={rate} />
            <Dates rate={rate} />
          </div>
        ))}
      </div>
    </li>
  );
}

interface Review {
  readonly preview: Preview;
  readonly selected: ReadonlySet<string>;
  /** Why this reviewed diff can no longer be applied, once the daemon said so. */
  readonly invalid: string | null;
}

function SyncPreview({
  review,
  busy,
  error,
  onCheck,
  onApply,
  onFresh,
}: {
  readonly review: Review;
  readonly busy: boolean;
  readonly error: string | undefined;
  readonly onCheck: (pricingKey: string, checked: boolean) => void;
  readonly onApply: () => void;
  readonly onFresh: () => void;
}) {
  const { preview, selected, invalid } = review;
  const panel = useRef<HTMLElement>(null);
  useEffect(() => panel.current?.focus(), []);
  return (
    <section
      ref={panel}
      tabIndex={-1}
      className="flex min-w-0 flex-col gap-3 outline-none"
      aria-label="Provider changes"
      data-pricing-preview-id={preview.previewId}
    >
      <SettingGroup label="Provider changes">
        <li className="flex min-w-0 flex-col gap-1 px-panel py-3 text-meta leading-base text-muted">
          <span>
            Fetched from configured source <span className="font-mono text-fg">{preview.sourceId}</span> at{' '}
            <When value={preview.fetchedAt} />. Nothing is selected by default.
          </span>
          <PanelPath value={preview.sourceUrl} className="block text-faint" label="Source" />
        </li>
        {preview.changes.length === 0 ? (
          <li className="px-panel py-3 text-ui text-muted" data-pricing-preview-empty="">
            This configured feed proposed no catalog entries.
          </li>
        ) : (
          preview.changes.map(change => (
            <PreviewChange
              key={change.pricingKey}
              change={change}
              checked={selected.has(change.pricingKey)}
              disabled={busy || invalid !== null}
              onCheck={checked => onCheck(change.pricingKey, checked)}
            />
          ))
        )}
      </SettingGroup>
      {invalid ? (
        <Note
          tone="warn"
          role="alert"
          className="flex flex-col items-start gap-2 p-panel"
          data={{ 'data-pricing-preview-stale': '' }}
        >
          <p className="m-0 text-ui font-semibold">This preview can no longer be applied</p>
          <p className="m-0">{invalid}</p>
          <Btn disabled={busy} onClick={onFresh}>
            Run a fresh preview
          </Btn>
        </Note>
      ) : null}
      {error ? (
        <Note tone="err" role="alert">
          {error}
        </Note>
      ) : null}
      <div className="sticky bottom-2 flex flex-wrap items-center justify-between gap-2 rounded-panel border border-border bg-surface p-3 shadow-panel">
        <p className="m-0 text-meta font-semibold text-muted" aria-live="polite">
          {selected.size} selected · {preview.changes.filter(change => change.kind !== 'unchanged').length} applicable
        </p>
        <Btn
          variant="primary"
          disabled={busy || selected.size === 0 || invalid !== null}
          data-pricing-apply=""
          onClick={onApply}
        >
          {busy ? 'Applying…' : 'Apply selected'}
        </Btn>
      </div>
    </section>
  );
}

// ── The screen.
/** One machine's pricing; a different machine is another instance, so nothing of one's drafts reaches the other. */
export function PricingSettings({
  connection,
  client,
}: {
  readonly connection: DaemonConnection;
  readonly client: AnalyticsPricingClient;
}) {
  return <Pricing key={connection.daemonId} connection={connection} client={client} />;
}

function Pricing({
  connection,
  client,
}: {
  readonly connection: DaemonConnection;
  readonly client: AnalyticsPricingClient;
}) {
  const api = usageRoutes(client);
  const pressed = useRef(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [staleNote, setStaleNote] = useState<string | null>(null);
  const [editor, setEditor] = useState<{ form: Form; editing: Rate | null; errors: Errors } | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [sourceId, setSourceId] = useState('');
  const [review, setReview] = useState<Review | null>(null);

  const read = useRead(async () => {
    const press = pressed.current;
    // Answered or refused, a refresh is newer than the note that asked for it.
    const next = await api.pricing(readPress(press)).finally(() => setStaleNote(null));
    if (press) setNotice('Catalog refreshed.');
    return next;
  }, [client]);
  const view = read.value;
  const fingerprint = view?.catalogFingerprint;
  const chosen = view?.sources.find(source => source.id === sourceId && source.enabled);

  const publish = (next: View, words: string): void => {
    read.set(() => next);
    setStaleNote(null);
    setNotice(words);
    setReview(null);
  };
  /** A refusal because the catalog moved is said once as the failure and once beside the catalog. */
  const moved = (error: unknown, words: string): never => {
    if (!catalogMoved(error)) throw error;
    setStaleNote(words);
    throw new Error(words);
  };

  const refresh = useAction(async () => {
    pressed.current = true;
    setNotice(null);
    await read.reload();
    pressed.current = false;
  });
  const write = useAction(async (operations: unknown[], done: string, conflict: string) => {
    try {
      const body = usageApi.patchPricing.request.parse({ expectedCatalogFingerprint: fingerprint, operations });
      publish(await api.patchPricing({ body }), done);
      return true;
    } catch (error) {
      return moved(error, conflict);
    }
  });
  const feed = useAction(async (apply: boolean) => {
    if (apply) {
      if (review === null || review.selected.size === 0) return;
      const { preview } = review;
      try {
        const body = usageApi.applyPricing.request.parse({
          previewId: preview.previewId,
          expectedCatalogFingerprint: preview.baseCatalogFingerprint,
          expectedResultFingerprint: preview.resultCatalogFingerprint,
          selectedPricingKeys: [...review.selected],
        });
        publish(
          await api.applyPricing({ body }),
          'Selected provider changes applied. Catalog and sync metadata are current.',
        );
      } catch (error) {
        if (!previewGone(error)) throw error;
        const invalid = `${said(error)} The reviewed diff remains visible, but Ferretry will not refetch or apply it automatically.`;
        setReview({ ...review, invalid });
      }
      return;
    }
    if (chosen === undefined) return;
    try {
      const body = usageApi.previewPricing.request.parse({
        sourceId: chosen.id,
        expectedCatalogFingerprint: fingerprint,
      });
      setReview({ preview: await api.previewPricing({ body }), selected: new Set(), invalid: null });
      setNotice('Fresh provider preview ready. Nothing is selected.');
    } catch (error) {
      moved(error, PREVIEW_MOVED);
    }
  });

  const open = (form: Form, editing: Rate | null): void => {
    setEditor({ form, editing, errors: {} });
    setConfirming(null);
    write.clear();
  };
  const close = (): void => {
    setEditor(null);
    write.clear();
  };
  const submit = async (): Promise<void> => {
    if (editor === null) return;
    const { rate, errors } = formRate(editor.form);
    setEditor({ ...editor, errors });
    write.clear();
    if (rate === undefined) return;
    const words = editor.editing === null ? 'Manual rate added.' : 'Manual override saved.';
    if (await write.run([{ op: 'upsert', rate }], words, SAVE_MOVED)) close();
  };
  const remove = async (pricingKey: string): Promise<void> => {
    if (await write.run([{ op: 'remove', pricingKey }], 'Rate removed.', REMOVE_MOVED)) setConfirming(null);
  };
  const check = (selected: boolean, pricingKey: string): void =>
    setReview(current => {
      if (current === null) return current;
      const next = new Set(current.selected);
      if (selected) next.add(pricingKey);
      else next.delete(pricingKey);
      return { ...current, selected: next };
    });

  const failure = write.error === undefined ? undefined : said(write.error);
  const previewError = feed.error === undefined ? undefined : said(feed.error);
  const stale =
    staleNote ??
    (view !== undefined && read.error !== undefined ? `The last refresh failed: ${said(read.error)}` : null);
  const refreshButton = (label: string, mark: object) => (
    <Btn
      busy={refresh.busy}
      busyLabel="Refreshing…"
      icon={<RefreshCw size={16} aria-hidden="true" />}
      disabled={view === undefined}
      onClick={() => void refresh.run()}
      {...mark}
    >
      {label}
    </Btn>
  );

  return (
    <section
      className="fy-usage-settings flex min-w-0 flex-col gap-8"
      aria-label="Model pricing"
      data-pricing-daemon={String(connection.daemonId)}
    >
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <p className="m-0 min-w-0 flex-1 basis-72 text-cell leading-base text-muted">
          Rates, where each came from, and the feeds this daemon can check. Ferretry never guesses a price for unpriced
          usage.
        </p>
        <div className="flex flex-wrap gap-2">
          {refreshButton('Refresh', { 'data-pricing-refresh': '' })}
          <Btn
            variant="primary"
            disabled={view === undefined || write.busy}
            data-pricing-add=""
            onClick={() => open(blankForm(), null)}
          >
            Add manual rate
          </Btn>
        </div>
      </div>
      {notice ? (
        <Note tone="ok" role="status" className="text-ok">
          {notice}
        </Note>
      ) : null}
      {stale ? (
        <Note
          tone="warn"
          role="status"
          className="flex flex-col items-start gap-2 p-panel"
          data={{ 'data-pricing-stale': '' }}
        >
          <p className="m-0 text-ui font-semibold">Showing stale pricing data</p>
          <p className="m-0">{stale}</p>
          {refreshButton('Refresh catalog', {})}
        </Note>
      ) : null}
      {view === undefined ? (
        read.error === undefined ? (
          <Loading kind="page" label="Loading model pricing…" />
        ) : (
          <Note
            tone="err"
            role="alert"
            className="flex flex-col items-start gap-2 p-panel"
            data={{ 'data-pricing-error': '' }}
          >
            <h4 className="m-0 text-ui font-semibold">Model pricing unavailable</h4>
            <p className="m-0">{said(read.error)}</p>
            <ActionButton onAction={() => refresh.run()}>Retry</ActionButton>
          </Note>
        )
      ) : (
        <>
          <Applicability view={view} />
          {editor === null ? (
            failure ? (
              <Note tone="err" role="alert">
                {failure}
              </Note>
            ) : null
          ) : (
            <Editor
              key={editor.editing?.pricingKey ?? 'new-rate'}
              form={editor.form}
              editing={editor.editing}
              errors={editor.errors}
              busy={write.busy}
              failure={failure}
              onChange={(name, value) => setEditor({ ...editor, form: { ...editor.form, [name]: value } })}
              onCancel={close}
              onSubmit={() => void submit()}
            />
          )}
          <div className="min-w-0" {...(view.catalog.length === 0 ? {} : { 'data-pricing-ledger': '' })}>
            <SettingGroup label="Current catalog">
              {view.catalog.length === 0 ? (
                <li className="flex min-w-0 flex-col gap-1 px-panel py-3" data-pricing-empty="">
                  <span className="text-ui font-semibold text-fg">No model rates configured</span>
                  <span className="text-meta leading-base text-muted">
                    {view.modelCatalogRates.length > 0
                      ? 'Sessions are priced from the model catalog below. Add a rate to set your own price for a model.'
                      : 'Usage stays explicitly unpriced until an operator adds a rate or applies selected provider changes.'}
                  </span>
                </li>
              ) : (
                view.catalog.map(rate => (
                  <RateRow key={rate.pricingKey} rate={rate} mark="data-pricing-row">
                    {confirming === rate.pricingKey ? (
                      <fieldset
                        className="m-0 flex min-w-0 flex-wrap gap-2 border-0 p-0"
                        aria-label={`Confirm removal of ${rate.modelId}`}
                      >
                        <Btn
                          className="border-err-border text-err"
                          disabled={write.busy}
                          onClick={() => void remove(rate.pricingKey)}
                        >
                          Confirm removal
                        </Btn>
                        <Btn disabled={write.busy} onClick={() => setConfirming(null)}>
                          Keep rate
                        </Btn>
                      </fieldset>
                    ) : (
                      <div className="flex flex-wrap gap-2">
                        <Btn
                          disabled={write.busy}
                          data-pricing-edit={rate.pricingKey}
                          onClick={() => open(rateForm(rate), rate)}
                        >
                          Edit
                        </Btn>
                        <Btn
                          className="text-err"
                          disabled={write.busy}
                          data-pricing-remove={rate.pricingKey}
                          onClick={() => {
                            setConfirming(rate.pricingKey);
                            write.clear();
                          }}
                        >
                          Remove
                        </Btn>
                      </div>
                    )}
                  </RateRow>
                ))
              )}
            </SettingGroup>
            <p className="mb-0 mt-2 flex min-w-0 flex-wrap gap-x-3 gap-y-1 px-1 text-meta text-muted">
              <span>
                {view.catalog.length} configured rate{view.catalog.length === 1 ? '' : 's'}
              </span>
              <span className="flex min-w-0 gap-1 text-faint">
                Fingerprint: <PanelPath value={view.catalogFingerprint} className="text-faint" />
              </span>
            </p>
          </div>
          {view.modelCatalogRates.length === 0 ? null : (
            <div className="min-w-0" data-pricing-model-catalog="">
              <SettingGroup label="From the model catalog">
                {view.modelCatalogRates.map(rate => (
                  <RateRow key={rate.pricingKey} rate={rate} mark="data-pricing-catalog-rate" brief>
                    <div>
                      <Btn
                        disabled={write.busy}
                        data-pricing-override={rate.pricingKey}
                        onClick={() => open({ ...rateForm(rate), pricingKey: `operator:${rate.modelId}` }, null)}
                      >
                        Override
                      </Btn>
                    </div>
                  </RateRow>
                ))}
              </SettingGroup>
              <p className="mb-0 mt-2 px-1 text-meta leading-base text-muted">
                {view.modelCatalogRates.length} list price{view.modelCatalogRates.length === 1 ? '' : 's'} from the
                providers' pricing pages, used for any model above has no rate for. A rate you add for a model replaces
                its catalog price.
              </p>
            </div>
          )}
          <Sources
            sources={view.sources}
            chosen={chosen}
            busy={feed.busy}
            onChoose={setSourceId}
            onCheck={() => void feed.run(false)}
          />
          {feed.busy && review === null ? <Loading kind="bar" label="Checking the configured feed…" /> : null}
          {previewError && review === null ? (
            <Note tone="err" role="alert">
              {previewError}
            </Note>
          ) : null}
          {review === null ? null : (
            <SyncPreview
              key={review.preview.previewId}
              review={review}
              busy={feed.busy}
              error={previewError}
              onCheck={(key, selected) => check(selected, key)}
              onApply={() => void feed.run(true)}
              onFresh={() => void feed.run(false)}
            />
          )}
        </>
      )}
    </section>
  );
}
