/**
 * A LEAD'S VIEW OF ITS PACK — the helpers a ferret started, seen from the lead (docs/pack-mode.md).
 *
 * The child already says "Started by <lead>". This is the other direction: the panel beside a ferret lists the ACTIVE
 * helpers, and a finished one sits behind "Show finished (n)" so a long-running lead's history cannot flood it. Each row is
 * the helper's name as a link, how it is doing now — with the reason when it needs you or has ended — and the model it runs
 * on (`lib/helper-state.ts`).
 *
 * The rows are live because the pack table they come from is: the panel re-reads it, and nothing here keeps a copy.
 */

import { useState } from 'react';
import type { PackRow } from '../../contract/index.ts';
import { type HelperReading, helperLive, helperModel, helperName, helperState } from '../lib/helper-state.ts';
import { RouteLink } from '../ui.ts';

/** One helper as a row shows it. */
export interface HelperItem {
  readonly id: string;
  readonly name: string;
  readonly reading: HelperReading;
  readonly model?: string;
  /** Goes to it. Absent: this host cannot navigate, and the name is plain text. */
  readonly onOpen?: () => void;
  /** Its address, so the name is a real link (new tab, copy address). Absent: the name is a button, or plain text. */
  readonly href?: string;
}

/**
 * The rows for `rows`, each opening through `open` when the host can navigate. With `hrefOf` the name is a link where the host
 * has an address for that ferret, and plain text where it has none (a press that opens nothing is worse than no press).
 */
export const helperItems = (
  rows: readonly PackRow[],
  open?: (ferretId: string) => void,
  hrefOf?: (ferretId: string) => string | undefined,
): readonly HelperItem[] =>
  rows.map(row => {
    const model = helperModel(row);
    const href = hrefOf?.(row.id);
    const canOpen = open !== undefined && (hrefOf === undefined || href !== undefined);
    return {
      id: row.id,
      name: helperName(row),
      reading: helperState(row),
      ...(model === '' ? {} : { model }),
      ...(canOpen ? { onOpen: () => open(row.id) } : {}),
      ...(canOpen && href !== undefined ? { href } : {}),
    };
  });

/** A small dot and a word for how a helper is doing, and why when there is a reason. */
export function HelperStateLabel({ reading }: { readonly reading: HelperReading }) {
  return (
    <span className="fy-helper-state" data-helper-state={reading.state}>
      <span aria-hidden="true" className="fy-helper-dot" />
      <span>{reading.word}</span>
      {reading.reason === undefined ? null : <span className="fy-helper-reason"> — {reading.reason}</span>}
    </span>
  );
}

/** One helper: name (a link when it can open), state and model. */
function HelperRow({ item }: { readonly item: HelperItem }) {
  return (
    <li className="fy-helper-row" data-helper={item.id}>
      {item.onOpen === undefined ? (
        <span className="fy-helper-name">{item.name}</span>
      ) : item.href !== undefined ? (
        <RouteLink
          className="fy-helper-name fy-helper-link"
          data-helper-open={item.id}
          onNavigate={item.onOpen}
          to={item.href}
        >
          {item.name}
        </RouteLink>
      ) : (
        <button
          className="fy-helper-name fy-helper-link"
          data-helper-open={item.id}
          onClick={item.onOpen}
          type="button"
        >
          {item.name}
        </button>
      )}
      <HelperStateLabel reading={item.reading} />
      {item.model === undefined ? null : <span className="fy-helper-model">{item.model}</span>}
    </li>
  );
}

/** The helpers still at work: starting, working, waiting or waiting on you. */
const activeHelpers = (rows: readonly PackRow[]): readonly PackRow[] =>
  rows.filter(row => helperLive(helperState(row)));

export function HelperList({ items }: { readonly items: readonly HelperItem[] }) {
  return (
    <ul className="fy-helper-list" data-helper-list="">
      {items.map(item => (
        <HelperRow item={item} key={item.id} />
      ))}
    </ul>
  );
}

/**
 * The lead's helpers: the active ones as a list, and the finished ones behind a "Show finished (n)" toggle. `rows` is every
 * helper, as `helpersOf` lists them.
 */
export function HelpersPack({
  rows,
  onOpenFerret,
  hrefOf,
}: {
  readonly rows: readonly PackRow[];
  readonly onOpenFerret?: (ferretId: string) => void;
  readonly hrefOf?: (ferretId: string) => string | undefined;
}) {
  const [showFinished, setShowFinished] = useState(false);
  const active = activeHelpers(rows);
  const finished = rows.filter(row => !active.includes(row));
  return (
    <div className="fy-helper-pack" data-helper-pack="">
      {active.length === 0 ? <span className="fy-info-muted">None active</span> : null}
      {active.length === 0 ? null : <HelperList items={helperItems(active, onOpenFerret, hrefOf)} />}
      {finished.length === 0 ? null : (
        <>
          <button
            aria-expanded={showFinished}
            className="fy-helper-finished-toggle"
            data-helper-finished-toggle=""
            onClick={() => setShowFinished(current => !current)}
            type="button"
          >
            {showFinished ? 'Hide' : 'Show'} finished ({finished.length})
          </button>
          {showFinished ? <HelperList items={helperItems(finished, onOpenFerret, hrefOf)} /> : null}
        </>
      )}
    </div>
  );
}
