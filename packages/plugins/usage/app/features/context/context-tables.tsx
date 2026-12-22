/** The Context view's tables: one table component draws them all, each is its columns. */
import { SegmentedChoice } from '@ferretry/app/ui';
import { type ReactNode, useState } from 'react';
import type {
  COMPARE_METRICS,
  ContextAnalysis,
  ContextRepeat,
  ContextTurn,
  FixedLoadRow,
} from '../../../contract/index.ts';
import { clockText, durationText, estimate, MISS_WORDS, percentText, tokensText, usdText } from './format.ts';
import { colourOfFerret } from './growth-chart.tsx';

interface Col<Row> {
  readonly head: ReactNode;
  /** The classes of every cell; its header shares only those that place the column (`HEAD_CLASSES`). */
  readonly cls?: string;
  readonly cell: (row: Row) => ReactNode;
  /** More classes for one cell, from its row. */
  readonly mark?: (row: Row) => string | false;
  /** On the cell itself: a clipped cell hides what runs past it, and still says it whole. */
  readonly title?: (row: Row) => string | undefined;
}

const join = (...names: (string | false | undefined)[]): string | undefined =>
  names.filter(Boolean).join(' ') || undefined;

/** `r` right-aligns a column and `ctx-wide` drops it on a narrow panel, header and cells alike. */
const HEAD_CLASSES = new Set(['r', 'ctx-wide', 'ctx-ctx']);

function Table<Row>({
  cols,
  rows,
  rowKey,
  className = 'ctx-t ctx-narrow',
  selected,
  detail,
  extra,
  mark,
}: {
  readonly cols: readonly Col<Row>[];
  readonly rows: readonly Row[];
  readonly rowKey: (row: Row) => string;
  readonly className?: string;
  /** A selected row is followed by its `detail`. */
  readonly selected?: (row: Row) => boolean;
  readonly detail?: (row: Row) => ReactNode;
  /** Rows of its own at the end of the body. */
  readonly extra?: ReactNode;
  readonly mark?: Record<string, string>;
}) {
  return (
    <table className={className} {...mark}>
      <thead>
        <tr>
          {cols.map((col, index) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: the columns are fixed
            <th key={index} className={join(...(col.cls ?? '').split(' ').filter(name => HEAD_CLASSES.has(name)))}>
              {col.head}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map(row => {
          const open = selected?.(row) === true;
          return (
            <Rows
              key={rowKey(row)}
              open={open}
              detail={open ? detail?.(row) : null}
              span={cols.length}
              className={open ? 'sel' : undefined}
            >
              {cols.map((col, index) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: the columns are fixed
                <td key={index} className={join(col.cls, col.mark?.(row))} title={col.title?.(row)}>
                  {col.cell(row)}
                </td>
              ))}
            </Rows>
          );
        })}
        {extra}
      </tbody>
    </table>
  );
}

function Rows({
  open,
  detail,
  span,
  className,
  children,
}: {
  readonly open: boolean;
  readonly detail: ReactNode;
  readonly span: number;
  readonly className: string | undefined;
  readonly children: ReactNode;
}) {
  return (
    <>
      <tr className={className}>{children}</tr>
      {open ? (
        <tr className="exp">
          <td colSpan={span}>{detail}</td>
        </tr>
      ) : null}
    </>
  );
}

const Muted = ({ children }: { readonly children: ReactNode }) => <span className="ctx-mut">{children}</span>;
const nameIn = (analysis: ContextAnalysis, id: string): string =>
  analysis.members.find(member => member.id === id)?.name ?? id;
const Swatch = ({ colour }: { readonly colour: string }) => <i className="ctx-sw" style={{ background: colour }} />;

// ── Where the input went.
const SOURCE_WORDS = {
  fixed: ['Fixed load (re-sent each call)', 'var(--fg-soft)'],
  'file-reads': ['File reads', 'var(--viz-3)'],
  'tool-results': ['Tool results', 'var(--viz-1)'],
  messages: ['Messages + tool calls', 'var(--viz-5)'],
} as const;

export function WhereInputWent({ analysis }: { readonly analysis: ContextAnalysis }) {
  const { inputSources, kpis } = analysis;
  if (inputSources.length === 0)
    return <p className="ctx-cap">No input was billed in the transcripts read, so there is nothing to split.</p>;
  return (
    <div data-context-sources="">
      <div className="ctx-stack" role="img" aria-label="Billed input by source">
        {inputSources.map(row => (
          <i key={row.source} style={{ width: `${row.sharePercent}%`, background: SOURCE_WORDS[row.source][1] }} />
        ))}
      </div>
      <table className="ctx-t ctx-narrow">
        <tbody>
          {inputSources.map(row => (
            <tr key={row.source}>
              <td className="ctx-wrap">
                <Swatch colour={SOURCE_WORDS[row.source][1]} />
                {SOURCE_WORDS[row.source][0]}
              </td>
              <td className="r">{estimate(row.tokens.tokens)}</td>
              <td className="r">{percentText(row.sharePercent)}</td>
            </tr>
          ))}
          <tr className="tot">
            <td>Billed input</td>
            <td className="r">{tokensText(kpis.tokensIn)}</td>
            <td className="r">100%</td>
          </tr>
        </tbody>
      </table>
      <p className="ctx-cap">
        Sizes are counted from bytes (~); the billed input is measured. The fixed load is what is not a file read, a
        tool result or a message: the system prompt, tool definitions and instructions. It is re-sent on every call;
        cheap when cached, but it fills the window.
      </p>
    </div>
  );
}

// ── Compared with the machine's other packs.
const COMPARED = {
  inPerTurn: { label: 'Tokens in per turn', text: tokensText, costly: 'high' },
  cacheHitPercent: { label: 'Cache hit', text: percentText, costly: 'low' },
  costPerTurnUsdMicros: { label: 'Cost per turn', text: usdText, costly: 'high' },
} as const satisfies Record<(typeof COMPARE_METRICS)[number], unknown>;

/** Where a value sits on the bar: the p25–p75 range fills its middle half. */
const place = (value: number, low: number, high: number): number =>
  Math.max(0, Math.min(100, 25 + ((value - low) / Math.max(high - low, 1e-9)) * 50));

export function CompareTable({ analysis }: { readonly analysis: ContextAnalysis }) {
  const { compare } = analysis;
  if (compare.status === 'not-enough')
    return (
      <p className="ctx-cap" data-context-compare="">
        Not enough packs yet: {compare.packs} ended {compare.packs === 1 ? 'pack' : 'packs'} on this machine, and a
        comparison needs {compare.needed}.
      </p>
    );
  type Metric = (typeof compare.metrics)[number];
  const worse = (metric: Metric): boolean =>
    metric.thisPack !== null &&
    (COMPARED[metric.key].costly === 'high' ? metric.thisPack > metric.p75 : metric.thisPack < metric.p25);
  const text = (metric: Metric, value: number): string => COMPARED[metric.key].text(value);
  return (
    <div data-context-compare="">
      <Table
        rows={compare.metrics}
        rowKey={metric => metric.key}
        cols={[
          { head: 'Per turn', cell: metric => COMPARED[metric.key].label },
          {
            head: 'This',
            cls: 'r',
            cell: metric => (metric.thisPack === null ? '—' : text(metric, metric.thisPack)),
            mark: metric => worse(metric) && 'ctx-warn',
          },
          { head: 'Median', cls: 'r', cell: metric => text(metric, metric.median) },
          {
            head: 'Your packs · p25–p75',
            cls: 'ctx-wide',
            cell: metric => (
              <span className="ctx-range" title={`${text(metric, metric.p25)} – ${text(metric, metric.p75)}`}>
                <i />
                {metric.thisPack === null ? null : (
                  <b
                    className={worse(metric) ? 'ctx-warn' : undefined}
                    style={{ left: `${place(metric.thisPack, metric.p25, metric.p75)}%` }}
                  />
                )}
              </span>
            ),
          },
        ]}
      />
      <p className="ctx-cap">
        Median of your last {compare.packs} ended packs on this machine. Colour marks a figure outside the usual range
        in the costly direction.
      </p>
    </div>
  );
}

// ── What every call carries before any work.
const KIND_WORDS: Record<FixedLoadRow['kind'], string> = {
  instruction: 'Ferretry instructions',
  mcp: 'MCP server',
  skill: 'Skill',
  'instruction-file': 'Instruction file',
  brief: 'Brief',
};
const USE_WORDS: Record<FixedLoadRow['use'], string> = {
  used: 'used',
  'never-used': 'never used',
  'not-tracked': '—',
  unknown: 'unknown',
};

export function FixedLoadTable({ analysis }: { readonly analysis: ContextAnalysis }) {
  const { fixedLoad } = analysis;
  const name = nameIn(analysis, fixedLoad.ferret);
  const first = fixedLoad.firstRequest;
  if (fixedLoad.record.status === 'none')
    return (
      <div data-context-fixed="">
        <p className="ctx-cap">
          <b>{fixedLoad.record.why}</b> for {name}: nothing says what it was launched with, so its parts are not listed.
          {first === null ? '' : ` Its first request carried ${tokensText(first)} tokens (measured).`}
        </p>
      </div>
    );
  return (
    <div data-context-fixed="">
      <Table
        className="ctx-t ctx-narrow ctx-fixed"
        rows={fixedLoad.rows}
        rowKey={row => `${row.kind}:${row.name}`}
        cols={[
          {
            head: `Loaded at start · ${name}`,
            cls: 'ctx-wrap',
            title: row => row.source,
            cell: row => (
              <>
                {row.name}
                {row.source === undefined ? null : <span className="ctx-mut ctx-wide"> · {row.source}</span>}
              </>
            ),
          },
          { head: 'Kind', cls: 'ctx-wide', cell: row => <Muted>{KIND_WORDS[row.kind]}</Muted> },
          {
            head: 'Size ~',
            cls: 'r',
            cell: row => (row.size === null ? <Muted>not recorded</Muted> : estimate(row.size.tokens)),
          },
          {
            head: 'Used',
            cls: 'r',
            mark: row => row.use === 'never-used' && 'ctx-warn',
            cell: row =>
              `${row.use === 'not-tracked' && (row.kind === 'mcp' || row.kind === 'skill') ? 'not tracked' : USE_WORDS[row.use]}${
                row.use === 'used' && row.calls !== null && row.calls > 0 ? ` · ${row.calls}` : ''
              }`,
          },
        ]}
        extra={
          <>
            <tr>
              <td className="ctx-wrap">System prompt and built-in tool definitions</td>
              <td className="ctx-wide ctx-mut">Harness</td>
              <td className="r">
                {fixedLoad.unrecorded === null ? <Muted>—</Muted> : estimate(fixedLoad.unrecorded.tokens)}
              </td>
              <td className="r">—</td>
            </tr>
            <tr className="tot">
              <td>First request, measured</td>
              <td className="ctx-wide" />
              <td className="r">{first === null ? '—' : tokensText(first)}</td>
              <td className="r">
                {first === null || analysis.growth.window === null
                  ? ''
                  : `${percentText((first / analysis.growth.window) * 100)} of window`}
              </td>
            </tr>
          </>
        }
      />
      <p className="ctx-cap">
        Sizes are counted from the bytes the launch recorded (~). An MCP server's size is its configuration; its tool
        definitions sit in the harness's own part of the first request, which no launch records. “Never used” counts the
        ferret's own calls since this launch, and only where the whole transcript was read; where it was read in part or
        not at all, the row says “unknown”. Codex’s calls do not name an MCP server or a skill, so their use is not
        tracked for a Codex ferret, and a resumed ferret's earlier launches are not counted.
      </p>
    </div>
  );
}

// ── Repeated reads, and large ones nothing came back to.
const REPEAT_WORDS: Record<ContextRepeat['kind'], string> = { file: 'file', url: 'URL', command: 'command' };

export function RepeatsTable({ analysis }: { readonly analysis: ContextAnalysis }) {
  const { repeats, repeatsTotal, repeatsPartial, unreferenced } = analysis;
  const turnsText = (repeat: ContextRepeat, separator: string): string =>
    repeat.turns.map(turn => `${nameIn(analysis, turn.ferret)} #${turn.turn}`).join(separator);
  return (
    <div data-context-repeats="">
      {repeats.length === 0 ? (
        <p className="ctx-cap">Nothing was read more than once{repeatsPartial ? ' among the reads tracked' : ''}.</p>
      ) : (
        <Table
          rows={repeats}
          rowKey={repeat =>
            `${repeat.kind}:${repeat.label}:${repeat.turns[0]?.ferret ?? ''}#${repeat.turns[0]?.turn ?? 0}`
          }
          cols={[
            {
              head: 'Read again',
              cls: 'ctx-wrap',
              cell: repeat => (
                <>
                  {repeat.label}
                  {repeat.kind === 'file' ? null : <Muted> · {REPEAT_WORDS[repeat.kind]}</Muted>}
                </>
              ),
            },
            { head: 'Times', cls: 'r', cell: repeat => `${repeat.times}×` },
            {
              head: 'By',
              cls: 'r ctx-wide',
              cell: repeat => (repeat.ferrets === 1 ? '1 ferret' : `${repeat.ferrets} ferrets`),
            },
            { head: 'Extra ~', cls: 'r', cell: repeat => estimate(repeat.extra.tokens) },
            { head: 'Avoidable ~', cls: 'r ctx-wide', cell: repeat => estimate(repeat.avoidable.tokens) },
            {
              head: 'Turns',
              cls: 'ctx-wide ctx-clip ctx-mono',
              title: repeat => turnsText(repeat, ', '),
              cell: repeat => turnsText(repeat, ' · '),
            },
          ]}
        />
      )}
      <p className="ctx-cap">
        {repeatsTotal > repeats.length ? `${repeatsTotal - repeats.length} more repeated reads are left out. ` : ''}
        {repeatsPartial ? 'The tracking table filled up, so smaller repeats may be missing. ' : ''}
        Extra is what every read after the first added; avoidable is the part that came within one ferret's context,
        where the earlier read was still there.
      </p>
      {unreferenced.length === 0 ? null : (
        <>
          <h3 className="ctx-sub">Large file reads nothing touched again</h3>
          <table className="ctx-t ctx-narrow" data-context-unreferenced="">
            <tbody>
              {unreferenced.map(row => (
                <tr key={`${row.ferret}#${row.turn}#${row.label}`}>
                  <td className="ctx-wrap">{row.label}</td>
                  <td className="ctx-mono">
                    {nameIn(analysis, row.ferret)} #{row.turn}
                  </td>
                  <td className="r">{estimate(row.tokens.tokens)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="ctx-cap">
            An estimate from sizes alone: no call acted on the same file afterwards. It starts nothing.
          </p>
        </>
      )}
    </div>
  );
}

// ── Sub-ferrets and tools.
export function SubFerretsTable({ analysis }: { readonly analysis: ContextAnalysis }) {
  const { subFerrets, subFerretsTotal } = analysis;
  if (subFerrets.length === 0) return <p className="ctx-cap">This scope has no sub-ferrets.</p>;
  return (
    <div data-context-subferrets="">
      <Table
        rows={subFerrets}
        rowKey={row => row.ferret}
        cols={[
          {
            head: 'Sub-ferret',
            cls: 'ctx-wrap',
            cell: row => (
              <>
                <Swatch colour={colourOfFerret(analysis, row.ferret)} />
                {row.name}
              </>
            ),
          },
          { head: 'From', cls: 'ctx-wide ctx-mut', cell: row => nameIn(analysis, row.parent) },
          {
            head: 'Brief ↓',
            cls: 'r',
            cell: row => (row.brief === null ? <Muted>—</Muted> : estimate(row.brief.tokens)),
          },
          {
            head: 'Result ↑',
            cls: 'r',
            cell: row => (row.result === null ? <Muted>none yet</Muted> : estimate(row.result.tokens)),
          },
          { head: 'Turns', cls: 'r ctx-wide', cell: row => row.turns },
          { head: 'Peak', cls: 'r ctx-wide', cell: row => (row.peak === null ? '—' : tokensText(row.peak)) },
          {
            head: 'Cost',
            cls: 'r',
            cell: row => (row.costUsdMicros === null ? <Muted>unpriced</Muted> : usdText(row.costUsdMicros)),
          },
        ]}
      />
      <p className="ctx-cap">
        {subFerretsTotal > subFerrets.length
          ? `${subFerretsTotal - subFerrets.length} more sub-ferrets are left out. `
          : ''}
        Brief and result are counted from bytes (~). How much of a result its parent used is not stated: nothing in a
        transcript read can say it without guessing from wording.
      </p>
    </div>
  );
}

export function ToolsTable({ analysis }: { readonly analysis: ContextAnalysis }) {
  const { tools } = analysis;
  if (tools.length === 0) return <p className="ctx-cap">No tool was called in the transcripts read.</p>;
  const top = Math.max(...tools.map(tool => tool.returned.tokens), 1);
  const idle = analysis.fixedLoad.rows.filter(row => row.kind === 'mcp' && row.use === 'never-used');
  return (
    <>
      <Table
        mark={{ 'data-context-tools': '' }}
        rows={tools}
        rowKey={tool => tool.tool}
        cols={[
          {
            head: 'Tool',
            cls: 'ctx-wrap',
            title: tool => tool.tool,
            cell: tool => (
              <>
                {tool.server === null ? tool.tool : tool.tool.slice(`mcp__${tool.server}__`.length)}
                {tool.server === null ? null : <Muted> · {tool.server}</Muted>}
                {tool.errors > 0 ? <span className="ctx-err"> · {tool.errors} failed</span> : null}
              </>
            ),
          },
          { head: 'Calls', cls: 'r', cell: tool => tool.calls },
          { head: 'Returned ~', cls: 'r', cell: tool => estimate(tool.returned.tokens) },
          { head: 'Share', cls: 'r', cell: tool => percentText(tool.sharePercent) },
          {
            head: 'Relative',
            cls: 'ctx-wide',
            cell: tool => (
              <span className="ctx-share" style={{ width: `${Math.max(2, (tool.returned.tokens / top) * 100)}%` }} />
            ),
          },
        ]}
      />
      {idle.length === 0 ? null : (
        <p className="ctx-cap" data-context-idle-mcp="">
          <b>MCP servers loaded, never called</b> by {nameIn(analysis, analysis.fixedLoad.ferret)}:{' '}
          {idle.map(row => row.name).join(' · ')}
        </p>
      )}
    </>
  );
}

// ── Turns: one row each, newest or costliest first, a tap opens what it added.
const TURNS_PAGE = 50;
const BIG_PACK_TURNS = 500;

function ContextBar({ turn, scale }: { readonly turn: ContextTurn; readonly scale: number }) {
  if (turn.contextAfter === null) return <Muted>not stated</Muted>;
  const whole = turn.contextWindow ?? scale;
  const after = Math.min(100, (turn.contextAfter / whole) * 100);
  const added = Math.min(after, Math.max(0, ((turn.added ?? 0) / whole) * 100));
  return (
    <span className="ctx-cbar">
      <span className="ctx-hbar">
        <i style={{ width: `${after - added}%` }} />
        <b style={{ left: `${after - added}%`, width: `${added}%` }} />
      </span>
      <span>{tokensText(turn.contextAfter)}</span>
    </span>
  );
}

function TurnDetail({ turn }: { readonly turn: ContextTurn }) {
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
          {turn.models > 1 ? ` · ${turn.models} models` : ''}
          {turn.toolCalls > 0 ? ` · ${turn.toolCalls} tool calls` : ''}
        </p>
        {turn.miss === null ? null : (
          <p className="ctx-cap">
            <b>Cache miss{turn.miss.calls > 1 ? ` (${turn.miss.calls} calls)` : ''}:</b> {turn.miss.detail}
          </p>
        )}
        {turn.compacted ? <p className="ctx-cap">A compaction happened in this turn.</p> : null}
        {turn.costWhy === undefined ? null : <p className="ctx-cap">{turn.costWhy}</p>}
      </div>
    </div>
  );
}

export function TurnsTable({ analysis }: { readonly analysis: ContextAnalysis }) {
  const [open, setOpen] = useState<string | undefined>(undefined);
  const [shown, setShown] = useState(TURNS_PAGE);
  const [chosen, setChosen] = useState<'newest' | 'costliest' | undefined>(undefined);
  const { turns: all, costliest, turnsTotal } = analysis;
  const order = chosen ?? (turnsTotal > BIG_PACK_TURNS && costliest.length > 0 ? 'costliest' : 'newest');
  const turns = order === 'costliest' ? costliest : all.slice(-shown);
  if (turns.length === 0)
    return (
      <p className="ctx-cap">No model request was found in the transcripts read, so there are no turns to list.</p>
    );
  const started = Date.parse(all[0]?.at ?? '');
  const scale = Math.max(...turns.map(turn => turn.contextAfter ?? 0), 1);
  const key = (turn: ContextTurn): string => `${turn.ferret}#${turn.n}`;
  const wide = 'ctx-wide';
  const left = turnsTotal - turns.length;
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
      <Table
        className="ctx-t ctx-turns"
        rows={turns}
        rowKey={key}
        selected={turn => open === key(turn)}
        detail={turn => <TurnDetail turn={turn} />}
        cols={[
          {
            head: 'Turn',
            cell: turn => (
              <button
                type="button"
                className="ctx-rowbtn"
                aria-expanded={open === key(turn)}
                onClick={() => setOpen(open === key(turn) ? undefined : key(turn))}
              >
                <Swatch colour={colourOfFerret(analysis, turn.ferret)} />
                <b>{nameIn(analysis, turn.ferret)}</b> {turn.n}
              </button>
            ),
          },
          { head: 'Start', cls: wide, cell: turn => clockText(Date.parse(turn.at) - started) },
          {
            head: 'Model',
            cls: `${wide} ctx-clip ctx-model ctx-mono`,
            title: turn => turn.model ?? undefined,
            cell: turn => turn.model ?? 'not stated',
          },
          { head: 'Calls', cls: `r ${wide}`, cell: turn => turn.calls },
          { head: 'In · cache', cls: `r ${wide}`, cell: turn => tokensText(turn.inCache) },
          { head: 'In · new', cls: `r ${wide}`, cell: turn => tokensText(turn.inNew) },
          { head: 'Out', cls: `r ${wide}`, cell: turn => tokensText(turn.out) },
          {
            head: 'Hit',
            cls: 'r',
            mark: turn => turn.hitPercent !== null && turn.hitPercent < 85 && 'ctx-warn',
            cell: turn => (turn.hitPercent === null ? '—' : percentText(turn.hitPercent)),
          },
          {
            head: 'Cost',
            cls: 'r',
            title: turn => turn.costWhy,
            cell: turn => (turn.costUsdMicros === null ? 'unpriced' : usdText(turn.costUsdMicros)),
          },
          {
            head: 'Latency',
            cls: `r ${wide}`,
            cell: turn => (turn.durationMs === null ? '—' : durationText(turn.durationMs)),
          },
          { head: 'Context', cls: 'ctx-ctx', cell: turn => <ContextBar turn={turn} scale={scale} /> },
          {
            head: 'Added ~',
            cls: `${wide} ctx-clip ctx-added`,
            title: turn => turn.items.map(item => item.label).join('\n'),
            cell: ({ items: [first] }) =>
              first === undefined ? <Muted>nothing sized</Muted> : `${first.label} ${estimate(first.tokens.tokens)}`,
          },
          {
            head: 'Cache miss',
            cls: `${wide} ctx-clip ctx-miss`,
            mark: turn => turn.miss !== null && 'ctx-warn',
            title: turn => turn.miss?.detail,
            cell: turn => (turn.miss === null ? '' : MISS_WORDS[turn.miss.reason]),
          },
        ]}
      />
      <p className="ctx-note" data-context-turns-note="">
        {order === 'costliest'
          ? `The ${turns.length} costliest of ${turnsTotal} turns, costliest first. `
          : left > 0
            ? `The newest ${turns.length} of ${turnsTotal} turns are shown; ${left} older ${left === 1 ? 'turn is' : 'turns are'} left out. `
            : ''}
        Tap a turn for what it added and why its cache missed.
      </p>
      {order === 'newest' && shown < all.length ? (
        <button type="button" className="ctx-btn ctx-more" onClick={() => setShown(shown + TURNS_PAGE)}>
          Show {Math.min(TURNS_PAGE, all.length - shown)} older turns
        </button>
      ) : null}
    </div>
  );
}
