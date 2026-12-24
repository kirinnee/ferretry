/**
 * THE DATA PAGE, READ (topic pages, plan 2): the table, the views block, every bound, and the promise that reading never throws and a
 * page it cannot read is ONE sentence naming a line.
 */

import { describe, expect, it } from 'bun:test';
import { cellPieces } from '../../../../app/lib/topic-cell-text.ts';
import { DATA_LIMITS, isDate, parseDataPage } from '../../../../app/lib/topic-data.ts';
import {
  barsLayout,
  FONT,
  lineLayout,
  room,
  spreadLabels,
  W,
  wrapWords,
} from '../../../../app/lib/topic-chart-layout.ts';
import { boardOf, chartOf, niceTop, timelineOf } from '../../../../app/lib/topic-data-models.ts';

const SPEED = `| Build | Go | Rust | Stage | Start | End |
| --- | --: | --- | --- | --- | --- |
| alpha | 9.4 | 7 | done | 2026-12-01 | 2026-12-05 |
| beta | 8 | 6.5 | doing | 2026-12-04 | 2026-12-12 |
| gamma | 7.25 |  | todo | 2026-12-10 | |
`;

const ok = (body: string) => {
  const read = parseDataPage(body);
  if (!read.ok) throw new Error(`expected data, got: ${read.sentence}`);
  return read;
};
const sentence = (body: string): string => {
  const read = parseDataPage(body);
  if (read.ok) throw new Error('expected a sentence, got data');
  return read.sentence;
};

describe('the table', () => {
  it('reads columns, rows and what each column holds', () => {
    const { table, views } = ok(SPEED);
    expect(table.columns.map(column => `${column.name}:${column.kind}`)).toEqual([
      'Build:text',
      'Go:number',
      'Rust:number',
      'Stage:text',
      'Start:date',
      'End:date',
    ]);
    expect(table.rows).toHaveLength(3);
    expect(table.rows[2]).toEqual(['gamma', '7.25', '', 'todo', '2026-12-10', '']);
    expect(views).toEqual([]);
  });

  it('keeps an escaped pipe in its cell', () => {
    const { table } = ok('| Name | Note |\n| --- | --- |\n| a | one \\| two |\n');
    expect(table.rows[0]).toEqual(['a', 'one | two']);
  });

  it('reads CRLF, a lone CR and a byte order mark like a plain line break', () => {
    const body = `\uFEFF${SPEED.replaceAll('\n', '\r\n')}`;
    expect(ok(body).table.rows).toEqual(ok(SPEED).table.rows);
    expect(ok('| A |\r| --- |\r| x |\r').table.rows).toEqual([['x']]);
  });

  it('reads a table with no frame pipes, and a header with no rows (0 rows is a page, not a failure)', () => {
    expect(ok('A | B\n--- | ---\n1 | 2').table.rows).toEqual([['1', '2']]);
    expect(ok('| A | B |\n| --- | --- |\n').table.rows).toEqual([]);
  });

  it('pads a short row and refuses a long one, naming its line', () => {
    expect(ok('| A | B |\n| --- | --- |\n| 1 |\n').table.rows).toEqual([['1', '']]);
    expect(sentence('| A | B |\n| --- | --- |\n| 1 | 2 |\n| 1 | 2 | 3 |\n')).toContain('Line 4');
  });

  it('names the line of every kind of break', () => {
    expect(sentence('Some words\n| A |\n| --- |')).toContain('Line 1');
    expect(sentence('| A | B |\n| x | y |\n')).toContain('Line 2');
    expect(sentence('| A | B |\n| --- |\n')).toContain('Line 2');
    expect(sentence('| A | A |\n| --- | --- |\n')).toContain('Line 1');
    expect(sentence('| A | |\n| --- | --- |\n')).toContain('column 2 has no name');
    expect(sentence('| A |\n| --- |\nnot a row\n')).toContain('Line 3');
    expect(sentence('| A |\n| --- |\n| 1 |\n\nand then words\n')).toContain('Line 5');
    expect(sentence('')).toContain('no table');
    expect(sentence('\n\n   \n')).toContain('no table');
  });

  it('does not take a date that is not one, nor a number with words, for either', () => {
    const { table } = ok('| A | B | C |\n| --- | --- | --- |\n| 2026-02-30 | 1,200 | 3 |\n| 2026-01-01 | 2 | x |\n');
    expect(table.columns.map(column => column.kind)).toEqual(['text', 'text', 'text']);
    expect(isDate('2026-12-31')).toBe(true);
    expect(isDate('2026-13-01')).toBe(false);
  });
});

describe('the bounds', () => {
  const rows = (count: number) =>
    `| A |\n| --- |\n${Array.from({ length: count }, (_, at) => `| ${String(at)} |`).join('\n')}\n`;
  it('holds 500 rows and refuses 501 with a sentence', () => {
    expect(ok(rows(DATA_LIMITS.rows)).table.rows).toHaveLength(500);
    expect(sentence(rows(DATA_LIMITS.rows + 1))).toContain('500 rows');
  });
  it('holds 20 columns and refuses 21', () => {
    const wide = (count: number) => {
      const names = Array.from({ length: count }, (_, at) => `c${String(at)}`);
      return `| ${names.join(' | ')} |\n| ${names.map(() => '---').join(' | ')} |\n`;
    };
    expect(ok(wide(20)).table.columns).toHaveLength(20);
    expect(sentence(wide(21))).toContain('21 columns');
  });
  it('holds 8 views and refuses 9', () => {
    const views = (count: number) =>
      `${SPEED}\n\`\`\`views\n${Array.from({ length: count }, (_, at) => `- id: v${String(at)}\n  as: table`).join('\n')}\n\`\`\`\n`;
    expect(ok(views(8)).views).toHaveLength(8);
    expect(sentence(views(9))).toContain('9 views');
  });
  it('refuses a page over 100 KB, counting bytes not characters', () => {
    expect(sentence(`| A |\n| --- |\n| ${'x'.repeat(DATA_LIMITS.bytes)} |\n`)).toContain('100 KB');
    expect(sentence(`| A |\n| --- |\n| ${'é'.repeat(DATA_LIMITS.bytes / 2 - 5)} |\n`)).toContain('100 KB');
  });
});

describe('the views block', () => {
  const page = (block: string) => `${SPEED}\n\`\`\`views\n${block}\n\`\`\`\n`;

  it('reads a list of views of every kind, as block or flow YAML', () => {
    const { views } = ok(
      page(`# how the rows are drawn
- id: by-stage
  as: board
  title: By stage
  by: Stage
  columns: [Go, 'Rust']
- id: plan
  as: timeline
  from: Start
  to: End
- {id: speed, as: chart, columns: [Go, Rust], unit: ms}
- id: all
  as: table
  columns:
    - Build
    - Go`),
    );
    expect(views.map(view => `${view.id}:${view.as}:${view.title}`)).toEqual([
      'by-stage:board:By stage',
      'plan:timeline:Timeline',
      'speed:chart:Chart',
      'all:table:Table',
    ]);
    expect(views[0]).toMatchObject({ by: 3, label: 0, columns: [1, 2] });
    expect(views[1]).toMatchObject({ from: 4, to: 5, label: 0 });
    expect(views[2]).toMatchObject({ series: [1, 2], unit: 'ms' });
    expect(views[3]).toMatchObject({ columns: [0, 1] });
  });

  it('matches a column name without caring about case', () => {
    expect(ok(page('- id: b\n  as: board\n  by: stage')).views[0]).toMatchObject({ by: 3 });
  });

  it('names the line of an unknown column and what the table has', () => {
    const text = sentence(page('- id: b\n  as: board\n  by: Phase'));
    expect(text).toContain('Line 10');
    expect(text).toContain('"Phase"');
    expect(text).toContain('"Stage"');
  });

  it('refuses, naming the line: no id, a repeated id, a bad id, no kind, a wrong kind, a setting the kind does not use, an unknown setting', () => {
    expect(sentence(page('- as: table'))).toContain('needs an id');
    expect(sentence(page('- id: a\n  as: table\n- id: a\n  as: table'))).toContain(
      'already used by the view on line 8',
    );
    expect(sentence(page('- id: Big\n  as: table'))).toContain('lowercase');
    expect(sentence(page('- id: a'))).toContain('as:');
    expect(sentence(page('- id: a\n  as: pie'))).toContain('"pie"');
    expect(sentence(page('- id: a\n  as: chart\n  by: Stage'))).toContain('does not use "by"');
    expect(sentence(page('- id: a\n  as: table\n  colour: red'))).toContain('"colour"');
    expect(sentence(page('- id: a\n  as: board'))).toContain('needs  by:');
    expect(sentence(page('- id: a\n  as: timeline'))).toContain('needs  from:');
  });

  it('refuses a chart of words and a timeline of non-dates', () => {
    expect(sentence(page('- id: c\n  as: chart\n  columns: [Stage]'))).toContain('not a column of numbers');
    expect(sentence(page('- id: t\n  as: timeline\n  from: Stage'))).toContain('not a column of dates');
    const five = '| W | A | B | C | D | E |\n| --- | --: | --: | --: | --: | --: |\n| x | 1 | 2 | 3 | 4 | 5 |\n';
    expect(sentence(`${five}\n\`\`\`views\n- id: c\n  as: chart\n  columns: [A, B, C, D, E]\n\`\`\`\n`)).toContain(
      'at most 4',
    );
  });

  it('refuses YAML it does not read, with the line, and never runs anything', () => {
    expect(sentence(page('- id: &a x\n  as: table'))).toContain('Line 8');
    expect(sentence(page('- id: a\n\tas: table'))).toContain('tabs');
    expect(sentence(page('id: a\nas: table'))).toContain('list');
    expect(sentence(page('- id: a\n  as: "table'))).toContain('never ends');
    expect(sentence(page('- id: a\n  as: table\n  title: x\n  title: y'))).toContain('written twice');
    expect(sentence(`${SPEED}\n\`\`\`views\n- id: a\n  as: table\n`)).toContain('never closed');
    expect(sentence(`${page('- id: a\n  as: table')}\ntrailing\n`)).toContain('nothing may come after');
    expect(sentence(`${page('- id: a\n  as: table')}\n\`\`\`views\n- id: b\n  as: table\n\`\`\`\n`)).toContain(
      'one views block',
    );
  });

  it('is total: no input makes it throw', () => {
    const noise = [
      '|',
      '||',
      '| |\n|-|',
      '```views',
      '```views\n```',
      '```views\n- {\n```',
      '\\|',
      '\u0000',
      '😀|😀\n---|---\n😀|😀',
      'a'.repeat(5000),
      '|\n|\n|\n```views\n-\n```',
    ];
    for (const body of noise) expect(() => parseDataPage(body)).not.toThrow();
    let seed = 7;
    const next = (): number => {
      seed = (seed * 48271) % 2147483647;
      return seed;
    };
    const alphabet = [
      '|',
      '-',
      ':',
      ' ',
      '\n',
      '`',
      'views',
      'id',
      'as',
      '[',
      ']',
      '{',
      '}',
      ',',
      '#',
      '"',
      "'",
      'a',
      '1',
      '\r',
      '\t',
    ];
    for (let run = 0; run < 400; run += 1) {
      const body = Array.from({ length: 1 + (next() % 60) }, () => alphabet[next() % alphabet.length]).join('');
      expect(() => parseDataPage(body)).not.toThrow();
      expect(() => parseDataPage(`| A | B |\n| - | - |\n| 1 | 2 |\n\`\`\`views\n${body}\n\`\`\`\n`)).not.toThrow();
    }
  });
});

describe('what each view draws', () => {
  const read = ok(
    `${SPEED}\n\`\`\`views\n- id: b\n  as: board\n  by: Stage\n  columns: [Go]\n- id: t\n  as: timeline\n  from: Start\n  to: End\n- id: c\n  as: chart\n  columns: [Go, Rust]\n  unit: ms\n\`\`\`\n`,
  );
  const view = <K extends 'board' | 'timeline' | 'chart'>(as: K) =>
    read.views.find(each => each.as === as) as Extract<(typeof read.views)[number], { as: K }>;

  it('puts the rows in lanes by first appearance, an empty cell in "No value" last', () => {
    const model = boardOf(read.table, view('board'));
    if (!model.ok) throw new Error(model.sentence);
    expect(model.lanes.map(lane => `${lane.name}:${String(lane.cards.length)}`)).toEqual([
      'done:1',
      'doing:1',
      'todo:1',
    ]);
    expect(model.lanes[0]?.cards[0]).toMatchObject({ title: 'alpha', lines: [{ column: 1, text: '9.4' }] });
    const blank = ok('| A | S |\n| --- | --- |\n| x |  |\n| y | s |\n');
    const lanes = boardOf(blank.table, { id: 'b', title: 'B', as: 'board', by: 1, label: 0, columns: [] });
    expect(lanes.ok && lanes.lanes.map(lane => lane.name)).toEqual(['s', 'No value']);
  });

  it('says so instead of drawing 13 lanes', () => {
    const many = ok(
      `| A | S |\n| --- | --- |\n${Array.from({ length: 13 }, (_, at) => `| r | s${String(at)} |`).join('\n')}\n`,
    );
    const model = boardOf(many.table, { id: 'b', title: 'B', as: 'board', by: 1, label: 0, columns: [] });
    expect(model.ok).toBe(false);
  });

  it('places timeline bars on the whole span, a row with no end as a point, a row with no start left off', () => {
    const model = timelineOf(read.table, view('timeline'));
    expect(model.first).toBe('2026-12-01');
    expect(model.last).toBe('2026-12-12');
    expect(model.bars[0]).toMatchObject({ label: 'alpha', start: 0 });
    expect(model.bars[2]?.width).toBe(0);
    expect(model.left).toBe(0);
    const none = ok('| A | S |\n| --- | --- |\n| x | 2026-01-01 |\n| y |  |\n');
    const partial = timelineOf(none.table, { id: 't', title: 'T', as: 'timeline', from: 1, label: 0, to: undefined });
    expect(partial.left).toBe(1);
    expect(partial.bars).toHaveLength(1);
  });

  it('scales a chart from zero to a round top and keeps an empty cell as a gap, never a zero', () => {
    const model = chartOf(read.table, view('chart'));
    expect(model.shape).toBe('bars');
    expect(model.min).toBe(0);
    expect(model.max).toBe(10);
    expect(model.series[1]?.points.map(point => point.value)).toEqual([7, 6.5, undefined]);
    expect(niceTop(9.4)).toBe(10);
    expect(niceTop(0.03)).toBe(0.05);
    expect(niceTop(0)).toBe(1);
  });

  it('draws a line when the labels are dates or numbers, in the order of the labels, whatever the order of the rows', () => {
    const dated = ok('| Day | N |\n| --- | --- |\n| 2026-12-03 | 3 |\n| 2026-12-01 | 1 |\n| 2026-12-02 | 2 |\n');
    const model = chartOf(dated.table, {
      id: 'c',
      title: 'C',
      as: 'chart',
      label: 0,
      series: [1],
      unit: '',
      unlisted: 0,
    });
    expect(model.shape).toBe('line');
    expect(model.series[0]?.points.map(point => point.label)).toEqual(['2026-12-01', '2026-12-02', '2026-12-03']);
  });

  it('keeps negative values on the scale', () => {
    const negative = ok('| A | N |\n| --- | --- |\n| a | -4 |\n| b | 3 |\n');
    const model = chartOf(negative.table, {
      id: 'c',
      title: 'C',
      as: 'chart',
      label: 0,
      series: [1],
      unit: '',
      unlisted: 0,
    });
    expect(model.min).toBe(-4);
    expect(model.max).toBe(5);
  });
});

describe('the words in a cell', () => {
  it('cuts code, bold and italic and leaves everything else as the words it is', () => {
    expect(cellPieces('a `b` **c** *d* <script>')).toEqual([
      { kind: 'text', text: 'a ' },
      { kind: 'code', text: 'b' },
      { kind: 'text', text: ' ' },
      { kind: 'bold', text: 'c' },
      { kind: 'text', text: ' ' },
      { kind: 'italic', text: 'd' },
      { kind: 'text', text: ' <script>' },
    ]);
    expect(cellPieces('2 * 3 * 4')).toEqual([{ kind: 'text', text: '2 * 3 * 4' }]);
    expect(cellPieces('')).toEqual([]);
  });
});

describe('a column nobody has filled yet (read 1, must-fix 3)', () => {
  const PLAN =
    '| Task | Start | End | Before | After |\n| --- | --- | --- | --- | --- |\n| a | 2026-12-01 |  | 9 |  |\n| b | 2026-12-03 |  | 7 |  |\n';
  const views = (block: string) => `${PLAN}\n\`\`\`views\n${block}\n\`\`\`\n`;

  it('is an empty column, accepted as a date or a number column', () => {
    expect(ok(PLAN).table.columns.map(column => column.kind)).toEqual(['text', 'date', 'empty', 'number', 'empty']);
    expect(ok(views('- id: t\n  as: timeline\n  from: Start\n  to: End')).views[0]).toMatchObject({ to: 2 });
    expect(ok(views('- id: c\n  as: chart\n  columns: [Before, After]')).views[0]).toMatchObject({ series: [3, 4] });
  });

  it('accepts a timeline and a chart over 0 rows', () => {
    const empty = '| Task | Start | End | N |\n| --- | --- | --- | --- |\n';
    const both = `${empty}\n\`\`\`views\n- id: t\n  as: timeline\n  from: Start\n  to: End\n- id: c\n  as: chart\n\`\`\`\n`;
    const read = ok(both);
    expect(read.views.map(view => view.as)).toEqual(['timeline', 'chart']);
    expect(read.views[1]).toMatchObject({ series: [1, 2, 3] });
  });

  it('still refuses a column of words as dates or numbers', () => {
    expect(sentence(views('- id: t\n  as: timeline\n  from: Task'))).toContain('not a column of dates');
    expect(sentence(views('- id: c\n  as: chart\n  columns: [Task]'))).toContain('not a column of numbers');
  });
});

describe('a line chart (read 1, must-fix 2)', () => {
  const chart = (rows: string, label = 0) => {
    const read = ok(
      `| Day | N |\n| --- | --- |\n${rows}\n\`\`\`views\n- id: c\n  as: chart\n  label: ${label === 0 ? 'Day' : 'N'}\n\`\`\`\n`,
    );
    return chartOf(read.table, read.views[0] as Extract<(typeof read.views)[number], { as: 'chart' }>);
  };

  it('leaves off a row with no date, in whatever place it stands, and counts it', () => {
    const model = chart('| 2026-12-05 | 5 |\n|  | 4 |\n| 2026-12-01 | 1 |\n| 2026-12-03 | 3 |\n');
    expect(model.series[0]?.points.map(point => point.label)).toEqual(['2026-12-01', '2026-12-03', '2026-12-05']);
    expect(model.left).toBe(1);
  });

  it('places the points by the value of the date, not by their number', () => {
    const model = chart('| 2026-12-01 | 1 |\n| 2026-12-02 | 2 |\n| 2026-12-23 | 3 |\n');
    const at = model.series[0]?.points.map(point => point.at) ?? [];
    expect(at[0]).toBe(0);
    expect(at[1]).toBeCloseTo(1 / 22, 6);
    expect(at[2]).toBe(1);
    expect([model.first, model.last]).toEqual(['2026-12-01', '2026-12-23']);
  });

  it('places numbers by value too, and a lone point in the middle; words stay evenly spaced', () => {
    expect(chart('| 1 | 1 |\n| 2 | 2 |\n| 10 | 3 |\n', 0).series[0]?.points.map(point => point.at)).toEqual([
      0,
      1 / 9,
      1,
    ]);
    expect(chart('| 2026-12-01 | 1 |\n').series[0]?.points[0]?.at).toBe(0.5);
    const words = ok(
      '| W | N |\n| --- | --- |\n| a | 1 |\n| b | 2 |\n| c | 3 |\n\n```views\n- id: c\n  as: chart\n```\n',
    );
    const bars = chartOf(words.table, words.views[0] as Extract<(typeof words.views)[number], { as: 'chart' }>);
    expect(bars.series[0]?.points.map(point => point.at)).toEqual([0, 0.5, 1]);
  });

  it('writes a middle number with no floating-point tail', () => {
    const model = chart('| 2026-12-01 | -3.3 |\n| 2026-12-02 | 4 |\n');
    expect(model.ticks.map(tick => tick.text)).toEqual(['-3.3', '0.85', '5']);
  });
});

describe('the plain words people write in a views block, and a line that is too long (read 1, must-fix 7; the time is in tests/perf)', () => {
  const page = (block: string) => `${SPEED}\n\`\`\`views\n${block}\n\`\`\`\n`;
  it('refuses a views line over 1,000 characters', () => {
    expect(sentence(page(`- id: a\n  as: table\n  title: ${'x'.repeat(1001)}`))).toContain('longer than 1000');
  });

  it('reads a unit of %, and an apostrophe inside a word', () => {
    expect(ok(page('- id: c\n  as: chart\n  columns: [Go]\n  unit: %')).views[0]).toMatchObject({ unit: '%' });
    const table = "| Owner's | B |\n| --- | --- |\n| a | 1 |\n";
    const read = ok(`${table}\n\`\`\`views\n- id: t\n  as: table\n  columns: [Owner's, B]\n\`\`\`\n`);
    expect(read.views[0]).toMatchObject({ columns: [0, 1] });
  });

  it('draws a column named twice once', () => {
    expect(ok(page('- id: t\n  as: table\n  columns: [Go, Go, Rust]')).views[0]).toMatchObject({ columns: [1, 2] });
  });

  it('still takes a comment after a plain word', () => {
    expect(ok(page('- id: t # the id\n  as: table')).views[0]).toMatchObject({ id: 't' });
  });
});

describe('the words under a chart (read 1, must-fix 1)', () => {
  it('wraps words onto lines and cuts a word longer than a line, losing nothing', () => {
    expect(wrapWords('Interactive start of the app', 12)).toEqual(['Interactive', 'start of the', 'app']);
    expect(wrapWords('abcdefghijklmnopqrstuvwxyz', 10)).toEqual(['abcdefghij', 'klmnopqrst', 'uvwxyz']);
    expect(wrapWords('', 10)).toEqual(['']);
    expect(wrapWords('a b', 10).join(' ')).toBe('a b');
  });

  it('keeps end labels at least a line apart, in the order of the lines, inside the drawing', () => {
    expect(spreadLabels([100, 101, 102], 14, 10, 200)).toEqual([100, 114, 128]);
    expect(spreadLabels([198, 199], 14, 10, 200)).toEqual([186, 200]);
    expect(spreadLabels([50, 20], 14, 10, 200)).toEqual([50, 20]);
    expect(spreadLabels([], 14, 10, 200)).toEqual([]);
  });
});

describe('the layout of a chart holds every label (read 1, must-fix 1; the guard while no browser test may be added)', () => {
  const chartOfPage = (body: string) => {
    const read = ok(body);
    return chartOf(read.table, read.views[0] as Extract<(typeof read.views)[number], { as: 'chart' }>);
  };
  const BARS = `| Step | Before the change | After the change |
| --- | --: | --: |
| Interactive start of the whole application on a phone | 250000 | 180000 |
| Abcdefghijklmnopqrstuvwxyzabcdefghijklmnopqrstuvwxyzabcdefghijklmnopqrstuvwxyz | 5 | 0.5 |

\`\`\`views
- id: c
  as: chart
  columns: [Before the change, After the change]
  unit: ms
\`\`\`
`;
  const LINE = `| Day | Median latency of the slowest path | Other | Third | Fourth |
| --- | --: | --: | --: | --: |
| 2026-12-01 | 1000000 | 900000 | 800000 | 700000 |
| 2026-12-23 | 1000100 | 900100 | 800100 | 700100 |

\`\`\`views
- id: c
  as: chart
  columns: [Median latency of the slowest path, Other, Third, Fourth]
  unit: ms
\`\`\`
`;

  it('bars: every label and bar ends inside the drawing, and a category name is wrapped, not cut', () => {
    const layout = barsLayout(chartOfPage(BARS));
    for (const row of layout.rows) {
      for (const line of row.lines) expect(room(line)).toBeLessThanOrEqual(W - 2 * layout.pad);
      for (const mark of row.marks) {
        expect(mark.textX + mark.room, `"${mark.text}" ends inside the drawing`).toBeLessThanOrEqual(W);
        if (mark.bar !== undefined) expect(mark.bar.x + mark.bar.width).toBeLessThanOrEqual(W);
      }
    }
    expect(layout.rows[0]?.lines.join(' ')).toBe('Interactive start of the whole application on a phone');
    expect(layout.rows[1]?.lines.join('')).toBe(
      'Abcdefghijklmnopqrstuvwxyzabcdefghijklmnopqrstuvwxyzabcdefghijklmnopqrstuvwxyz',
    );
  });

  it('a line: the axis numbers, the end labels and the plot all fit; end labels stay a line apart', () => {
    const layout = lineLayout(chartOfPage(LINE));
    for (const tick of layout.ticks)
      expect(tick.end - tick.room, `"${tick.text}" starts inside`).toBeGreaterThanOrEqual(0);
    const ends = layout.ends.flatMap(end => (end === undefined ? [] : [end]));
    expect(ends).toHaveLength(4);
    for (const end of ends) expect(end.x + end.room, `"${end.text}" ends inside the drawing`).toBeLessThanOrEqual(W);
    expect(layout.left + layout.plot).toBeLessThan(W);
    expect(layout.plot).toBeGreaterThan(120);
    const ys = ends.map(end => end.y).sort((a, b) => a - b);
    for (let at = 1; at < ys.length; at += 1)
      expect((ys[at] as number) - (ys[at - 1] as number)).toBeGreaterThanOrEqual(FONT * 1.4);
    for (const end of ends) expect(end.y).toBeLessThanOrEqual(layout.height);
  });

  it('a series name that would not fit is left out of its label, the legend names it', () => {
    const ends = lineLayout(chartOfPage(LINE)).ends;
    for (const end of ends) expect(end?.text).not.toContain('Median');
  });
});

describe('read 3: a number too long for its chart is never cut', () => {
  const page = (cell: string, columns: string): string =>
    `| Day | A | B |\n| --- | --: | --: |\n| 2026-12-01 | ${cell} | 1 |\n| 2026-12-02 | ${cell} | 2 |\n\n\`\`\`views\n- id: c\n  as: chart\n  columns: [${columns}]\n\`\`\`\n`;
  const lineOf = (body: string) => {
    const read = ok(body);
    return lineLayout(chartOf(read.table, read.views[0] as Extract<(typeof read.views)[number], { as: 'chart' }>));
  };

  it('12 digits and two series do not fit a line (the table is shown), 12 digits and one series do not either, 8 digits and two do', () => {
    expect(lineOf(page('244444444444', 'A, B')).fits).toBe(false);
    expect(lineOf(page('244444444444', 'A')).fits).toBe(false);
    expect(lineOf(page('24444444', 'A, B')).fits).toBe(true);
    expect(lineOf(page('1234567', 'A')).fits).toBe(true);
  });

  it('when a chart fits, no label leaves the drawing', () => {
    for (const cell of ['1', '12345', '1234567', '123456789']) {
      const layout = lineOf(page(cell, 'A, B'));
      if (!layout.fits) continue;
      for (const end of layout.ends) expect((end?.x ?? 0) + (end?.room ?? 0)).toBeLessThanOrEqual(W);
    }
  });
});

describe('read 2: exact values, long units, quoted commas, 0 rows with many columns', () => {
  const BIG =
    '| Day | N |\n| --- | --: |\n| 2026-12-01 | 1234567 |\n| 2026-12-02 | 12345678 |\n| 2026-12-03 | 240000.5 |\n';
  const chartPage = (table: string, block: string) => `${table}\n\`\`\`views\n${block}\n\`\`\`\n`;

  it('writes a value as it stands in the table, whatever its length, and rounds only a calculated axis number', () => {
    const read = ok(chartPage(BIG, '- id: c\n  as: chart\n  unit: ms'));
    const model = chartOf(read.table, read.views[0] as Extract<(typeof read.views)[number], { as: 'chart' }>);
    expect(model.series[0]?.points.map(point => point.value)).toEqual([1234567, 12345678, 240000.5]);
    const ends = lineLayout(model).ends;
    expect(ends[0]?.text).toBe('240000.5 ms');
    const bars = ok(chartPage('| W | N |\n| --- | --: |\n| a | 1234567 |\n', '- id: c\n  as: chart'));
    const layout = barsLayout(
      chartOf(bars.table, bars.views[0] as Extract<(typeof bars.views)[number], { as: 'chart' }>),
    );
    expect(layout.rows[0]?.marks[0]?.text).toBe('1234567');
  });

  it('keeps the plot a least width and says a long unit ONCE above, with the numbers beside the marks', () => {
    const table =
      '| Day | A | B |\n| --- | --: | --: |\n| 2026-12-01 | 123456 | 123400 |\n| 2026-12-02 | 123457 | 123500 |\n';
    const read = ok(chartPage(table, '- id: c\n  as: chart\n  unit: requests per second per core'));
    const layout = lineLayout(
      chartOf(read.table, read.views[0] as Extract<(typeof read.views)[number], { as: 'chart' }>),
    );
    expect(layout.plot).toBeGreaterThanOrEqual(150);
    expect(layout.unitAbove).toBe(true);
    for (const end of layout.ends) {
      expect(end?.text).not.toContain('requests');
      expect((end?.x ?? 0) + (end?.room ?? 0)).toBeLessThanOrEqual(W);
    }
    const short = lineLayout(
      chartOf(read.table, { ...(read.views[0] as Extract<(typeof read.views)[number], { as: 'chart' }>), unit: 'ms' }),
    );
    expect(short.unitAbove).toBe(false);
    expect(short.ends[0]?.text).toContain('ms');
  });

  it('numbers the marks of a chart whose series names do not fit, the legend carries the same numbers', () => {
    const table =
      '| Day | A series with a very very long name indeed | B |\n| --- | --: | --: |\n| 2026-12-01 | 1 | 2 |\n| 2026-12-02 | 3 | 4 |\n';
    const read = ok(chartPage(table, '- id: c\n  as: chart'));
    const layout = lineLayout(
      chartOf(read.table, read.views[0] as Extract<(typeof read.views)[number], { as: 'chart' }>),
    );
    expect(layout.numbered).toBe(true);
    expect(layout.ends.map(end => end?.text)).toEqual(['1: 3', '2: 4']);
    // the names that DO fit are not used for some marks and numbers for others
    expect(layout.ends.every(end => end?.text.includes(': '))).toBe(true);
  });

  it('reads a quoted comma in a one-line view', () => {
    const read = ok(chartPage(SPEED, '- {id: s, as: chart, title: "Go, Rust", unit: ms}'));
    expect(read.views[0]).toMatchObject({ id: 's', title: 'Go, Rust', unit: 'ms' });
  });

  it('draws a chart with no columns named over 0 rows and many columns: the first four', () => {
    const header = '| W | A | B | C | D | E | F |\n| --- | --- | --- | --- | --- | --- | --- |\n';
    expect(ok(chartPage(header, '- id: c\n  as: chart')).views[0]).toMatchObject({ series: [1, 2, 3, 4], unlisted: 2 });
    expect(ok(chartPage(header, '- id: c\n  as: chart\n  columns: [A, B]')).views[0]).toMatchObject({ unlisted: 0 });
  });
});

describe('the sentences and edges the lib ledger judges (every line of the lib files is run by a test)', () => {
  const T = '| Name | A | B |\n| --- | --: | --: |\n| x | 1 |  |\n| y | 2 |  |\n';
  const withViews = (block: string, table = T): string => `${table}\n\`\`\`views\n${block}\n\`\`\`\n`;
  const refused = (body: string): string => {
    const read = parseDataPage(body);
    if (read.ok) throw new Error('expected a refusal');
    return read.sentence;
  };

  it('cuts a word longer than the line after a short one', () => {
    expect(wrapWords('ab abcdefghijklmnop', 5)).toEqual(['ab', 'abcde', 'fghij', 'klmno', 'p']);
  });

  it('a series with no value has no end label and no mark text of its own', () => {
    const read = ok(withViews('- id: c\n  as: chart\n  columns: [A, B]'));
    const model = chartOf(read.table, read.views[0] as Extract<(typeof read.views)[number], { as: 'chart' }>);
    const layout = lineLayout(model);
    expect(layout.ends[0]).toBeDefined();
    expect(layout.ends[1]).toBeUndefined();
  });

  it('bars hold even 12 digits with two series (a bar chart of numbers fits: the longest number a computer writes is about 24 characters)', () => {
    const read = ok(
      withViews(
        '- id: c\n  as: chart\n  columns: [A, B]',
        '| Name | A | B |\n| --- | --: | --: |\n| x | 244444444444 | 1 |\n',
      ),
    );
    const model = chartOf(read.table, read.views[0] as Extract<(typeof read.views)[number], { as: 'chart' }>);
    expect(model.shape).toBe('bars');
    expect(barsLayout(model).fits).toBe(true);
  });

  it('says what is wrong with a setting without the space after its colon, a stray dash, an unknown column, a chart with no numbers', () => {
    expect(refused(withViews('- id:x\n  as: table'))).toContain('a space after the colon');
    expect(refused(withViews('- id: a\n  as: chart\n  title: T\n  - x'))).toContain('belongs to a list');
    expect(refused(withViews('- id: a\n  as: table\n  columns: [Nope]'))).toContain('"Nope"');
    expect(refused(withViews('- id: a\n  as: chart', '| Name | Note |\n| --- | --- |\n| x | hello |\n'))).toContain(
      'no column of numbers',
    );
  });
});
