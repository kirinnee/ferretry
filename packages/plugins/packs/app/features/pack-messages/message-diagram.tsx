/**
 * WHO WROTE TO WHOM: the pack's messages as a sequence diagram — a lifeline per ferret, time running down, an arrow per message
 * from sender to receiver (dashed when it did not arrive or may not have) — or, on a phone, a list "A → B, 10:42". It shows
 * names, times and whether each arrived, never the words. It is a section the reader opens: it starts closed, remembers the
 * choice on this device, and reads nothing from the daemon while closed.
 */
import { devicePreference, localKey } from '@ferretry/app';
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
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
  shortOutcomeWord,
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

const UNSURE_EMPTY =
  'No message was found in the part of this pack that could be read (see below), so this is not proof that no one wrote.';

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
    <div className="fy-pm-tools" data-pack-messages-tools="">
      <div className="fy-pm-pick" data-pack-messages-first="">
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
      <div className="fy-pm-pick" data-pack-messages-second="">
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
        className="fy-pm-tool"
        data-pack-messages-ferretry=""
        onClick={() => onFerretry(!showFerretry)}
        type="button"
      >
        {showFerretry ? 'Hide Ferretry’s notices' : 'Show Ferretry’s notices'}
      </button>
      {zoomable ? (
        <fieldset aria-label="Zoom" className="fy-pm-switch">
          <button
            aria-label="Zoom out"
            className="fy-pm-tool"
            disabled={zoom <= 0}
            onClick={() => onZoom(zoom - 1)}
            type="button"
          >
            −
          </button>
          <button
            aria-label="Zoom in"
            className="fy-pm-tool"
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

/**
 * The drawing. The names are a STICKY row that stays at the top of the board while the messages scroll under it, and the board
 * opens scrolled to the NEWEST message (it keeps following the newest while the reader is at the bottom, and stays where the
 * reader scrolled to otherwise). Each arrow's time sits above it and its outcome in a few words below, in the middle of a gap
 * between two lifelines, so words never lie on a line.
 */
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
  const board = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  const newest = arrows.at(-1)?.message.id;
  // biome-ignore lint/correctness/useExhaustiveDependencies: the newest message and the height are the triggers, not values read here.
  useLayoutEffect(() => {
    const element = board.current;
    if (element !== null && following.current) element.scrollTop = element.scrollHeight;
  }, [newest, height]);
  return (
    <div
      className="fy-pm-board"
      data-pack-messages-board=""
      onScroll={event => {
        const element = event.currentTarget;
        following.current = element.scrollHeight - element.scrollTop - element.clientHeight < 24;
      }}
      ref={board}
    >
      <svg aria-label="The pack's ferrets" className="fy-pm-head" height={HEADER_HEIGHT} role="img" width={width}>
        {lines.map(line => {
          const x = line.index * scale.column + scale.column / 2;
          return (
            <g data-pack-messages-line={line.id} key={line.id}>
              <text className="fy-pm-name" fill="currentColor" textAnchor="middle" x={x} y={HEADER_HEIGHT / 2 - 4}>
                {line.name.length > 16 ? `${line.name.slice(0, 15)}…` : line.name}
                <title>{line.name}</title>
              </text>
              <circle cx={x} cy={HEADER_HEIGHT - 14} fill={line.colour} r="4" />
            </g>
          );
        })}
      </svg>
      <svg
        aria-label="Messages between the pack's ferrets, oldest at the top"
        className="fy-pm-body"
        height={height}
        role="img"
        style={{ marginTop: -HEADER_HEIGHT }}
        width={width}
      >
        <defs>
          {lines.map(line => (
            <marker
              id={`fy-pm-arrow-${line.index}`}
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
            <line
              key={line.id}
              stroke={line.colour}
              strokeWidth="2"
              x1={x}
              x2={x}
              y1={HEADER_HEIGHT - 10}
              y2={height}
            />
          );
        })}
        {arrows.map(({ message, from, x1, x2, y, labelX, dashed }) => {
          const back = x2 < x1;
          const words = shortOutcomeWord(message.outcome);
          return (
            <g data-outcome={message.outcome} data-pack-message="" key={message.id}>
              <title>{`${lineWords(message, nowMs)} — ${outcomeWord(message.outcome)}`}</title>
              <line
                markerEnd={`url(#fy-pm-arrow-${from.index})`}
                opacity={message.outcome === 'waiting' ? 0.55 : 1}
                stroke={from.colour}
                strokeDasharray={dashed ? '5 4' : undefined}
                strokeWidth="2"
                x1={x1}
                x2={x2 + (back ? 6 : -6)}
                y1={y}
                y2={y}
              />
              <text className="fy-pm-time" fill="currentColor" textAnchor="middle" x={labelX} y={y - 6}>
                {clockWords(message.at, nowMs)}
              </text>
              {words === '' ? null : (
                <text
                  className="fy-pm-time"
                  data-pack-message-words=""
                  fill="currentColor"
                  textAnchor="middle"
                  x={labelX}
                  y={y + 14}
                >
                  {words}
                </text>
              )}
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
    <ul className="fy-pm-list" data-pack-messages-list="">
      {messages.map(message => (
        <li data-outcome={message.outcome} key={message.id}>
          <span className="fy-pm-words">{lineWords(message, nowMs)}</span>
          {message.outcome === 'delivered' ? null : <span className="fy-pm-state">{outcomeWord(message.outcome)}</span>}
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
    <section className="fy-pm" data-pack-messages="" data-open={open ? '' : undefined}>
      <h2 className="fy-pm-h">
        <button
          aria-expanded={open}
          className="fy-pm-fold"
          data-pack-messages-toggle=""
          onClick={() => onToggle(!open)}
          type="button"
        >
          <span aria-hidden="true">{open ? '▾' : '▸'}</span> Who wrote to whom{' '}
          <span>names, times and whether it arrived — never the words</span>
        </button>
      </h2>
      {!open ? null : read.kind === 'loading' ? (
        <p className="fy-pm-empty">Reading the messages…</p>
      ) : read.kind === 'failed' ? (
        <p className="fy-pm-empty" data-pack-messages-failed="" role="alert">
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
            <p className="fy-pm-empty" data-pack-messages-empty="">
              {messages.unreadable > 0 || messages.notRead > 0 ? UNSURE_EMPTY : EMPTY}
              {messages.ferretryTotal > 0
                ? ` Ferretry itself sent ${messages.ferretryTotal} notices; “Show Ferretry’s notices” lists them.`
                : ''}
            </p>
          ) : view.kept.length === 0 ? (
            <p className="fy-pm-empty" data-pack-messages-none="">
              No message matches this choice.
            </p>
          ) : phone ? (
            <MessageList messages={view.kept} nowMs={nowMs} />
          ) : (
            <Sequence
              arrows={view.arrows}
              key={`${filter.first ?? ''}|${filter.second ?? ''}|${zoom}`}
              lines={view.lines}
              nowMs={nowMs}
              rows={view.rows}
              scale={view.scale}
            />
          )}
          {cap === undefined ? null : (
            <p className="fy-pm-note" data-pack-messages-cap="">
              {cap}.
            </p>
          )}
          {limitNotes(messages).map(note => (
            <p className="fy-pm-note" data-pack-messages-limit="" key={note}>
              {note}
            </p>
          ))}
        </>
      )}
    </section>
  );
}
