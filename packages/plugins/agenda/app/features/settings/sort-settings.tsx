/**
 * "Agenda" section of the Agenda's settings: what a swipe does, what Later means, and how Skip and Later are shown.
 * Kept on THIS device (`lib/sort-preferences.ts`). Render-only: the view gets the preferences and a patch callback.
 */
import { formatTimeOfDay, parseTimeOfDay } from '../../lib/notification-filter.ts';
import {
  type LaterDefault,
  SHOW_MODES,
  type ShowMode,
  type SortPreferences,
  SWIPE_ACTIONS,
  type SwipeAction,
} from '../../lib/sort-preferences.ts';
import { cn } from '../../shell.ts';

const ACTION_LABEL: Readonly<Record<SwipeAction, string>> = { skip: 'Skip', later: 'Later', nothing: 'Nothing' };
const SHOW_LABEL: Readonly<Record<ShowMode, string>> = { swipe: 'Swipe', menu: 'Menu', buttons: 'Buttons' };

const OTHER_DEFAULT: LaterDefault = { minute: 9 * 60, days: 1 };
const MAX_DAYS = 30;

const LATER_CHOICES: readonly { readonly key: string; readonly label: string; readonly value: LaterDefault }[] = [
  { key: '1h', label: '1 hour', value: '1h' },
  { key: '4h', label: '4 hours', value: '4h' },
  { key: 'tomorrow-9', label: 'Tomorrow 9 AM', value: 'tomorrow-9' },
  { key: 'other', label: 'Other', value: OTHER_DEFAULT },
];

const laterKey = (later: LaterDefault): string => (typeof later === 'string' ? later : 'other');

function Choice<T>({
  name,
  value,
  options,
  onPick,
  grid = false,
}: {
  /** Two by two: four options never leave one alone on a second row. */
  readonly grid?: boolean;
  readonly name: string;
  readonly value: string;
  readonly options: readonly { readonly key: string; readonly label: string; readonly value: T }[];
  readonly onPick: (next: T) => void;
}) {
  return (
    <fieldset
      aria-label={name}
      className={cn('m-0 min-w-0 gap-2 border-0 p-0', grid ? 'grid grid-cols-2' : 'flex flex-wrap')}
    >
      {options.map(option => {
        const on = option.key === value;
        return (
          <button
            key={option.key}
            type="button"
            data-choice=""
            aria-pressed={on}
            onClick={() => onPick(option.value)}
            className={cn(
              'min-h-[44px] rounded-control border px-control-x text-ui text-fg transition-colors',
              on
                ? 'border-border-strong bg-surface-2 font-semibold'
                : 'border-border bg-transparent hover:border-accent',
            )}
          >
            {option.label}
          </button>
        );
      })}
    </fieldset>
  );
}

const swipeOptions = SWIPE_ACTIONS.map(action => ({ key: action, label: ACTION_LABEL[action], value: action }));
const showOptions = SHOW_MODES.map(mode => ({ key: mode, label: SHOW_LABEL[mode], value: mode }));

export interface SortSettingsViewProps {
  readonly preferences: SortPreferences;
  readonly onChange: (patch: Partial<SortPreferences>) => void;
}

export function SortSettingsView({ preferences, onChange }: SortSettingsViewProps) {
  const { later } = preferences;
  return (
    <section className="mt-8 flex flex-col gap-4 border-t border-border-soft pt-6" aria-label="Swipes and Later">
      <h2 className="m-0 text-title font-semibold leading-tight text-fg">Swipes and Later</h2>
      <p className="m-0 text-ui leading-base text-muted">Kept on this device.</p>
      <div className="flex flex-col gap-2 border-b border-border-soft pb-4">
        <span className="text-ui text-fg">Swipe left</span>
        <Choice name="Swipe left" value={preferences.left} options={swipeOptions} onPick={left => onChange({ left })} />
      </div>
      <div className="flex flex-col gap-2 border-b border-border-soft pb-4">
        <span className="text-ui text-fg">Swipe right</span>
        <Choice
          name="Swipe right"
          value={preferences.right}
          options={swipeOptions}
          onPick={right => onChange({ right })}
        />
      </div>
      <div className="flex flex-col gap-2 border-b border-border-soft pb-4">
        <span className="text-ui text-fg">Later means</span>
        <p className="m-0 text-ui leading-base text-muted">When the clock and a Later swipe bring it back.</p>
        <Choice
          grid
          name="Later means"
          value={laterKey(later)}
          options={LATER_CHOICES}
          onPick={next => onChange({ later: typeof next === 'string' || typeof later === 'string' ? next : later })}
        />
        {typeof later !== 'string' && (
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <label className="flex min-h-[44px] items-center gap-2 text-ui text-fg">
              At
              <input
                type="time"
                value={formatTimeOfDay(later.minute)}
                onChange={event => {
                  const minute = parseTimeOfDay(event.target.value);
                  if (minute !== null) onChange({ later: { ...later, minute } });
                }}
                className="min-h-[44px] rounded-control border border-border bg-surface px-2 text-ui text-fg"
              />
            </label>
            <label className="flex min-h-[44px] items-center gap-2 text-ui text-fg">
              Days ahead
              <input
                type="number"
                inputMode="numeric"
                min={0}
                max={MAX_DAYS}
                value={later.days}
                onChange={event => {
                  const days = Number(event.target.value);
                  if (Number.isInteger(days) && days >= 0 && days <= MAX_DAYS) onChange({ later: { ...later, days } });
                }}
                className="min-h-[44px] w-20 rounded-control border border-border bg-surface px-2 text-ui text-fg"
              />
            </label>
          </div>
        )}
      </div>
      <div className="flex flex-col gap-2 border-b border-border-soft pb-4">
        <span className="text-ui text-fg">In Answer quickly, show Skip and Later as</span>
        <Choice
          name="Show Skip and Later as"
          value={preferences.show}
          options={showOptions}
          onPick={show => onChange({ show })}
        />
      </div>
    </section>
  );
}
