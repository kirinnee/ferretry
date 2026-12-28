/**
 * THE DATA PAGE AND ITS VIEWS (topic pages, plan 2). Two things leave this file for other screens (the item page draws a topic's view
 * too) and neither assumes the topic page around it: they are given the topic's tabs and what to draw, and read nothing from the route.
 *
 *   <TopicDataView tabs view docKey />   one view, by the id a `:::view <id>` line names, found in the topic's data pages
 *
 * `topic-tab-body.tsx` draws a whole tab on top of these two (a data page, or words with `:::view` lines drawn in place).
 *
 * A page that cannot be read as data is one plain sentence over its own text, never an empty page. Only the page that is open is drawn
 * (a topic holds up to 24 pages and each a table of up to 500 rows), and a data page is read once per text.
 */

import { Fragment, useState } from 'react';
import { cellPieces } from '../lib/topic-cell-text.ts';
import type { DataColumn, DataTable, ViewSpec } from '../lib/topic-data.ts';
import { boardOf, timelineOf } from '../lib/topic-data-models.ts';
import type { PageTab } from '../../contract/index.ts';
import { findView, readDataPage } from '../lib/topic-pages.ts';
import { WorkProse } from '../shell.ts';
import { chartFits, TopicChart } from './topic-chart.tsx';

/** The key of the plain table every data page also has: never an id an author can write (ids have no colon). */
const PLAIN_TABLE = ':table';

function Cell({ text }: { readonly text: string }) {
  return (
    <>
      {cellPieces(text).map((piece, at) =>
        piece.kind === 'text' ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: pieces are cut from the text in order and never reordered
          <Fragment key={at}>{piece.text}</Fragment>
        ) : piece.kind === 'code' ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: as above
          <code key={at}>{piece.text}</code>
        ) : piece.kind === 'bold' ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: as above
          <strong key={at}>{piece.text}</strong>
        ) : (
          // biome-ignore lint/suspicious/noArrayIndexKey: as above
          <em key={at}>{piece.text}</em>
        ),
      )}
    </>
  );
}

function Rows({
  table,
  shown,
  caption,
}: {
  readonly table: DataTable;
  readonly shown: readonly number[];
  readonly caption: string;
}) {
  const columns = shown.map(at => table.columns[at] as DataColumn);
  return (
    // The wide thing scrolls in its own box (focusable, so the keyboard can move it); the page never goes sideways.
    // biome-ignore lint/a11y/noNoninteractiveTabindex: a scroll region must be reachable by keyboard
    <section aria-label={caption} className="fy-data__scroll" tabIndex={0}>
      <table className="fy-data__table">
        <thead>
          <tr>
            {columns.map(column => (
              <th className={column.kind === 'number' ? 'fy-data__num' : undefined} key={column.name} scope="col">
                {column.name}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {table.rows.length === 0 ? (
            <tr>
              <td className="fy-topic__muted" colSpan={Math.max(1, columns.length)}>
                No rows yet.
              </td>
            </tr>
          ) : (
            table.rows.map((row, index) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: a row has no id of its own; rows are drawn in order
              <tr key={index}>
                {shown.map((at, place) => (
                  <td
                    className={(columns[place] as DataColumn).kind === 'number' ? 'fy-data__num' : undefined}
                    key={at}
                  >
                    <Cell text={row[at] as string} />
                  </td>
                ))}
              </tr>
            ))
          )}
        </tbody>
      </table>
    </section>
  );
}

function Board({ table, view }: { readonly table: DataTable; readonly view: Extract<ViewSpec, { as: 'board' }> }) {
  const model = boardOf(table, view);
  if (!model.ok) return <p className="fy-topic__muted">{model.sentence}</p>;
  return (
    // biome-ignore lint/a11y/noNoninteractiveTabindex: the board scrolls sideways inside its own box and the keyboard must reach it
    <fieldset aria-label={`${view.title}, board`} className="fy-data__board" tabIndex={0}>
      {model.lanes.map(lane => (
        <section className="fy-data__lane" key={lane.name}>
          <h4 className="fy-data__lane-head">
            {lane.name}
            <span>{lane.cards.length}</span>
          </h4>
          {lane.cards.map(card => (
            <div className="fy-data__card" key={card.row}>
              <Cell text={card.title} />
              {card.lines.map(line => (
                <small key={line.column}>
                  <span className="fy-data__card-name">{`${table.columns[line.column]?.name ?? ''}: `}</span>
                  <Cell text={line.text} />
                </small>
              ))}
            </div>
          ))}
        </section>
      ))}
    </fieldset>
  );
}

function Timeline({
  table,
  view,
}: {
  readonly table: DataTable;
  readonly view: Extract<ViewSpec, { as: 'timeline' }>;
}) {
  const model = timelineOf(table, view);
  if (model.bars.length === 0)
    return <p className="fy-topic__muted">No row has a start date yet, so there is nothing to place on a timeline.</p>;
  return (
    <div className="fy-data__time">
      <div className="fy-data__time-row fy-data__time-axis">
        <span />
        <span className="fy-data__time-ends">
          <span>{model.first}</span>
          <span>{model.last}</span>
        </span>
      </div>
      {model.bars.map(bar => (
        <div className="fy-data__time-row" key={bar.row}>
          <span className="fy-data__time-label">{bar.label}</span>
          <span
            className="fy-data__time-rail"
            role="img"
            aria-label={`${bar.label}: ${bar.from === bar.to ? bar.from : `${bar.from} to ${bar.to}`}`}
          >
            <i style={{ left: `${String(bar.start * 100)}%`, width: `${String(bar.width * 100)}%` }} />
          </span>
          <span className="fy-data__time-dates">{bar.from === bar.to ? bar.from : `${bar.from} to ${bar.to}`}</span>
        </div>
      ))}
      {model.left > 0 ? (
        <p className="fy-topic__muted">{`${String(model.left)} ${model.left === 1 ? 'row has' : 'rows have'} no usable dates and ${model.left === 1 ? 'is' : 'are'} not on the timeline; the table has ${model.left === 1 ? 'it' : 'them'}.`}</p>
      ) : null}
    </div>
  );
}

/** One view of a table, drawn. */
function DrawnView({ table, view }: { readonly table: DataTable; readonly view: ViewSpec }) {
  switch (view.as) {
    case 'table':
      return <Rows caption={view.title} shown={view.columns} table={table} />;
    case 'board':
      return <Board table={table} view={view} />;
    case 'timeline':
      return <Timeline table={table} view={view} />;
    case 'chart':
      return chartFits(table, view) ? (
        <TopicChart table={table} view={view} />
      ) : (
        <>
          <p className="fy-topic__muted">The numbers are too long for a chart.</p>
          <Rows caption={`${view.title}, as a table`} shown={allColumns(table)} table={table} />
        </>
      );
  }
}

const allColumns = (table: DataTable): readonly number[] => table.columns.map((_, at) => at);

/** A view and the way back to its numbers: "Table" is one tap away on everything that is not one. */
function Framed({ table, view }: { readonly table: DataTable; readonly view: ViewSpec }) {
  const [asTable, setAsTable] = useState(false);
  const plain = view.as === 'table';
  return (
    <div className="fy-data__view" data-view={view.id}>
      {asTable && !plain ? (
        <Rows caption={`${view.title}, as a table`} shown={allColumns(table)} table={table} />
      ) : (
        <DrawnView table={table} view={view} />
      )}
      {plain ? null : (
        <button
          aria-pressed={asTable}
          className="fy-data__link"
          onClick={() => setAsTable(value => !value)}
          type="button"
        >
          {asTable ? `Back to the ${view.as}` : 'Show as a table'}
        </button>
      )}
    </div>
  );
}

/** The switch between a page's views (the plain table always among them) and the one that is chosen. Which one is kept by id: a rewrite that keeps it keeps the choice. */
function Switched({
  title,
  table,
  views,
}: {
  readonly title: string;
  readonly table: DataTable;
  readonly views: readonly ViewSpec[];
}) {
  const [chosen, choose] = useState<string | undefined>(undefined);
  const hasTable = views.some(view => view.as === 'table');
  const keys = [...views.map(view => view.id), ...(hasTable ? [] : [PLAIN_TABLE])];
  const key = chosen !== undefined && keys.includes(chosen) ? chosen : (keys[0] as string);
  const view = views.find(each => each.id === key);
  const labels = [
    ...views.map(each => [each.id, each.title] as const),
    ...(hasTable ? [] : [[PLAIN_TABLE, 'Table'] as const]),
  ];
  return (
    <div className="fy-data" data-data-page="">
      {labels.length > 1 ? (
        <fieldset aria-label={`Show ${title} as`} className="fy-data__switch">
          {labels.map(([id, label]) => (
            <button aria-pressed={id === key} key={id} onClick={() => choose(id)} type="button">
              {label}
            </button>
          ))}
        </fieldset>
      ) : null}
      {view === undefined ? (
        <Rows caption={`${title}, table`} shown={allColumns(table)} table={table} />
      ) : (
        <Framed key={view.id} table={table} view={view} />
      )}
    </div>
  );
}

/** A data page: its views with their switch, or ONE sentence over its own text when it cannot be read. */
export function DataPage({ tab, docKey }: { readonly tab: PageTab; readonly docKey: string }) {
  const read = readDataPage(tab.body);
  if (!read.ok)
    return (
      <div className="fy-data" data-data-page="">
        <p className="fy-data__note" role="status">
          {read.sentence}
        </p>
        <WorkProse illustrations docKey={`${docKey}:tab:${tab.id}`} text={tab.body} />
      </div>
    );
  return <Switched table={read.table} title={tab.title} views={read.views} />;
}

/** One view by id, found in the topic's data pages. An id nobody declares, or two pages declare, is one sentence naming it. */
export function TopicDataView({
  tabs,
  view,
  docKey: _docKey,
}: {
  readonly tabs: readonly PageTab[];
  readonly view: string;
  /** Names the topic for what the view keeps (the text under a sentence); any stable string. */
  readonly docKey: string;
}) {
  const found = findView(tabs, view);
  if (found.kind === 'unknown')
    return (
      <p className="fy-data__note" data-view-missing={view} role="status">
        {view === '' ? 'A :::view line needs the id of a view.' : `There is no view called "${view}" in this topic.`}
        {found.broken.map(page => (
          <span
            key={page.title}
          >{` The page "${page.title}" cannot be read as data, so the view may be in it: ${page.sentence}`}</span>
        ))}
      </p>
    );
  if (found.kind === 'ambiguous')
    return (
      <p className="fy-data__note" data-view-missing={view} role="status">
        {`Two pages of this topic both have a view called "${view}" (${found.pages.join(' and ')}), so it is not drawn.`}
      </p>
    );
  const drawn = found.read.views[found.index] as ViewSpec;
  return (
    <div className="fy-data" data-view-from={found.tab.id}>
      <h3 className="fy-data__title">
        {drawn.title}
        <small>{found.tab.title}</small>
      </h3>
      <Framed table={found.read.table} view={drawn} />
    </div>
  );
}
