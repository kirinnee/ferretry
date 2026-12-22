import { DonutChart, shareText, useDataView, vizTone } from '@ferretry/app/ui';
import type { CommandCost } from '../../../contract/index.ts';
import { durationText, usdText } from '../context/format.ts';
import {
  type CommandLine,
  type CommandChart,
  commandChart,
  commandSentence,
  commandSheet,
  estimatedUsd,
  type Money,
  outputText,
} from './commands-model.ts';

/** A dollar figure: `~$3.20`, `at least ~$3.20` for a floor, `unpriced` (never $0) when none of it could be priced. */
function MoneyText({ money, why }: { readonly money: Money; readonly why?: string | undefined }) {
  if (money.micros === null)
    return (
      <span className="cmd-mut" title={why}>
        unpriced
      </span>
    );
  return (
    <>
      {money.atLeast ? <span className="cmd-mut">at least </span> : null}
      {estimatedUsd(money.micros)}
    </>
  );
}

function Bar({ share }: { readonly share: number }) {
  return <span className="cmd-share" style={{ width: `${String(Math.max(2, share * 100))}%` }} />;
}

const timeText = (line: CommandLine): string =>
  line.totalMs === 0 && line.endUnknown > 0 ? '—' : durationText(line.totalMs);

/** The figures that move to a second line of the row on a phone. */
function Detail({ line, share }: { readonly line: CommandLine; readonly share: number | null }) {
  return (
    <>
      <span className="cmd-detail">
        {line.runs} {line.runs === 1 ? 'run' : 'runs'} · output {outputText(line.outputTokens)} · first{' '}
        <MoneyText money={line.first} why={line.reason} /> · carried{' '}
        <MoneyText money={line.carried} why={line.reason} />
      </span>
      {line.reason === undefined ? null : (
        <span className="cmd-detail" data-cell="reason">
          {line.reason}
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
                  {line.endUnknown > 0 ? (
                    <span className="cmd-mut cmd-sub">{String(line.endUnknown)} with no end recorded</span>
                  ) : null}
                </td>
                <td className="r cmd-wide" data-cell="output">
                  {outputText(line.outputTokens)}
                </td>
                <td className="r cmd-wide" data-cell="first">
                  <MoneyText money={line.first} why={line.reason} />
                </td>
                <td className="r cmd-wide" data-cell="carried">
                  <MoneyText money={line.carried} why={line.reason} />
                </td>
                <td className="r" data-cell="cost">
                  <MoneyText money={line.cost} why={line.reason} />
                  {line.reason === undefined ? null : (
                    <span className="cmd-mut cmd-sub cmd-reason-wide">{line.reason}</span>
                  )}
                </td>
                {bars ? (
                  <td className="cmd-wide" data-cell="bar">
                    {share === null ? null : <Bar share={share} />}
                  </td>
                ) : null}
              </tr>,
              <tr className="cmd-more" data-command-more={line.group} key={`${line.group}:more`}>
                <td colSpan={3}>
                  <Detail line={line} share={share} />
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
              {sheet.inputUnpriced ? <span className="cmd-mut">unpriced</span> : estimatedUsd(sheet.elseMicros)}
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
                <span className="cmd-mut">unpriced</span>
              ) : (
                <>
                  {sheet.inputAtLeast ? <span className="cmd-mut">at least </span> : null}
                  {usdText(sheet.inputMicros)}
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
        command&apos;s output explains: the system prompt, messages and files typed in.
      </p>
    </div>
  );
}
