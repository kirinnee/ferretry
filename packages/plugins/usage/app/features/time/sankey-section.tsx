/**
 * THE SANKEY SECTION of the Time page: a fold that starts closed and reads nothing while it is. Open, it draws the flows of the
 * exact sum (`breakdown`) the page asked the daemon for only because this section is open. It shares the page's filters with the
 * flame chart, so a kind left out of one is left out of the other.
 */
import { Fold } from '@ferretry/app/ui';
import { useMemo, useState } from 'react';
import { buildSankey, buildSankeyTree, type SankeyInput } from './sankey-model.ts';
import { SankeyView, type SankeyLook } from './sankey-view.tsx';
import type { Filters } from './flame-model.ts';

export function SankeySection({
  id,
  title,
  summary,
  inputs,
  left,
  scope,
}: {
  readonly id: string;
  readonly title: string;
  /** The one line a closed section shows: from numbers the page already has, never from the sum it has not read. */
  readonly summary: string | undefined;
  /** `undefined` while the sum is being read. */
  readonly inputs: readonly SankeyInput[] | undefined;
  readonly left: Filters;
  /** The one line that says what it covers. */
  readonly scope: string;
}) {
  return (
    <Fold id={id} summary={summary} title={title}>
      {inputs === undefined ? (
        <p className="tm-cap" role="status">
          Reading what each part took…
        </p>
      ) : (
        <Body inputs={inputs} left={left} scope={scope} />
      )}
    </Fold>
  );
}

function Body({
  inputs,
  left,
  scope,
}: {
  readonly inputs: readonly SankeyInput[];
  readonly left: Filters;
  readonly scope: string;
}) {
  const [open, setOpen] = useState<ReadonlySet<number>>(new Set());
  const [look, setLook] = useState<SankeyLook | undefined>(undefined);
  const [openParents, setOpenParents] = useState<ReadonlySet<string>>(new Set());
  const graph = useMemo(() => buildSankey(inputs, left, open), [inputs, left, open]);
  const [toggled, setToggled] = useState<ReadonlySet<string>>(new Set());
  const rows = useMemo(() => buildSankeyTree(inputs, left, openParents, toggled), [inputs, left, openParents, toggled]);
  const toggleRow = (id: string): void =>
    setToggled(previous => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const openParent = (parent: string): void => setOpenParents(previous => new Set(previous).add(parent));
  const toggle = (column: number): void =>
    setOpen(previous => {
      const next = new Set(previous);
      if (next.has(column)) next.delete(column);
      else next.add(column);
      return next;
    });
  return (
    <SankeyView
      graph={graph}
      look={look}
      onLook={setLook}
      onOpen={toggle}
      onOpenParent={openParent}
      onToggleRow={toggleRow}
      rows={rows}
      scope={scope}
    />
  );
}
