import { useState } from 'react';
import type { TimeSpan, TimeTurn } from '../../../contract/index.ts';
import { usdText } from '../context/format.ts';
import { formatDuration } from './format.ts';
import { KIND_TONE, KIND_WORD, spanLabel, TURN_TONE } from './time-model.ts';

const FIRST = 5;

function More({ shown, all, onMore }: { readonly shown: number; readonly all: number; readonly onMore: () => void }) {
  if (all <= shown) return null;
  return (
    <button className="tm-more" onClick={onMore} type="button">
      Show {all - shown} more
    </button>
  );
}

/** THE LONGEST WAITS (Duration): the stretches the ferret waited longest, each one a row that zooms the timeline to it. */
export function LongestWaits({
  spans,
  clock,
  onShow,
}: {
  readonly spans: readonly TimeSpan[];
  readonly clock: (offset: number) => string;
  readonly onShow: (span: TimeSpan) => void;
}) {
  const [count, setCount] = useState(FIRST);
  if (spans.length === 0) return <p className="tm-cap">Nothing waited long enough to list.</p>;
  return (
    <>
      <ol className="tm-list" data-time-waits="">
        {spans.slice(0, count).map(span => (
          <li key={`${span.kind}:${String(span.from)}-${String(span.to)}`}>
            <button className="tm-item" onClick={() => onShow(span)} type="button">
              <span
                aria-hidden="true"
                className="tm-sw"
                data-striped=""
                style={{ ['--c' as string]: KIND_TONE[span.kind] }}
              />
              <span className="tm-item-text">
                {spanLabel(span)}
                <small>
                  {/* A gap's title is already its kind: say the time alone rather than the same words twice. */}
                  {spanLabel(span) === KIND_WORD[span.kind]
                    ? clock(span.from)
                    : `${KIND_WORD[span.kind]} · ${clock(span.from)}`}
                </small>
              </span>
              <span className="tm-n">{formatDuration(span.to - span.from)}</span>
            </button>
          </li>
        ))}
      </ol>
      <More all={spans.length} onMore={() => setCount(spans.length)} shown={count} />
    </>
  );
}

/** THE DEAREST TURNS (Token cost): the turns that cost most, each a row that zooms the timeline to it. */
export function DearestTurns({
  turns,
  clock,
  onShow,
}: {
  readonly turns: readonly TimeTurn[];
  readonly clock: (offset: number) => string;
  readonly onShow: (turn: TimeTurn) => void;
}) {
  const [count, setCount] = useState(FIRST);
  if (turns.length === 0) return <p className="tm-cap">No turn has a price to list.</p>;
  return (
    <>
      <ol className="tm-list" data-time-turns="">
        {turns.slice(0, count).map(turn => (
          <li key={turn.n}>
            <button className="tm-item" onClick={() => onShow(turn)} type="button">
              <span aria-hidden="true" className="tm-sw" style={{ ['--c' as string]: TURN_TONE }} />
              <span className="tm-item-text">
                Turn {turn.n}
                <small>
                  {clock(turn.from)}
                  {turn.model === null ? '' : ` · ${turn.model}`}
                </small>
              </span>
              <span className="tm-n">{usdText(turn.usdMicros ?? 0)}</span>
            </button>
          </li>
        ))}
      </ol>
      <More all={turns.length} onMore={() => setCount(turns.length)} shown={count} />
    </>
  );
}
