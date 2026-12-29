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
import { isStepUpRefusal } from '@ferretry/app/ui';
import { useCallback, useEffect, useRef, useState } from 'react';
import { SetupScanSchema, ToolInstallResultSchema } from '../../../../contract/index.ts';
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
import { type FeedMember, installFeedOf, readScanShared } from '../../import-kit/install-feed.ts';
import { readSetupScanAhead } from '../../import-kit/use-harness-scan.ts';
import { changeRefusalSentence } from '../shell/apply-change.ts';

const INSTALL_ROUTE = 'POST /v1/runtimes/machine/tools/install' as const;

/** How often the page's one feed asks what a running install is doing, while something installs (a reload and a second device are found either way). */
const PROGRESS_MS = 1500;
/** The least time between two of this card's own tries when the daemon says it is busy: another install, or anything else that holds the installer. */
export const RETRY_MS = 5000;

type Plan =
  | { readonly kind: 'reading' }
  /** Nothing is known yet: the look failed, or (`confirm`) the machine wants the passkey first. */
  | { readonly kind: 'unread'; readonly sentence: string; readonly confirm: boolean }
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
  /**
   * Told whether the tool is here, each time the card has looked at the machine (the card draws nothing for a tool that is), and
   * `undefined` when the machine could not be looked at: then nothing is known, and a caller must not take the tool for missing.
   */
  readonly onChecked?: (here: boolean | undefined) => void;
  /** One primary button to a page: a card among several draws its button quiet; a card that stands alone stays primary. */
  readonly quiet?: boolean;
  /**
   * The plain look, for a ROW of a list that already says "not installed": no frame, no "Not on this computer yet" above a plan to run or to
   * follow by hand, and the button and "Show what runs" side by side. Everything the card says otherwise stays, word for word; a look that
   * did not come out keeps its title, as that is new to the row. Without it the card is exactly what it was.
   */
  readonly bare?: boolean;
  /** Told whether this card has an install running (its own, or one it follows), each time that changes: a row's badge says "Installing…" while it does. */
  readonly onWorking?: (working: boolean) => void;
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
  quiet = false,
  bare = false,
  onWorking,
  progressMs = PROGRESS_MS,
}: InstallHarnessProps) {
  const [plan, setPlan] = useState<Plan>({ kind: 'reading' });
  const [watch, setWatch] = useState<Watch>(() => initial(Date.now()));
  const watchNow = useRef(watch);
  /** The feed's count of reads sent when this card last started or ended a request of its own: an answer numbered at or below it is older than that. */
  const barrier = useRef(0);
  /** Pressed while the installer was busy: it starts by itself when the daemon is free, at most every {@link RETRY_MS}. */
  const [queued, setQueued] = useState(false);
  const lastTry = useRef(0);
  /** The person pressed "Try again" on a card that could not look: the button shows it works until the scan answers. */
  const [looking, setLooking] = useState(false);
  /** The install ended well, or ended elsewhere: until the scan has answered again nothing says "Not on this computer yet" (the tool may be here). */
  const [settling, setSettling] = useState(false);
  /** A refusal that is not an install ending (the machine changed, the connection said no): said above the button. */
  const [refusal, setRefusal] = useState<string | undefined>(undefined);
  const onDone = useRef(onInstalled);
  onDone.current = onInstalled;
  const onLooked = useRef(onChecked);
  onLooked.current = onChecked;
  const onBusy = useRef(onWorking);
  onBusy.current = onWorking;

  const fire = useCallback((event: Event): void => {
    const out = advance(watchNow.current, event);
    watchNow.current = out.state;
    setWatch(out.state);
  }, []);

  /** `fresh`: a press, or an install that ended, asks the machine again; cards that open together share one read. */
  const readPlan = useCallback(
    async (fresh: boolean | 'confirm' = false): Promise<Plan> => {
      try {
        const scan = SetupScanSchema.parse(await readScanShared(client, fresh));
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
        const confirm = isStepUpRefusal(error);
        const next: Plan = {
          kind: 'unread',
          confirm,
          sentence: confirm
            ? 'This computer asks for your passkey before it says which tools it has.'
            : changeRefusalSentence(error),
        };
        setPlan(next);
        // Nothing is known: the caller must not take the tool for missing.
        onLooked.current?.(undefined);
        return next;
      }
    },
    [client, harness, label],
  );

  /** What the page's one feed read, in order: the same events the setup's list feeds its model. */
  const [feed, setFeed] = useState<FeedMember | null>(null);
  useEffect(() => {
    // A new feed counts its own reads from the start: the old count says nothing about it.
    barrier.current = 0;
    const joined = installFeedOf(client).join({
      fastMs: progressMs,
      onRead: read => {
        // Sent before this card's request started or answered: it says nothing about what that request did.
        if (read.seq <= barrier.current) return;
        fire({ type: 'time', now: Date.now() });
        fire({ type: 'sent' });
        const id = watchNow.current.sent;
        if (read.kind === 'read') fire({ type: 'read', id, now: read.at, progress: read.progress });
        else fire({ type: 'lost', id, now: read.at });
      },
    });
    setFeed(joined);
    return () => {
      joined.leave();
      setFeed(null);
    };
  }, [client, progressMs, fire]);

  // The plan is read when the card opens (shared with the cards that open with it).
  useEffect(() => {
    void readPlan();
  }, [readPlan]);

  const mineRunning = running(watch).has(harness);
  const working = mineRunning || watch.own.size > 0;
  // A row's badge says "Installing…" until the card has LOOKED at the machine again: working, or settling after a good install.
  const busy = working || settling;
  useEffect(() => {
    onBusy.current?.(busy);
  }, [busy]);
  // The feed asks only while this card has something to wait for: a tool to install. It asks quickly only while a press is in hand.
  const wantsProgress = plan.kind === 'runnable';
  useEffect(() => {
    feed?.want(wantsProgress);
  }, [feed, wantsProgress]);
  useEffect(() => {
    feed?.busy(working || queued);
  }, [feed, working, queued]);
  const others = [...watch.found].filter(key => key !== harness);
  const elsewhere = !mineRunning && (others.length > 0 || foreign(watch));
  /** This card started the run that is ending: it tells the caller itself, once it has looked again. */
  const ownRun = useRef(false);
  const wasRunning = useRef(false);
  useEffect(() => {
    // An install this card did not start has ended: the tool may be here now, and then the caller goes on.
    if (wasRunning.current && !mineRunning && ownRun.current) ownRun.current = false;
    else if (wasRunning.current && !mineRunning) {
      setSettling(true);
      void readPlan(true).then(next => {
        setSettling(false);
        if (next.kind === 'here') onDone.current(true);
      });
    }
    wasRunning.current = mineRunning;
  }, [mineRunning, readPlan]);

  /** One request at a time: a second press before the first one answers sends nothing. */
  const inFlight = useRef(false);
  const install = useCallback(async (): Promise<void> => {
    if (plan.kind !== 'runnable' || inFlight.current) return;
    inFlight.current = true;
    lastTry.current = Date.now();
    barrier.current = feed?.sent() ?? 0;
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
        void readPlan(true);
      }
    }
    barrier.current = feed?.sent() ?? 0;
    // After a good answer the card keeps quiet until the scan has said whether the tool is here; a failure says its reason at once.
    if (answer.kind === 'done') setSettling(true);
    fire({ type: 'answered', answer, now: Date.now() });
    inFlight.current = false;
    await feed?.poke();
    readSetupScanAhead(client);
    const now = await readPlan(true);
    setSettling(false);
    onDone.current(now.kind === 'here');
  }, [client, feed, fire, harness, label, plan, readPlan]);

  // The installer was busy and nothing says it still is: this one goes on by itself, never sooner than {@link RETRY_MS} after its last try
  // (the lock can be held by something that is not an install, which the progress never shows).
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
    const wait = RETRY_MS - (Date.now() - lastTry.current);
    if (wait <= 0) {
      void install();
      return;
    }
    const timer = setTimeout(() => void install(), wait);
    return () => clearTimeout(timer);
  }, [queued, watch.progress, elsewhere, mineRunning, watch.own, plan.kind, install]);

  if (plan.kind === 'reading')
    return (
      <p
        className="m-0 text-cell text-muted"
        role="status"
        data-install-reading=""
      >{`Looking at how to install ${label}…`}</p>
    );
  if (settling && plan.kind === 'runnable')
    return (
      <p className="m-0 text-cell text-muted" role="status" data-install-settling="">
        Looking at this computer…
      </p>
    );
  // Nothing to say about a tool that is here: a card draws only for a tool that is not (the caller is told when an install made it so).
  if (plan.kind === 'here') return null;

  const mine = cards(watch).filter(item => item.harness === harness);
  const failed = mine.find(item => item.stage === 'failed');
  const live = mine.filter(item => item.stage !== 'failed' && item.stage !== 'done');
  const size = plan.kind === 'runnable' ? sizeOfPlan(plan.command) : undefined;

  const button = working ? null : (
    <Button
      type="button"
      variant={quiet ? 'secondary' : 'primary'}
      disabled={queued}
      className={className ?? 'w-fit'}
      data-install-run={harness}
      busy={queued}
      onClick={() => void install()}
    >
      {failed === undefined && refusal === undefined ? `Install ${label}` : 'Try again'}
    </Button>
  );
  const what =
    plan.kind === 'runnable' ? (
      <details className={bare ? 'min-w-0 open:w-full' : 'min-w-0'} data-install-what="">
        {/* In a row of a list the line is a place to tap: about 44 px high, still a list-item (it keeps its arrow). Open, it takes the whole line. */}
        <summary
          className={
            bare ? 'min-h-[44px] cursor-pointer py-3 text-cell text-muted' : 'cursor-pointer text-cell text-muted'
          }
        >
          Show what runs
        </summary>
        <pre className="m-0 mt-1 whitespace-pre-wrap break-words font-mono text-cell text-fg" data-install-command="">
          {plan.command}
        </pre>
      </details>
    ) : null;
  // The ONE outer element in every state: only its classes change, so a running install never loses its state to another element.
  // A bare card names no frame and no title above a plan; a look that did not come out keeps its title.
  // While steps run the card's own steps say what is going on, so "Not on this computer yet" is not said above them.
  const showTitle = plan.kind === 'unread' || (!bare && !(plan.kind === 'runnable' && live.length > 0));
  return (
    <div
      className={bare ? 'flex min-w-0 flex-col gap-2' : 'kt-panel flex min-w-0 flex-col gap-2 p-panel'}
      data-install-panel={harness}
    >
      {showTitle ? (
        <p className="m-0 text-row font-semibold text-fg" data-install-title="">
          {plan.kind !== 'unread'
            ? 'Not on this computer yet'
            : plan.confirm
              ? 'Confirm it’s you to look at this computer'
              : 'Could not look at this computer'}
        </p>
      ) : null}
      {plan.kind === 'unread' ? (
        <>
          <p
            className={`m-0 text-cell ${plan.confirm ? 'text-muted' : 'text-warn'}`}
            role={plan.confirm ? 'status' : 'alert'}
            data-install-note=""
          >
            {plan.sentence}
          </p>
          <Button
            type="button"
            variant="secondary"
            className="w-fit"
            data-install-look=""
            busy={looking}
            onClick={() => {
              setLooking(true);
              void readPlan(plan.confirm ? 'confirm' : true).finally(() => setLooking(false));
            }}
          >
            {plan.confirm ? 'Confirm it’s you' : 'Try again'}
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
              ) : queued ? (
                <p className="m-0 text-cell text-muted" role="status" data-install-busy="">
                  Something else is using the installer. Trying again in a few seconds…
                </p>
              ) : null}
            </>
          )}
          {/* A bare card puts the button and the command side by side (wrapping where there is no room); otherwise they stand one under the other. */}
          {bare ? (
            <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1" data-install-actions="">
              {button}
              {what}
            </div>
          ) : (
            <>
              {button}
              {what}
            </>
          )}
        </>
      ) : null}
    </div>
  );
}
