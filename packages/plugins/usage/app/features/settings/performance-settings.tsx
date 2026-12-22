/** Settings › Performance: profile the daemon for a while and show it beside this browser's own recorder, copyable. */
import { SettingGroup, SettingRow } from '@ferretry/app';
import { Badge, Button } from '@ferretry/app/ui';
import { Activity, CircleAlert, Copy, Download } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import {
  type BudgetVerdict,
  PERFORMANCE_PROFILE_DEFAULT_SECONDS,
  type PerformanceReport,
  renderPerformanceReport,
} from '../../../contract/index.ts';
import {
  type PerformanceRecorder,
  type PwaPerformanceReport,
  renderPwaPerformanceReport,
} from '../../lib/performance.ts';
import { usageRoutes } from '../../api.ts';
import { browserClock, type DaemonConnection, type UsageClient } from '../../shell.ts';

export type PerformanceClient = UsageClient;
export type ClipboardWriter = (text: string) => Promise<void>;
export type SaveText = (fileName: string, text: string) => void;
export type PerformanceTimer = (callback: () => void, milliseconds: number) => () => void;

export const PWA_REPORT_UNAVAILABLE = 'This browser — not recorded: this page has no recorder.';
export const PROFILE_REFUSED_INTRO =
  'This device may not profile this machine: a performance report describes the machine, so it is for devices with operator access.';
export const PROFILE_REFUSED_REMEDY =
  'Run fy daemon profile in a terminal on the machine itself, or record from a device with operator access.';
export const PROFILE_LOST_SENTENCE =
  'The machine no longer has this recording — it most likely restarted during the window. Record again.';
export const PROFILE_TOO_SLOW_SENTENCE = 'The machine did not finish its report in time. Record again.';

const TICK_MS = 1_000;
const READ_GRACE_MS = 30_000;

const browserClipboardWriter: ClipboardWriter = async text => {
  const clipboard = (globalThis.navigator as { clipboard?: { writeText?: (value: string) => Promise<void> } })
    ?.clipboard;
  if (typeof clipboard?.writeText !== 'function')
    throw new Error('this browser will not give the page clipboard access');
  await clipboard.writeText(text);
};

export const downloadText: SaveText = (fileName, text) => {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  link.click();
  URL.revokeObjectURL(url);
};

interface Recording {
  readonly daemon: PerformanceReport;
  readonly pwa: PwaPerformanceReport | null;
}
type Phase =
  | { readonly kind: 'idle' | 'starting' | 'reading' }
  | { readonly kind: 'recording'; readonly totalMs: number }
  | { readonly kind: 'done'; readonly recording: Recording }
  | { readonly kind: 'refused' | 'failed'; readonly reason: string };

const pwaText = (recording: Recording): string =>
  recording.pwa === null ? PWA_REPORT_UNAVAILABLE : renderPwaPerformanceReport(recording.pwa);
const reportText = (recording: Recording): string =>
  `${renderPerformanceReport(recording.daemon)}\n\n${pwaText(recording)}\n`;
const reportFile = (recording: Recording): string =>
  `ferretry-performance-${recording.daemon.endedAt.replace(/\.\d+(?=Z$)/u, '').replace(/[:.]/gu, '-')}.json`;
const budgetWords = (budget: BudgetVerdict): string => {
  const figure = (value: number): string => (Number.isInteger(value) ? String(value) : value.toFixed(1));
  return `${figure(budget.actual)} ${budget.unit} (limit ${figure(budget.limit)})`;
};

/** A refusal (403) names itself; a lost recording (404) says why; anything else says what the machine said. */
const failure = (cause: unknown): Phase => {
  const reason = (cause instanceof Error ? cause.message : String(cause)).trim();
  const status = (cause as { readonly status?: unknown } | null)?.status;
  if (status === 403) return { kind: 'refused', reason };
  if (status === 404) return { kind: 'failed', reason: PROFILE_LOST_SENTENCE };
  return { kind: 'failed', reason: reason === '' ? 'The machine did not say why.' : reason };
};

export function PerformanceSettings({
  connection,
  client,
  recorder,
  seconds = PERFORMANCE_PROFILE_DEFAULT_SECONDS,
  write = browserClipboardWriter,
  save = downloadText,
  now = () => performance.now(),
  timer = (callback, milliseconds) => browserClock.after(callback, milliseconds),
}: {
  readonly connection: DaemonConnection;
  readonly client: PerformanceClient;
  readonly recorder: PerformanceRecorder | undefined;
  readonly seconds?: number;
  readonly write?: ClipboardWriter;
  readonly save?: SaveText;
  readonly now?: () => number;
  readonly timer?: PerformanceTimer;
}) {
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' });
  const [elapsedMs, setElapsedMs] = useState(0);
  const [copy, setCopy] = useState<'idle' | 'copied' | 'failed'>('idle');
  /** Bumped by every press and by leaving: a recording that finds it moved says nothing. */
  const generation = useRef(0);
  const cancels = useRef<(() => void)[]>([]);
  const stopTimers = (): void => {
    for (const cancel of cancels.current) cancel();
    cancels.current = [];
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: a different machine starts from nothing
  useEffect(() => {
    generation.current += 1;
    setPhase({ kind: 'idle' });
    return () => {
      generation.current += 1;
      stopTimers();
    };
  }, [connection]);

  const record = (): void => {
    const mine = ++generation.current;
    const current = (): boolean => generation.current === mine;
    stopTimers();
    setCopy('idle');
    setElapsedMs(0);
    setPhase({ kind: 'starting' });
    const clickedAt = now();
    const later = (callback: () => void, ms: number): void => void cancels.current.push(timer(callback, ms));
    const fail = (cause: unknown): void => {
      if (!current()) return;
      stopTimers();
      setPhase(failure(cause));
    };
    const finish = (daemon: PerformanceReport): void => {
      if (!current()) return;
      stopTimers();
      setPhase({ kind: 'done', recording: { daemon, pwa: recorder?.report(Math.max(1, now() - clickedAt)) ?? null } });
    };
    void (async () => {
      try {
        const api = usageRoutes(client);
        const started = await api.startProfile({ body: { seconds } });
        if (!current()) return;
        if (started.state === 'finished') return finish(started.report);
        const totalMs =
          started.state === 'running' ? Math.max(0, Date.parse(started.endsAt) - Date.parse(started.startedAt)) : 0;
        setPhase({ kind: 'recording', totalMs });
        const read = (): void => {
          if (!current()) return;
          setPhase({ kind: 'reading' });
          api.profile({ params: { id: started.id } }).then(view => {
            if (!current()) return;
            if (view.state === 'finished') finish(view.report);
            else if (now() - clickedAt > totalMs + READ_GRACE_MS) fail(new Error(PROFILE_TOO_SLOW_SENTENCE));
            else later(read, TICK_MS);
          }, fail);
        };
        const tick = (): void => {
          if (!current()) return;
          const elapsed = now() - clickedAt;
          setElapsedMs(elapsed);
          if (elapsed >= totalMs) read();
          else later(tick, Math.min(TICK_MS, totalMs - elapsed));
        };
        later(tick, Math.min(TICK_MS, totalMs));
      } catch (cause) {
        fail(cause);
      }
    })();
  };

  const busy = phase.kind === 'starting' || phase.kind === 'recording' || phase.kind === 'reading';
  const recording = phase.kind === 'done' ? phase.recording : null;
  const stack = { 'data-usage-stack': '' };
  const big = 'min-h-[44px]';
  return (
    <section className="fy-usage-settings flex min-w-0 flex-col gap-8" aria-label="Performance" data-performance="">
      <p className="m-0 text-cell leading-base text-muted">
        A report of where this machine and this app spend their time, to share with whoever is looking into “it’s slow”.
      </p>
      <SettingGroup label="Record a report">
        <SettingRow
          name={`Record ${seconds} seconds`}
          hint="Use the app as you normally would while it runs."
          explanation={`Records what this machine and this app spend their time on for ${seconds} seconds, then shows a report you can copy or download. It names routes, programs and file patterns — never your sessions, files or secrets — so it is safe to share.`}
          wide
          dataAttributes={stack}
          control={() => (
            <Button
              type="button"
              variant="primary"
              className={big}
              disabled={busy}
              onClick={record}
              data-performance-record=""
            >
              <Activity size={16} aria-hidden="true" />
              {busy ? 'Recording…' : recording === null ? `Record ${seconds} s` : 'Record again'}
            </Button>
          )}
        >
          {phase.kind === 'starting' || phase.kind === 'recording' || phase.kind === 'reading' ? (
            <div className="px-panel pb-3">
              <Progress phase={phase} elapsedMs={elapsedMs} />
            </div>
          ) : null}
        </SettingRow>
        {recording === null ? null : (
          <SettingRow
            name="Share this report"
            hint="Copy it as text, or save both halves as one JSON file."
            wide
            dataAttributes={stack}
            control={() => (
              <span className="flex min-w-0 flex-wrap items-center gap-2">
                <Button
                  type="button"
                  className={`${big} max-w-full`}
                  onClick={() =>
                    write(reportText(recording)).then(
                      () => setCopy('copied'),
                      () => setCopy('failed'),
                    )
                  }
                  data-performance-copy=""
                >
                  <Copy size={16} aria-hidden="true" />
                  Copy report
                </Button>
                <Button
                  type="button"
                  className={big}
                  onClick={() => save(reportFile(recording), `${JSON.stringify(recording, null, 2)}\n`)}
                  data-performance-download=""
                >
                  <Download size={16} aria-hidden="true" />
                  Download JSON
                </Button>
              </span>
            )}
          >
            {copy === 'idle' ? null : (
              <p
                className="m-0 px-panel pb-3 text-cell leading-base text-muted"
                role="status"
                data-performance-copied={copy}
              >
                {copy === 'copied' ? 'Copied the report.' : 'Copy was blocked — select the report text instead.'}
              </p>
            )}
          </SettingRow>
        )}
      </SettingGroup>
      {phase.kind === 'refused' ? (
        <div role="status" aria-label="Performance unavailable" data-performance-refused="">
          <SettingGroup label="This device may not record this machine">
            <li className="flex min-w-0 flex-col gap-1 px-panel py-3 text-cell leading-base">
              <span className="text-muted">{PROFILE_REFUSED_INTRO}</span>
              {phase.reason === '' ? null : <span className="text-muted">{phase.reason}</span>}
              <span className="text-fg">{PROFILE_REFUSED_REMEDY}</span>
            </li>
          </SettingGroup>
        </div>
      ) : phase.kind === 'failed' ? (
        <div role="alert" aria-label="Performance unavailable" data-performance-failed="">
          <SettingGroup label="The recording could not be finished">
            <li className="flex min-w-0 items-start gap-2 px-panel py-3 text-cell leading-base text-muted">
              <CircleAlert size={16} aria-hidden="true" className="mt-0.5 shrink-0 text-err" />
              {phase.reason}
            </li>
          </SettingGroup>
        </div>
      ) : null}
      {recording === null ? null : <RecordingView recording={recording} />}
    </section>
  );
}

function Progress({ phase, elapsedMs }: { readonly phase: Phase; readonly elapsedMs: number }) {
  if (phase.kind === 'starting')
    return (
      <p className="m-0 text-cell leading-base text-muted" role="status">
        Starting the recording…
      </p>
    );
  const total = phase.kind === 'recording' ? phase.totalMs : 0;
  const percent =
    phase.kind === 'reading'
      ? 100
      : total <= 0
        ? 100
        : Math.min(100, Math.max(0, Math.round((elapsedMs / total) * 100)));
  const words =
    phase.kind === 'reading'
      ? 'Reading the machine’s report…'
      : `Recording — ${Math.max(0, Math.ceil((total - elapsedMs) / 1_000))} s left. Use the app as you normally would.`;
  return (
    <div className="flex min-w-0 flex-col gap-1" data-performance-progress={percent}>
      <div
        className="h-2 w-full overflow-hidden rounded-full bg-surface-3"
        role="progressbar"
        aria-label="Recording performance"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
        aria-valuetext={words}
      >
        <span className="block h-full bg-accent" style={{ width: `${percent}%` }} />
      </div>
      <p className="m-0 text-cell leading-base text-muted" aria-hidden="true">
        {words}
      </p>
    </div>
  );
}

const REPORT_TEXT =
  'm-0 overflow-x-auto whitespace-pre bg-code-bg px-panel py-3 font-mono text-cell leading-base text-code-fg';

function RecordingView({ recording }: { readonly recording: Recording }) {
  const { budgets } = recording.daemon;
  const broken = budgets.filter(budget => !budget.ok).length;
  const pre = (attribute: string, text: string) => (
    <li className="min-w-0">
      <pre className={REPORT_TEXT} {...{ [attribute]: '' }}>
        {text}
      </pre>
    </li>
  );
  return (
    <div className="flex min-w-0 flex-col gap-8" data-performance-report="">
      <div data-performance-budgets={broken}>
        <SettingGroup
          label={broken === 0 ? `Every budget held (${budgets.length})` : `${broken} of ${budgets.length} budgets over`}
        >
          {[...budgets]
            .sort((a, b) => Number(a.ok) - Number(b.ok))
            .map(budget => (
              <li
                key={budget.name}
                className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1 px-panel py-2 text-cell leading-base"
              >
                <Badge tone={budget.ok ? 'ok' : 'err'}>{budget.ok ? 'ok' : 'over'}</Badge>
                <span className="text-fg">{budget.name}</span>
                <span className="font-mono text-muted">{budgetWords(budget)}</span>
              </li>
            ))}
        </SettingGroup>
      </div>
      <SettingGroup label="This machine">
        {pre('data-performance-daemon', renderPerformanceReport(recording.daemon))}
      </SettingGroup>
      <SettingGroup label="This app">{pre('data-performance-pwa', pwaText(recording))}</SettingGroup>
    </div>
  );
}
