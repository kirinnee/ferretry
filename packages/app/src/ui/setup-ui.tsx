/**
 * The small pieces a Settings tab draws with: a section, a note, and a set of choices that looks like one (today's
 * `fleet/setup/setup-ui`, shared so no settings port copies it again). Plain Studio tokens, so a theme restyles them
 * with the rest of Settings.
 */

import { onRadioGroupKeyDown } from '../compose/choice-cards.tsx';
import { type SettingSaves, SettingSavesNote } from '../compose/setting-form.tsx';
import { cn } from './lib/class-names.ts';
import { Check } from 'lucide-react';
import { type ReactNode, useId, useRef } from 'react';
import './setup-ui.css';

export function SetupSection({
  title,
  children,
  name,
  saves,
}: {
  readonly title: string;
  readonly children: ReactNode;
  readonly name?: string;
  /** WHEN this section saves, said under its heading (see `compose/setting-form.tsx`: one save model per kind of setting). */
  readonly saves?: SettingSaves;
}) {
  return (
    <section
      className="flex min-w-0 flex-col gap-2"
      data-setup-section={name}
      {...(saves === undefined ? {} : { 'data-setting-saves': saves, 'data-setting-group': title })}
    >
      <h4 className="m-0 text-meta font-semibold uppercase text-muted">{title}</h4>
      {saves === undefined ? null : <SettingSavesNote saves={saves} />}
      {children}
    </section>
  );
}

export function SetupNote({
  tone = 'pend',
  title,
  children,
  name,
  live = false,
}: {
  readonly tone?: 'ok' | 'warn' | 'err' | 'pend';
  readonly title?: ReactNode;
  readonly children?: ReactNode;
  readonly name?: string;
  /** Spoken when it appears: a result or a state change the person is waiting for. */
  readonly live?: boolean;
}) {
  return (
    <div
      role={live ? 'status' : undefined}
      data-setup-note={name}
      data-tone={tone}
      className={cn(
        'kt-panel flex min-w-0 flex-col gap-1 p-panel',
        tone === 'ok' && '!border-ok',
        tone === 'warn' && '!border-warn',
        tone === 'err' && '!border-err',
      )}
    >
      {title === undefined ? null : <p className="m-0 text-row font-semibold text-fg">{title}</p>}
      {children === undefined ? null : (
        <div className="flex min-w-0 flex-col gap-1 text-cell leading-base text-muted">{children}</div>
      )}
    </div>
  );
}

interface SetupChoice<T extends string> {
  readonly id: T;
  readonly title: ReactNode;
  readonly detail?: ReactNode;
  /** Shown under the detail: why it cannot be picked (E27), a command (E1). */
  readonly extra?: ReactNode;
  readonly disabled?: boolean;
}

interface ChoiceListProps<T extends string> {
  readonly legend: string;
  /** Hidden visually when the step's own sentence already asks the question. */
  readonly legendHidden?: boolean;
  readonly options: readonly SetupChoice<T>[];
  readonly name: string;
}

/**
 * Radio or checkbox cards in a real `fieldset`, laid in a wrapping ROW (each card 180–320 px, never a full-width stack;
 * they stack only when the row is narrower than one card). The card just picked settles once (`setup-ui.css`).
 * This is the shape `ChoiceCards` (r10 P1, `compose/choice-cards`) gives the onboarding pages; until P1 lands this
 * keeps the same one, and `RadioChoices` moves onto it then.
 * Each input is visually hidden inside its `<label>`,
 * and the fieldset is `relative` so the hidden input stays inside it rather than escaping to the
 * fixed app shell and scrolling it away when focused.
 */
function ChoiceList<T extends string>({
  legend,
  legendHidden = false,
  options,
  name,
  input,
  isChecked,
}: ChoiceListProps<T> & {
  readonly input: (option: SetupChoice<T>, id: string) => ReactNode;
  readonly isChecked: (option: SetupChoice<T>) => boolean;
}) {
  const uid = useId();
  // Only a card the person picked settles: resting on the saved value plays nothing.
  const picked = useRef<string | null>(null);
  return (
    <fieldset
      className="relative m-0 flex min-w-0 flex-wrap gap-2 border-0 p-0"
      data-setup-choices={name}
      onKeyDown={onRadioGroupKeyDown}
    >
      <legend className={legendHidden ? 'sr-only' : 'mb-1 block w-full text-cell font-medium text-fg'}>{legend}</legend>
      {options.map(option => {
        const id = `${uid}-${option.id}`;
        return (
          <label
            key={option.id}
            htmlFor={id}
            data-setup-choice={option.id}
            data-checked={isChecked(option)}
            data-picked={picked.current === option.id}
            onChange={() => {
              picked.current = option.id;
            }}
            className={cn(
              'fy-choice-card kt-panel relative flex min-h-[44px] min-w-0 cursor-pointer items-start gap-3 p-panel has-[:checked]:border-accent has-[:checked]:bg-accent-soft has-[:focus-visible]:outline-focus has-[:focus-visible]:outline-offset-focus',
              option.disabled === true ? 'cursor-not-allowed opacity-60' : 'hover:border-accent',
            )}
          >
            {input(option, id)}
            <span
              aria-hidden="true"
              className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border border-border-strong text-accent"
            >
              {isChecked(option) ? <Check size={12} /> : null}
            </span>
            <span className="flex min-w-0 flex-1 flex-col gap-1">
              <span className="[overflow-wrap:anywhere] text-row font-semibold text-fg">{option.title}</span>
              {option.detail === undefined ? null : (
                <span className="[overflow-wrap:anywhere] text-cell text-muted">{option.detail}</span>
              )}
              {option.extra}
            </span>
          </label>
        );
      })}
    </fieldset>
  );
}

export function RadioChoices<T extends string>({
  value,
  onChoose,
  ...props
}: ChoiceListProps<T> & { readonly value: T | null; readonly onChoose: (value: T) => void }) {
  const group = useId();
  return (
    <ChoiceList
      {...props}
      isChecked={option => option.id === value}
      input={(option, id) => (
        <input
          id={id}
          type="radio"
          name={group}
          className="sr-only"
          checked={option.id === value}
          disabled={option.disabled === true}
          onChange={() => onChoose(option.id)}
        />
      )}
    />
  );
}
