/** THE LIST: every loop as a row (state, next time, today's runs and spend, how the last run ended), in ONE request. */
import { Button, RouteLink } from '@ferretry/app/ui';
import { useMemo, useState } from 'react';
import type { LoopListAnswer } from '../../contract/index.ts';
import { loopNewPath, loopPath, loopSettingsPath, navigateTo } from '../lib/paths.ts';
import type { LoopsRuntime } from '../lib/loops-runtime.ts';
import { useHeld } from '../lib/use-held.ts';
import { type ListRowView, listView } from '../lib/vm-list.ts';
import { dayStart, viewerZone } from '../lib/when.ts';
import { Chip, Empty, Failed, HeldNote, Loading } from './parts/parts.tsx';

const Row = ({ row }: { readonly row: ListRowView }) => (
  <li className="fy-loops-row">
    <RouteLink to={loopPath(row.id)} onNavigate={navigateTo} className="fy-loops-row__link">
      <span className="fy-loops-row__head">
        <strong>{row.title}</strong>
        <Chip chip={row.chip} />
      </span>
      {row.next === null ? null : <span>{row.next}</span>}
      <span>{row.today}</span>
      <span>{row.last}</span>
    </RouteLink>
  </li>
);

const shortProject = (id: string): string => (id === 'unfiled' ? 'Unfiled' : id.slice(0, 8));

export const LoopsPage = ({
  runtime,
  now = Date.now,
}: {
  readonly runtime: LoopsRuntime;
  readonly now?: () => number;
}) => {
  const zone = useMemo(viewerZone, []);
  const start = useMemo(() => dayStart(now(), zone), [now, zone]);
  const { loops } = runtime;
  const { state, reload } = useHeld(
    start,
    () => loops.peekList(start),
    () => loops.list(start),
  );
  const [more, setMore] = useState<LoopListAnswer | undefined>(undefined);

  if (state.status === 'loading') return <Loading what="loops" />;
  if (state.status === 'error') return <Failed refusal={state.refusal} retry={reload} />;
  const answer = state.value;
  const whole: LoopListAnswer =
    more === undefined
      ? answer
      : {
          ...answer,
          rows: [...answer.rows, ...more.rows],
          summaries: { ...answer.summaries, ...more.summaries },
          nextCursor: more.nextCursor,
        };
  const view = listView(whole, now(), zone);
  const projects = [...new Set(answer.rows.map(row => row.project))];
  return (
    <section className="fy-loops" aria-label="Loops">
      <header className="fy-loops__head">
        <h1>Loops</h1>
        <Button size="sm" variant="primary" onClick={() => navigateTo(loopNewPath())}>
          New loop
        </Button>
      </header>
      <nav className="fy-loops__limits" aria-label="Limits">
        {(projects.length === 0 ? ['unfiled'] : projects).map(project => (
          <RouteLink key={project} to={loopSettingsPath(project)} onNavigate={navigateTo} className="fy-loops-link">
            Limits · {shortProject(project)}
          </RouteLink>
        ))}
      </nav>
      <HeldNote held={state.held} refusal={state.refusal} />
      {view.halted === null ? null : (
        <p className="fy-loops-note" role="alert">
          {view.halted}
        </p>
      )}
      {view.empty ? (
        <Empty>No loops yet. A loop repeats work toward one outcome. Start one from a template.</Empty>
      ) : (
        <ul className="fy-loops-list">
          {view.rows.map(row => (
            <Row key={row.id} row={row} />
          ))}
        </ul>
      )}
      {view.nextCursor === null ? null : (
        <Button
          size="sm"
          variant="secondary"
          onClick={() => {
            const cursor = view.nextCursor;
            if (cursor !== null)
              void loops.list(start, cursor).then(next => {
                if (next.ok)
                  setMore({
                    ...next.value,
                    rows: [...(more?.rows ?? []), ...next.value.rows],
                    summaries: { ...more?.summaries, ...next.value.summaries },
                  });
              });
          }}
        >
          Show more
        </Button>
      )}
    </section>
  );
};
