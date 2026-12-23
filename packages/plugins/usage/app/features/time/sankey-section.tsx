/**
 * THE SANKEY SECTION of the Time page: a fold that starts closed and reads nothing while it is. Open, it draws the flows of the
 * exact sum (`breakdown`) the page asked the daemon for only because this section is open. It has its own Filter button, but the
 * state is the page's: the same set as the flame chart's, so a kind left out of one is left out of the other, and nobody has to
 * scroll to another section to change it.
 */
import { Fold } from '@ferretry/app/ui';
import { useMemo, useState } from 'react';
import type { TimeKind } from '../../../contract/index.ts';
import { FlameFilters } from './flame-filters.tsx';
import { commandsPresent, type Filters, kindsWithOther } from './flame-model.ts';
import { buildSankey, buildSankeyTree, revealMore, type SankeyInput } from './sankey-model.ts';
import { SankeyView, type SankeyLook } from './sankey-view.tsx';

/** `set` with `item` in it if it was not, without it if it was. */
const flipped = <T,>(set: ReadonlySet<T>, item: T): ReadonlySet<T> => {
  const next = new Set(set);
  if (next.has(item)) next.delete(item);
  else next.add(item);
  return next;
};

export function SankeySection({
  id,
  title,
  summary,
  inputs,
  left,
  onLeft,
  scope,
}: {
  readonly id: string;
  readonly title: string;
  /** The one line a closed section shows: from numbers the page already has, never from the sum it has not read. */
  readonly summary: string | undefined;
  /** `undefined` while the sum is being read. */
  readonly inputs: readonly SankeyInput[] | undefined;
  readonly left: Filters;
  /** The page's own filter state, changed from here as well as from the flame chart. */
  readonly onLeft: (next: Filters) => void;
  /** What else the picture says it covers (the part zoomed to is not it); the total, the ferrets and what is left out it says itself. */
  readonly scope?: string | undefined;
}) {
  return (
    <Fold id={id} summary={summary} title={title}>
      {inputs === undefined ? (
        <p className="tm-cap" role="status">
          Reading what each part took…
        </p>
      ) : (
        <Body inputs={inputs} left={left} onLeft={onLeft} scope={scope} />
      )}
    </Fold>
  );
}

function Body({
  inputs,
  left,
  onLeft,
  scope,
}: {
  readonly inputs: readonly SankeyInput[];
  readonly left: Filters;
  readonly onLeft: (next: Filters) => void;
  readonly scope: string | undefined;
}) {
  const [listShown, setListShown] = useState(false);
  const [look, setLook] = useState<SankeyLook | undefined>(undefined);
  const [openParents, setOpenParents] = useState<ReadonlySet<string>>(new Set());
  const [toggled, setToggled] = useState<ReadonlySet<string>>(new Set());
  const graph = useMemo(() => buildSankey(inputs, left), [inputs, left]);
  const rows = useMemo(() => buildSankeyTree(inputs, left, openParents, toggled), [inputs, left, openParents, toggled]);
  // what the filter lists and weighs: every cell of the sum, left out or not
  const cells = useMemo(() => inputs.flatMap(input => input.rows), [inputs]);
  const kindMs = useMemo(() => {
    const out = new Map<TimeKind, number>();
    for (const row of cells) out.set(row.kind, (out.get(row.kind) ?? 0) + row.ms);
    return out;
  }, [cells]);
  const commandMs = useMemo(() => {
    const out = new Map<string, number>();
    for (const row of cells) if (row.command !== undefined) out.set(row.command, (out.get(row.command) ?? 0) + row.ms);
    return out;
  }, [cells]);
  const commands = useMemo(() => commandsPresent(cells), [cells]);
  // the same words as the Filter above the picture: a command of a kind with an "other" cell is a floor
  const floorKinds = useMemo(() => kindsWithOther(cells), [cells]);
  const atLeast = useMemo(
    () => new Set(cells.flatMap(row => (row.command !== undefined && floorKinds.has(row.kind) ? [row.command] : []))),
    [cells, floorKinds],
  );
  return (
    <>
      <SankeyView
        filters={
          <FlameFilters
            atLeast={atLeast}
            commandMs={commandMs}
            commands={commands}
            kindMs={kindMs}
            left={left}
            onChange={onLeft}
            shortMayHold={floorKinds.size > 0}
          />
        }
        graph={graph}
        look={look}
        onLook={setLook}
        listShown={listShown}
        onListShown={setListShown}
        onShowInList={node => {
          // the list opens with what the "N more" node folds visible: its parents in full, and every row above them open
          const next = revealMore(
            inputs,
            left,
            new Set((node.members ?? []).map(member => member.id)),
            openParents,
            toggled,
          );
          setOpenParents(next.open);
          setToggled(next.toggled);
          setListShown(true);
          setLook('list');
        }}
        onToggleParent={parent => setOpenParents(previous => flipped(previous, parent))}
        onToggleRow={row => setToggled(previous => flipped(previous, row))}
        rows={rows}
        scope={scope}
      />
    </>
  );
}
