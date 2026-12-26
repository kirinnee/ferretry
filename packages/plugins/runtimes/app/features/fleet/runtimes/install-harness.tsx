/**
 * THE CARD OF A TOOL THAT IS NOT ON THIS MACHINE: "Not on this computer yet", the size where the plan names one, and ONE button,
 * "Install <tool>". It stands wherever a tool is offered and is missing: the Runtimes tab, a sign-in that found no tool
 * (`logins.missing-tool`), and the setup's sign-in page.
 *
 * The plan is read when the card opens, and the request carries the command that plan showed, so the daemon still refuses when the
 * machine changed between the look and the press ("Show what runs" unfolds it). One press installs. While it runs the card draws the
 * daemon's own steps (`GET /v1/runtimes/machine/tools/install/progress`, the same words and model the setup's list uses), so a reload
 * or a second device finds the install again. Another install running says so, and this one goes on by itself when it has ended. A
 * failure says the daemon's own reason and what to do, and "Try again" installs again. When the tool is here, the caller is told and
 * the sign-in begins in the same place.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { SetupScanSchema, ToolInstallProgressSchema, ToolInstallResultSchema } from '../../../../contract/index.ts';
import type { RuntimesClient } from '../../../lib/client.ts';
import { Button } from '../../../ui.ts';
import { InstallProgressList } from '../../import-kit/install-progress.tsx';
import { installFailureSentence } from '../../import-kit/install-failure.ts';
import {
  type Answer,
  type Event,
  cards,
  foreign,
  initial,
  running,
  step as advance,
  type Watch,
} from '../../import-kit/install-watch.ts';
import { readSetupScanAhead } from '../../import-kit/use-harness-scan.ts';
import { changeRefusalSentence } from '../shell/apply-change.ts';

const SCAN_ROUTE = 'GET /v1/runtimes/setup/scan' as const;
const INSTALL_ROUTE = 'POST /v1/runtimes/machine/tools/install' as const;
const PROGRESS_ROUTE = 'GET /v1/runtimes/machine/tools/install/progress' as const;

/** How often the card asks what a running install is doing (a reload and a second device are found either way). */
const PROGRESS_MS = 1500;

type Plan =
  | { readonly kind: 'reading' }
  | { readonly kind: 'unread'; readonly sentence: string }
  | { readonly kind: 'here' }
  | { readonly kind: 'runnable'; readonly command: string; readonly pinned: boolean }
  | { readonly kind: 'by-hand'; readonly sentence: string };

/** The size a plan names ("about 120 MB"), when it does: the plan's own text is the only place a size can come from. */
export const sizeOfPlan = (text: string): string | undefined =>
  /\b\d+(?:[.,]\d+)?\s?(?:MB|MiB|GB|GiB)\b/iu.exec(text)?.[0];

export interface InstallHarnessProps {
  readonly client: RuntimesClient;
  /** The tool's key, as the scan names it (`dsh`, `codex`). */
  readonly harness: string;
  readonly label: string;
  /** Told after each try of this card, and whether the tool is on the machine now: the caller reads the machine again, or goes on. */
  readonly onInstalled: (here: boolean) => void;
  /** Told whether the tool is here, each time the card has looked at the machine (the card draws nothing for a tool that is). */
  readonly onChecked?: (here: boolean) => void;
  /** The classes of the install button. */
  readonly className?: string;
  /** Test seam: how often the card asks the daemon what runs. */
  readonly progressMs?: number;
}

export function InstallHarness({
  client,
  harness,
  label,
  onInstalled,
  onChecked,
  className,
  progressMs = PROGRESS_MS,
}: InstallHarnessProps) {
  const [plan, setPlan] = useState<Plan>({ kind: 'reading' });
  const [watch, setWatch] = useState<Watch>(() => initial(Date.now()));
  const watchNow = useRef(watch);
  /** Pressed while another install ran: it starts by itself when that one has ended. */
  const [queued, setQueued] = useState(false);
  /** A refusal that is not an install ending (the machine changed, the connection said no): said above the button. */
  const [refusal, setRefusal] = useState<string | undefined>(undefined);
  const onDone = useRef(onInstalled);
  onDone.current = onInstalled;
  const onLooked = useRef(onChecked);
  onLooked.current = onChecked;

  const fire = useCallback((event: Event): void => {
    const out = advance(watchNow.current, event);
    watchNow.current = out.state;
    setWatch(out.state);
  }, []);

  const readPlan = useCallback(async (): Promise<Plan> => {
    try {
      const scan = SetupScanSchema.parse(await client.call(SCAN_ROUTE, { quiet: true }));
      const tool = scan.tools.find(item => item.harness === harness);
      const next: Plan =
        tool === undefined
          ? {
              kind: 'by-hand',
              sentence: `${label} is not on this computer, and this computer has no install step for it.`,
            }
          : tool.installed
            ? { kind: 'here' }
            : tool.install.kind === 'runnable'
              ? { kind: 'runnable', command: tool.install.command, pinned: tool.install.pinned === true }
              : {
                  kind: 'by-hand',
                  sentence: `${tool.install.reason}${tool.install.manualCommand === undefined ? '' : ` Run it yourself: ${tool.install.manualCommand}`}`,
                };
      setPlan(next);
      onLooked.current?.(next.kind === 'here');
      return next;
    } catch (error) {
      const next: Plan = { kind: 'unread', sentence: changeRefusalSentence(error) };
      setPlan(next);
      return next;
    }
  }, [client, harness, label]);

  const readNow = useCallback(async (): Promise<void> => {
    fire({ type: 'time', now: Date.now() });
    fire({ type: 'sent' });
    const id = watchNow.current.sent;
    try {
      const progress = ToolInstallProgressSchema.parse(await client.call(PROGRESS_ROUTE, { quiet: true }));
      fire({ type: 'read', id, now: Date.now(), progress });
    } catch {
      fire({ type: 'lost', id, now: Date.now() });
    }
  }, [client, fire]);

  // The plan is read when the card opens; what runs is asked for as long as the card stands.
  useEffect(() => {
    void readPlan();
  }, [readPlan]);
  useEffect(() => {
    void readNow();
    const timer = setInterval(() => void readNow(), progressMs);
    return () => clearInterval(timer);
  }, [readNow, progressMs]);

  const mineRunning = running(watch).has(harness);
  const others = [...watch.found].filter(key => key !== harness);
  const elsewhere = !mineRunning && (others.length > 0 || foreign(watch));
  /** This card started the run that is ending: it tells the caller itself, once it has looked again. */
  const ownRun = useRef(false);
  const wasRunning = useRef(false);
  useEffect(() => {
    // An install this card did not start has ended: the tool may be here now, and then the caller goes on.
    if (wasRunning.current && !mineRunning && ownRun.current) ownRun.current = false;
    else if (wasRunning.current && !mineRunning)
      void readPlan().then(next => {
        if (next.kind === 'here') onDone.current(true);
      });
    wasRunning.current = mineRunning;
  }, [mineRunning, readPlan]);

  /** One request at a time: a second press before the first one answers sends nothing. */
  const inFlight = useRef(false);
  const install = useCallback(async (): Promise<void> => {
    if (plan.kind !== 'runnable' || inFlight.current) return;
    inFlight.current = true;
    ownRun.current = true;
    setRefusal(undefined);
    setQueued(false);
    fire({ type: 'started', keys: [harness], now: Date.now() });
    let answer: Answer = { kind: 'done' };
    try {
      const result = ToolInstallResultSchema.parse(
        await client.call(INSTALL_ROUTE, {
          body: { harnesses: [harness], shown: [{ harness, command: plan.command }] },
        }),
      );
      const outcome = result.outcomes.find(item => item.harness === harness);
      if (outcome === undefined) answer = { kind: 'failed', words: { [harness]: 'Nothing was installed.' } };
      else if (outcome.outcome === 'failed')
        answer = { kind: 'failed', words: { [harness]: installFailureSentence(label, outcome, plan.pinned) } };
    } catch (error) {
      const code = (error as { code?: string } | null)?.code;
      if (code === 'fleet_setup_busy') {
        answer = { kind: 'busy' };
        setQueued(true);
      } else {
        answer = { kind: 'error' };
        setRefusal(changeRefusalSentence(error));
        // The command the machine would run now is not the one shown: read the plan again, so the next press shows the new one.
        void readPlan();
      }
    }
    fire({ type: 'answered', answer, now: Date.now() });
    inFlight.current = false;
    await readNow();
    readSetupScanAhead(client);
    const now = await readPlan();
    onDone.current(now.kind === 'here');
  }, [client, fire, harness, label, plan, readNow, readPlan]);

  // Another install ended while this one waited: it goes on by itself.
  useEffect(() => {
    // Only on what the daemon last said: right after the busy answer nothing has been read yet.
    if (
      !queued ||
      watch.progress === null ||
      elsewhere ||
      mineRunning ||
      watch.own.size > 0 ||
      plan.kind !== 'runnable'
    )
      return;
    void install();
  }, [queued, watch.progress, elsewhere, mineRunning, watch.own, plan.kind, install]);

  if (plan.kind === 'reading')
    return (
      <p
        className="m-0 text-cell text-muted"
        role="status"
        data-install-reading=""
      >{`Looking at how to install ${label}…`}</p>
    );
  // Nothing to say about a tool that is here: a card draws only for a tool that is not (the caller is told when an install made it so).
  if (plan.kind === 'here') return null;

  const mine = cards(watch).filter(item => item.harness === harness);
  const failed = mine.find(item => item.stage === 'failed');
  const live = mine.filter(item => item.stage !== 'failed' && item.stage !== 'done');
  const working = mineRunning || watch.own.size > 0;
  const size = plan.kind === 'runnable' ? sizeOfPlan(plan.command) : undefined;

  return (
    <div className="kt-panel flex min-w-0 flex-col gap-2 p-panel" data-install-panel={harness}>
      <p className="m-0 text-row font-semibold text-fg" data-install-title="">
        Not on this computer yet
      </p>
      {plan.kind === 'unread' ? (
        <>
          <p className="m-0 text-cell text-warn" role="alert" data-install-note="">
            {plan.sentence}
          </p>
          <Button
            type="button"
            variant="secondary"
            className="w-fit"
            data-install-look=""
            onClick={() => void readPlan()}
          >
            Try again
          </Button>
        </>
      ) : null}
      {plan.kind === 'by-hand' ? (
        <p className="m-0 whitespace-pre-wrap text-cell text-muted" data-install-note="">
          {plan.sentence}
        </p>
      ) : null}
      {plan.kind === 'runnable' ? (
        <>
          {size === undefined ? null : (
            <p className="m-0 text-cell text-muted" data-install-size="">
              {`Download: ${size}`}
            </p>
          )}
          {live.length > 0 ? (
            <InstallProgressList items={live} labelOf={() => label} busy onRetry={() => undefined} />
          ) : null}
          {working ? null : (
            <>
              {failed === undefined && refusal === undefined ? null : (
                <p
                  className="m-0 whitespace-pre-wrap text-cell leading-base text-warn"
                  role="alert"
                  data-install-failed=""
                >
                  {refusal ?? failed?.sentence ?? `${label} could not be installed.`}
                </p>
              )}
              {elsewhere ? (
                <p className="m-0 text-cell text-muted" role="status" data-install-busy="">
                  {queued
                    ? `Another install is running on this computer. ${label} goes on by itself when it has ended.`
                    : 'Another install is running on this computer. You can start this one when it has ended.'}
                </p>
              ) : null}
              <Button
                type="button"
                variant="primary"
                disabled={elsewhere && queued}
                className={className ?? 'w-fit'}
                data-install-run={harness}
                onClick={() => void install()}
              >
                {failed === undefined && refusal === undefined ? `Install ${label}` : 'Try again'}
              </Button>
            </>
          )}
          <details className="min-w-0" data-install-what="">
            <summary className="cursor-pointer text-cell text-muted">Show what runs</summary>
            <pre
              className="m-0 mt-1 whitespace-pre-wrap break-words font-mono text-cell text-fg"
              data-install-command=""
            >
              {plan.command}
            </pre>
          </details>
        </>
      ) : null}
    </div>
  );
}
