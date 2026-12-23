/**
 * THE DATA PAGE, READ (topic pages, plan 2): a topic tab of `type: data` is a Markdown table (its first column names the row) and,
 * under it, at most ONE fenced block ```views in a small YAML subset that says how the same rows are drawn: a table, a board, a
 * timeline or a chart. Nothing else is stored: a number is written once and every view of it moves with it.
 *
 * ONE PURE, TOTAL FUNCTION. {@link parseDataPage} never throws, whatever it is given. A page that cannot be read as data comes back as
 * ONE plain sentence that names the line (counted in the page's own text, from 1), and the caller draws that sentence over the text as it
 * is: a broken page is never an empty page. No code of the author runs here (the views block is read by a reader of its own that knows
 * a list of maps of words, and nothing else), and a cell is text: the page draws it, this file never makes markup.
 *
 * Bounds, so a page cannot make the app slow: 100 KB, 500 rows, 20 columns, 8 views. Over any of them the sentence says so.
 *
 * The YAML is a SUBSET on purpose: the app has no YAML reader and a general one would be a second grammar to keep safe (anchors, tags,
 * merge keys). What it reads is stated by {@link VIEW_SETTINGS}; any other line is refused by a sentence naming it.
 */

/** The tab `type` that means "this is data". `type` is free text everywhere else (contract/v2/topics.ts); only this value means something, and only here. */
export const DATA_TAB_TYPE = 'data';

export const DATA_LIMITS = { bytes: 102_400, rows: 500, columns: 20, views: 8 } as const;

type CellKind = 'text' | 'number' | 'date' | 'empty';

export interface DataColumn {
  readonly name: string;
  /** `number` or `date` only when EVERY filled cell of the column is one (an empty cell is no value, not a text). `empty`: no cell is filled yet (a plan nobody has finished): it may be drawn as a date or a number column. */
  readonly kind: CellKind;
}

export interface DataTable {
  readonly columns: readonly DataColumn[];
  /** Every row has one cell (possibly empty) per column. */
  readonly rows: readonly (readonly string[])[];
}

type ViewKind = 'table' | 'board' | 'timeline' | 'chart';

interface ViewBase {
  /** Names the view in a `:::view <id>` line, in the whole topic. */
  readonly id: string;
  /** The word on its switch. */
  readonly title: string;
}

/** Indexes are into {@link DataTable.columns}: the parser has already proved every name the author wrote. */
export type ViewSpec =
  | (ViewBase & { readonly as: 'table'; readonly columns: readonly number[] })
  | (ViewBase & {
      readonly as: 'board';
      readonly by: number;
      readonly label: number;
      readonly columns: readonly number[];
    })
  | (ViewBase & {
      readonly as: 'timeline';
      readonly label: number;
      readonly from: number;
      /** The column the bar ends in; absent: each row is one point in time. */
      readonly to: number | undefined;
    })
  | (ViewBase & {
      readonly as: 'chart';
      readonly label: number;
      readonly series: readonly number[];
      readonly unit: string;
      /** Columns of numbers left out because the view named none and a chart draws four: the page says so. */
      readonly unlisted: number;
    });

export type DataPageRead =
  | { readonly ok: true; readonly table: DataTable; readonly views: readonly ViewSpec[] }
  | { readonly ok: false; readonly sentence: string };

const refuse = (sentence: string): { readonly ok: false; readonly sentence: string } => ({ ok: false, sentence });

const VIEW_ID = /^[a-z][a-z0-9-]{0,39}$/u;
const NUMBER = /^[-+]?\d+(?:\.\d+)?$/u;
const DATE = /^\d{4}-\d{2}-\d{2}$/u;

/** A calendar date written YYYY-MM-DD that exists (2026-02-30 does not). */
export const isDate = (text: string): boolean => {
  if (!DATE.test(text)) return false;
  const at = Date.parse(`${text}T00:00:00Z`);
  return !Number.isNaN(at) && new Date(at).toISOString().startsWith(text);
};
const isNumber = (text: string): boolean => NUMBER.test(text);

// ─── the table ────────────────────────────────────────────────────────────────────────────────────────────────────

/** The cells of one table line: `|` splits, `\|` is a pipe in the text, and one pipe at either end is only the frame. */
const cellsOf = (line: string): readonly string[] => {
  const cells: string[] = [];
  let current = '';
  for (let at = 0; at < line.length; at += 1) {
    const char = line[at] as string;
    if (char === '\\' && line[at + 1] === '|') {
      current += '|';
      at += 1;
    } else if (char === '|') {
      cells.push(current);
      current = '';
    } else current += char;
  }
  cells.push(current);
  const trimmed = cells.map(cell => cell.trim());
  // A frame pipe at the start or the end leaves one empty cell there that is no column.
  if (line.trimStart().startsWith('|')) trimmed.shift();
  if (trimmed.length > 0 && /(?<!\\)\|\s*$/u.test(line)) trimmed.pop();
  return trimmed;
};

const SEPARATOR_CELL = /^:?-+:?$/u;

const kindOf = (cells: readonly string[]): CellKind => {
  const filled = cells.filter(cell => cell !== '');
  if (filled.length === 0) return 'empty';
  if (filled.every(isNumber)) return 'number';
  if (filled.every(isDate)) return 'date';
  return 'text';
};

const readTable = (lines: readonly string[], first: number): DataTable | { readonly sentence: string } => {
  let at = first;
  while (at < lines.length && (lines[at] as string).trim() === '') at += 1;
  if (at >= lines.length)
    return { sentence: 'This page has no table: it should start with a row of column names between | marks.' };
  const header = lines[at] as string;
  if (!header.includes('|'))
    return {
      sentence: `Line ${String(at + 1)}: the page should start with a table, a row of column names between | marks.`,
    };
  const names = cellsOf(header);
  if (names.length > DATA_LIMITS.columns)
    return {
      sentence: `Line ${String(at + 1)}: the table has ${String(names.length)} columns; a data page holds at most ${String(DATA_LIMITS.columns)}.`,
    };
  const empty = names.indexOf('');
  if (empty !== -1) return { sentence: `Line ${String(at + 1)}: column ${String(empty + 1)} has no name.` };
  const seen = new Set<string>();
  for (const name of names) {
    const key = name.toLowerCase();
    if (seen.has(key)) return { sentence: `Line ${String(at + 1)}: the column "${name}" is named twice.` };
    seen.add(key);
  }
  const separator = lines[at + 1];
  const dashes = separator === undefined ? [] : cellsOf(separator);
  if (separator === undefined || dashes.length !== names.length || !dashes.every(cell => SEPARATOR_CELL.test(cell)))
    return {
      sentence: `Line ${String(at + 2)}: under the column names there should be a line of dashes, one group for each of the ${String(names.length)} columns (| --- | --- |).`,
    };
  const rows: string[][] = [];
  let line = at + 2;
  for (; line < lines.length; line += 1) {
    const text = lines[line] as string;
    if (text.trim() === '') break;
    if (!text.includes('|'))
      return { sentence: `Line ${String(line + 1)}: this is not a table row, it has no | in it.` };
    const cells = cellsOf(text);
    if (cells.length > names.length)
      return {
        sentence: `Line ${String(line + 1)}: this row has ${String(cells.length)} cells but the table has ${String(names.length)} columns.`,
      };
    if (rows.length >= DATA_LIMITS.rows)
      return { sentence: `The table has more than ${String(DATA_LIMITS.rows)} rows, more than a data page holds.` };
    rows.push([...cells, ...names.slice(cells.length).map(() => '')]);
  }
  for (let rest = line; rest < lines.length; rest += 1)
    if ((lines[rest] as string).trim() !== '')
      return {
        sentence: `Line ${String(rest + 1)}: only the table and a views block belong on a data page; put other words on a page of their own.`,
      };
  return { columns: names.map((name, index) => ({ name, kind: kindOf(rows.map(row => row[index] as string)) })), rows };
};

// ─── the views block: a list of maps of words (a YAML subset) ───────────────────────────────────────────────────────

/** What each kind of view may say; everything else is refused by name. */
const VIEW_SETTINGS: Readonly<Record<ViewKind, readonly string[]>> = {
  table: ['id', 'as', 'title', 'columns'],
  board: ['id', 'as', 'title', 'by', 'label', 'columns'],
  timeline: ['id', 'as', 'title', 'from', 'to', 'label'],
  chart: ['id', 'as', 'title', 'label', 'columns', 'unit'],
};
/** The longest line of a views block: a view is a few short words, and a long line is not read. */
const MAX_VIEWS_LINE = 1000;
const ALL_SETTINGS = ['id', 'as', 'title', 'by', 'from', 'to', 'label', 'columns', 'unit'] as const;
type Setting = (typeof ALL_SETTINGS)[number];
const isSetting = (word: string): word is Setting => (ALL_SETTINGS as readonly string[]).includes(word);
const LIST_SETTINGS: readonly string[] = ['columns'];

interface RawView {
  readonly line: number;
  readonly values: Map<Setting, { readonly line: number; readonly value: string | readonly string[] }>;
}

class ViewsError extends Error {}
function bad(line: number, why: string): never {
  throw new ViewsError(`Line ${String(line)}: ${why}`);
}

/** Splits at `separator` outside quotes and brackets. */
const splitTop = (text: string, separator: string): string[] => {
  const parts: string[] = [];
  let depth = 0;
  let quote = '';
  let current = '';
  for (const char of text) {
    if (quote !== '') {
      if (char === quote) quote = '';
      current += char;
    } else if ((char === '"' || char === "'") && (current.trim() === '' || current.trimEnd().endsWith(':'))) {
      quote = char;
      current += char;
    } else if (char === '[' || char === '{') {
      depth += 1;
      current += char;
    } else if (char === ']' || char === '}') {
      depth -= 1;
      current += char;
    } else if (char === separator && depth === 0) {
      parts.push(current);
      current = '';
    } else current += char;
  }
  parts.push(current);
  return parts;
};

const scalar = (raw: string, line: number): string => {
  const text = raw.trim();
  const first = text[0];
  if (first === '"' || first === "'") {
    if (text.length < 2 || text.at(-1) !== first) return bad(line, `this text starts with ${first} and never ends.`);
    const inner = text.slice(1, -1);
    return first === '"' ? inner.replace(/\\(["\\])/gu, '$1') : inner.replace(/''/gu, "'");
  }
  if (/^[&*!|>@`]/u.test(text))
    return bad(line, `"${text.slice(0, 20)}" is YAML this page does not read; write plain words, or put it in quotes.`);
  // A comment after a plain word: found by a scan, never by a pattern that backtracks.
  const hash = text.search(/\s#/u);
  return (hash === -1 ? text : text.slice(0, hash)).trim();
};

const listOf = (raw: string, line: number): readonly string[] => {
  const text = raw.trim();
  if (!text.endsWith(']')) return bad(line, 'a list in [ ] is never closed.');
  const inner = text.slice(1, -1);
  if (inner.trim() === '') return [];
  return splitTop(inner, ',').map(part => scalar(part, line));
};

/** The value written after `key:` on one line: a list in [ ], or words. */
const settingValue = (key: string, raw: string, line: number): string | readonly string[] => {
  const text = raw.trim();
  if (text.startsWith('[')) return listOf(text, line);
  if (LIST_SETTINGS.includes(key)) return [scalar(text, line)];
  if (text.startsWith('{')) return bad(line, `"${key}" takes words, not a map.`);
  return scalar(text, line);
};

const splitKey = (text: string, line: number): readonly [string, string] => {
  const at = text.indexOf(':');
  if (at <= 0) return bad(line, 'I expected  setting: value  here.');
  const key = text.slice(0, at).trim();
  const rest = text.slice(at + 1);
  if (rest !== '' && !/^\s/u.test(rest))
    return bad(line, 'I expected  setting: value  here (a space after the colon).');
  return [key, rest.trim()];
};

const setIn = (view: RawView, key: string, value: string | readonly string[], line: number): void => {
  if (!isSetting(key)) bad(line, `"${key}" is not a setting of a view (${ALL_SETTINGS.join(', ')}).`);
  if (view.values.has(key)) bad(line, `"${key}" is written twice in one view.`);
  view.values.set(key, { line, value });
};

const readViewsBlock = (lines: readonly string[], firstLine: number): readonly RawView[] => {
  const views: RawView[] = [];
  let current: RawView | undefined;
  let open: { readonly key: string; readonly line: number; readonly items: string[] } | undefined;
  let dashIndent = -1;
  const closeList = (): void => {
    if (open !== undefined && current !== undefined) setIn(current, open.key, open.items, open.line);
    open = undefined;
  };
  const keyLine = (view: RawView, text: string, line: number): void => {
    closeList();
    const [key, rest] = splitKey(text, line);
    if (rest === '') {
      if (!LIST_SETTINGS.includes(key)) bad(line, `"${key}" has no value after the colon.`);
      open = { key, line, items: [] };
      return;
    }
    setIn(view, key, settingValue(key, rest, line), line);
  };
  const eat = (text: string, line: number): void => {
    const body = text.trim();
    if (body === '' || body.startsWith('#')) return;
    if (text.length > MAX_VIEWS_LINE) bad(line, `this line is longer than ${String(MAX_VIEWS_LINE)} characters.`);
    if (text.includes('\t')) bad(line, 'use spaces, not tabs.');
    const indent = text.length - text.trimStart().length;
    const dash =
      body === '-'
        ? ['-', '']
        : body.startsWith('-') && /^\s/u.test(body.charAt(1))
          ? ['-', body.slice(1).trim()]
          : null;
    if (dash !== null && (dashIndent === -1 || indent <= dashIndent)) {
      if (dashIndent !== -1 && indent !== dashIndent) bad(line, 'every view starts with a dash in the same place.');
      dashIndent = indent;
      closeList();
      const view: RawView = { line, values: new Map() };
      views.push(view);
      current = view;
      const rest = (dash[1] ?? '').trim();
      if (rest === '') return;
      if (rest.startsWith('{')) {
        if (!rest.endsWith('}')) bad(line, 'a { } view is never closed.');
        for (const part of splitTop(rest.slice(1, -1), ',')) if (part.trim() !== '') keyLine(view, part.trim(), line);
        closeList();
        return;
      }
      keyLine(view, rest, line);
      return;
    }
    if (current === undefined) bad(line, 'a views block is a list: each view starts with "- ".');
    if (indent <= dashIndent) bad(line, 'this line is not inside a view (indent it under its dash).');
    if (dash !== null) {
      if (open === undefined)
        bad(line, 'a dash here belongs to a list such as "columns:", and there is none above it.');
      open.items.push(scalar((dash[1] ?? '').trim(), line));
      return;
    }
    keyLine(current as RawView, body, line);
  };
  for (const [index, text] of lines.entries()) eat(text, firstLine + index);
  closeList();
  return views;
};

// ─── the views, proved against the table ────────────────────────────────────────────────────────────────────────────

const VIEW_KINDS: readonly string[] = ['table', 'board', 'timeline', 'chart'];
const isViewKind = (word: string): word is ViewKind => VIEW_KINDS.includes(word);
const TITLE_OF: Readonly<Record<ViewKind, string>> = {
  table: 'Table',
  board: 'Board',
  timeline: 'Timeline',
  chart: 'Chart',
};
const quoted = (names: readonly string[]): string => names.map(name => `"${name}"`).join(', ');

const resolveViews = (raws: readonly RawView[], table: DataTable): readonly ViewSpec[] => {
  const names = table.columns.map(column => column.name);
  const seenIds = new Map<string, number>();
  return raws.map(raw => {
    const text = (key: Setting): string | undefined => {
      const found = raw.values.get(key);
      if (found === undefined) return undefined;
      if (typeof found.value !== 'string') return bad(found.line, `"${key}" takes one word or phrase, not a list.`);
      return found.value;
    };
    const column = (key: Setting, fallback?: number): number | undefined => {
      const found = raw.values.get(key);
      if (found === undefined) return fallback;
      if (typeof found.value !== 'string') return bad(found.line, `"${key}" takes one column name, not a list.`);
      const at = names.findIndex(name => name.toLowerCase() === (found.value as string).toLowerCase());
      return at === -1
        ? bad(
            found.line,
            `the view says ${key}: "${found.value}" but the table has no such column (it has ${quoted(names)}).`,
          )
        : at;
    };
    const columnList = (key: Setting): readonly number[] | undefined => {
      const found = raw.values.get(key);
      if (found === undefined) return undefined;
      const wanted = typeof found.value === 'string' ? [found.value] : found.value;
      const columns = wanted.map(name => {
        const at = names.findIndex(each => each.toLowerCase() === name.toLowerCase());
        return at === -1
          ? bad(
              found.line,
              `the view lists the column "${name}" but the table has no such column (it has ${quoted(names)}).`,
            )
          : at;
      });
      // a column named twice is drawn once
      return [...new Set(columns)];
    };
    const id = text('id');
    if (id === undefined || id === '')
      return bad(raw.line, 'every view needs an id (a lowercase word such as by-stage).');
    const idLine = raw.values.get('id')?.line ?? raw.line;
    if (!VIEW_ID.test(id))
      return bad(
        idLine,
        `the id "${id}" should be lowercase letters, digits and - (starting with a letter, up to 40).`,
      );
    const earlier = seenIds.get(id);
    if (earlier !== undefined)
      return bad(idLine, `the id "${id}" is already used by the view on line ${String(earlier)}.`);
    seenIds.set(id, idLine);
    const asText = text('as');
    const asLine = raw.values.get('as')?.line ?? raw.line;
    if (asText === undefined) return bad(raw.line, `the view "${id}" needs  as: table, board, timeline or chart.`);
    if (!isViewKind(asText))
      return bad(asLine, `"${asText}" is not a way to draw rows; use table, board, timeline or chart.`);
    for (const [key, found] of raw.values)
      if (!VIEW_SETTINGS[asText].includes(key))
        return bad(
          found.line,
          `a ${asText} does not use "${key}" (it uses ${VIEW_SETTINGS[asText].filter(each => each !== 'id' && each !== 'as').join(', ')}).`,
        );
    const title = (text('title') ?? '').trim() === '' ? TITLE_OF[asText] : (text('title') as string).trim();
    const base = { id, title };
    switch (asText) {
      case 'table': {
        const shown = columnList('columns') ?? names.map((_, at) => at);
        return { ...base, as: 'table', columns: shown } as const;
      }
      case 'board': {
        const by = column('by');
        if (by === undefined)
          return bad(raw.line, `the board "${id}" needs  by: <a column>  (the column that makes its lanes).`);
        return {
          ...base,
          as: 'board',
          by,
          label: column('label', 0) as number,
          columns: columnList('columns') ?? [],
        } as const;
      }
      case 'timeline': {
        const from = column('from');
        if (from === undefined) return bad(raw.line, `the timeline "${id}" needs  from: <a date column>.`);
        const to = column('to');
        for (const [key, at] of [
          ['from', from],
          ['to', to],
        ] as const) {
          const kind = at === undefined ? 'date' : (table.columns[at] as DataColumn).kind;
          if (kind !== 'date' && kind !== 'empty')
            return bad(
              raw.values.get(key)?.line ?? raw.line,
              `"${(table.columns[at as number] as DataColumn).name}" is not a column of dates (write them 2026-12-31).`,
            );
        }
        return { ...base, as: 'timeline', label: column('label', 0) as number, from, to } as const;
      }
      default: {
        const label = column('label', 0) as number;
        const named = columnList('columns');
        const candidates = table.columns.flatMap((each, at) =>
          at !== label && (each.kind === 'number' || (table.rows.length === 0 && each.kind === 'empty')) ? [at] : [],
        );
        const listed = named ?? candidates.slice(0, MAX_SERIES);
        const unlisted = named === undefined ? candidates.length - listed.length : 0;
        const line = raw.values.get('columns')?.line ?? raw.line;
        if (listed.length === 0)
          return bad(line, `the chart "${id}" has no column of numbers to draw (name them:  columns: [A, B]).`);
        if (listed.length > MAX_SERIES)
          return bad(line, `a chart draws at most ${String(MAX_SERIES)} columns of numbers.`);
        for (const at of listed)
          if ((table.columns[at] as DataColumn).kind !== 'number' && (table.columns[at] as DataColumn).kind !== 'empty')
            return bad(
              line,
              `"${(table.columns[at] as DataColumn).name}" is not a column of numbers, so a chart cannot draw it.`,
            );
        return { ...base, as: 'chart', label, series: listed, unit: (text('unit') ?? '').trim(), unlisted } as const;
      }
    }
  });
};

/** The most columns of numbers one chart draws (the palette has this many colours that tell apart). */
const MAX_SERIES = 4;

// ─── the page ───────────────────────────────────────────────────────────────────────────────────────────────────────

const VIEWS_FENCE_OPEN = /^```views\s*$/u;
const FENCE_CLOSE = /^```\s*$/u;

const byteLength = (text: string): number =>
  text.length * 3 <= DATA_LIMITS.bytes ? 0 : new TextEncoder().encode(text).length;

/** Reads a data tab's body. Total: it never throws, and a page it cannot read is one sentence. */
export const parseDataPage = (body: string): DataPageRead => {
  try {
    if (body.length > DATA_LIMITS.bytes || byteLength(body) > DATA_LIMITS.bytes)
      return refuse(`This page is larger than a data page can be (100 KB), so it is shown as text.`);
    const lines = body
      .replace(/^\uFEFF/u, '')
      .replace(/\r\n?/gu, '\n')
      .split('\n');
    const open = lines.findIndex(line => VIEWS_FENCE_OPEN.test(line));
    const tableLines = open === -1 ? lines : lines.slice(0, open);
    const table = readTable(tableLines, 0);
    if ('sentence' in table) return refuse(table.sentence);
    if (open === -1) return { ok: true, table, views: [] };
    const close = lines.findIndex((line, at) => at > open && FENCE_CLOSE.test(line));
    if (close === -1)
      return refuse(
        `Line ${String(open + 1)}: the views block is never closed (it ends with a line of three backticks).`,
      );
    const after = lines.findIndex((line, at) => at > close && line.trim() !== '');
    if (after !== -1) {
      const again = VIEWS_FENCE_OPEN.test(lines[after] as string);
      return refuse(
        again
          ? `Line ${String(after + 1)}: a data page holds one views block; put all the views in the first.`
          : `Line ${String(after + 1)}: nothing may come after the views block.`,
      );
    }
    const raws = readViewsBlock(lines.slice(open + 1, close), open + 2);
    if (raws.length > DATA_LIMITS.views)
      return refuse(
        `The views block lists ${String(raws.length)} views; a data page holds at most ${String(DATA_LIMITS.views)}.`,
      );
    return { ok: true, table, views: resolveViews(raws, table) };
  } catch (error) {
    return refuse(
      error instanceof ViewsError ? error.message : 'This page could not be read as data, so it is shown as text.',
    );
  }
};
