/**
 * THE COMMAND TREE of Time's Calls: what ran INSIDE the shell commands of one ferret, by kind of command and then by program
 * (the call meter's closed words) and what it started. Added up over the runs, biggest first by time (or CPU); a row opens to show
 * what that program started. Every CPU and memory number says "at least"; work done on another computer is said NOT to be measured.
 * A real table: a screen reader reads the same facts as the bars show.
 */
import { SegmentedChoice } from '@ferretry/app/ui';
import { type CSSProperties, type ReactNode, useState } from 'react';
import type { CommandTree, TreeGroup } from '../../../contract/index.ts';
import { callTime, groupLabel } from './calls-model.ts';
import {
  awayNote,
  groupLine,
  notTold,
  type TreeOrder,
  type TreeRow,
  treeFootnote,
  treeRows,
  treeSentence,
} from './calls-tree-model.ts';

const ORDER = [
  { value: 'time', label: 'By time' },
  { value: 'cpu', label: 'By CPU' },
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

function Row({
  row,
  order,
  toggle,
}: {
  readonly row: TreeRow;
  readonly order: TreeOrder;
  readonly toggle: () => void;
}) {
  const share = <small className="tm-share">{row.sharePct}</small>;
  return (
    <tr data-tree-row={row.id} data-depth={row.depth}>
      <td style={{ '--indent': row.depth } as CSSProperties}>
        <span className="tm-tname">
          {row.openable ? (
            <button
              aria-expanded={row.open}
              aria-label={`${row.label}: ${row.open ? 'hide' : 'show'} what it started`}
              className="tm-twist"
              onClick={toggle}
              type="button"
            >
              <Chevron open={row.open} />
            </button>
          ) : (
            <span aria-hidden="true" className="tm-twist" />
          )}
          {row.label}
        </span>
        <span aria-hidden="true" className="tm-bar">
          <i style={{ width: `${String(Math.round(row.share * 100))}%` }} />
        </span>
      </td>
      <Cell label="Time">
        {row.time}
        {order === 'time' ? share : null}
      </Cell>
      <Cell label="On its own">{row.own}</Cell>
      <Cell label="CPU, at least">
        {row.cpu}
        {order === 'cpu' ? share : null}
      </Cell>
      <Cell label="Memory, at least">{row.memory}</Cell>
      <Cell label="Runs">{row.runs}</Cell>
    </tr>
  );
}

function Kind({ group, order }: { readonly group: TreeGroup; readonly order: TreeOrder }) {
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const rows = treeRows(group, order, open);
  const away = awayNote(group);
  const left = notTold(group);
  const flip = (id: string): void =>
    setOpen(current => {
      const next = new Set(current);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  return (
    <section className="tm-kind" data-tree-kind={group.group}>
      <h3>{groupLabel(group.group)}</h3>
      <p className="tm-cap">{groupLine(group)}</p>
      {away === undefined ? null : (
        <p className="tm-cap tm-away" data-tree-away="">
          {away}
        </p>
      )}
      <table className="tm-pt tm-tree" data-tree-table={group.group}>
        <caption className="sr-only">
          {groupLabel(group.group)}: programs, then what they started, biggest {order === 'time' ? 'time' : 'CPU'} first
        </caption>
        <thead>
          <tr>
            {['Program', 'Time', 'On its own', 'CPU, at least', 'Memory, at least', 'Runs'].map(head => (
              <th key={head} scope="col">
                {head}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map(row => (
            <Row key={row.id} order={order} row={row} toggle={() => flip(row.id)} />
          ))}
          {left > 0 ? (
            <tr data-tree-row="not-told">
              <td>Not told apart</td>
              <Cell label="Time">–</Cell>
              <Cell label="On its own">–</Cell>
              <Cell label="CPU, at least">{callTime(left)}</Cell>
              <Cell label="Memory, at least">–</Cell>
              <Cell label="Runs">–</Cell>
            </tr>
          ) : null}
        </tbody>
      </table>
    </section>
  );
}

/** The tree itself, drawn only while its section is open. */
export function CommandTreeBody({ tree }: { readonly tree: CommandTree }) {
  const [order, setOrder] = useState<TreeOrder>('time');
  const sentence = treeSentence(tree);
  const note = treeFootnote(tree);
  if (tree.groups.length === 0)
    return (
      <p className="tm-cap">{note ?? 'No command has been measured yet. They show up here as the ferret works.'}</p>
    );
  return (
    <div data-command-tree="">
      {sentence === undefined ? null : (
        <p className="tm-say" data-tree-say="">
          {sentence}
        </p>
      )}
      <SegmentedChoice label="Order" layout="fit" onChange={setOrder} options={ORDER} size="sm" value={order} />
      {tree.groups.map(group => (
        <Kind group={group} key={group.group} order={order} />
      ))}
      {note === undefined ? null : <p className="tm-cap">{note}</p>}
    </div>
  );
}
