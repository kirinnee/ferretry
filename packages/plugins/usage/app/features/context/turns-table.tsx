import { SegmentedChoice } from '@ferretry/app/ui';
import { useState } from 'react';
import type { ContextAnalysis, ContextTurn } from '../../../contract/index.ts';
import { clockText, durationText, estimate, MISS_WORDS, percentText, tokensText, usdText } from './format.ts';
import { colourOfFerret } from './growth-chart.tsx';

/** The newest turns the table draws, and how many more a press adds. */
const TURNS_PAGE = 50;

/**
 * A pack with more turns than this opens on "Costliest first": by start time a pack of thousands of turns shows only its
 * newest page and hides the expensive ones. The person can still switch to the newest turns.
 */
const BIG_PACK_TURNS = 500;

const turnKey = (turn: ContextTurn): string => `${turn.ferret}#${String(turn.n)}`;

/** The context bar of a turn: its size after the turn against the window (or the largest seen), the growth shaded. */
function ContextBar({ turn, scale }: { readonly turn: ContextTurn; readonly scale: number }) {
  if (turn.contextAfter === null) return <span className="ctx-mut">not stated</span>;
  const whole = turn.contextWindow ?? scale;
  const after = Math.min(100, (turn.contextAfter / whole) * 100);
  const added = Math.min(after, Math.max(0, ((turn.added ?? 0) / whole) * 100));
  return (
    <span className="ctx-cbar">
      <span className="ctx-hbar">
        <i style={{ width: `${String(after - added)}%` }} />
        <b style={{ left: `${String(after - added)}%`, width: `${String(added)}%` }} />
      </span>
      <span>{tokensText(turn.contextAfter)}</span>
    </span>
  );
}

function Detail({ turn }: { readonly turn: ContextTurn }) {
  return (
    <div className="ctx-detail">
      <div>
        <h4>Added this turn ~</h4>
        {turn.items.length === 0 ? (
          <p className="ctx-cap">Nothing it added could be sized.</p>
        ) : (
          <ul>
            {turn.items.map(item => (
              <li key={`${item.kind}-${item.label}`}>
                <span>{item.label}</span>
                <span className="r">{estimate(item.tokens.tokens)}</span>
              </li>
            ))}
          </ul>
        )}
        {turn.added === null ? null : (
          <p className="ctx-cap">
            The context {turn.added >= 0 ? 'grew' : 'shrank'} by {tokensText(Math.abs(turn.added))} (measured).
          </p>
        )}
      </div>
      <div>
        <h4>Calls in this turn</h4>
        <p className="ctx-cap">
          {turn.calls} {turn.calls === 1 ? 'call' : 'calls'} · {tokensText(turn.inCache + turn.inNew)} in ·{' '}
          {turn.hitPercent === null ? 'no input billed' : `${percentText(turn.hitPercent)} from cache`}
          {turn.models > 1 ? ` · ${String(turn.models)} models` : ''}
          {turn.toolCalls > 0 ? ` · ${String(turn.toolCalls)} tool calls` : ''}
        </p>
        {turn.miss === null ? null : (
          <p className="ctx-cap">
            <b>Cache miss{turn.miss.calls > 1 ? ` (${String(turn.miss.calls)} calls)` : ''}:</b> {turn.miss.detail}
          </p>
        )}
        {turn.compacted ? <p className="ctx-cap">A compaction happened in this turn.</p> : null}
        {turn.costWhy === undefined ? null : <p className="ctx-cap">{turn.costWhy}</p>}
      </div>
    </div>
  );
}

/**
 * ONE ROW PER TURN, every ferret, by when the turn began. The input is split into what the cache served and what it did
 * not, with the hit rate, the cost, the latency, the context after and what the turn added by size (`~` = estimated), and
 * why the cache missed where it did. A row opens to the turn's items; on a narrow panel the row keeps the figures that
 * decide where to look (context, hit, cost) and the rest sit behind it.
 */
export function TurnsTable({ analysis }: { readonly analysis: ContextAnalysis }) {
  const [open, setOpen] = useState<string | undefined>(undefined);
  const [shown, setShown] = useState(TURNS_PAGE);
  const [chosen, setChosen] = useState<'newest' | 'costliest' | undefined>(undefined);
  const { turns: all, costliest, members, turnsTotal } = analysis;
  // Until the person picks an order, a big pack opens on its costliest turns (the daemon's list is never empty when it has turns).
  const order = chosen ?? (turnsTotal > BIG_PACK_TURNS && costliest.length > 0 ? 'costliest' : 'newest');
  // The newest turns: a pack's table is long, and a phone draws a page of it at a time. Costliest first is the daemon's own
  // list, which reaches turns the newest rows do not.
  const turns = order === 'costliest' ? costliest : all.slice(-shown);
  if (turns.length === 0)
    return (
      <p className="ctx-cap">No model request was found in the transcripts read, so there are no turns to list.</p>
    );
  const started = Date.parse(all[0]?.at ?? '');
  const scale = Math.max(...turns.map(turn => turn.contextAfter ?? 0), 1);
  return (
    <div data-context-turns="">
      <div className="ctx-order">
        <SegmentedChoice
          label="Order of turns"
          layout="fit"
          onChange={setChosen}
          options={[
            { value: 'newest', label: 'Newest' },
            { value: 'costliest', label: 'Costliest first' },
          ]}
          value={order}
        />
      </div>
      <table className="ctx-t ctx-turns">
        <thead>
          <tr>
            <th>Turn</th>
            <th className="ctx-wide">Start</th>
            <th className="ctx-wide">Model</th>
            <th className="r ctx-wide">Calls</th>
            <th className="r ctx-wide">In · cache</th>
            <th className="r ctx-wide">In · new</th>
            <th className="r ctx-wide">Out</th>
            <th className="r">Hit</th>
            <th className="r">Cost</th>
            <th className="r ctx-wide">Latency</th>
            <th className="ctx-ctx">Context</th>
            <th className="ctx-wide">Added ~</th>
            <th className="ctx-wide">Cache miss</th>
          </tr>
        </thead>
        <tbody>
          {turns.map(turn => {
            const key = turnKey(turn);
            const name = members.find(member => member.id === turn.ferret)?.name ?? turn.ferret;
            const first = turn.items[0];
            return (
              <TurnRows key={key} open={open === key} detail={<Detail turn={turn} />}>
                <td>
                  <button
                    type="button"
                    className="ctx-rowbtn"
                    aria-expanded={open === key}
                    onClick={() => setOpen(open === key ? undefined : key)}
                  >
                    <i className="ctx-sw" style={{ background: colourOfFerret(analysis, turn.ferret) }} />
                    <b>{name}</b> {turn.n}
                  </button>
                </td>
                <td className="ctx-wide">{clockText(Date.parse(turn.at) - started)}</td>
                <td className="ctx-wide ctx-clip ctx-model ctx-mono" title={turn.model ?? undefined}>
                  {turn.model ?? 'not stated'}
                </td>
                <td className="r ctx-wide">{turn.calls}</td>
                <td className="r ctx-wide">{tokensText(turn.inCache)}</td>
                <td className="r ctx-wide">{tokensText(turn.inNew)}</td>
                <td className="r ctx-wide">{tokensText(turn.out)}</td>
                <td className={`r${turn.hitPercent !== null && turn.hitPercent < 85 ? ' ctx-warn' : ''}`}>
                  {turn.hitPercent === null ? '—' : percentText(turn.hitPercent)}
                </td>
                <td className="r" title={turn.costWhy}>
                  {turn.costUsdMicros === null ? 'no list price' : usdText(turn.costUsdMicros)}
                </td>
                <td className="r ctx-wide">{turn.durationMs === null ? '—' : durationText(turn.durationMs)}</td>
                <td className="ctx-ctx">
                  <ContextBar turn={turn} scale={scale} />
                </td>
                <td className="ctx-wide ctx-clip ctx-added" title={turn.items.map(item => item.label).join('\n')}>
                  {first === undefined ? (
                    <span className="ctx-mut">nothing sized</span>
                  ) : (
                    `${first.label} ${estimate(first.tokens.tokens)}`
                  )}
                </td>
                <td
                  className={`ctx-wide ctx-clip ctx-miss${turn.miss === null ? '' : ' ctx-warn'}`}
                  title={turn.miss?.detail}
                >
                  {turn.miss === null ? '' : MISS_WORDS[turn.miss.reason]}
                </td>
              </TurnRows>
            );
          })}
        </tbody>
      </table>
      <p className="ctx-note" data-context-turns-note="">
        {order === 'costliest'
          ? `The ${String(turns.length)} costliest of ${String(turnsTotal)} turns, costliest first. `
          : turns.length < turnsTotal
            ? `The newest ${String(turns.length)} of ${String(turnsTotal)} turns are shown; ${String(turnsTotal - turns.length)} older ${turnsTotal - turns.length === 1 ? 'turn is' : 'turns are'} left out. `
            : ''}
        Tap a turn for what it added and why its cache missed.
      </p>
      {order === 'newest' && shown < all.length ? (
        <button type="button" className="ctx-btn ctx-more" onClick={() => setShown(shown + TURNS_PAGE)}>
          Show {String(Math.min(TURNS_PAGE, all.length - shown))} older turns
        </button>
      ) : null}
    </div>
  );
}

/** A turn's row and, under it when open, its detail across the whole table. */
function TurnRows({
  open,
  detail,
  children,
}: {
  readonly open: boolean;
  readonly detail: React.ReactNode;
  readonly children: React.ReactNode;
}) {
  return (
    <>
      <tr className={open ? 'sel' : undefined}>{children}</tr>
      {open ? (
        <tr className="exp">
          <td colSpan={13}>{detail}</td>
        </tr>
      ) : null}
    </>
  );
}
