/**
 * EVERY BOARD FILTER, in one compact row: project, machine, ferret, kind, PR state, activity, state, lane,
 * Mine, and the Created and Last touched ranges (Any · Today · 7 days · 30 days · Custom).
 *
 * The component holds no filter of its own: it draws `filters` and hands the next set to `onChange`, which
 * the page writes to the URL, so a view is linkable and the back button walks it. Choices it cannot know
 * (projects, machines, ferrets, lane names) arrive as props from the data the page already read.
 */

import {
  BoardActivityFilterSchema,
  BoardPrStateFilterSchema,
  BoardStateFilterSchema,
  type BoardProjectId,
  CardKindSchema,
} from '../../contract/index.ts';
import { Bot, ListFilter, X } from 'lucide-react';
import { useId, useState } from 'react';
import { type BoardDateRange, type BoardFilters, NO_BOARD_FILTERS, NO_DATE_RANGE } from '../lib/board-model.ts';
import type { DaemonId } from '../lib/machine.ts';
import { activeFilterCount } from '../lib/board-view.ts';
import { BottomSheet, SelectBox } from '@ferretry/app/ui';

export interface BoardFilterChoices {
  readonly projects: readonly { readonly id: BoardProjectId; readonly name: string }[];
  readonly machines: readonly { readonly daemonId: DaemonId; readonly name: string }[];
  readonly ferrets: readonly { readonly id: string; readonly name: string }[];
  readonly lanes: readonly string[];
}

export interface BoardFiltersProps {
  readonly filters: BoardFilters;
  readonly onChange: (next: BoardFilters) => void;
  readonly choices: BoardFilterChoices;
  /** The Archive reads closed and dropped cards: its State choice is "both", "closed" or "dropped". */
  readonly archive?: boolean;
  /** A ferret that is the page's own default scope: it is not an advanced filter, so it is not counted. */
  readonly quietFerret?: string | null;
  /** Whether the daemons tell human cards from agent cards: the "Show private" filter is offered only then. */
  readonly splitsAgents?: boolean;
  /**
   * The project the page is pinned to (a project's own Board tab): no project picker is offered, the pin is not an advanced
   * filter so it is not counted, and "Clear" keeps it. Absent: the board's own screen, every project.
   */
  readonly pinnedProject?: BoardProjectId | null;
}

/** What "Clear" resets: every filter, but not the choice of seeing agent tasks (that is a view, not a filter). */
const cleared = (filters: BoardFilters, pinned: BoardProjectId | null): BoardFilters => ({
  ...NO_BOARD_FILTERS,
  agents: filters.agents,
  project: pinned,
});

/**
 * "Show private": the private cards, the ferrets' own bookkeeping (sub-cards and helper cards), off by default and
 * remembered per device. It is on whenever a ferret or an activity is chosen (those show private cards by
 * themselves), so it is drawn pressed and locked then. It absorbs the older "Ferret cards" filter; its field and
 * URL parameter stay `agents`, so a saved link keeps working.
 */
/** Whether a ferret or an activity is chosen, which shows private tasks by itself. */
const privateForced = (filters: BoardFilters): boolean =>
  !filters.agents && (filters.ferret !== null || filters.activity !== null);

export function InternalToggle({ filters, onChange }: Pick<BoardFiltersProps, 'filters' | 'onChange'>) {
  const forced = privateForced(filters);
  return (
    <label
      className="fy-board-filters__agents"
      data-forced={forced ? '' : undefined}
      title={
        forced
          ? 'Private tasks show while a ferret or an activity is chosen'
          : 'Private tasks: the ferrets’ own bookkeeping, sub-tasks and helper tasks'
      }
    >
      <input
        checked={filters.agents || forced}
        data-filter="agents"
        disabled={forced}
        onChange={event => onChange({ ...filters, agents: event.target.checked })}
        type="checkbox"
      />
      <Bot aria-hidden="true" size={12} />
      Show private
    </label>
  );
}

const ACTIVITY_LABEL: Readonly<Record<string, string>> = {
  active: 'Active',
  idle: 'Idle',
  stale: 'Stale',
  orphaned: 'Orphaned',
  blocked: 'Blocked',
};

const PR_LABEL: Readonly<Record<string, string>> = {
  none: 'No PR',
  draft: 'Draft',
  open: 'Open',
  ci_red: 'CI red',
  merged: 'Merged',
  released: 'Released',
};

const STATE_LABEL: Readonly<Record<string, string>> = {
  open: 'Open',
  closed: 'Closed',
  dropped: 'Dropped',
  all: 'All',
};

const KIND_LABEL: Readonly<Record<string, string>> = {
  bug: 'Bug',
  feature: 'Feature',
  infra: 'Infra',
  chore: 'Chore',
};

const label = (names: Readonly<Record<string, string>>, value: string): string => names[value] ?? value;

const countedFilters = (filters: BoardFilters, quietFerret: string | null, pinned: BoardProjectId | null): number =>
  activeFilterCount({
    ...filters,
    ...(filters.ferret !== null && filters.ferret === quietFerret ? { ferret: null } : {}),
    ...(pinned !== null && filters.project === pinned ? { project: null } : {}),
  });

/**
 * The number on the Filters button: the filters that narrow the board, and one more while the person has switched Show private ON
 * where the daemon has any. Show private is behind the button, and private tasks standing on the board would otherwise have nothing
 * saying why. A ferret or an activity that brings private tasks along is a counted filter already. "Clear" is for the filters only:
 * it keeps that view choice.
 */
const shownCount = (counted: number, filters: BoardFilters, splitsAgents: boolean): number =>
  counted + (splitsAgents && filters.agents ? 1 : 0);

interface SelectProps {
  readonly name: string;
  readonly title: string;
  readonly value: string;
  readonly any: string;
  readonly options: readonly { readonly value: string; readonly label: string }[];
  readonly onPick: (value: string | null) => void;
}

/** A filter is a SelectBox: its own drawn list (a search field once it is long), a centred dialog on a phone. `is-set` tints a filter that is on. */
const filterClass = (set: boolean): string => (set ? 'fy-board-filters__select is-set' : 'fy-board-filters__select');

function FilterSelect({ name, title, value, any, options, onPick }: SelectProps) {
  return (
    <span className="contents" data-filter={name}>
      <SelectBox
        className={filterClass(value !== '')}
        label={title}
        onChange={next => onPick(next === '' ? null : next)}
        options={[{ value: '', label: any }, ...options]}
        value={value}
      />
    </span>
  );
}

const PRESETS = [
  { value: 'today', label: 'Today' },
  { value: '7d', label: '7 days' },
  { value: '30d', label: '30 days' },
] as const;

interface RangeProps {
  readonly name: 'created' | 'touched';
  readonly title: string;
  readonly range: BoardDateRange;
  readonly onChange: (next: BoardDateRange) => void;
}

/** A date range: a preset, or `Custom` which unfolds a from and a to. */
function DateRangeField({ name, title, range, onChange }: RangeProps) {
  const [custom, setCustom] = useState(range.preset === null && (range.from !== null || range.to !== null));
  const value = range.preset ?? (custom ? 'custom' : '');
  return (
    <span className="fy-board-filters__range" data-filter={name}>
      <span className="contents" data-filter={`${name}-preset`}>
        <SelectBox
          className={filterClass(value !== '')}
          label={title}
          onChange={next => {
            if (next === 'custom') {
              setCustom(true);
              onChange(NO_DATE_RANGE);
              return;
            }
            setCustom(false);
            const preset = PRESETS.find(candidate => candidate.value === next);
            onChange(preset === undefined ? NO_DATE_RANGE : { preset: preset.value, from: null, to: null });
          }}
          options={[
            { value: '', label: `${title}: any` },
            ...PRESETS.map(preset => ({
              value: preset.value,
              label: `${title}: ${preset.label.toLocaleLowerCase()}`,
            })),
            { value: 'custom', label: `${title}: custom…` },
          ]}
          value={value}
        />
      </span>
      {custom && range.preset === null ? (
        <span className="fy-board-filters__dates">
          <input
            aria-label={`${title} from`}
            className="fy-board-filters__date"
            max={range.to ?? undefined}
            onChange={event => onChange({ preset: null, from: event.target.value || null, to: range.to })}
            type="date"
            value={range.from ?? ''}
          />
          <span aria-hidden="true">–</span>
          <input
            aria-label={`${title} to`}
            className="fy-board-filters__date"
            min={range.from ?? undefined}
            onChange={event => onChange({ preset: null, from: range.from, to: event.target.value || null })}
            type="date"
            value={range.to ?? ''}
          />
        </span>
      ) : null}
    </span>
  );
}

const optionsOf = (values: readonly string[], names: Readonly<Record<string, string>>) =>
  values.map(value => ({ value, label: label(names, value) }));

interface FieldsProps {
  readonly filters: BoardFilters;
  readonly onChange: (next: BoardFilters) => void;
  readonly choices: BoardFilterChoices;
  readonly archive: boolean;
  /** The project the page is pinned to: its picker is not drawn. */
  readonly pinned: BoardProjectId | null;
}

/** Every filter control, as one run of fields; the bar lays them in a row and the phone sheet in a column. */
function BoardFilterFields({ filters, onChange, choices, archive, pinned }: FieldsProps) {
  const set = (patch: Partial<BoardFilters>): void => onChange({ ...filters, ...patch });
  const laneChoices =
    filters.lane === null || choices.lanes.includes(filters.lane) ? choices.lanes : [...choices.lanes, filters.lane];
  return (
    <>
      {pinned === null ? (
        <FilterSelect
          any="All projects"
          name="project"
          onPick={value => set({ project: value as BoardProjectId | null })}
          options={choices.projects.map(project => ({ value: project.id, label: project.name }))}
          title="Project"
          value={filters.project ?? ''}
        />
      ) : null}
      {choices.machines.length > 1 ? (
        <FilterSelect
          any="All machines"
          name="machine"
          onPick={value => set({ machine: value as DaemonId | null })}
          options={choices.machines.map(machine => ({ value: machine.daemonId, label: machine.name }))}
          title="Machine"
          value={filters.machine ?? ''}
        />
      ) : null}
      <FilterSelect
        any="All ferrets"
        name="ferret"
        onPick={value => set({ ferret: value })}
        options={choices.ferrets.map(ferret => ({ value: ferret.id, label: ferret.name }))}
        title="Ferret"
        value={filters.ferret ?? ''}
      />
      <FilterSelect
        any="All kinds"
        name="kind"
        onPick={value => set({ kind: CardKindSchema.safeParse(value).data ?? null })}
        options={optionsOf(CardKindSchema.options, KIND_LABEL)}
        title="Kind"
        value={filters.kind ?? ''}
      />
      <FilterSelect
        any="Any PR"
        name="pr"
        onPick={value => set({ pr: BoardPrStateFilterSchema.safeParse(value).data ?? null })}
        options={optionsOf(BoardPrStateFilterSchema.options, PR_LABEL)}
        title="PR state"
        value={filters.pr ?? ''}
      />
      <FilterSelect
        any="Any activity"
        name="activity"
        onPick={value => set({ activity: BoardActivityFilterSchema.safeParse(value).data ?? null })}
        options={optionsOf(BoardActivityFilterSchema.options, ACTIVITY_LABEL)}
        title="Activity"
        value={filters.activity ?? ''}
      />
      <span className="contents" data-filter="state">
        <SelectBox
          className={filterClass(filters.state !== NO_BOARD_FILTERS.state)}
          label="State"
          onChange={next => set({ state: BoardStateFilterSchema.parse(next) })}
          options={BoardStateFilterSchema.options
            .filter(state => !archive || state !== 'all')
            .map(state => ({
              value: state,
              label:
                archive && state === 'open'
                  ? 'Closed + dropped'
                  : `State: ${label(STATE_LABEL, state).toLocaleLowerCase()}`,
            }))}
          value={filters.state}
        />
      </span>
      <FilterSelect
        any="All lanes"
        name="lane"
        onPick={value => set({ lane: value })}
        options={laneChoices.map(lane => ({ value: lane, label: lane }))}
        title="Lane"
        value={filters.lane ?? ''}
      />
      <label className="fy-board-filters__mine">
        <input
          checked={filters.mine}
          data-filter="mine"
          onChange={event => set({ mine: event.target.checked })}
          type="checkbox"
        />
        Mine
      </label>
      <DateRangeField name="created" onChange={created => set({ created })} range={filters.created} title="Created" />
      <DateRangeField name="touched" onChange={touched => set({ touched })} range={filters.touched} title="Touched" />
    </>
  );
}

/** What the big screen's Filters button needs: its own state is the page's, because the fields open under the page's toolbar line, not under the button. */
export interface BoardFilterToggleProps extends Omit<BoardFiltersProps, 'choices' | 'archive'> {
  readonly open: boolean;
  readonly onToggle: () => void;
}

/** The button of the big screen's one toolbar line: "Filters", how many are on, and "Clear" while any is. */
export function BoardFilterToggle({
  filters,
  onChange,
  open,
  onToggle,
  quietFerret = null,
  splitsAgents = false,
  pinnedProject = null,
}: BoardFilterToggleProps) {
  const count = countedFilters(filters, quietFerret, pinnedProject);
  const shown = shownCount(count, filters, splitsAgents);
  return (
    <span className="fy-board-filters__bar">
      {count > 0 ? (
        <button
          className="fy-board-filters__clear"
          onClick={() => onChange(cleared(filters, pinnedProject))}
          type="button"
        >
          <X aria-hidden="true" size={11} />
          Clear
        </button>
      ) : null}
      <button
        aria-controls="board-filter-fields"
        aria-expanded={open}
        className="fy-board-filters__toggle"
        onClick={onToggle}
        type="button"
      >
        <ListFilter aria-hidden="true" size={12} />
        Filters
        {shown > 0 ? <span className="fy-board-filters__n">{shown}</span> : null}
      </button>
    </span>
  );
}

/** The opened Filters, under the toolbar line: "Show private" first (the daemon says whether it has private tasks), then every field. */
export function BoardFilterPanel({
  filters,
  onChange,
  choices,
  archive = false,
  splitsAgents = false,
  pinnedProject = null,
}: Omit<BoardFiltersProps, 'quietFerret'>) {
  return (
    <div className="fy-board-filters__row" id="board-filter-fields">
      {splitsAgents ? <InternalToggle filters={filters} onChange={onChange} /> : null}
      <BoardFilterFields
        archive={archive}
        choices={choices}
        filters={filters}
        onChange={onChange}
        pinned={pinnedProject}
      />
    </div>
  );
}

/**
 * The phone's filters: a button that opens a bottom sheet holding every field, "Show private" included (a touch-sized
 * toggle would add a row to the header), so the page keeps its height.
 * Fields apply as they are picked (the URL is the state); "Done" only closes the sheet.
 */
export function BoardFilterSheet({
  filters,
  onChange,
  choices,
  archive = false,
  quietFerret = null,
  splitsAgents = false,
  pinnedProject = null,
}: BoardFiltersProps) {
  const [open, setOpen] = useState(false);
  const count = countedFilters(filters, quietFerret, pinnedProject);
  const shown = shownCount(count, filters, splitsAgents);
  const titleId = useId();
  return (
    <div className="fy-board-filters" data-sheet="">
      <div className="fy-board-filters__bar">
        <button
          aria-controls="board-filter-sheet"
          aria-expanded={open}
          aria-haspopup="dialog"
          className="fy-board-filters__toggle"
          onClick={() => setOpen(true)}
          type="button"
        >
          <ListFilter aria-hidden="true" size={14} />
          <span className="fy-board-filters__label">Filters</span>
          {shown > 0 ? <span className="fy-board-filters__n">{shown}</span> : null}
        </button>
        {count > 0 ? (
          <button
            className="fy-board-filters__clear"
            onClick={() => onChange(cleared(filters, pinnedProject))}
            type="button"
          >
            <X aria-hidden="true" size={12} />
            Clear
          </button>
        ) : null}
      </div>
      <BottomSheet
        closeLabel="Close filters"
        id="board-filter-sheet"
        labelledBy={titleId}
        onClose={() => setOpen(false)}
        open={open}
        panelClassName="fy-board-filter-sheet"
      >
        <h2 className="fy-board-filter-sheet__title" id={titleId}>
          Filters
        </h2>
        <div className="fy-board-filter-sheet__fields">
          {splitsAgents ? <InternalToggle filters={filters} onChange={onChange} /> : null}
          <BoardFilterFields
            archive={archive}
            choices={choices}
            filters={filters}
            onChange={onChange}
            pinned={pinnedProject}
          />
        </div>
        <div className="fy-board-filter-sheet__actions">
          {count > 0 ? (
            <button
              className="kt-btn"
              data-variant="ghost"
              onClick={() => onChange(cleared(filters, pinnedProject))}
              type="button"
            >
              Clear all
            </button>
          ) : null}
          <button className="kt-btn" data-variant="primary" onClick={() => setOpen(false)} type="button">
            Done
          </button>
        </div>
      </BottomSheet>
    </div>
  );
}
