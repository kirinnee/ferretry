import { DonutChart, shareText, useDataView, vizTone } from '@ferretry/app/ui';
import type { CommandCost } from '../../../contract/index.ts';
import { durationText, usdText } from '../context/format.ts';
import {
  type CommandChart,
  type CommandLine,
  commandChart,
  commandSentence,
  commandSheet,
  type Money,
  outputText,
  type Places,
  usdColumnText,
} from './commands-model.ts';

/** A dollar figure: `~$3.20`, `at least ~$3.20` for a floor, `unpriced` (never $0) when none of it could be priced. */
function MoneyText({ money, places }: { readonly money: Money; readonly places: Places }) {
  if (money.micros === null) return <span className="cmd-mut">no list price</span>;
  return (
    <>
      {money.atLeast ? <span className="cmd-mut">at least </span> : null}~{usdColumnText(money.micros, places)}
    </>
  );
}

function Bar({ share }: { readonly share: number }) {
  return <span className="cmd-share" style={{ width: `${String(Math.max(2, share * 100))}%` }} />;
}

const timeText = (line: CommandLine): string =>
  line.totalMs === 0 && line.endUnknown > 0 ? '—' : durationText(line.totalMs);

type Sheet = ReturnType<typeof commandSheet>;

/**
 * The second line of a row, full width under it and left aligned: on a phone the figures that do not fit a column (a figure
 * that is unpriced is already said by the Cost column, so it is not said again), then the row's own notes at every width:
 * why it is unpriced or a floor, and how many runs have no recorded end.
 */
function Notes({
  line,
  places,
  share,
}: {
  readonly line: CommandLine;
  readonly places: Sheet['places'];
  readonly share: number | null;
}) {
  const parts = [
    <span className="cmd-pair" key="runs">
      {line.runs} {line.runs === 1 ? 'run' : 'runs'}
    </span>,
    <span className="cmd-pair" key="output">
      output {outputText(line.outputTokens)}
    </span>,
    ...(line.first.micros === null
      ? []
      : [
          <span className="cmd-pair" key="first">
            first <MoneyText money={line.first} places={places.first} />
          </span>,
        ]),
    ...(line.carried.micros === null
      ? []
      : [
          <span className="cmd-pair" key="carried">
            carried <MoneyText money={line.carried} places={places.carried} />
          </span>,
        ]),
  ];
  return (
    <>
      <span className="cmd-detail cmd-phone-only">
        {parts.flatMap((part, index) => (index === 0 ? [part] : [' · ', part]))}
      </span>
      {line.reason === undefined ? null : (
        <span className="cmd-detail cmd-mut" data-cell="reason">
          {line.reason}
        </span>
      )}
      {line.endUnknown === 0 ? null : (
        <span className="cmd-detail cmd-mut" data-cell="no-end">
          {String(line.endUnknown)} with no end recorded
        </span>
      )}
      {share === null ? null : <Bar share={share} />}
    </>
  );
}

function CostChart({ chart }: { readonly chart: CommandChart }) {
  if (chart.kind === 'bars')
    return (
      <p className="cmd-cap" data-command-why="">
        {chart.why}
      </p>
    );
  return (
    <div className="cmd-fig">
      <DonutChart
        centre={{ value: chart.centre, label: 'input' }}
        format={usdText}
        hideTitle
        slices={chart.slices.map(slice => ({
          ...slice,
          share: shareText((slice.value / chart.centre) * 100),
        }))}
        title="Input cost by kind of command"
      />
    </div>
  );
}

/**
 * WHAT EACH KIND OF COMMAND COST, for the Context page (one ferret or a pack) and for Insights (a period): the answer in one
 * sentence, the table dearest first (the rest of the billed input is its last row, so the column adds up), and in Cool a ring
 * or, when the parts are not a whole, bars. Never a share of time: runs overlap.
 */
export function CommandsView({ cost }: { readonly cost: CommandCost }) {
  const cool = useDataView() === 'cool';
  if (cost.rows.length === 0)
    return (
      <>
        <p className="cmd-cap">No command was run in the transcripts read.</p>
        {cost.partial === null ? null : (
          <p className="cmd-warn" data-command-partial="">
            Partial: {cost.partial.why}
          </p>
        )}
      </>
    );
  const sheet = commandSheet(cost);
  const { places } = sheet;
  // The ring already shows the shares, so beside it the table has no bars; bars are the picture when there is no ring.
  const chart = cool ? commandChart(cost, vizTone) : undefined;
  const bars = chart?.kind !== 'donut';
  const top = Math.max(1, ...sheet.lines.map(line => line.cost.micros ?? 0));
  return (
    <div className="cmd" data-commands="">
      <p className="cmd-answer" data-command-answer="">
        {commandSentence(cost)}
      </p>
      {sheet.partial === null ? null : (
        <p className="cmd-warn" data-command-partial="">
          Partial: {sheet.partial} Every figure is at least what is shown.
        </p>
      )}
      {chart === undefined ? null : <CostChart chart={chart} />}
      <table className="cmd-t" data-commands-table="">
        <thead>
          <tr>
            <th>Command</th>
            <th className="r cmd-wide">Runs</th>
            <th className="r">Time</th>
            <th className="r cmd-wide">Output ~</th>
            <th className="r cmd-wide">First ~</th>
            <th className="r cmd-wide">Carried ~</th>
            <th className="r">Cost ~</th>
            {bars ? <th className="cmd-wide">Relative</th> : null}
          </tr>
        </thead>
        <tbody>
          {sheet.lines.flatMap(line => {
            const share = !bars || line.cost.micros === null ? null : line.cost.micros / top;
            const bare = line.reason === undefined && line.endUnknown === 0;
            return [
              <tr data-command-row={line.group} key={line.group}>
                <td className="cmd-name">
                  {line.label}
                  {line.failedWords === undefined ? null : <span className="cmd-err">{line.failedWords}</span>}
                </td>
                <td className="r cmd-wide" data-cell="runs">
                  {line.runs}
                </td>
                <td className="r" data-cell="time">
                  {timeText(line)}
                </td>
                <td className="r cmd-wide" data-cell="output">
                  {outputText(line.outputTokens)}
                </td>
                <td className="r cmd-wide" data-cell="first">
                  <MoneyText money={line.first} places={places.first} />
                </td>
                <td className="r cmd-wide" data-cell="carried">
                  <MoneyText money={line.carried} places={places.carried} />
                </td>
                <td className="r" data-cell="cost">
                  <MoneyText money={line.cost} places={places.cost} />
                </td>
                {bars ? (
                  <td className="cmd-wide" data-cell="bar">
                    {share === null ? null : <Bar share={share} />}
                  </td>
                ) : null}
              </tr>,
              <tr
                className={bare ? 'cmd-more cmd-bare' : 'cmd-more'}
                data-command-more={line.group}
                key={`${line.group}:more`}
              >
                <td colSpan={8}>
                  <Notes line={line} places={places} share={share} />
                </td>
              </tr>,
            ];
          })}
          <tr data-command-row="everything-else">
            <td className="cmd-name">Everything else</td>
            <td className="r cmd-wide">—</td>
            <td className="r">—</td>
            <td className="r cmd-wide">—</td>
            <td className="r cmd-wide">—</td>
            <td className="r cmd-wide">—</td>
            <td className="r" data-cell="cost">
              {sheet.inputUnpriced ? (
                <span className="cmd-mut">no list price</span>
              ) : (
                `~${usdColumnText(sheet.elseMicros, places.cost)}`
              )}
            </td>
            {bars ? <td className="cmd-wide" /> : null}
          </tr>
          <tr className="tot" data-command-row="billed-input">
            <td className="cmd-name">Billed input</td>
            <td className="cmd-wide" />
            <td />
            <td className="cmd-wide" />
            <td className="cmd-wide" />
            <td className="cmd-wide" />
            <td className="r" data-cell="cost">
              {sheet.inputUnpriced ? (
                <span className="cmd-mut">no list price</span>
              ) : (
                <>
                  {sheet.inputAtLeast ? <span className="cmd-mut">at least </span> : null}
                  {usdColumnText(sheet.inputMicros, places.cost)}
                </>
              )}
            </td>
            {bars ? <td className="cmd-wide" /> : null}
          </tr>
        </tbody>
      </table>
      <p className="cmd-cap">
        ~ is estimated from the size of the output. Carried is the same output sent again with later requests until the
        context was compacted. Times add up runs, so they can be longer than the clock. Everything else is the input no
        command&apos;s output explains: the system prompt, your messages and attached files.
      </p>
    </div>
  );
}
