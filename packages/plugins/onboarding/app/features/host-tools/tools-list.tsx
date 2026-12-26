/**
 * THE TOOLS LIST: one component for the first-run page, the Settings tab and (later) the question a ferret's browser raises, so a
 * person sees the same list, the same words and the same press everywhere.
 *
 *   - It lists the tools the machine lacks, the needed one first, with what each is for. What Ferretry can get is ticked (extras
 *     stand unticked); what it cannot get here shows the line to run in the person's own terminal and is never ticked.
 *   - Under a closed "What runs" it shows the EXACT lines that run and where each tool comes from, before anything is pressed.
 *   - ONE press installs every ticked tool. While it runs the page reads the machine every second and each row says its own state
 *     (waiting, installing, here, did not work). "Here" is said only from the daemon's second look at the machine.
 *   - First run (`step` given): the shell's own button is the press ("Install 3 tools"), "Not now" always works, and the page skips
 *     itself when no needed or recommended tool is missing. Settings (no `step`): the list draws its own button, and a machine with
 *     everything says "All tools are here" with Check again.
 */
import { ChoiceList, CodeBlock } from '@ferretry/app';
import { browserClipboardWriter, Button, type ClipboardWriter, CopyButton } from '@ferretry/app/ui';
import type { StepHost } from '@ferretry/kernel/contract';
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { InstallJob, JobTool, ToolId, ToolsView } from '../../../contract/index.ts';
import {
  byHandPlan,
  COULD_NOT_READ,
  failedIds,
  GROUP_WORDS,
  initialTicks,
  isRunning,
  JOB_WORDS,
  lacksTmux,
  lineOf,
  mainLabel,
  NO_TMUX_WORDS,
  outcomeOf,
  pressIds,
  rowsOfNeed,
  showsInFirstRun,
  titleOf,
  type ToolsRead,
  whatRuns,
} from './tools-model.ts';

export interface ToolsListProps {
  /** The first-run step host. Absent in Settings. */
  readonly step?: StepHost | undefined;
  /** Reads the machine's tools and the install job (one call of the daemon's route). Rejects when the machine did not answer. */
  readonly read: () => Promise<ToolsView>;
  /** Starts the one install job for these ids; answers the job (the running one when a job already runs). */
  readonly install: (ids: readonly ToolId[]) => Promise<InstallJob>;
  /** How often the machine is read while a job runs. */
  readonly pollMs?: number;
  readonly write?: ClipboardWriter;
}

const JOB_STATUS = {
  waiting: 'not-installed',
  installing: 'needs-sign-in',
  here: 'ready',
  failed: 'unavailable',
} as const satisfies Record<JobTool['state'], 'ready' | 'needs-sign-in' | 'not-installed' | 'unavailable'>;

export function ToolsList({ step, read, install, pollMs = 1000, write }: ToolsListProps): ReactNode {
  const [result, setResult] = useState<ToolsRead | undefined>();
  const [ticked, setTicked] = useState<readonly ToolId[]>([]);
  const [job, setJob] = useState<InstallJob | undefined>();
  const [pressing, setPressing] = useState(false);
  const [said, setSaid] = useState<string | undefined>();
  const [reader, setReader] = useState(() => read);
  /** Set at the first press: after it the page never skips itself, whatever the machine then has. */
  const pressed = useRef(false);
  const writer = write ?? browserClipboardWriter();

  const view = result?.kind === 'view' ? result.view : undefined;

  // The first look (and every "Check again"): a fresh read; a job that is still running is picked up where it is.
  useEffect(() => {
    let live = true;
    reader().then(
      next => {
        if (!live) return;
        setResult({ kind: 'view', view: next });
        setTicked(initialTicks(next));
        setJob(next.job?.state === 'running' ? next.job : undefined);
        if (next.job?.state === 'running') pressed.current = true;
      },
      () => {
        if (live) setResult({ kind: 'unreadable' });
      },
    );
    return () => {
      live = false;
    };
  }, [reader]);

  // First run: skip when nothing needed or recommended is missing, before the page draws anything; else ask to be shown.
  const decision =
    result === undefined
      ? undefined
      : view === undefined
        ? 'show'
        : step === undefined || showsInFirstRun(view) || pressed.current
          ? 'show'
          : 'hide';
  useEffect(() => {
    if (decision === 'hide') step?.skip('not-needed');
    else if (decision === 'show') step?.ready();
  }, [decision, step]);

  // While a job runs the machine is read every second; when it ends one last read shows what is really here.
  const running = isRunning(job);
  useEffect(() => {
    if (!running) return;
    let live = true;
    const timer = setInterval(() => {
      read().then(
        next => {
          if (!live) return;
          setResult({ kind: 'view', view: next });
          if (next.job !== undefined) setJob(next.job);
        },
        () => undefined,
      );
    }, pollMs);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [running, read, pollMs]);

  const press = useCallback(
    (ids: readonly ToolId[]): void => {
      if (ids.length === 0 || pressing) return;
      pressed.current = true;
      setPressing(true);
      setSaid(undefined);
      install(ids).then(
        started => {
          setJob(started);
          setPressing(false);
        },
        cause => {
          setSaid(
            cause instanceof Error && cause.message.trim() !== ''
              ? cause.message
              : 'The machine did not start the install.',
          );
          setPressing(false);
        },
      );
    },
    [install, pressing],
  );

  const again = useCallback(() => {
    setJob(undefined);
    setResult(undefined);
    setReader(() => () => read());
  }, [read]);

  // Stable between renders (the frame's button effect depends on it): it changes only when the machine's read or the ticks change.
  const pick = useMemo(() => (view === undefined ? [] : pressIds(view, ticked)), [view, ticked]);
  const finished = job?.state === 'finished' ? job : undefined;
  const outcome = finished === undefined ? undefined : outcomeOf(finished);

  // The words in the frame's heading (first run only).
  useEffect(() => {
    if (step === undefined || view === undefined) return;
    step.say({ title: titleOf(view), line: lineOf(view), pose: 'think' });
    return () => step.say(null);
  }, [step, view]);

  // The frame's main button IS the press (first run only).
  useEffect(() => {
    if (step === undefined || result === undefined) return;
    const notNow = { label: 'Not now', onClick: () => step.next() } as const;
    if (running || pressing) step.act({ label: 'Installing…', onClick: () => undefined, busy: true, disabled: true });
    else if (outcome === 'all-here') step.act({ label: 'Continue', onClick: () => step.next() });
    else if (outcome === 'some-failed' && finished !== undefined)
      step.act({ label: 'Try again', onClick: () => press(failedIds(finished)), quiet: notNow });
    else if (pick.length > 0) step.act({ label: mainLabel(pick.length), onClick: () => press(pick), quiet: notNow });
    else step.act(null);
    return () => step.act(null);
  }, [step, result, running, pressing, outcome, finished, pick, press]);

  if (result === undefined || decision === 'hide') return null;
  if (view === undefined)
    return (
      <div className="flex min-w-0 flex-col gap-3" data-testid="tools-list" data-outcome="unreadable">
        <p className="m-0 text-cell text-muted">{COULD_NOT_READ}</p>
        <div>
          <Button size="sm" onClick={again} data-tools-again="">
            Check again
          </Button>
        </div>
      </div>
    );

  const runs = whatRuns(view, ticked);
  const missingAny = view.tools.some(row => row.state === 'missing');
  const label = (id: ToolId): string => view.tools.find(row => row.id === id)?.label ?? id;
  const use = (id: ToolId): string => view.tools.find(row => row.id === id)?.use ?? '';
  const jobGroups =
    job === undefined
      ? undefined
      : [
          {
            id: 'job',
            label: 'Your tools',
            options: job.tools.map(tool => ({
              id: tool.id,
              title: label(tool.id),
              value: tool.why ?? use(tool.id),
              status: JOB_STATUS[tool.state],
              statusLabel: JOB_WORDS[tool.state],
            })),
          },
        ];
  const pickGroups = (['required', 'recommended', 'extra'] as const).flatMap(need => {
    const rows = rowsOfNeed(view, need);
    return rows.length === 0
      ? []
      : [
          {
            id: need,
            label: GROUP_WORDS[need],
            options: rows.map(row => ({
              id: row.id,
              title: row.label,
              value: row.use,
              status: 'not-installed' as const,
            })),
          },
        ];
  });
  // Before a press: ONE line for all the tools Ferretry cannot get here (a person must not copy four lines). After one: each failed
  // tool keeps its own line.
  const plan = byHandPlan(view);
  const byHand =
    job === undefined
      ? [...(plan.all === '' ? [] : [{ id: 'all', label: 'All of them', line: plan.all }]), ...plan.extras]
      : job.tools.flatMap(tool =>
          tool.byHand === undefined ? [] : [{ id: tool.id, label: label(tool.id), line: tool.byHand }],
        );
  const settingsPress =
    step !== undefined ? undefined : (
      <div className="flex flex-wrap items-center gap-2">
        {running || pressing ? null : outcome === 'some-failed' && finished !== undefined ? (
          <Button size="sm" onClick={() => press(failedIds(finished))} data-tools-press="">
            Try again
          </Button>
        ) : pick.length > 0 && job === undefined ? (
          <Button size="sm" onClick={() => press(pick)} data-tools-press="">
            {mainLabel(pick.length)}
          </Button>
        ) : null}
        <Button size="sm" onClick={again} disabled={running || pressing} data-tools-again="">
          Check again
        </Button>
      </div>
    );

  return (
    <div
      className="flex min-w-0 flex-col gap-3"
      data-testid="tools-list"
      data-outcome={outcome ?? (running ? 'running' : 'idle')}
    >
      {!missingAny && job === undefined ? (
        <p className="m-0 text-cell text-muted" data-tools-all-here="">
          All tools are here.
        </p>
      ) : null}
      {lacksTmux(view) && job === undefined ? (
        <p className="m-0 text-cell text-warn" data-tools-no-tmux="">
          {NO_TMUX_WORDS}
        </p>
      ) : null}
      {jobGroups !== undefined || pickGroups.length > 0 ? (
        <ChoiceList
          label="Tools"
          mode="many"
          value={job === undefined ? ticked : job.tools.filter(tool => tool.state === 'here').map(tool => tool.id)}
          onChange={ids => setTicked(ids as readonly ToolId[])}
          groups={jobGroups ?? pickGroups}
          disabled={job !== undefined || pressing}
        />
      ) : null}
      {said === undefined ? null : (
        <p className="m-0 text-cell text-err" role="alert" data-tools-said="">
          {said}
        </p>
      )}
      {byHand.length === 0 ? null : (
        <div className="flex min-w-0 flex-col gap-2" data-tools-by-hand="">
          <p className="m-0 text-cell text-muted">To do it yourself, in your own terminal or browser:</p>
          {byHand.map(entry => (
            <div key={entry.id} className="flex min-w-0 items-start gap-2" data-tool={entry.id}>
              <div className="min-w-0 flex-1">
                <p className="m-0 text-meta text-muted">{entry.label}</p>
                <CodeBlock code={entry.line} lang="bash" />
              </div>
              <CopyButton text={entry.line} label={`Copy the line for ${entry.label}`} write={writer} />
            </div>
          ))}
        </div>
      )}
      {runs === undefined || job !== undefined ? null : (
        <details className="min-w-0" data-tools-what-runs="">
          <summary className="cursor-pointer text-cell text-muted">What runs</summary>
          <div className="mt-2 flex min-w-0 flex-col gap-2">
            <ul className="m-0 list-none p-0 text-meta text-muted">
              {runs.from.map(from => (
                <li key={from}>{from}</li>
              ))}
            </ul>
            <CodeBlock code={runs.lines} lang="bash" />
          </div>
        </details>
      )}
      {settingsPress}
    </div>
  );
}
