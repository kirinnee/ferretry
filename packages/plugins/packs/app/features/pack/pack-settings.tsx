/**
 * SETTINGS › PACK MODE, on one machine (docs/pack-mode.md): whether ferrets here may delegate to
 * helpers, who picks the model each runs on, how many may run and how deep, the "reply OK" probe
 * that runs before each start, and the one routing prompt those picks are made from.
 *
 * Every setting and the routing prompt live in `packs.yaml`, written through the configuration-file routes. An edit that loosens what ferrets may do or spend — Pack on, Jev decides,
 * a limit or Jev's daily cap raised — is HELD until the owner confirms it, and this screen says so in
 * those words instead of showing the new value as if it were in effect.
 *
 * Each ferret also has its own switch, read at its next launch.
 */

import { useId, useState } from 'react';
import {
  DEFAULT_PACK_CONFIG,
  PACK_MAX_DEPTH_CEILING,
  type PackConfig,
  type PackDecisionMode,
  type PackView,
} from '../../../contract/index.ts';
import type { PacksClient } from '../../lib/client.ts';
import type { ConfigFiles } from '../../lib/pack-config.ts';
import type { PackConfigPatch } from '../../lib/pack/pack-files.ts';
import { ChoiceCards, SettingGroup, SettingRow, useAction } from '@ferretry/app';
import { Button, cn, daemonOfClient, Loading } from '../../ui.ts';
import { RoutingPromptCard } from './routing-prompt-card.tsx';
import { type MachinePack, useMachinePack } from './use-machine-pack.ts';

const DECISIONS: readonly { readonly id: PackDecisionMode; readonly label: string; readonly hint: string }[] = [
  {
    id: 'agent',
    label: 'Agent decides',
    hint: 'The asking ferret reads the routing prompt and picks the model itself. Costs nothing extra.',
  },
  {
    id: 'jev',
    label: 'Jev decides',
    hint: 'Jev reads the same routing prompt and ranks the models available now for each task. Jev is not wired in this build yet: nothing is ranked by it and nothing is spent. The asking ferret still picks the model.',
  },
];

/** One numeric setting: its place in `packs.yaml`, its words and its bounds. */
interface NumberSetting {
  readonly section: 'limits' | 'probe' | 'jev';
  readonly key: string;
  readonly label: string;
  readonly hint: string;
  readonly min: number;
  readonly max: number;
  readonly step?: number;
}

const LIMITS: readonly NumberSetting[] = [
  {
    section: 'limits',
    key: 'interactiveChildren',
    label: 'Helpers for an interactive ferret',
    hint: 'Running at once, while a person is at the ferret.',
    min: 0,
    max: 100,
  },
  {
    section: 'limits',
    key: 'autoChildren',
    label: 'Helpers for an unattended ferret',
    hint: 'Running at once, for a ferret nobody is watching.',
    min: 0,
    max: 100,
  },
  {
    section: 'limits',
    key: 'maxDepth',
    label: 'Deepest nesting',
    hint: '1: helpers may not start their own. 2: they may, and those may not.',
    min: 1,
    max: PACK_MAX_DEPTH_CEILING,
  },
];

const PROBE: readonly NumberSetting[] = [
  {
    section: 'probe',
    key: 'timeoutSeconds',
    label: 'Probe timeout (seconds)',
    hint: 'How long the “reply OK” check before a start may take before it counts as failed.',
    min: 5,
    max: 300,
  },
  {
    section: 'probe',
    key: 'cacheSeconds',
    label: 'Trust a passed probe for (seconds)',
    hint: 'Per runtime and model, so a burst of starts probes once.',
    min: 0,
    max: 3_600,
  },
];

const JEV_CAP: NumberSetting = {
  section: 'jev',
  key: 'usdPerDay',
  label: 'Jev’s daily cap (USD)',
  hint: 'Once Jev is connected: per UTC day, separate from the Warden’s own cap; when it is reached, the routing prompt’s order is used.',
  min: 0,
  max: 100,
  step: 0.05,
};

const settingValue = (config: PackConfig, setting: NumberSetting): number =>
  (config[setting.section] as Readonly<Record<string, number>>)[setting.key] ?? 0;

const valid = (setting: NumberSetting, value: number): boolean =>
  Number.isFinite(value) &&
  value >= setting.min &&
  value <= setting.max &&
  (setting.step !== undefined || Number.isInteger(value));

const SWITCH_CLASS =
  'flex min-h-[44px] shrink-0 items-center gap-2 rounded-control border px-3 text-ui font-semibold disabled:opacity-60';

/**
 * The numbers' rows lay out by the width of the PANEL they sit in (a Settings panel is ~212px wide at a 768px window,
 * ~724px at 1280), never the window's: one column below 640px, two to a line from there; a lone last row keeps the first column, so its input lines up with the input above it. The container is the `li`, the
 * grid is inside it, because a container cannot query itself.
 */
const FIT = 'min-w-0 [container-type:inline-size]';
const ROWS =
  'm-0 grid min-w-0 list-none grid-cols-1 p-0 [&>li+li]:border-t [&>li+li]:border-border ' +
  '[@container(min-width:640px)]:grid-cols-2 [@container(min-width:640px)]:gap-x-8 ' +
  '[@container(min-width:640px)]:[&>li:nth-child(2)]:border-t-0';

/** The numbers, edited together and saved with one button: every save rewrites a file on the machine. */
function NumbersForm({
  config,
  settings,
  title,
  busy,
  onSave,
}: {
  readonly config: PackConfig;
  readonly settings: readonly NumberSetting[];
  readonly title: string;
  readonly busy: boolean;
  readonly onSave: (patch: PackConfigPatch) => void;
}) {
  const base = useId();
  const [draft, setDraft] = useState<Readonly<Record<string, string>>>({});
  const text = (setting: NumberSetting): string => draft[setting.key] ?? String(settingValue(config, setting));
  const edited = settings.filter(setting => draft[setting.key] !== undefined);
  const allValid = edited.every(setting => valid(setting, Number(text(setting))));
  const save = (): void => {
    const patch: Record<string, Record<string, number>> = {};
    for (const setting of edited)
      patch[setting.section] = { ...patch[setting.section], [setting.key]: Number(text(setting)) };
    setDraft({});
    onSave(patch);
  };
  return (
    <SettingGroup label={title}>
      <li className={FIT}>
        <ul className={ROWS}>
          {settings.map(setting => {
            const id = `${base}-${setting.key}`;
            const bad = draft[setting.key] !== undefined && !valid(setting, Number(text(setting)));
            return (
              <li
                key={setting.key}
                className="flex min-h-[52px] min-w-0 flex-wrap items-center gap-x-3 gap-y-1 py-1 pl-panel pr-1"
              >
                <div className="min-w-0 flex-1 basis-[160px]">
                  <label htmlFor={id} className="block text-ui font-semibold">
                    {setting.label}
                  </label>
                  <span id={`${id}-hint`} className="block text-meta leading-tight text-muted">
                    {setting.hint}
                    {bad ? ` Between ${setting.min} and ${setting.max}.` : ''}
                  </span>
                </div>
                <input
                  id={id}
                  type="number"
                  inputMode={setting.step === undefined ? 'numeric' : 'decimal'}
                  className={cn('kt-input min-h-[44px] !w-28 shrink-0', bad && '!border-err')}
                  min={setting.min}
                  max={setting.max}
                  step={setting.step ?? 1}
                  aria-describedby={`${id}-hint`}
                  aria-invalid={bad || undefined}
                  disabled={busy}
                  value={text(setting)}
                  data-pack-number={setting.key}
                  onChange={event => setDraft({ ...draft, [setting.key]: event.currentTarget.value })}
                />
              </li>
            );
          })}
        </ul>
      </li>
      <li className="flex flex-wrap gap-2 py-2 pl-panel pr-1">
        <Button className="min-h-[44px]" disabled={busy || edited.length === 0 || !allValid} onClick={save}>
          Save {title.toLocaleLowerCase()}
        </Button>
        {edited.length > 0 ? (
          <Button variant="ghost" className="min-h-[44px]" disabled={busy} onClick={() => setDraft({})}>
            Discard
          </Button>
        ) : null}
      </li>
    </SettingGroup>
  );
}

function PackPanel({
  view,
  state,
  daemon,
}: {
  readonly view: PackView;
  readonly state: MachinePack;
  readonly daemon?: string;
}) {
  const { config } = view;
  /** The card the owner has picked but not applied: arrow keys move through the cards, so a pick alone saves nothing. */
  const [pick, setPick] = useState<PackDecisionMode | null>(null);
  const save = useAction(async (patch: PackConfigPatch) => {
    const result = await state.saveConfig(patch);
    if ('decision' in patch) setPick(null);
    return result;
  });
  const busy = save.busy;
  const outcome = save.answer ?? null;
  const commit = (patch: PackConfigPatch): void => void save.run(patch);
  const on = config.enabled;
  const chosen = pick ?? config.decision;
  return (
    <div
      className="flex min-w-0 flex-col [&_[data-setting-hint]]:!overflow-visible [&_[data-setting-hint]]:!whitespace-normal"
      data-pack-settings=""
    >
      <SettingGroup label="Pack mode">
        <SettingRow
          name="Pack mode on this machine"
          hint="Ferrets may start helpers for parts of their work and pick the model each one runs on."
          explanation={
            <>
              Off: no ferret is told about it, and <span className="mono">fy new</span> refuses. Each ferret also has
              its own switch beside it; a change there takes effect at its next launch.
            </>
          }
          control={labelId => (
            <button
              type="button"
              role="switch"
              aria-checked={on}
              aria-labelledby={labelId}
              disabled={busy}
              onClick={() => commit({ enabled: !on })}
              data-pack-switch=""
              className={cn(
                SWITCH_CLASS,
                on ? 'border-accent bg-accent-soft text-accent' : 'border-border bg-surface-2 text-muted',
              )}
            >
              <span
                aria-hidden="true"
                className={cn('relative h-5 w-9 rounded-full transition-colors', on ? 'bg-accent' : 'bg-surface-3')}
              >
                <span
                  className={cn(
                    'absolute top-0.5 h-4 w-4 rounded-full bg-surface shadow transition-[left]',
                    on ? 'left-[18px]' : 'left-0.5',
                  )}
                />
              </span>
              {on ? 'On' : 'Off'}
            </button>
          )}
        />
      </SettingGroup>

      <SettingGroup label="Who picks the model">
        <li className="flex min-w-0 flex-col gap-3 py-3 pl-panel pr-1">
          <ChoiceCards
            label="Who picks the model"
            value={chosen}
            disabled={busy}
            onChange={next => setPick(next === config.decision ? null : (next as PackDecisionMode))}
            options={DECISIONS.map(option => ({ id: option.id, title: option.label, line: option.hint }))}
          />
          <span className="text-meta leading-base text-warn" data-pack-jev-cap="">
            Daily cap: ${config.jev.usdPerDay.toFixed(2)} (default ${DEFAULT_PACK_CONFIG.jev.usdPerDay.toFixed(2)}). Not
            in effect yet.
          </span>
          {pick === null ? null : (
            <div className="flex flex-wrap gap-2">
              <Button
                variant="primary"
                className="min-h-[44px]"
                disabled={busy}
                onClick={() => commit({ decision: pick })}
              >
                Apply
              </Button>
              <Button variant="ghost" className="min-h-[44px]" disabled={busy} onClick={() => setPick(null)}>
                Discard
              </Button>
            </div>
          )}
        </li>
      </SettingGroup>
      {config.decision === 'jev' ? (
        <NumbersForm config={config} settings={[JEV_CAP]} title="Jev cap" busy={busy} onSave={commit} />
      ) : null}

      <NumbersForm config={config} settings={LIMITS} title="Limits" busy={busy} onSave={commit} />
      <NumbersForm config={config} settings={PROBE} title="Probe" busy={busy} onSave={commit} />

      {outcome !== null && outcome.kind !== 'applied' ? (
        <p
          role="status"
          data-pack-outcome={outcome.kind}
          className={cn(
            'mx-0 mb-8 mt-0 rounded-control border px-3 py-2 text-meta leading-base',
            outcome.kind === 'refused'
              ? 'border-err-border bg-err-bg text-err'
              : 'border-warn-border bg-warn-bg text-warn',
          )}
        >
          {outcome.message}
        </p>
      ) : null}

      <RoutingPromptCard
        view={view}
        state={state}
        onAnswered={() => void state.refresh?.()}
        {...(daemon === undefined ? {} : { daemon })}
      />
    </div>
  );
}

function PackSettingsView({ state, daemon }: { readonly state: MachinePack; readonly daemon?: string }) {
  const { read } = state;
  if (read.kind === 'loading') return <Loading kind="bar" label="Reading Pack mode…" />;
  if (read.kind === 'failed')
    return (
      <p role="alert" className="m-0 text-meta text-err">
        {read.message}
      </p>
    );
  return <PackPanel view={read.view} state={state} {...(daemon === undefined ? {} : { daemon })} />;
}

function ConnectedPackSettings({
  client,
  configFiles,
}: {
  readonly client: PacksClient;
  readonly configFiles: ConfigFiles;
}) {
  return <PackSettingsView daemon={daemonOfClient(client)} state={useMachinePack(client, configFiles)} />;
}

/** The panel: an injected state (tests, harness) or the machine's own, read through the per-daemon client. */
export function PackSettingsSurface({
  client,
  configFiles,
  state,
}: {
  readonly client: PacksClient;
  readonly configFiles: ConfigFiles;
  readonly state?: MachinePack;
}) {
  return state === undefined ? (
    <ConnectedPackSettings client={client} configFiles={configFiles} />
  ) : (
    <PackSettingsView daemon={daemonOfClient(client)} state={state} />
  );
}

/** Settings › Pack mode, as the shell's settings frame takes one. */
export const PACK_SETTINGS_TAB = {
  id: 'pack',
  label: 'Pack mode',
  description: 'Whether ferrets may start helpers, who picks their models, the limits, and the routing prompt.',
  Surface: PackSettingsSurface,
} as const;
