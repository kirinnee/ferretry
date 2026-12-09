/** A LOOP'S RUNS, newest first, one page at a time; a run's report is read when it is opened (a list carries none). */
import { Button, RouteLink } from '@ferretry/app/ui';
import { useState } from 'react';
import type { RunRow } from '../../contract/index.ts';
import type { LoopsRuntime } from '../lib/loops-runtime.ts';
import { loopPath, navigateTo } from '../lib/paths.ts';
import { useHeld } from '../lib/use-held.ts';
import { foldReport, runRowView } from '../lib/vm-runs.ts';
import { viewerZone } from '../lib/when.ts';
import { Chip, Empty, Failed, Loading } from './parts/parts.tsx';

const ReportBody = ({
  runtime,
  id,
  runId,
}: {
  readonly runtime: LoopsRuntime;
  readonly id: string;
  readonly runId: string;
}) => {
  const [whole, setWhole] = useState(false);
  const { state, reload } = useHeld(
    runId,
    async () => undefined,
    async () => await runtime.loops.run(id, runId),
  );
  if (state.status === 'loading') return <Loading what="the report" />;
  if (state.status === 'error') return <Failed refusal={state.refusal} retry={reload} />;
  const report = state.value.report;
  if (report === null) return <p className="fy-loops-note">This run has no report.</p>;
  const folded = foldReport(report);
  return (
    <div>
      <pre className="fy-loops-report">{whole ? report : folded.text}</pre>
      {folded.folded && !whole ? (
        <Button size="sm" variant="quiet" onClick={() => setWhole(true)}>
          Show all
        </Button>
      ) : null}
    </div>
  );
};

/** A run's report, asked for only when it is opened: a list carries none and reading all of them would cost the page. */
const Report = (props: { readonly runtime: LoopsRuntime; readonly id: string; readonly runId: string }) => {
  const [open, setOpen] = useState(false);
  return open ? (
    <ReportBody {...props} />
  ) : (
    <Button size="sm" variant="quiet" onClick={() => setOpen(true)}>
      Show report
    </Button>
  );
};

export const LoopRunsPage = ({
  runtime,
  id,
  now = Date.now,
}: {
  readonly runtime: LoopsRuntime;
  readonly id: string;
  readonly now?: () => number;
}) => {
  const zone = viewerZone();
  const { state, reload } = useHeld(
    id,
    async () => undefined,
    () => runtime.loops.runs(id),
  );
  const [older, setOlder] = useState<
    { readonly rows: readonly RunRow[]; readonly nextCursor: string | null } | undefined
  >(undefined);
  if (state.status === 'loading') return <Loading what="runs" />;
  if (state.status === 'error') return <Failed refusal={state.refusal} retry={reload} />;
  const rows = [...state.value.rows, ...(older?.rows ?? [])];
  const cursor = older === undefined ? state.value.nextCursor : older.nextCursor;
  return (
    <section className="fy-loops" aria-label="Runs">
      <RouteLink to={loopPath(id)} onNavigate={navigateTo} className="fy-loops-link">
        ← Back to the loop
      </RouteLink>
      <h1>Runs</h1>
      {rows.length === 0 ? <Empty>No runs yet.</Empty> : null}
      <ul className="fy-loops-list">
        {rows.map(run => {
          const item = runRowView(run, now(), zone);
          return (
            <li key={item.runId} className="fy-loops-row">
              <span className="fy-loops-row__head">
                <strong>{item.outcome}</strong>
                <Chip chip={item.state} />
              </span>
              <span>{item.what}</span>
              <span>
                {item.when} · {item.spend}
              </span>
              <Report runtime={runtime} id={id} runId={item.runId} />
            </li>
          );
        })}
      </ul>
      {cursor === null ? null : (
        <Button
          size="sm"
          variant="secondary"
          onClick={() =>
            void runtime.loops.runs(id, cursor).then(next => {
              if (next.ok)
                setOlder({ rows: [...(older?.rows ?? []), ...next.value.rows], nextCursor: next.value.nextCursor });
            })
          }
        >
          Older runs
        </Button>
      )}
    </section>
  );
};
