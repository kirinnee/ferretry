/**
 * THE TOOLS LIST: one component for the first-run page, Settings › Computer tools and (later) the question a ferret's browser
 * raises, so a person sees the same list, the same words and the same press everywhere.
 *
 *   - It lists the tools the machine lacks, the needed one first, with what each is for. What Ferretry can get is ticked (extras
 *     stand unticked); what it cannot get here shows ONE line to run in the person's own terminal and is never ticked.
 *   - Under a closed "What runs" it shows the EXACT lines that run and where each tool comes from, before anything is pressed.
 *   - ONE press installs every ticked tool. While it runs the page reads the machine every second and each row says its own state
 *     (waiting, installing, installed, did not work), as a list (no tick boxes). "Installed" is said only from the daemon's second
 *     look at the machine.
 *   - First run (`step` given): the shell's own button is the press ("Install 3 tools"), "Check again" when only a line for the
 *     terminal is left, "Continue" when everything is installed, "Try again" for the tools that did not work. The frame's own
 *     "Skip for now" is the one way to leave; the page adds no second word for it. The page skips itself when nothing needed or
 *     recommended is missing. Settings (no `step`): the list draws its own primary Install and quiet Check again.
 */
import { ChoiceList, CodeBlock } from '@ferretry/app';
import { browserClipboardWriter, Button, type ClipboardWriter, CopyButton } from '@ferretry/app/ui';
import type { StepHost } from '@ferretry/kernel/contract';
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  byHandAll,
  type InstallJob,
  type JobTool,
  type ToolId,
  type ToolRow as MachineRow,
  type ToolsView,
  type ToolWay,
} from '../../../contract/index.ts';
import './tools-pick.css';
import {
  fromWords,
  managerWord,
  NIX_PRESS,
  NIX_STEP_LINE,
  NIX_STEP_TITLE,
  nixBox,
  nixFacts,
  nixThereWords,
  nixUsable,
  noBoxLine,
  offeredWords,
  offLine,
  thenWords,
  whereWords,
} from './nix-words.ts';
import { PasswordAsk, passwordLine } from './password-ask.tsx';
import { usePasswordField, usePasswordPause } from './password-field.ts';
import {
  byHandPlan,
  COULD_NOT_READ,
  failedIds,
  initialTicks,
  isTickable,
  isRunning,
  FAILED_WITH_LINE_WORDS,
  FAILED_WORDS,
  JOB_WORDS,
  OWN_TERMINAL_WORDS,
  PAUSED_WORDS,
  pausedWords,
  TIMED_OUT_WORDS,
  wrongPasswordWords,
  listedRows,
  sourceOf,
  lineOf,
  needsPassword,
  mainLabel,
  type Phase,
  phaseOf,
  pressIds,
  sentenceNames,
  RESTARTED_WORDS,
  RUN_BY_HAND_THEN_AGAIN,
  showsInFirstRun,
  titleOf,
  type ToolsRead,
  updateWords,
  waitsForHand,
  whatRuns,
} from './tools-model.ts';

export interface ToolsListProps {
  /** The first-run step host. Absent in Settings. */
  readonly step?: StepHost | undefined;
  /** Reads the machine's tools and the install job (one call of the daemon's route). Rejects when the machine did not answer. */
  readonly read: () => Promise<ToolsView>;
  /** Starts the one install job for these ids; answers the job (the running one when a job already runs). */
  readonly install: (ids: readonly ToolId[], password?: string, way?: ToolWay, step?: 'nix') => Promise<InstallJob>;
  /** How often the machine is read while a job runs. */
  readonly pollMs?: number;
  readonly write?: ClipboardWriter;
  /** Called when "Check again" reads the machine afresh: a list beside this one (the AI tools) reads itself again too. */
  readonly onRecheck?: () => void;
}

type RowState = JobTool['state'] | 'missing';

interface ToolRow {
  readonly id: string;
  readonly title: string;
  /** What it is for; for a tool that did not install only why, when that is known. */
  readonly value?: string | undefined;
  readonly state: RowState;
}

/** The button of a failed row (the page's first-run frame has no "Try again" at the bottom: the bottom button only goes on). */
interface RowAgain {
  readonly onClick: () => void;
  readonly disabled: boolean;
}

/** A finished or running row is a LIST, not a disabled choice: the name as dark as its description, a state label, no tick box. */
function ToolRows({ rows, again }: { readonly rows: readonly ToolRow[]; readonly again?: RowAgain }): ReactNode {
  const failed = rows.filter(row => row.state === 'failed');
  return (
    <ul
      className="m-0 flex min-w-0 list-none flex-col divide-y divide-border rounded-lg border border-border p-0"
      data-tools-rows=""
    >
      {rows.map(row => (
        <li
          key={row.id}
          className="flex min-w-0 items-start justify-between gap-3 px-3 py-2.5"
          data-tool={row.id}
          data-state={row.state}
        >
          <div className="min-w-0">
            <p className="m-0 text-cell text-fg">{row.title}</p>
            {row.value === undefined || row.value === '' ? null : <p className="m-0 text-meta text-fg">{row.value}</p>}
          </div>
          {row.state === 'missing' ? null : (
            // the SAME round chip with the dot as on the list (colour is never the only sign: the dot and the words say it)
            <span className="flex shrink-0 items-center gap-2">
              <span className="fy-tp-chip" data-state={row.state}>
                {JOB_WORDS[row.state]}
              </span>
              {again !== undefined && failed.length === 1 && row.state === 'failed' ? (
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={again.onClick}
                  disabled={again.disabled}
                  data-tools-again-here=""
                >
                  Try again
                </Button>
              ) : null}
            </span>
          )}
        </li>
      ))}
      {again !== undefined && failed.length > 1 ? (
        <li className="flex min-w-0 justify-end px-3 py-2.5">
          <Button
            variant="secondary"
            size="sm"
            onClick={again.onClick}
            disabled={again.disabled}
            data-tools-again-here=""
          >
            Try again
          </Button>
        </li>
      ) : null}
    </ul>
  );
}

export function ToolsList({ step, read, install, pollMs = 1000, write, onRecheck }: ToolsListProps): ReactNode {
  const [result, setResult] = useState<ToolsRead | undefined>();
  const [ticked, setTicked] = useState<readonly ToolId[]>([]);
  const [job, setJob] = useState<InstallJob | undefined>();
  const [pressing, setPressing] = useState(false);
  const [checking, setChecking] = useState(false);
  /** "Check again" was pressed and the machine read afresh. */
  const [looked, setLooked] = useState(false);
  /** The job whose end was followed by a fresh reading of the machine: "done" is said only after one. */
  const [settledJob, setSettledJob] = useState<string | undefined>();
  /** The daemon was restarted while the job ran: said above the list when something is still missing. */
  const [restarted, setRestarted] = useState(false);
  const [said, setSaid] = useState<string | undefined>();
  /** The press asked for the password: the page shows the password view in place of the list until it is sent or Back is pressed. */
  const [asking, setAsking] = useState(false);
  /** The Nix step was pressed: when its job ends the programs come by themselves (no second question, no password). */
  const [secondPending, setSecondPending] = useState(false);
  const [reader, setReader] = useState(() => read);
  /** Set at the first press or look: after it the page never skips itself, whatever the machine then has. */
  const pressed = useRef(false);
  const writer = write ?? browserClipboardWriter();

  const view = result?.kind === 'view' ? result.view : undefined;
  /** The person's own tick of the Nix box (Custom); until it is touched the box says what the daemon's read recommends. */
  const [nixTick, setNixTick] = useState<boolean | undefined>();
  const nixLook = view?.nix;
  const box = nixLook === undefined ? undefined : nixBox(nixLook);
  const viaNix = nixTick ?? box?.ticked ?? false;
  /** The way a press takes; none named when the read has no Nix part (the daemon then uses its own default). */
  const way: ToolWay | undefined =
    nixLook === undefined
      ? undefined
      : step !== undefined && nixLook.fits
        ? nixLook.way // first run: where Nix fits it is the step below, not a box; a way chosen before without Nix stands
        : box !== undefined && viaNix
          ? 'nix'
          : 'system';

  // The first look (and the unreadable page's "Check again"): a fresh read; a job that is still running is picked up where it is.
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

  // While a job runs the machine is read every second; when it ends one last read shows what is really installed.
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
          else {
            // The page thinks a job runs and the daemon says it has none: it was restarted meanwhile. The job is gone; the fresh
            // reading decides (everything there: done; else the choice list again, with what is still missing).
            setJob(undefined);
            setLooked(true);
            setRestarted(true);
            setTicked(initialTicks(next));
          }
          // the reading and the job come from the one answer: a job that ended in it is settled by that reading
          if (next.job?.state === 'finished') setSettledJob(next.job.id);
        },
        () => undefined,
      );
    }, pollMs);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [running, read, pollMs]);

  /** Reads the machine again without taking the page away: what the person ran by hand shows, and a complete machine says so. */
  const check = useCallback(() => {
    if (checking) return;
    pressed.current = true;
    setChecking(true);
    setSaid(undefined);
    onRecheck?.();
    read().then(
      next => {
        setResult({ kind: 'view', view: next });
        setTicked(initialTicks(next));
        setJob(undefined);
        setLooked(true);
        setChecking(false);
      },
      () => {
        setSaid(COULD_NOT_READ);
        setChecking(false);
      },
    );
  }, [checking, read, onRecheck]);

  const again = useCallback(() => {
    setJob(undefined);
    setResult(undefined);
    setReader(() => () => read());
    onRecheck?.();
  }, [read, onRecheck]);

  // Stable between renders (the frame's button effect depends on it): it changes only when the machine's read or the ticks change.
  const pick = useMemo(() => (view === undefined ? [] : pressIds(view, ticked, way)), [view, ticked, way]);
  const finished = job?.state === 'finished' ? job : undefined;
  /** The pause is the DAEMON's: only what the machine's reading says ends it (and a job that says "paused" is a reason to read again). */
  const pausedUntil = view?.password?.pausedUntil;
  const pauseSaid = finished?.refused === 'paused';
  const paused = pausedUntil !== undefined || pauseSaid;
  /** What a press would send right now: the ticked tools, or the failed ones of the last job; only tools Ferretry has a command for. */
  // Stable between renders like `pick`: two effects below depend on it, and a new array at every render would draw the frame anew without end.
  const sendable: readonly ToolId[] = useMemo(() => {
    if (finished === undefined) return pick;
    const hasCommand = (id: ToolId): boolean => {
      const found = view?.tools.find(row => row.id === id);
      return found !== undefined && isTickable({ ...found, state: 'missing' }, way);
    };
    return failedIds(finished).filter(hasCommand);
  }, [finished, pick, view, way]);
  /** The field (and its words and its two minutes) exist only where there is something to press. */
  const askNeeded = view !== undefined && needsPassword(view, sendable, way);
  const fieldPossible =
    view?.password !== undefined &&
    askNeeded &&
    !paused &&
    sendable.length > 0 &&
    (job === undefined || finished !== undefined) &&
    !running;
  const wrongPassword = finished?.refused === 'wrong-password';
  /** The password is asked on a view of its own, AFTER the press (and again after a wrong password), in the same place as the list. */
  const askView =
    view?.password !== undefined &&
    askNeeded &&
    !running &&
    !pressing &&
    sendable.length > 0 &&
    (job === undefined || finished !== undefined) &&
    (asking || wrongPassword);
  // The rules of the field (read once, emptied five ways, the two minutes) are the shared hook's.
  const field = usePasswordField({ open: askView && fieldPossible });
  const fieldShown = fieldPossible && !field.timedOut;
  const { close: closeField } = field;
  /** Back from the password view to the list, with its ticks. */
  const backToList = useCallback((): void => {
    setAsking(false);
    closeField();
    setJob(old => (old?.state === 'finished' && old.refused === 'wrong-password' ? undefined : old));
  }, [closeField]);
  const { take: takePassword } = field;
  const press = useCallback(
    (ids: readonly ToolId[], nixFirst?: 'nix'): void => {
      if (ids.length === 0 || pressing) return;
      pressed.current = true;
      setAsking(false);
      setPressing(true);
      setSaid(undefined);
      // The first of two presses (Nix alone): the programs follow it by themselves, so the page stays "installing" in between.
      if (nixFirst !== undefined) setSecondPending(true);
      // The password leaves the field for the one request and the field is empty again at once.
      install(ids, takePassword(), way, nixFirst).then(
        started => {
          setJob(started);
          setPressing(false);
          // A job that ended at once (nothing to run, or all there already): read the machine again before saying anything is done.
          if (started.state === 'finished')
            read().then(
              next => {
                setResult({ kind: 'view', view: next });
                setSettledJob(started.id);
              },
              () => setSettledJob(started.id),
            );
        },
        cause => {
          setSaid(
            cause instanceof Error && cause.message.trim() !== ''
              ? cause.message
              : 'The machine did not start the install.',
          );
          setPressing(false);
          setSecondPending(false);
        },
      );
    },
    [install, pressing, read, takePassword, way],
  );

  const phaseRead: Phase =
    view === undefined
      ? 'idle'
      : phaseOf(view, job, pressing, looked, job === undefined || job.state === 'running' || settledJob === job.id);
  const phase: Phase = secondPending && phaseRead !== 'failed' ? 'running' : phaseRead;
  /** The press is the Nix step: Nix has to be installed here, and something Nix carries is to be installed. */
  const nixStepNow =
    step !== undefined &&
    view?.nix !== undefined &&
    view.nix.fits &&
    !view.nix.there &&
    view.nix.half === undefined &&
    way === 'nix' &&
    pick.some(id => view.tools.find(row => row.id === id)?.nixGet !== undefined);
  // The second press: Nix is in; what is still missing is pressed by itself, with no password (a program that still needs one waits for the person).
  useEffect(() => {
    if (!secondPending || job?.state !== 'finished' || view === undefined || settledJob !== job.id) return;
    setSecondPending(false);
    if (job.refused !== undefined || view.nix?.there !== true) return;
    const rest = pressIds(view, ticked, way);
    if (rest.length === 0 || needsPassword(view, rest, way)) return;
    press(rest);
  }, [secondPending, job, view, settledJob, ticked, way, press]);
  /** The computer's name as the frame shows it (only when this run is of exactly one computer). */
  const machine = step?.appliesTo.length === 1 ? step.appliesTo[0]?.name : undefined;
  const handOnly = view !== undefined && waitsForHand(view) && pick.length === 0;

  usePasswordPause({
    pausedUntil,
    toldByJob: pauseSaid && pausedUntil === undefined ? finished?.id : undefined,
    read,
    onRead: next => setResult({ kind: 'view', view: next }),
    onOver: () =>
      // the pause is over: the job's old "paused" no longer hides the field
      setJob(old => {
        if (old === undefined) return old;
        const cleaned = { ...old };
        delete cleaned.refused;
        delete cleaned.triesLeft;
        return cleaned;
      }),
  });

  /** The press: where sudo asks, it first shows the password view (the list stays as it was); where it asks nothing, it installs at once. */
  const request = useCallback(
    (ids: readonly ToolId[]): void => {
      if (askNeeded && !askView) {
        setAsking(true);
        return;
      }
      setAsking(false);
      press(ids, nixStepNow ? 'nix' : undefined);
    },
    [askNeeded, askView, press, nixStepNow],
  );
  // The words in the frame's heading (first run only).
  useEffect(() => {
    if (step?.say === undefined || view === undefined) return;
    if (askView && view.password !== undefined) {
      step.say({
        title: 'Your computer’s password',
        line: passwordLine(
          view.password.computer,
          sendable.map(id => view.tools.find(row => row.id === id)?.label ?? id),
        ),
        pose: 'sit',
      });
      return () => step.say?.(null);
    }
    const line = lineOf(view, phase, machine);
    const nixPage = nixStepNow && phase !== 'running' && phase !== 'done' && finished === undefined;
    step.say({
      title: nixPage ? NIX_STEP_TITLE : titleOf(view, phase, finished === undefined ? 0 : failedIds(finished).length),
      ...(nixPage ? { line: NIX_STEP_LINE } : line === undefined ? {} : { line }),
      pose: 'think',
    });
    return () => step.say?.(null);
  }, [step, view, phase, finished, machine, askView, sendable, nixStepNow]);

  // The frame's main button IS the press (first run only). The frame's own "Skip for now" is the way out: no second word here.
  useEffect(() => {
    if (step?.act === undefined || result === undefined) return;
    if (phase === 'running') step.act({ label: 'Installing…', onClick: () => undefined, busy: true, disabled: true });
    else if (phase === 'done') step.act({ label: 'Next', onClick: () => step.next() });
    else if (askView && field.timedOut)
      // "Try again" stands in the sentence of the two minutes; the bottom button only goes on, and it is not lit until the step is done
      step.act({
        label: 'Install',
        onClick: () => undefined,
        disabled: true,
        quiet: { label: 'Back', onClick: backToList },
      });
    else if (askView)
      step.act({
        label: 'Install',
        onClick: () => press(sendable, nixStepNow ? 'nix' : undefined),
        disabled: !field.filled || paused,
        quiet: { label: 'Back', onClick: backToList },
      });
    else if (field.timedOut) step.act({ label: 'Next', onClick: () => undefined, disabled: true });
    else if (phase === 'failed' && finished !== undefined)
      step.act({ label: 'Next', onClick: () => undefined, disabled: true });
    else if (pick.length > 0)
      step.act({
        label: nixStepNow && finished === undefined ? NIX_PRESS : mainLabel(pick.length),
        onClick: () => request(pick),
        disabled: paused,
      });
    else if (handOnly) step.act({ label: 'Next', onClick: () => undefined, disabled: true });
    else step.act(null);
    return () => step.act?.(null);
  }, [
    step,
    result,
    phase,
    finished,
    pick,
    press,
    request,
    handOnly,
    askView,
    field.filled,
    sendable,
    backToList,
    field.timedOut,
    paused,
    nixStepNow,
  ]);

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

  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const runs = whatRuns(view, finished !== undefined ? failedIds(finished) : ticked, way);
  /** The one line for the person's own terminal that does the same as the press. */
  const ownLine = byHandAll(view, pick);
  const missingAny = view.tools.some(row => row.state === 'missing');
  const label = (id: ToolId): string => view.tools.find(row => row.id === id)?.label ?? id;
  const use = (id: ToolId): string => view.tools.find(row => row.id === id)?.use ?? '';
  // After a press only what did NOT come out installed gets a row and a chip (waiting, installing, failed); what is here stands in ONE quiet line.
  const jobRows: readonly ToolRow[] | undefined =
    job === undefined
      ? undefined
      : job.tools
          .filter(tool => tool.state !== 'here')
          .map(tool => ({
            id: tool.id,
            title: label(tool.id),
            // after a wrong password the ONE sentence stands at the field; the rows then only say "Not installed". Else the reason is the
            // daemon's own sentence when it has one, and otherwise ours: nothing of what the package manager said is kept.
            value:
              tool.state === 'failed'
                ? job.refused === 'wrong-password'
                  ? undefined
                  : (tool.why ?? (tool.byHand === undefined ? FAILED_WORDS : FAILED_WITH_LINE_WORDS))
                : (tool.why ?? use(tool.id)),
            state: tool.state,
          }));
  const hereNames = job?.tools.filter(tool => tool.state === 'here').map(tool => label(tool.id)) ?? [];
  // ONE list, no group titles: a tool that is here says "Installed" and has no tick, a missing one has what it is for, where it comes from and
  // a tick. No chip says "Not installed". The extras (gh, jq) stand apart in one closed line. First run and Settings draw the same list.
  const optionOf = (row: MachineRow) =>
    row.state === 'present' && row.load === undefined
      ? {
          id: row.id,
          title: row.label,
          value: row.use,
          status: 'ready' as const,
          statusLabel: 'Installed',
          disabled: true,
        }
      : {
          id: row.id,
          title: row.label,
          value:
            row.offered === true
              ? offeredWords(row, view.manager, nixLook?.there === true)
              : row.state === 'present' && row.load !== undefined
                ? updateWords(row.load)
                : [
                    row.use,
                    fromWords(row, way ?? 'system') ?? `from ${sourceOf(view, row, viaNix)}`,
                    row.load === undefined ? '' : `${row.load.sizeMb} MB`,
                  ]
                    .filter(word => word !== '' && word !== 'from ')
                    .join(' · '),
        };
  const mainRows = listedRows(view, false, way);
  // The tunnel's program is never asked about in the first setup: most people need no tunnel. Settings has it, and the Connection card.
  const extraRows = listedRows(view, true, way).filter(row => step === undefined || row.id !== 'cloudflared');
  const notes =
    step === undefined
      ? view.tools.flatMap(row => (row.note === undefined ? [] : [{ id: row.id, note: `${row.label}: ${row.note}` }]))
      : [];
  const pickIds = (rows: readonly MachineRow[]): ReadonlySet<string> => new Set(rows.map(row => row.id));
  /** A choice list changed: its own ticks are replaced, the other list's stay. */
  const tickFrom = (rows: readonly MachineRow[], ids: readonly string[]): void =>
    setTicked(old => [...old.filter(id => !pickIds(rows).has(id)), ...(ids as readonly ToolId[])]);
  // ONE line for everything a person must run by hand before a press (no label; it is said once, in the heading's line). After a
  // press, each tool that did not work keeps its own line, named.
  const plan = byHandPlan(view);
  const byHand =
    job === undefined
      ? [
          ...(plan.all === '' ? [] : [{ id: 'all', label: '', line: plan.all }]),
          ...plan.extras.map(extra => ({ ...extra, label: `${extra.label} · Optional` })),
        ]
      : job.tools.flatMap(tool =>
          tool.byHand === undefined ? [] : [{ id: tool.id, label: label(tool.id), line: tool.byHand }],
        );
  // The tools only a terminal can get, named above the line (name and what for), as a list without tick boxes.
  const handRows: readonly ToolRow[] =
    job !== undefined || view.manager === 'none'
      ? []
      : view.tools
          .filter(row => row.state === 'missing' && row.get !== undefined && 'byHand' in row.get)
          .map(row => ({ id: row.id, title: row.label, value: row.use, state: 'missing' as const }));
  // With no known package manager an entry is a sentence: words, never code, never a copy button.
  const wordEntries = view.manager !== 'none' ? [] : job === undefined ? plan.words : byHand;
  const settingsLine = step === undefined && missingAny && job === undefined ? lineOf(view, phase, machine) : undefined;
  const settingsPress =
    step !== undefined ? undefined : askView ? (
      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="primary"
          onClick={() => press(sendable)}
          disabled={!field.filled || paused}
          data-tools-press=""
        >
          Install
        </Button>
        <Button variant="quiet" onClick={backToList} data-tools-back="">
          Back
        </Button>
      </div>
    ) : (
      <div className="flex flex-wrap items-center gap-2">
        {phase === 'running' ? null : field.timedOut ? (
          <Button variant="primary" onClick={() => field.again()} data-tools-press="">
            Try again
          </Button>
        ) : phase === 'failed' && finished !== undefined ? (
          <Button variant="primary" onClick={() => request(failedIds(finished))} disabled={paused} data-tools-press="">
            Try again
          </Button>
        ) : pick.length > 0 && job === undefined ? (
          <Button variant="primary" onClick={() => request(pick)} disabled={paused} data-tools-press="">
            {mainLabel(pick.length)}
          </Button>
        ) : null}
        <Button variant="quiet" onClick={check} disabled={phase === 'running' || checking} data-tools-again="">
          Check again
        </Button>
      </div>
    );

  const byHandEntries = byHand.map(entry => (
    <div key={entry.id} className="flex min-w-0 items-start gap-2" data-tool={entry.id}>
      <div className="min-w-0 flex-1">
        {entry.label === '' ? null : <p className="m-0 text-meta text-muted">{entry.label}</p>}
        <CodeBlock code={entry.line} lang="bash" />
      </div>
      <CopyButton
        text={entry.line}
        label={entry.label === '' ? 'Copy this line' : `Copy the line for ${entry.label}`}
        write={writer}
      />
    </div>
  ));
  return (
    <div className="flex min-w-0 flex-col gap-3" data-testid="tools-list" data-outcome={phase}>
      {step === undefined && askView && view.password !== undefined ? (
        <>
          <h3 className="m-0 text-base font-semibold text-fg">Your computer’s password</h3>
          <p className="m-0 text-cell text-muted">
            {passwordLine(
              view.password.computer,
              sendable.map(id => label(id)),
            )}
          </p>
        </>
      ) : null}
      {!askView && !missingAny && job === undefined ? (
        <p className="m-0 text-cell text-muted" data-tools-all-here="">
          All tools are here.
        </p>
      ) : null}
      {settingsLine === undefined || askView ? null : <p className="m-0 text-cell text-muted">{settingsLine}</p>}
      {!askView && restarted && job === undefined && missingAny ? (
        <p className="m-0 text-cell text-muted" data-tools-restarted="">
          {RESTARTED_WORDS}
        </p>
      ) : null}
      {finished?.refused === 'wrong-password' ? (
        <p className="m-0 text-cell text-err" role="alert" data-tools-wrong-password="">
          {wrongPasswordWords(finished.triesLeft)}
        </p>
      ) : null}
      {paused ? (
        <p className="m-0 text-cell text-err" role="alert" data-tools-paused="">
          {pausedUntil === undefined ? PAUSED_WORDS : pausedWords(Date.parse(pausedUntil), zone)}
        </p>
      ) : null}
      {field.timedOut ? (
        <div className="flex min-w-0 flex-wrap items-center gap-2" data-tools-timed-out="">
          <p className="m-0 text-cell text-muted">{TIMED_OUT_WORDS}</p>
          {step === undefined ? null : (
            <Button variant="secondary" size="sm" onClick={() => field.again()} data-tools-again-here="">
              Try again
            </Button>
          )}
        </div>
      ) : null}
      {askView && fieldShown && view.password !== undefined ? (
        <PasswordAsk
          secret={field.ref}
          user={view.password.user}
          onInput={field.onInput}
          onEnter={() => {
            const ids = finished === undefined ? pick : failedIds(finished);
            if (ids.length > 0) press(ids);
          }}
          runs={runs}
        />
      ) : null}
      {!askView && jobRows !== undefined && jobRows.length > 0 ? (
        <ToolRows
          rows={jobRows}
          {...(step !== undefined && phase === 'failed' && finished !== undefined
            ? { again: { onClick: () => request(failedIds(finished)), disabled: paused } }
            : {})}
        />
      ) : null}
      {!askView && hereNames.length > 0 ? (
        <p className="m-0 text-meta text-muted" data-tools-installed-line="">
          Installed: {sentenceNames(hereNames)}.
        </p>
      ) : null}
      {/* Why Nix is not used stands ONCE, above the list or the lines by hand, also where nothing can be ticked. */}
      {!askView &&
      jobRows === undefined &&
      nixLook !== undefined &&
      !nixUsable(nixLook) &&
      view.tools.some(row => row.state === 'missing') ? (
        <p className="m-0 text-cell text-muted" data-tools-nix-line="">
          {noBoxLine(managerWord(view.manager), nixLook.reason, nixLook.half, nixLook.there)}
        </p>
      ) : null}
      {askView || jobRows !== undefined || step === undefined || nixLook === undefined ? null : nixStepNow ? (
        <div className="flex min-w-0 flex-col gap-2" data-tools-nix-step="">
          <dl className="m-0 flex flex-col gap-2" data-tools-nix-facts="">
            {nixFacts(nixLook, askNeeded).map(fact => (
              <div key={fact.label} className="flex flex-wrap gap-x-3">
                <dt className="min-w-[72px] text-muted">{fact.label}</dt>
                <dd className="m-0">{fact.value}</dd>
              </div>
            ))}
          </dl>
          <p className="m-0 text-cell text-muted" data-tools-nix-then="">
            {thenWords(sentenceNames(pick.map(id => view.tools.find(row => row.id === id)?.label ?? id)))}
          </p>
        </div>
      ) : nixLook.there && missingAny ? (
        <p className="m-0 text-cell text-muted" data-tools-nix-there="">
          {nixThereWords(nixLook)}
        </p>
      ) : null}
      {askView || handRows.length === 0 ? null : <ToolRows rows={handRows} />}
      {!askView && jobRows === undefined && (mainRows.length > 0 || extraRows.length > 0) ? (
        <div className="fy-tp" data-tools-pick="">
          {box === undefined || step !== undefined ? null : mainRows.length === 0 ? null : (
            <ChoiceList
              label="How to install"
              mode="many"
              value={viaNix ? ['nix'] : []}
              onChange={ids => setNixTick(ids.includes('nix'))}
              groups={[
                {
                  id: 'how',
                  label: 'How',
                  options: [
                    {
                      id: 'nix',
                      title: box.title,
                      value: viaNix ? box.line : offLine(managerWord(view.manager)),
                    },
                  ],
                },
              ]}
              disabled={pressing}
            />
          )}
          {mainRows.length === 0 ? null : (
            <div data-tools-picks="">
              <ChoiceList
                label="Tools"
                mode="many"
                value={ticked}
                onChange={ids => tickFrom(mainRows, ids)}
                groups={[{ id: 'tools', label: 'Tools', options: mainRows.map(optionOf) }]}
                disabled={pressing}
              />
            </div>
          )}
          {mainRows.length === 0 ? null : (
            <details className="min-w-0" data-tools-where="">
              <summary className="cursor-pointer text-cell text-muted">Where it goes</summary>
              <ul className="m-0 mt-2 flex list-none flex-col gap-1 p-0 text-cell text-muted">
                {mainRows.flatMap(row => {
                  const where = whereWords(
                    view.tools.find(entry => entry.id === row.id) ?? view.tools[0]!,
                    way ?? 'system',
                    nixLook,
                    view.manager,
                  );
                  return where === undefined ? [] : [<li key={row.id}>{`${row.title}: ${where}`}</li>];
                })}
              </ul>
            </details>
          )}
          {extraRows.length === 0 ? null : (
            <details className="min-w-0" data-tools-extras="">
              <summary className="cursor-pointer text-cell text-muted">
                Extras: {extraRows.map(row => row.label).join(', ')}
              </summary>
              <div className="mt-2" data-tools-picks="">
                <ChoiceList
                  label="Extras"
                  mode="many"
                  value={ticked}
                  onChange={ids => tickFrom(extraRows, ids)}
                  groups={[{ id: 'extras', label: 'Extras', options: extraRows.map(optionOf) }]}
                  disabled={pressing}
                />
              </div>
            </details>
          )}
        </div>
      ) : null}
      {askView
        ? null
        : notes.map(({ id, note }) => (
            <p key={id} className="m-0 text-cell text-muted" data-tools-note={id}>
              {note}
            </p>
          ))}
      {said === undefined ? null : (
        <p className="m-0 text-cell text-err" role="alert" data-tools-said="">
          {said}
        </p>
      )}
      {!askView && wordEntries.length > 0 ? (
        <div className="flex min-w-0 flex-col gap-2" data-tools-by-hand-words="">
          {wordEntries.map(entry => (
            <p key={entry.id} className="m-0 text-cell text-fg" data-tool={entry.id}>
              {entry.line}
            </p>
          ))}
        </div>
      ) : null}
      {askView || byHand.length === 0 || view.manager === 'none' ? null : job === undefined ? (
        <div className="flex min-w-0 flex-col gap-2" data-tools-by-hand="">
          {byHandEntries}
          {step !== undefined && handOnly ? (
            <div>
              <Button variant="secondary" size="sm" onClick={check} disabled={checking} data-tools-again-here="">
                {checking ? 'Checking…' : 'Check again'}
              </Button>
            </div>
          ) : null}
        </div>
      ) : (
        // After a press the long line for the person's own terminal stays CLOSED: the rows say why, "Try again" is the button.
        <details className="min-w-0" data-tools-do-it-yourself="">
          <summary className="cursor-pointer text-cell text-muted">Do it yourself</summary>
          <div className="mt-2 flex min-w-0 flex-col gap-2" data-tools-by-hand="">
            <p className="m-0 text-cell text-muted">{RUN_BY_HAND_THEN_AGAIN}</p>
            {byHandEntries}
          </div>
        </details>
      )}
      {askView && fieldShown && job === undefined && ownLine !== '' ? (
        <details className="min-w-0" data-tools-own-terminal="">
          <summary className="cursor-pointer text-cell text-muted">Do it yourself</summary>
          <div className="mt-2 flex min-w-0 items-start gap-2">
            <div className="min-w-0 flex-1">
              <p className="m-0 text-meta text-muted">{OWN_TERMINAL_WORDS}</p>
              <CodeBlock code={ownLine} lang="bash" />
            </div>
            <CopyButton text={ownLine} label="Copy this line" write={writer} />
          </div>
        </details>
      ) : null}
      {askView || runs === undefined || job !== undefined ? null : (
        <details className="min-w-0" data-tools-what-runs="">
          <summary className="cursor-pointer text-cell text-muted">What runs</summary>
          <div className="mt-2 flex min-w-0 flex-col gap-2">
            <ul className="m-0 list-none p-0 text-meta text-muted">
              {runs.from.map(from => (
                <li key={from}>{from}</li>
              ))}
            </ul>
            {runs.lines === '' ? null : <CodeBlock code={runs.lines} lang="bash" />}
          </div>
        </details>
      )}
      {settingsPress}
    </div>
  );
}
