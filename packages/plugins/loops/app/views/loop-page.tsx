/** ONE LOOP: goal, trigger in words, budget bars, stop rule, its latest runs, and the actions that fit its state. */
import { Button, RouteLink } from '@ferretry/app/ui';
import { useEffect, useMemo, useSyncExternalStore } from 'react';
import {
  DEFAULT_MACHINE_LOOP_CEILING,
  DEFAULT_PROJECT_LOOP_SETTINGS,
  MachineLoopCeilingSchema,
  ProjectLoopSettingsSchema,
} from '../../contract/index.ts';
import { err, ok } from '@ferretry/std';
import type { Reply } from '../lib/loops-client.ts';
import type { LoopsRuntime } from '../lib/loops-runtime.ts';
import { loopEditPath, loopRunsPath, loopsPath, navigateTo } from '../lib/paths.ts';
import type { Act, OutboxEntry } from '../lib/outbox.ts';
import { useHeld } from '../lib/use-held.ts';
import { ACTION_LABELS, type LoopAction, limitsOf, loopView } from '../lib/vm-loop.ts';
import { runRowView, todayOf } from '../lib/vm-runs.ts';
import { dayStart, viewerZone } from '../lib/when.ts';
import { Bar, Chip, Failed, HeldNote, Loading, Waiting } from './parts/parts.tsx';

/** What the outbox says about one press, in words: "Sending…" the moment it is pressed, then "Sent" or what the machine said. */
export const entryWords = (entry: OutboxEntry): string =>
  entry.state === 'sending'
    ? 'Sending…'
    : entry.state === 'sent'
      ? entry.held
        ? 'Waits for your OK'
        : 'Sent'
      : (entry.message ?? 'The machine said no.');

const useEntries = (runtime: LoopsRuntime, loopId: string): readonly OutboxEntry[] => {
  const all = useSyncExternalStore(runtime.outbox.subscribe, runtime.outbox.entries);
  return useMemo(() => all.filter(entry => entry.loopId === loopId), [all, loopId]);
};

/** The numbers that bind a loop: its project's file and the machine's, each over its defaults. */
const readLimits = async (
  runtime: LoopsRuntime,
  project: string,
): Promise<Reply<readonly [typeof DEFAULT_PROJECT_LOOP_SETTINGS, typeof DEFAULT_MACHINE_LOOP_CEILING]>> => {
  const [p, m] = await Promise.all([runtime.loops.settings(project), runtime.loops.settings('machine')]);
  if (!p.ok) return p;
  if (!m.ok) return m;
  const project_ = ProjectLoopSettingsSchema.safeParse(p.value.settings);
  const machine = MachineLoopCeilingSchema.safeParse(m.value.settings);
  return project_.success && machine.success
    ? ok([project_.data, machine.data] as const)
    : err({ status: 0, code: 'unreadable', message: 'The limits could not be read.' });
};

export const LoopPage = ({
  runtime,
  id,
  now = Date.now,
}: {
  readonly runtime: LoopsRuntime;
  readonly id: string;
  readonly now?: () => number;
}) => {
  const zone = useMemo(viewerZone, []);
  const { loops, outbox } = runtime;
  const loop = useHeld(
    id,
    () => loops.peekLoop(id),
    () => loops.loop(id),
  );
  const runs = useHeld(
    `${id}:runs`,
    async () => undefined,
    () => loops.runs(id, undefined, 25),
  );
  const project = loop.state.status === 'ready' ? loop.state.value.project : undefined;
  const limits = useHeld(
    `${id}:${project ?? ''}:limits`,
    async () => undefined,
    async () =>
      project === undefined ? err({ status: 0, code: 'wait', message: '' }) : await readLimits(runtime, project),
  );
  const entries = useEntries(runtime, id);

  // A pause, resume or stop that was confirmed changed the loop: read it again.
  const confirmed = entries.filter(entry => entry.state === 'sent' && entry.act !== 'run' && !entry.held).length;
  useEffect(() => {
    if (confirmed > 0) {
      loop.reload();
      runs.reload();
    }
  }, [confirmed, loop.reload, runs.reload]);

  if (loop.state.status === 'loading') return <Loading what="the loop" />;
  if (loop.state.status === 'error') return <Failed refusal={loop.state.refusal} retry={loop.reload} />;
  const row = loop.state.value;
  const newest = runs.state.status === 'ready' ? runs.state.value.rows : [];
  const bound =
    limits.state.status === 'ready'
      ? limits.state.value
      : ([DEFAULT_PROJECT_LOOP_SETTINGS, DEFAULT_MACHINE_LOOP_CEILING] as const);
  const view = loopView(
    row,
    todayOf(newest, Date.parse(dayStart(now(), zone))),
    limitsOf(row, bound[0], bound[1]),
    newest,
    now(),
    zone,
  );
  const entryFor = (act: Act): OutboxEntry | undefined => entries.find(entry => entry.act === act);
  const press = (action: LoopAction): void => {
    if (action === 'edit') navigateTo(loopEditPath(id));
    else outbox.press(id, action);
  };
  const busy = entries.some(entry => entry.state === 'sending');
  return (
    <article className="fy-loops" aria-label={view.title}>
      <RouteLink to={loopsPath()} onNavigate={navigateTo} className="fy-loops-link">
        ← All loops
      </RouteLink>
      <header className="fy-loops__head">
        <h1>{view.title}</h1>
        <Chip chip={view.chip} />
      </header>
      <HeldNote held={loop.state.held} refusal={loop.state.refusal} />
      <p>{view.goal}</p>
      {view.note === null ? null : (
        <p className="fy-loops-note" role="alert">
          {view.note}
        </p>
      )}
      <dl className="fy-loops-facts">
        <dt>Starts</dt>
        <dd>{view.trigger}</dd>
        {view.next === null ? null : (
          <>
            <dt>Next</dt>
            <dd>{view.next}</dd>
          </>
        )}
        <dt>Stops</dt>
        <dd>
          {view.stop.map(line => (
            <div key={line}>{line}</div>
          ))}
        </dd>
      </dl>
      <div className="fy-loops-bars">
        {view.bars.map(bar => (
          <Bar key={bar.label} bar={bar} />
        ))}
      </div>
      <fieldset className="fy-loops-actions" aria-label="Actions">
        {view.actions.map(action => {
          const entry = action === 'edit' ? undefined : entryFor(action);
          return (
            <span key={action} className="fy-loops-action">
              <Button
                size="sm"
                variant={action === 'run' ? 'primary' : 'secondary'}
                disabled={busy && action !== 'edit'}
                onClick={() => press(action)}
              >
                {ACTION_LABELS[action]}
              </Button>
              {entry === undefined ? null : <small role="status">{entryWords(entry)}</small>}
            </span>
          );
        })}
      </fieldset>
      {entries.filter(entry => entry.held).length === 0 ? null : (
        <Waiting sentences={['This change is held until you confirm it.']} />
      )}
      <section aria-label="Latest runs">
        <h2>Latest runs</h2>
        {runs.state.status === 'loading' ? <Loading what="runs" /> : null}
        {runs.state.status === 'error' ? <Failed refusal={runs.state.refusal} retry={runs.reload} /> : null}
        {runs.state.status === 'ready' && newest.length === 0 ? <p className="fy-loops-note">No runs yet.</p> : null}
        <ul className="fy-loops-list">
          {newest.slice(0, 5).map(run => {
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
              </li>
            );
          })}
        </ul>
        {newest.length === 0 ? null : (
          <RouteLink to={loopRunsPath(id)} onNavigate={navigateTo} className="fy-loops-link">
            All runs and reports
          </RouteLink>
        )}
      </section>
    </article>
  );
};
