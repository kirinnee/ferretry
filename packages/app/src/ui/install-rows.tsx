/**
 * THE ROWS OF AN INSTALL (props only: no reading, no frame, no heading). One LOW row for each program: its label, then one word; while it
 * downloads and both numbers are known, "84 of 169 MB" and a thin bar. A failed row stands first, full width, with ONE short reason and the
 * daemon's whole sentence behind a closed "Why", and its two buttons IN the row. Up to six rows stand in one column, more in two where there
 * is room. It is made to stand in one screen: at 1280 x 720 and at 390 x 844 nothing scrolls with every coding agent we offer in it and one
 * of them failed with a long reason (a browser test of the installing page measures it).
 */
import { Check, X } from 'lucide-react';
import type { ReactNode } from 'react';
import { barOf, bytesLine, type InstallRow, shortReason, wholeReason, wordOf } from './install-rows-model.ts';
import { Button } from './primitives.tsx';
import { Spinner } from './spinner.tsx';
import './install-rows.css';

/** Up to this many rows stand in ONE column (three rows are a list, not a scatter); more than this, two columns where there is room. */
export const MAX_ONE_COLUMN = 6;

function Mark({ stage }: { readonly stage: InstallRow['stage'] }): ReactNode {
  if (stage === 'done') return <Check size={16} aria-hidden="true" />;
  if (stage === 'failed') return <X size={16} aria-hidden="true" />;
  // A program that has not started has no motion: a still dot, not a spinner.
  if (stage === 'waiting') return <span className="fy-iv__dot" aria-hidden="true" />;
  return <Spinner size={14} />;
}

function Row({
  row,
  onRetry,
  onLeave,
  leaveWords,
}: {
  readonly row: InstallRow;
  readonly onRetry: ((key: string) => void) | undefined;
  readonly onLeave: ((key: string) => void) | undefined;
  readonly leaveWords: ((label: string) => string) | undefined;
}): ReactNode {
  const line = bytesLine(row);
  const fill = barOf(row);
  return (
    <li
      className="fy-iv__row"
      data-install-item={row.key}
      data-install-stage={row.stage}
      {...(fill === undefined ? {} : { 'data-installing-known': '' })}
    >
      <span className="fy-iv__mark">
        <Mark stage={row.stage} />
      </span>
      <span className="fy-iv__label">{row.label}</span>
      <span className="fy-iv__word" data-installing-word="">
        {line === undefined ? wordOf(row.stage) : line}
      </span>
      {fill === undefined ? null : (
        <span
          className="fy-iv__bar"
          role="progressbar"
          aria-label={`${row.label} download`}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(fill * 100)}
          aria-valuetext={line ?? ''}
        >
          <span className="fy-iv__fill" style={{ inlineSize: `${(fill * 100).toFixed(1)}%` }} />
        </span>
      )}
      {row.stage === 'failed' ? (
        <>
          <span className="fy-iv__why" role="alert" data-install-failed="">
            {shortReason(row.sentence, row.label)}
          </span>
          {/* The daemon's whole sentence, nothing lost: closed, so a long one never pushes the buttons out of the window. */}
          {wholeReason(row.sentence, row.label) === shortReason(row.sentence, row.label) ? null : (
            <details className="fy-iv__whole" data-install-whole="">
              <summary>Why</summary>
              <p>{wholeReason(row.sentence, row.label)}</p>
            </details>
          )}
          {/* A button that belongs to a line stands IN that line; the bottom button only goes on. */}
          <span className="fy-iv__acts">
            {onRetry === undefined ? null : (
              <Button
                size="sm"
                variant="secondary"
                className="fy-iv__button"
                onClick={() => onRetry(row.key)}
                data-install-retry={row.key}
              >
                Try again
              </Button>
            )}
            {onLeave === undefined ? null : (
              <Button
                size="sm"
                variant="quiet"
                className="fy-iv__button"
                onClick={() => onLeave(row.key)}
                data-install-go-on={row.key}
              >
                {leaveWords === undefined ? `Go on without ${row.label}` : leaveWords(row.label)}
              </Button>
            )}
          </span>
        </>
      ) : null}
    </li>
  );
}


export function InstallRows({
  rows,
  onRetry,
  onLeave,
  leaveWords,
}: {
  readonly rows: readonly InstallRow[];
  /** Try one failed program again (only the failed ones have the button). */
  readonly onRetry?: ((key: string) => void) | undefined;
  /** Leave one failed program out and go on without it. */
  readonly onLeave?: ((key: string) => void) | undefined;
  /** The words of the second button (default "Go on without <name>"; "Choose another" when nothing else is here to go on with). */
  readonly leaveWords?: ((label: string) => string) | undefined;
}): ReactNode {
  // A failed row stands FIRST (full width), so no hole is left between the others.
  const ordered = [...rows.filter(row => row.stage === 'failed'), ...rows.filter(row => row.stage !== 'failed')];
  return (
    <ul
      className="fy-iv__rows"
      aria-live="polite"
      aria-label="What is installing"
      data-installing-columns={rows.length > MAX_ONE_COLUMN ? 2 : 1}
    >
      {ordered.map(row => (
        <Row key={row.key} row={row} onRetry={onRetry} onLeave={onLeave} leaveWords={leaveWords} />
      ))}
    </ul>
  );
}
