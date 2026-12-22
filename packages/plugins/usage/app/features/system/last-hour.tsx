/**
 * THE LAST HOUR on the System page: load, free memory and free disk, one bar per 30 seconds, drawn with the shared metric chart. The daemon
 * keeps the rows in memory only, so after a restart the first row says how far back the page really goes. A reading that was not there
 * is a hatched bar saying "not read", never a zero.
 */
import { AnalyticsMetricChart, type MetricChartPoint } from '@ferretry/app/ui';
import type { SystemView } from '../../../contract/index.ts';
import { clockText } from '../time/format.ts';

type Rows = SystemView['history'];

const percent = (value: number): string => `${String(Math.round(value))}%`;

/** A time under the chart without AM or PM ("6:27"): three charts side by side have no room for more, and the readout says the whole time. */
function axisTime(epochMs: number, zone: string): string {
  const parts = new Intl.DateTimeFormat(undefined, {
    timeZone: zone,
    hour: 'numeric',
    minute: '2-digit',
  }).formatToParts(epochMs);
  return parts
    .filter(part => part.type !== 'dayPeriod')
    .map(part => part.value)
    .join('')
    .trim();
}

/** One chart's points: `pick` takes the reading out of a row (a share, or load per core), shown as a percentage. */
function pointsOf(rows: Rows, pick: (row: Rows[number]) => number | null, zone: string): MetricChartPoint[] {
  return rows.map(row => {
    const reading = pick(row);
    const time = clockText(Date.parse(row.at), zone, { seconds: false, day: false });
    const label = axisTime(Date.parse(row.at), zone);
    return reading === null
      ? { key: row.at, label, values: [0], flagged: true, readout: `${time} · not read` }
      : { key: row.at, label, values: [reading * 100], readout: `${time} · ${percent(reading * 100)}` };
  });
}

const CHARTS = [
  { title: 'Load per core', tone: 'accent', pick: (row: Rows[number]) => row.load },
  { title: 'Memory free', tone: 'ok', pick: (row: Rows[number]) => row.memoryFree },
  { title: 'Disk free', tone: 'info', pick: (row: Rows[number]) => row.diskFree },
] as const;

export function LastHour({ rows, zone }: { readonly rows: Rows; readonly zone: string }) {
  const first = rows[0];
  if (first === undefined)
    return <p className="tm-cap">The last hour fills in as the daemon reads: one point every 30 seconds.</p>;
  return (
    <div className="sy-charts" data-system-history="">
      {CHARTS.map(chart => (
        <AnalyticsMetricChart
          emptyText="Not read."
          flagNote="Not read at that moment"
          format={percent}
          key={chart.title}
          plotClassName="h-24"
          points={pointsOf(rows, chart.pick, zone)}
          resting="last"
          series={[{ key: chart.title, label: chart.title, tone: chart.tone }]}
          title={chart.title}
        />
      ))}
      <p className="tm-cap">
        {rows.length >= 120
          ? 'The last hour, one point every 30 seconds.'
          : `Since ${clockText(Date.parse(first.at), zone, { seconds: false, day: false })}: the daemon keeps the last hour in memory, so a restart starts it again.`}
      </p>
    </div>
  );
}
