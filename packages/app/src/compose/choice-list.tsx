/**
 * CHOICE LIST: the one vertical list of choices a setup page asks. One rounded container, hairline dividers, a row of at
 * least 56px: `[icon] Title (status pill)` over ONE muted value line, and a tick on the right when the row is chosen.
 *
 *   <ChoiceList label="Which AI tools" mode="many" value={ticked} onChange={setTicked} min={1}
 *     groups={[{ id: 'here', label: 'On this computer', options: [{ id: 'claude', title: 'Claude Code', status: 'ready',
 *       value: 'Installed 2.1.0 · signed in' }] }]} />
 *
 * `mode="one"` is a native `role="radiogroup"` and shares `ChoiceCards`' key rule (`onRadioGroupKeyDown`): the arrows,
 * Home and End move the FOCUS only, Enter, Space or a click choose, and the chosen row is the one tab stop.
 * `mode="many"` is native checkboxes in a `role="group"`: every usable row is a tab stop, Space toggles, Enter does nothing
 * (so it never submits the page by accident). The status pill is part of the row's accessible DESCRIPTION, pill first
 * then the value line, so a screen reader hears "Codex, checkbox, checked. Sign in next. Installed 0.71.0 …".
 * An `unavailable` row is disabled (skipped by Tab and the arrows) but stays in the reading order so its reason is heard.
 *
 * Loading draws three skeleton rows and ticks nothing; an error says one line with Try again and keeps the rows;
 * empty draws the caller's node first. The select pulse is `ChoiceCards`': never on mount, never with motion reduced.
 * `layout="grid"` (Settings lists of 6-12 only; onboarding never uses it) is two tiles per row once the list is 560px wide.
 */

import { Check, ChevronRight } from 'lucide-react';
import { type KeyboardEvent, type ReactNode, useId, useState } from 'react';
import { useMotionAllowed } from '../ui/use-motion-allowed.ts';
import { onRadioGroupKeyDown } from './choice-cards.tsx';
import './choice-list.css';

export type ChoiceStatus = 'ready' | 'needs-sign-in' | 'not-installed' | 'unavailable';

const STATUS_WORDS: Readonly<Record<ChoiceStatus, string>> = {
  ready: 'Ready',
  'needs-sign-in': 'Sign in next',
  'not-installed': 'Not installed',
  unavailable: 'Unavailable',
};

export interface ChoiceListOption {
  readonly id: string;
  readonly title: string;
  /** ONE real line: a fact, never a restatement of the title. Clamped to two lines. */
  readonly value?: string;
  /** Drawn as a pill on the title line; `unavailable` also disables the row. */
  readonly status?: ChoiceStatus;
  /** Replaces the pill's words ("Coming"). */
  readonly statusLabel?: string;
  /** A second, accent pill ("Recommended"). */
  readonly badge?: string;
  /** Why the row is unavailable: shown as its value line and read by screen readers. */
  readonly reason?: string;
  /** A 20-28px mark; decorative. */
  readonly icon?: ReactNode;
  readonly disabled?: boolean;
  /** Drawn under the row only while it is chosen. */
  readonly detail?: ReactNode;
}

export interface ChoiceListGroup {
  readonly id: string;
  readonly label: string;
  readonly hint?: string;
  readonly options: readonly ChoiceListOption[];
}

export type ChoiceListProps = {
  /** The list's accessible name: the page's question. */
  readonly label: string;
  /** One group draws no heading. */
  readonly groups: readonly ChoiceListGroup[];
  readonly layout?: 'list' | 'grid';
  /** Every row is off (a save is in flight): none can be chosen. */
  readonly disabled?: boolean;
  readonly state?: 'ready' | 'loading' | 'error' | 'empty';
  readonly empty?: ReactNode;
  readonly error?: { readonly words: string; readonly retry: () => void };
  /** A last row that opens more ("Other models ›"). */
  readonly more?: { readonly title: string; readonly line?: string; readonly onOpen: () => void };
} & (
  | { readonly mode: 'one'; readonly value: string | null; readonly onChange: (id: string) => void }
  | {
      readonly mode: 'many';
      readonly value: readonly string[];
      readonly onChange: (ids: readonly string[]) => void;
      /** Fewer than this ticked sets `data-below-min` so the page can hold Next and say why. */
      readonly min?: number;
    }
);

/** Enter on a checkbox must not submit the page; Space (the native toggle) is untouched. */
const holdEnter = (event: KeyboardEvent<HTMLElement>): void => {
  if (event.key === 'Enter' && event.target instanceof HTMLInputElement && event.target.type === 'checkbox')
    event.preventDefault();
};

const SKELETONS = [0, 1, 2] as const;

export function ChoiceList(props: ChoiceListProps) {
  const { label, groups, layout = 'list', state = 'ready', empty, error, more } = props;
  const base = useId();
  const motion = useMotionAllowed();
  const [pulse, setPulse] = useState<string | null>(null);

  const chosen = (id: string): boolean => (props.mode === 'one' ? props.value === id : props.value.includes(id));
  const off = (option: ChoiceListOption): boolean =>
    props.disabled === true || option.disabled === true || option.status === 'unavailable';
  const usable = groups.flatMap(group => group.options).filter(option => !off(option));
  // One tab stop in choose-one: the chosen usable row, or the first usable one while nothing is chosen.
  const stop =
    props.mode === 'one' ? (usable.find(option => option.id === props.value)?.id ?? usable[0]?.id ?? null) : null;

  const toggle = (id: string): void => {
    if (props.mode === 'one') {
      if (props.value === id) return;
      setPulse(motion ? id : null);
      props.onChange(id);
      return;
    }
    const ticked = props.value.includes(id);
    setPulse(motion && !ticked ? id : null);
    props.onChange(ticked ? props.value.filter(other => other !== id) : [...props.value, id]);
  };

  const row = (option: ChoiceListOption, tile: boolean): ReactNode => {
    const selected = chosen(option.id);
    const disabled = off(option);
    const rowId = `${base}-${option.id}`;
    const pillWords = option.status === undefined ? undefined : (option.statusLabel ?? STATUS_WORDS[option.status]);
    const valueWords = option.status === 'unavailable' ? (option.reason ?? option.value) : option.value;
    const showDetail = selected && option.detail !== undefined;
    const describedBy = [
      pillWords === undefined ? null : `${rowId}-pill`,
      valueWords === undefined ? null : `${rowId}-value`,
    ]
      .filter((id): id is string => id !== null)
      .join(' ');
    return (
      <div className="fy-cl__item" key={option.id} data-choice-item={option.id}>
        <label
          className="fy-cl__row"
          data-choice={option.id}
          data-selected={selected}
          data-pulse={pulse === option.id}
          data-status={option.status}
          aria-disabled={disabled || undefined}
        >
          <input
            type={props.mode === 'one' ? 'radio' : 'checkbox'}
            name={`${base}-choice`}
            value={option.id}
            checked={selected}
            disabled={disabled}
            tabIndex={props.mode === 'one' && option.id !== stop ? -1 : 0}
            aria-labelledby={`${rowId}-title`}
            aria-describedby={describedBy === '' ? undefined : describedBy}
            aria-controls={showDetail ? `${rowId}-detail` : undefined}
            onChange={() => toggle(option.id)}
            className="sr-only"
          />
          {option.icon === undefined || tile ? null : (
            <span className="fy-cl__icon" aria-hidden="true">
              {option.icon}
            </span>
          )}
          <span className="fy-cl__text">
            <span className="fy-cl__head-line">
              <span className="fy-cl__title" id={`${rowId}-title`}>
                {option.title}
              </span>
              {pillWords === undefined ? null : (
                <span className="fy-cl__pill" id={`${rowId}-pill`} data-status={option.status}>
                  {pillWords}
                </span>
              )}
              {option.badge === undefined ? null : (
                <span className="fy-cl__pill" data-badge="">
                  {option.badge}
                </span>
              )}
            </span>
            {valueWords === undefined ? null : (
              <span className="fy-cl__value" id={`${rowId}-value`}>
                {valueWords}
              </span>
            )}
          </span>
          <span className="fy-cl__tick" aria-hidden="true">
            <Check size={14} strokeWidth={3} />
          </span>
        </label>
        {showDetail ? (
          <div className="fy-cl__detail" id={`${rowId}-detail`}>
            {option.detail}
          </div>
        ) : null}
      </div>
    );
  };

  const wrapper = (children: ReactNode): ReactNode =>
    props.mode === 'one' ? (
      <div role="radiogroup" aria-label={label} onKeyDown={onRadioGroupKeyDown} className="fy-cl__groups">
        {children}
      </div>
    ) : (
      <fieldset onKeyDown={holdEnter} className="fy-cl__groups">
        <legend className="sr-only">{label}</legend>
        {children}
      </fieldset>
    );

  const belowMin = props.mode === 'many' && props.min !== undefined && props.value.length < props.min;
  const loading = state === 'loading';
  const headed = groups.length > 1;
  const more_ =
    more === undefined ? null : (
      <button type="button" className="fy-cl__more" onClick={more.onOpen}>
        <span className="fy-cl__text">
          <span className="fy-cl__title">{more.title}</span>
          {more.line === undefined ? null : <span className="fy-cl__value">{more.line}</span>}
        </span>
        <ChevronRight size={16} aria-hidden="true" />
      </button>
    );

  return (
    <div
      className="fy-cl"
      data-choice-list=""
      data-mode={props.mode}
      data-layout={layout}
      data-state={state}
      data-below-min={belowMin || undefined}
      aria-busy={loading || undefined}
    >
      {loading ? (
        <div className="fy-cl__list">
          <span className="sr-only">Loading {label}</span>
          {SKELETONS.map(index => (
            <div className="fy-cl__skeleton" key={index} aria-hidden="true" />
          ))}
        </div>
      ) : (
        <>
          {state === 'empty' ? empty : null}
          {state === 'error' && error !== undefined ? (
            <p className="fy-cl__error" role="alert">
              {error.words}{' '}
              <button type="button" className="fy-inline-action" onClick={error.retry}>
                Try again
              </button>
            </p>
          ) : null}
          {wrapper(
            groups.map(group =>
              group.options.length === 0 ? null : (
                <div className="fy-cl__group" key={group.id} data-group={group.id}>
                  {headed ? (
                    <>
                      <p className="fy-cl__head">{group.label}</p>
                      {group.hint === undefined ? null : <p className="fy-cl__hint">{group.hint}</p>}
                    </>
                  ) : null}
                  <div className="fy-cl__list">{group.options.map(option => row(option, layout === 'grid'))}</div>
                </div>
              ),
            ),
          )}
          {more_ === null ? null : <div className="fy-cl__list fy-cl__list--more">{more_}</div>}
        </>
      )}
    </div>
  );
}
