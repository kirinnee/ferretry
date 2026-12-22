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

/** One chart's points: `pick` takes the reading out of a row (a share, or load per core), shown as a percentage. */
function pointsOf(rows: Rows, pick: (row: Rows[number]) => number | null, zone: string): MetricChartPoint[] {
  return rows.map((row, index) => {
    const reading = pick(row);
    const label = clockText(Date.parse(row.at), zone, { seconds: false, day: false });
    // The axis names three times (first, middle, last): three charts side by side have no room for more.
    const axis = [0, Math.floor((rows.length - 1) / 2), rows.length - 1].includes(index) ? { axis: label } : {};
    return reading === null
      ? { key: row.at, label, ...axis, values: [0], flagged: true, readout: `${label} · not read` }
      : { key: row.at, label, ...axis, values: [reading * 100], readout: `${label} · ${percent(reading * 100)}` };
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
