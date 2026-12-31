/**
 * THE MODEL FIELD every form shares (docs/model-catalog.md): the new-session form, Settings › Warden's
 * investigation model and a lessons scan's model. It lists exactly the chosen login's catalog, grouped
 * by tier with the default marked, and offers "Custom id…" for a provider that takes ids beyond its
 * catalog. A `SelectBox` (the app's own select: a popover under a mouse, a centred dialog on a phone, a search box once the
 * list is long), so every theme draws it and a screen reader reads a listbox.
 *
 * The live session pickers (the composer's chip and Info › Runtime) are menus instead, because choosing
 * there is an action sent to a running harness; they group by the same tiers (`./model-tiers.ts`).
 */
import type { LocalModelsSnapshot } from './local-models-note.tsx';
import { useId, useMemo, useState } from 'react';
import type { ClipboardWriter } from './copy-button.tsx';
import { type LiveModelList, type LiveModelPicker, liveModelPicker } from './live-model-list.ts';
import { CUSTOM_MODEL_ID, contextWords, groupByTier, type ModelTier } from './model-tiers.ts';
import { LocalModelsNote, localNote } from './local-models-note.tsx';
import { SelectBox, type SelectOption } from './select-box.tsx';

/** The option that reveals the custom id box. Not a model id: the grammar has no leading space. */
const CUSTOM = ' custom';

/** One model a login offers, as a model field lists it (a login's catalog entry: tier, window, efforts, fast mode). */
export interface ModelChoice {
  readonly id: string;
  readonly available: boolean;
  readonly label?: string;
  readonly tier?: ModelTier;
  readonly context?: number;
  /** The reasoning efforts it takes; empty when it takes none. Absent when no catalog says. */
  readonly efforts?: readonly string[];
  readonly defaultEffort?: string;
  /** Whether the CLI offers fast mode on it; absent when the daemon did not say. */
  readonly fast?: boolean;
  /** Installed on this machine, as the local server (Ollama) reported it, rather than listed by the catalog. */
  readonly local?: true;
}

/**
 * What the login's live model list (docs/model-catalog.md § Live model list) adds to the field: the list the daemon holds (or
 * none yet), the time it is judged against, the provider's name for "New from …", and "Refresh list" when this browser may
 * press it (`fleet.configure`): absent for a limited device, so the button is never drawn to be refused.
 */
export interface LiveModels {
  readonly list: LiveModelList | undefined;
  /** Epoch milliseconds: the list is stale when it is a day old by this clock. */
  readonly now: number;
  readonly providerLabel: string;
  readonly refresh?: { readonly run: () => void; readonly busy: boolean };
}

export interface ModelSelectProps {
  readonly id: string;
  /** The field's name, for a screen reader and the phone dialog's title; the caller's visible `<label htmlFor>` carries the same words. */
  readonly label?: string;
  readonly models: readonly ModelChoice[];
  /** The model chosen; `""` means the login's default. */
  readonly value: string;
  readonly onChange: (value: string) => void;
  /** What a blank choice launches with, named in the first option. */
  readonly defaultModel: string | null;
  /** The first option's words, before the default's name. */
  readonly defaultLabel?: string;
  /** Whether the provider takes ids beyond the list. */
  readonly customIds: boolean;
  /** The last option's words (it opens the text box for an id beyond the list); "Custom id…" when a form does not say. */
  readonly customLabel?: string;
  readonly disabled?: boolean;
  readonly 'aria-describedby'?: string;
  /** What the daemon last read from a local server (Ollama), for a login whose catalog detects one. */
  readonly local?: LocalModelsSnapshot | null;
  /** The login's live model list, when it has one or may be asked for one. */
  readonly live?: LiveModels;
  /**
   * The one quiet line a form wants under the picker from its first draw, said while no live list has been read (the
   * list's own line then replaces it). With it the line is always there, so it never appears or vanishes when the
   * list answers. Absent: the line exists only for a login with a live list.
   */
  readonly idleNote?: string;
  /** The clipboard the note's copy button writes to; the browser's by default. */
  readonly write?: ClipboardWriter;
}

const nameOf = (models: readonly ModelChoice[], id: string | null): string | undefined =>
  id === null ? undefined : (models.find(model => model.id === id)?.label ?? id);

/** What a reader weighs an option by, after its name. */
const optionHint = (
  model: ModelChoice,
  defaultModel: string | null,
  notOffered: ReadonlySet<string> | undefined,
): string | undefined =>
  [
    model.id === defaultModel ? 'default' : undefined,
    model.local === true ? 'installed here' : undefined,
    contextWords(model.context),
    model.available ? undefined : 'not on this login',
    notOffered?.has(model.id) === true ? 'not offered to this key' : undefined,
  ]
    .filter(part => part !== undefined)
    .join(' · ') || undefined;

/**
 * The catalog as a select's options: the login's default first, each tier a heading, then the live list's "New from <provider>"
 * rows (offered, never adopted: the default is the caller's and is not read from the list), "Custom id…" last when the
 * provider takes any id. A curated model the list lacks stays pickable and says so.
 */
function optionsFor(
  models: readonly ModelChoice[],
  defaultModel: string | null,
  defaultLabel: string,
  customIds: boolean,
  customLabel: string,
  live: { readonly picker: LiveModelPicker; readonly providerLabel: string } | undefined,
): readonly SelectOption[] {
  const defaultName = nameOf(models, defaultModel);
  const hintOf = (model: ModelChoice): { readonly hint?: string } => {
    const hint = optionHint(model, defaultModel, live?.picker.notOffered);
    return hint === undefined ? {} : { hint };
  };
  return [
    { value: '', label: defaultName === undefined ? defaultLabel : `${defaultLabel} (${defaultName})` },
    ...groupByTier(models).flatMap(group =>
      group.items.map(
        (model): SelectOption => ({
          value: model.id,
          label: model.label ?? model.id,
          ...hintOf(model),
          ...(group.heading === undefined ? {} : { group: group.heading }),
          ...(model.available ? {} : { disabled: true }),
        }),
      ),
    ),
    ...(live === undefined
      ? []
      : live.picker.newIds.map(
          (id): SelectOption => ({
            value: id,
            label: id,
            hint: 'not reviewed',
            group: `New from ${live.providerLabel}`,
          }),
        )),
    ...(customIds ? [{ value: CUSTOM, label: customLabel }] : []),
  ];
}

export function ModelSelect({
  customIds,
  customLabel = 'Custom id…',
  defaultLabel = 'Login default',
  defaultModel,
  disabled = false,
  id,
  label = 'Model',
  models,
  live,
  local,
  idleNote,
  onChange,
  value,
  write,
  'aria-describedby': describedBy,
}: ModelSelectProps) {
  const liveList = live?.list;
  const liveNow = live?.now ?? 0;
  const providerLabel = live?.providerLabel;
  const picker = useMemo(
    () => (liveList === undefined ? undefined : liveModelPicker(models, liveList, liveNow)),
    [models, liveList, liveNow],
  );
  const listed = value === '' || models.some(model => model.id === value) || picker?.newIds.includes(value) === true;
  const [custom, setCustom] = useState(!listed);
  const customId = useId();
  const noteId = useId();
  const described = [describedBy, localNote(local) === null ? undefined : noteId]
    .filter(part => part !== undefined)
    .join(' ');
  const typed = value.trim();
  const problem = custom && typed.length > 0 && !CUSTOM_MODEL_ID.test(typed);
  const options = useMemo(
    () =>
      optionsFor(
        models,
        defaultModel,
        defaultLabel,
        customIds,
        customLabel,
        picker === undefined || providerLabel === undefined ? undefined : { picker, providerLabel },
      ),
    [models, defaultModel, defaultLabel, customIds, customLabel, picker, providerLabel],
  );
  return (
    <>
      <SelectBox
        aria-describedby={described === '' ? undefined : described}
        disabled={disabled}
        id={id}
        label={label}
        onChange={next => {
          if (next === CUSTOM) {
            setCustom(true);
            onChange('');
            return;
          }
          setCustom(false);
          onChange(next);
        }}
        options={options}
        value={custom ? CUSTOM : value}
      />
      <LiveListLine idleNote={idleNote} live={live} picker={picker} />
      <LocalModelsNote id={noteId} local={local} {...(write === undefined ? {} : { write })} />
      {custom ? (
        <>
          <input
            aria-describedby={problem ? `${customId}-problem` : undefined}
            aria-label="Custom model id"
            className="kt-input mono mt-2 w-full"
            disabled={disabled}
            id={customId}
            onChange={event => onChange(event.target.value)}
            placeholder="provider/model-id"
            spellCheck={false}
            value={value}
          />
          {problem ? (
            <p className="mt-1 mb-0 text-err text-meta" id={`${customId}-problem`}>
              One word: letters, digits and . _ : ~ / @ + - (a context suffix such as [1m] is fine).
            </p>
          ) : null}
        </>
      ) : null}
    </>
  );
}

/**
 * One quiet line under the field about the live list: how old it is (flagged when it is a day or more, which means the
 * provider could not be asked again) and "Refresh list" when this browser may press it. Nothing at all when there is no
 * list, no way to ask for one and no `idleNote`.
 *
 * The line is as tall with the link as without it (the link's touch target is the line's own minimum, pulled up by the touch
 * floor the way the links under Works in are), so the field below never moves when the list answers.
 */
function LiveListLine({
  live,
  picker,
  idleNote,
}: {
  readonly live: LiveModels | undefined;
  readonly picker: LiveModelPicker | undefined;
  readonly idleNote: string | undefined;
}) {
  const refresh = live?.refresh;
  if (picker === undefined && refresh === undefined && idleNote === undefined) return null;
  const words =
    picker === undefined
      ? (idleNote ?? `No model list from ${live?.providerLabel ?? 'the provider'} yet.`)
      : picker.stale
        ? `List out of date: read ${picker.readAgo}.`
        : `List read ${picker.readAgo}.`;
  return (
    <div
      className="mb-[calc(var(--target-floor)*-0.27)] mt-[calc(6px_-_var(--target-floor)*0.136)] flex min-h-[var(--target-floor)] min-w-0 flex-wrap items-center gap-x-2 text-meta leading-base text-muted"
      data-live-model-list={live === undefined || picker === undefined ? 'none' : picker.stale ? 'stale' : 'fresh'}
    >
      <span className={picker?.stale === true ? 'text-warn' : undefined}>{words}</span>
      {refresh === undefined ? null : (
        // A plain link, not a button-shaped one. Pressed, it is `aria-disabled` rather than `disabled`, so it keeps focus
        // and a second press does nothing.
        <button
          aria-busy={refresh.busy || undefined}
          aria-disabled={refresh.busy || undefined}
          className="min-h-[var(--target-floor)] whitespace-nowrap font-medium underline hover:text-fg"
          data-live-model-refresh=""
          onClick={() => {
            if (!refresh.busy) refresh.run();
          }}
          type="button"
        >
          {refresh.busy ? 'Refreshing…' : 'Refresh list'}
        </button>
      )}
    </div>
  );
}
