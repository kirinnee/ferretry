/**
 * THE COMMAND TREE of Time's Calls: what ran INSIDE the shell commands of one ferret, by kind of work, then by program (the call meter's
 * closed words) and what it started, or flat by program over all kinds. A row opens on a tap anywhere on its name. Each bar has two parts
 * (solid: about the time with nothing running under it; striped: the time in what it started), so "nix, or what runs under nix?" shows at
 * a glance. Work done outside the ferret is said NOT to be measured. A real table: a screen reader reads the same facts as the bars show.
 */
import { SegmentedChoice } from '@ferretry/app/ui';
import { type CSSProperties, type ReactNode, useMemo, useState } from 'react';
import type { CommandGroup, CommandTree } from '../../../contract/index.ts';
import {
  awayLine,
  filterSummary,
  filterTree,
  firstOpen,
  kindIsOn,
  kindName,
  keyLabels,
  type MeterState,
  nothingText,
  hasMatch,
  legendLine,
  programMatch,
  NO_FILTER,
  numbersLine,
  programTable,
  toggleKind,
  type TreeFilter,
  type TreeOrder,
  type TreeRow,
  type TreeView,
  treeFootnote,
  treeSentence,
  treeTable,
} from './calls-tree-model.ts';

const ORDER = [
  { value: 'time', label: 'By time' },
  { value: 'cpu', label: 'By processor' },
] as const;
const VIEW = [
  { value: 'kind', label: 'By kind of work' },
  { value: 'program', label: 'By program' },
] as const;

function Chevron({ open }: { readonly open: boolean }) {
  return (
    <svg aria-hidden="true" className="tm-chev" data-open={open ? '' : undefined} viewBox="0 0 16 16">
      <path d="M6 3.5 10.5 8 6 12.5" />
    </svg>
  );
}

const Cell = ({ label, children }: { readonly label: string; readonly children: ReactNode }) => (
  <td data-label={label}>{children}</td>
);

const pctWidth = (frac: number): string => `${String(Math.round(frac * 1000) / 10)}%`;

function Row({
  row,
  withTime,
  toggle,
}: {
  readonly row: TreeRow;
  readonly withTime: boolean;
  readonly toggle: () => void;
}) {
  const toggles = row.openable && row.forced !== true;
  return (
    <tr data-depth={row.depth} data-open={row.open ? '' : undefined} data-tree-kind={row.kind} data-tree-row={row.id}>
      <td style={{ '--indent': row.depth } as CSSProperties}>
        <span className="tm-tname">
          {toggles ? (
            <button aria-expanded={row.open} className="tm-opener" onClick={toggle} type="button">
              <Chevron open={row.open} />
              <span>{row.label}</span>
            </button>
          ) : (
            <span className="tm-plain">{row.label}</span>
          )}
          <small className="tm-share">{row.sharePct}</small>
        </span>
        <span aria-hidden="true" className="tm-bar">
          <i className="tm-bar-own" style={{ width: pctWidth(row.ownFrac) }} />
          <i className="tm-bar-wait" style={{ width: pctWidth(row.waitFrac) }} />
        </span>
        <span className="tm-line" data-tree-line="">
          {numbersLine(row)}
        </span>
      </td>
      {withTime ? <Cell label="Time">{row.time}</Cell> : null}
      <Cell label="Itself">{row.own}</Cell>
      <Cell label="Processor">{row.cpu}</Cell>
      <Cell label="Memory">{row.memory}</Cell>
      <Cell label="Runs">{row.runs}</Cell>
    </tr>
  );
}

function Table({
  rows,
  view,
  order,
  flip,
}: {
  readonly rows: readonly TreeRow[];
  readonly view: TreeView;
  readonly order: TreeOrder;
  readonly flip: (id: string) => void;
}) {
  const withTime = view === 'kind';
  const heads = [
    view === 'kind' ? 'Kind of work' : 'Program',
    ...(withTime ? ['Time'] : []),
    'Itself',
    'Processor',
    'Memory',
    'Runs',
  ];
  return (
    <table className="tm-pt tm-tree" data-cols={heads.length} data-tree-table={view}>
      <caption className="sr-only">
        {view === 'kind'
          ? 'Kinds of work, then their programs and what they started'
          : 'Programs over all kinds of work'}
        , biggest {order === 'time' ? 'time' : 'processor time'} first
      </caption>
      <thead>
        <tr>
          {heads.map(head => (
            <th key={head} scope="col">
              {head}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map(row => (
          <Row key={row.id} row={row} toggle={() => flip(row.id)} withTime={withTime} />
        ))}
      </tbody>
    </table>
  );
}

function Filter({
  kinds,
  filter,
  change,
}: {
  readonly kinds: readonly CommandGroup[];
  readonly filter: TreeFilter;
  readonly change: (next: TreeFilter) => void;
}) {
  return (
    <fieldset className="tm-filter" data-tree-filter="" aria-label="Filter">
      <div className="tm-kindpicks">
        {kinds.map(kind => (
          <button
            aria-pressed={kindIsOn(filter, kind)}
            className="tm-kindpick"
            key={kind}
            onClick={() => change(toggleKind(filter, kind, kinds))}
            type="button"
          >
            {kindName(kind)}
          </button>
        ))}
      </div>
      <label className="tm-find">
        <span>Program</span>
        <input
          autoComplete="off"
          onChange={event => change({ ...filter, program: event.target.value })}
          placeholder="nix"
          type="search"
          value={filter.program}
        />
      </label>
    </fieldset>
  );
}

/** The tree itself, drawn only while its section is open. */
export function CommandTreeBody({
  tree,
  state,
  nothing,
}: {
  readonly tree: CommandTree;
  readonly state: MeterState;
  /** What to say when there is nothing to show, when it is not about one ferret (a pack says it in its own words). */
  readonly nothing?: string | undefined;
}) {
  const [order, setOrder] = useState<TreeOrder>('time');
  const [view, setView] = useState<TreeView>('kind');
  const [filter, setFilter] = useState<TreeFilter>(NO_FILTER);
  // Until a row is tapped the biggest kind is open, whenever the first data comes (an empty tree at first does not freeze it closed).
  const [tapped, setTapped] = useState<ReadonlySet<string> | undefined>(undefined);
  const open = tapped ?? firstOpen(tree);
  const [panel, setPanel] = useState(false);
  const shown = useMemo(() => filterTree(tree, filter), [tree, filter]);
  const match = useMemo(() => programMatch(filter), [filter]);
  const rows = useMemo(
    () =>
      view === 'kind' ? treeTable(shown, order, open, false, match) : programTable(shown, order, open, false, match),
    [view, shown, order, open, match],
  );
  const flip = (id: string): void =>
    setTapped(() => {
      const next = new Set(open);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  const note = treeFootnote(tree);
  if (tree.groups.length === 0)
    return (
      <div data-command-tree="">
        <p className="tm-say" data-tree-say="">
          {nothing ?? nothingText(state)}
        </p>
        {note === undefined ? null : <p className="tm-cap">{note}</p>}
      </div>
    );
  const sentence = treeSentence(shown, filter);
  const away = awayLine(shown);
  return (
    <div data-command-tree="">
      {sentence === undefined ? null : (
        <p className="tm-say" data-tree-say="">
          {sentence}
        </p>
      )}
      <div className="tm-controls">
        <SegmentedChoice label="View" layout="fit" onChange={setView} options={VIEW} size="sm" value={view} />
        <SegmentedChoice label="Order" layout="fit" onChange={setOrder} options={ORDER} size="sm" value={order} />
        <button
          aria-controls="tm-filter-panel"
          aria-expanded={panel}
          className="tm-filter-toggle"
          data-tree-filter-toggle=""
          onClick={() => setPanel(!panel)}
          type="button"
        >
          {filterSummary(filter)}
        </button>
      </div>
      {panel ? (
        <div id="tm-filter-panel">
          <Filter change={setFilter} filter={filter} kinds={tree.groups.map(group => group.group)} />
        </div>
      ) : null}
      <p aria-hidden="true" className="tm-key" data-tree-key="">
        {keyLabels(view).map((label, at) => (
          <span key={label}>
            <i className={at === 0 ? 'tm-bar-own' : 'tm-bar-wait'} />
            {label}
          </span>
        ))}
      </p>
      {shown.groups.length === 0 || !hasMatch(shown, filter, view) ? (
        <p className="tm-cap" data-tree-none="">
          Nothing matches this filter.{' '}
          <button className="tm-clear" onClick={() => setFilter(NO_FILTER)} type="button">
            Clear the filter
          </button>
        </p>
      ) : (
        <>
          <p aria-hidden="true" className="tm-timehead">
            {view === 'kind' ? 'Time' : 'Itself'}
          </p>
          <Table flip={flip} order={order} rows={rows} view={view} />
        </>
      )}
      <p className="tm-cap" data-tree-legend="">
        {legendLine(order, view)}
      </p>
      {away === undefined ? null : (
        <p className="tm-cap tm-away" data-tree-away-line="">
          {away}
        </p>
      )}
      {note === undefined ? null : <p className="tm-cap">{note}</p>}
    </div>
  );
}
