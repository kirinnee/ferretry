/**
 * WHO WROTE TO WHOM: the pack's messages as a sequence diagram — a lifeline per ferret, time running down, an arrow per message
 * from sender to receiver (dashed when it did not arrive or may not have) — or, on a phone, a list "A → B, 10:42". It shows
 * names, times and whether each arrived, never the words. It is a section the reader opens: it starts closed, remembers the
 * choice on this device, and reads nothing from the daemon while closed.
 */
import { devicePreference, localKey } from '@ferretry/app';
import { useMemo, useState } from 'react';
import type { PackMessage, PackMessages } from '../../../contract/index.ts';
import { SelectBox } from '../../ui.ts';
import {
  type Arrow,
  arrowsOf,
  capWords,
  clockWords,
  DEFAULT_SCALE,
  DEFAULT_ZOOM,
  type DiagramFilter,
  type DiagramScale,
  filterMessages,
  HEADER_HEIGHT,
  inTimeOrder,
  lifelinesOf,
  limitNotes,
  lineWords,
  outcomeWord,
  sizeOf,
  ZOOM_STEPS,
} from '../../lib/message-diagram.ts';

/** Whether the section is open, kept on this device: closed until someone opens it. */
export const messagesOpenPreference = devicePreference<'open' | 'closed'>(
  localKey('packs', 'messages-diagram'),
  ['open', 'closed'],
  'closed',
);

export type MessagesRead =
  | { readonly kind: 'loading' }
  | { readonly kind: 'failed'; readonly message: string }
  | { readonly kind: 'ready'; readonly messages: PackMessages };

const EMPTY =
  'No one in this pack has written to anyone yet. When the lead and its helpers message each other — a helper can write to a sibling with fy send <name> — every message shows here as an arrow.';

/** The control row: Ferretry's own notices, the two ferret filters, and the zoom. */
function Controls({
  read,
  filter,
  onFilter,
  showFerretry,
  onFerretry,
  zoom,
  onZoom,
  zoomable,
}: {
  readonly read: PackMessages;
  readonly filter: DiagramFilter;
  readonly onFilter: (next: DiagramFilter) => void;
  readonly showFerretry: boolean;
  readonly onFerretry: (on: boolean) => void;
  readonly zoom: number;
  readonly onZoom: (step: number) => void;
  readonly zoomable: boolean;
}) {
  return (
    <div className="fy-pk-msg-tools" data-pack-messages-tools="">
      <div className="fy-pk-msg-pick" data-pack-messages-first="">
        <span aria-hidden="true">Ferret</span>
        <SelectBox
          label="Ferret"
          onChange={value => onFilter({ first: value, second: undefined })}
          options={[
            { value: '', label: 'Everyone' },
            ...read.members.map(member => ({ value: member.id, label: member.name })),
          ]}
          searchable="never"
          value={filter.first ?? ''}
        />
      </div>
      <div className="fy-pk-msg-pick" data-pack-messages-second="">
        <span aria-hidden="true">Only between these two</span>
        <SelectBox
          disabled={filter.first === undefined || filter.first === ''}
          label="Only between these two"
          onChange={value => onFilter({ first: filter.first, second: value })}
          options={[
            { value: '', label: 'Any ferret' },
            ...read.members
              .filter(member => member.id !== filter.first)
              .map(member => ({ value: member.id, label: member.name })),
          ]}
          searchable="never"
          value={filter.second ?? ''}
        />
      </div>
      <button
        aria-pressed={showFerretry}
        className="fy-pk-tool"
        data-pack-messages-ferretry=""
        onClick={() => onFerretry(!showFerretry)}
        type="button"
      >
        {showFerretry ? 'Hide Ferretry’s notices' : 'Show Ferretry’s notices'}
      </button>
      {zoomable ? (
        <fieldset aria-label="Zoom" className="fy-pk-switch">
          <button
            aria-label="Zoom out"
            className="fy-pk-tool"
            disabled={zoom <= 0}
            onClick={() => onZoom(zoom - 1)}
            type="button"
          >
            −
          </button>
          <button
            aria-label="Zoom in"
            className="fy-pk-tool"
            disabled={zoom >= ZOOM_STEPS.length - 1}
            onClick={() => onZoom(zoom + 1)}
            type="button"
          >
            +
          </button>
        </fieldset>
      ) : null}
    </div>
  );
}

/** The drawing: header names, one dashed-or-solid arrow per message, on a scrollable board. */
function Sequence({
  arrows,
  lines,
  rows,
  scale,
  nowMs,
}: {
  readonly arrows: readonly Arrow[];
  readonly lines: ReturnType<typeof lifelinesOf>;
  readonly rows: number;
  readonly scale: DiagramScale;
  readonly nowMs: number;
}) {
  const { width, height } = sizeOf(lines.length, rows, scale);
  return (
    <div className="fy-pk-msg-board" data-pack-messages-board="">
      <svg aria-label="Messages between the pack's ferrets, oldest at the top" height={height} role="img" width={width}>
        <defs>
          {lines.map(line => (
            <marker
              id={`fy-pk-arrow-${line.index}`}
              key={line.id}
              markerHeight="7"
              markerWidth="7"
              orient="auto-start-reverse"
              refX="6"
              refY="3.5"
            >
              <path d="M0,0 L7,3.5 L0,7 z" fill={line.colour} />
            </marker>
          ))}
        </defs>
        {lines.map(line => {
          const x = line.index * scale.column + scale.column / 2;
          return (
            <g data-pack-messages-line={line.id} key={line.id}>
              <text className="fy-pk-msg-name" fill="currentColor" textAnchor="middle" x={x} y={HEADER_HEIGHT / 2 - 4}>
                {line.name.length > 14 ? `${line.name.slice(0, 13)}…` : line.name}
                <title>{line.name}</title>
              </text>
              <line stroke={line.colour} strokeWidth="2" x1={x} x2={x} y1={HEADER_HEIGHT - 10} y2={height} />
              <circle cx={x} cy={HEADER_HEIGHT - 14} fill={line.colour} r="4" />
            </g>
          );
        })}
        {arrows.map(({ message, from, x1, x2, y, dashed }) => {
          const back = x2 < x1;
          const label = `${clockWords(message.at, nowMs)}${message.outcome === 'delivered' ? '' : ` · ${outcomeWord(message.outcome)}`}`;
          return (
            <g
              data-outcome={message.outcome}
              data-pack-message=""
              key={message.id}
              opacity={message.outcome === 'waiting' ? 0.6 : 1}
            >
              <title>{`${lineWords(message, nowMs)} — ${outcomeWord(message.outcome)}`}</title>
              <line
                markerEnd={`url(#fy-pk-arrow-${from.index})`}
                stroke={from.colour}
                strokeDasharray={dashed ? '5 4' : undefined}
                strokeWidth="2"
                x1={x1}
                x2={x2 + (back ? 6 : -6)}
                y1={y}
                y2={y}
              />
              <text className="fy-pk-msg-time" fill="currentColor" textAnchor="middle" x={(x1 + x2) / 2} y={y - 5}>
                {label}
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}

/** The phone's list: newest first, one line each, the outcome in words. */
function MessageList({ messages, nowMs }: { readonly messages: readonly PackMessage[]; readonly nowMs: number }) {
  return (
    <ul className="fy-pk-msg-list" data-pack-messages-list="">
      {messages.map(message => (
        <li data-outcome={message.outcome} key={message.id}>
          <span className="fy-pk-msg-words">{lineWords(message, nowMs)}</span>
          {message.outcome === 'delivered' ? null : (
            <span className="fy-pk-msg-state">{outcomeWord(message.outcome)}</span>
          )}
        </li>
      ))}
    </ul>
  );
}

/**
 * The section. `read` is the daemon's answer (read only while `open`); `phone` draws the list instead of the diagram.
 */
export function MessageDiagram({
  open,
  onToggle,
  read,
  showFerretry,
  onFerretry,
  phone,
  nowMs,
}: {
  readonly open: boolean;
  readonly onToggle: (open: boolean) => void;
  readonly read: MessagesRead;
  readonly showFerretry: boolean;
  readonly onFerretry: (on: boolean) => void;
  readonly phone: boolean;
  readonly nowMs: number;
}) {
  const [filter, setFilter] = useState<DiagramFilter>({});
  const [zoom, setZoom] = useState(DEFAULT_ZOOM);
  const messages = read.kind === 'ready' ? read.messages : undefined;
  const view = useMemo(() => {
    if (messages === undefined) return undefined;
    const kept = filterMessages(messages.messages, filter);
    const ordered = inTimeOrder(kept);
    const lines = lifelinesOf(messages, kept, filter);
    const scale = ZOOM_STEPS[zoom] ?? DEFAULT_SCALE;
    return { kept, lines, scale, arrows: arrowsOf(ordered, lines, scale), rows: ordered.length };
  }, [messages, filter, zoom]);
  const cap = messages === undefined ? undefined : capWords(messages.messages.length, messages.total);
  return (
    <section className="fy-pk-sec fy-pk-sec-messages" data-pack-messages="" data-open={open ? '' : undefined}>
      <h2 className="fy-pk-h">
        <button
          aria-expanded={open}
          className="fy-pk-fold"
          data-pack-messages-toggle=""
          onClick={() => onToggle(!open)}
          type="button"
        >
          <span aria-hidden="true">{open ? '▾' : '▸'}</span> Who wrote to whom{' '}
          <span>names, times and whether it arrived — never the words</span>
        </button>
      </h2>
      {!open ? null : read.kind === 'loading' ? (
        <p className="fy-pk-empty">Reading the messages…</p>
      ) : read.kind === 'failed' ? (
        <p className="fy-pk-empty" data-pack-messages-failed="" role="alert">
          The messages could not be read: {read.message}
        </p>
      ) : messages === undefined || view === undefined ? null : (
        <>
          <Controls
            filter={filter}
            onFerretry={onFerretry}
            onFilter={setFilter}
            onZoom={setZoom}
            read={messages}
            showFerretry={showFerretry}
            zoom={zoom}
            zoomable={!phone}
          />
          {messages.messages.length === 0 ? (
            <p className="fy-pk-empty" data-pack-messages-empty="">
              {EMPTY}
              {messages.ferretryTotal > 0
                ? ` Ferretry itself sent ${messages.ferretryTotal} notices; “Show Ferretry’s notices” lists them.`
                : ''}
            </p>
          ) : view.kept.length === 0 ? (
            <p className="fy-pk-empty" data-pack-messages-none="">
              No message matches this choice.
            </p>
          ) : phone ? (
            <MessageList messages={view.kept} nowMs={nowMs} />
          ) : (
            <Sequence arrows={view.arrows} lines={view.lines} nowMs={nowMs} rows={view.rows} scale={view.scale} />
          )}
          {cap === undefined ? null : (
            <p className="fy-pk-note" data-pack-messages-cap="">
              {cap}.
            </p>
          )}
          {limitNotes(messages).map(note => (
            <p className="fy-pk-note" data-pack-messages-limit="" key={note}>
              {note}
            </p>
          ))}
        </>
      )}
    </section>
  );
}
