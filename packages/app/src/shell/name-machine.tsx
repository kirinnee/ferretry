import { MachineNameSchema } from '@ferretry/kernel/contract';
import { useEffect, useRef, useState } from 'react';
import { ActionRow } from '../ui/action-row.tsx';
import { daemonTitle } from '../daemons/daemon-list.ts';
import { useBanner } from './banner-queue.ts';
import { useRuntimeVersion, useShell } from './context.tsx';
import { hostFileIsNamed, readHostFile, sentenceOf, writeMachineName } from './machine-name-file.ts';

export { hostFileIsNamed, readHostFile } from './machine-name-file.ts';

/**
 * "NAME THIS MACHINE": the short step a pairing offers when the machine it paired with has no name of the owner's.
 *
 * Without one a machine goes by its host name (`ip-172-27-76-90`), and that is what every list and the machine picker
 * would show. The step asks what to call it, prefilled with the host name, and may be skipped. It writes through the
 * EXISTING name route (`PUT /v1/config/file` on `host.yaml`, the file Settings › General › Name edits), so the daemon
 * governs it exactly as it governs that tab: a device without the configure grant is refused, the step says so in the
 * daemon's own words, and moves on. Nothing here decides who may rename a machine.
 *
 * A name the person already typed ON THE PAIR SCREEN is saved first, through the same call, and then this step never
 * shows. Only when that save fails does the step come back, prefilled with the typed name, and says what went wrong.
 *
 * A pairing (`PairingInput.askName`) keeps the offer across document loads until first shown or settled, and it
 * stays out of the way when it cannot tell whether the machine is named (the read was refused or failed).
 */

/** What the step decided, for a host that draws it as one page of a flow: it is asking, the machine already has a name of its own, or the person answered (saved or skipped). */
export type NameDecision = 'asking' | 'named' | 'unread' | 'settled';

interface NameThisMachineViewProps {
  /** The host name the field starts with. */
  readonly initial: string;
  readonly busy: boolean;
  /** Why the daemon refused, once it did: the step then only offers to go on. */
  readonly refusal?: string;
  /** A name the daemon would not take, before anything was sent. */
  readonly problem?: string;
  readonly onSave: (name: string) => void;
  readonly onSkip: () => void;
  /** False when the host already shows "Name this machine" as its own page heading (a flow page): the form then draws none. */
  readonly heading?: boolean;
  /**
   * True when the host's own footer carries the answers (a flow page: Next saves, Later leaves it): the form then draws no
   * "Not now" / "Save name" / "Continue" of its own, so the page does not show two sets of actions for one step.
   */
  readonly footerAnswers?: boolean;
  /** Tells the host what is typed, so the footer's Next saves the name on screen. */
  readonly onValue?: (value: string) => void;
}

/** The step, drawn from plain values so every state can be rendered without a daemon. */
function NameThisMachineView({
  initial,
  busy,
  refusal,
  problem,
  onSave,
  onSkip,
  heading = true,
  footerAnswers = false,
  onValue,
}: NameThisMachineViewProps) {
  const [value, setValue] = useState(initial);
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (refusal === undefined) field.current?.focus();
  }, [refusal]);
  return (
    <section
      className={heading ? 'kt-panel p-panel m-3' : 'kt-panel p-panel'}
      {...(heading ? { 'aria-labelledby': 'name-machine-heading' } : { 'aria-label': 'Name this machine' })}
      data-name-machine=""
    >
      {heading ? (
        <h3 id="name-machine-heading" className="m-0 text-row font-semibold text-fg" data-name-machine-heading="">
          Name this machine
        </h3>
      ) : null}
      {refusal === undefined ? (
        <form
          className="mt-2 flex flex-col gap-2"
          onSubmit={event => {
            event.preventDefault();
            onSave(value);
          }}
        >
          <p className="m-0 text-cell leading-base text-muted">
            It goes by its host name now. Pick a name you will know it by; every device will show it.
          </p>
          <label htmlFor="name-machine-field" className="text-cell font-semibold text-fg">
            Machine name
          </label>
          <input
            id="name-machine-field"
            ref={field}
            className="min-h-[44px] rounded-control border border-border-strong bg-surface-2 px-control-x text-row text-fg focus-visible:outline-focus focus-visible:outline-offset-focus"
            value={value}
            maxLength={100}
            autoComplete="off"
            spellCheck={false}
            aria-invalid={problem === undefined ? undefined : true}
            onChange={event => {
              setValue(event.target.value);
              onValue?.(event.target.value);
            }}
          />
          {problem === undefined ? null : (
            <p role="alert" className="m-0 text-meta font-semibold text-err">
              {problem}
            </p>
          )}
          {/* The shared answer row: both answers the field's width on a phone, Not now left and Save right on a desktop.
              A flow page has its answers in the flow's footer (Next saves, Later leaves it), so none are drawn here. */}
          {footerAnswers ? null : (
            <ActionRow
              secondary={
                <button type="button" className="kt-btn" disabled={busy} data-name-machine-skip="" onClick={onSkip}>
                  Not now
                </button>
              }
              primary={
                <button type="submit" className="kt-btn" data-variant="primary" disabled={busy}>
                  {busy ? 'Saving…' : 'Save name'}
                </button>
              }
            />
          )}
        </form>
      ) : (
        <div className="mt-2 flex flex-col gap-2">
          {/* ONE short sentence and the one way on; the daemon's own words and the way to fix it wait behind "Why". */}
          <p role="alert" className="m-0 text-cell leading-base text-fg" data-name-machine-refused="">
            This device may not name this machine.
          </p>
          <details className="text-meta leading-base text-faint" data-name-machine-why="">
            <summary className="min-h-[44px] cursor-pointer text-accent underline">Why?</summary>
            <p className="m-0">{refusal}</p>
            <p className="m-0 mt-1">
              It keeps its host name. Name it later in Settings › General › Name, from a device that may.
            </p>
          </details>
          {footerAnswers ? null : (
            <ActionRow
              primary={
                <button type="button" className="kt-btn" data-name-machine-skip="" onClick={onSkip}>
                  Continue
                </button>
              }
            />
          )}
        </div>
      )}
    </section>
  );
}

/**
 * The step for one machine just paired with: asks it whether it has a name, and offers one only when it has none. A
 * name typed on the pair screen is saved by {@link ChosenNameSaver}, not here: while that save is waiting or running
 * this draws nothing, and only when it failed does the step come back, with the typed name and the reason.
 */
export function NameThisMachine({
  daemon,
  onDecided,
  onBusy,
  heading,
  commit,
}: {
  readonly daemon: string;
  readonly onDecided?: (decision: NameDecision) => void;
  /** A host that draws the step as one page of a flow learns when a save is running (so it can lock its own footer). */
  readonly onBusy?: (busy: boolean) => void;
  /** See {@link NameThisMachineViewProps.heading}. */
  readonly heading?: boolean;
  /**
   * A flow page's `step.commit`: when given, the flow's footer carries the answers (Next saves the name on screen, Later leaves
   * it) and the form draws none of its own. A save that fails rejects with what went wrong, which the footer shows; a refusal
   * is said once, and the next Next moves on with the host name (the daemon will not take a name from this device).
   */
  readonly commit?: (save: (() => Promise<void>) | null) => void;
}) {
  const { runtime } = useShell();
  useRuntimeVersion(runtime);
  const client = runtime.client(daemon, 'kernel');
  const paired = runtime.daemons.get(daemon);
  const chosen = runtime.daemons.chosenName(daemon);
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | undefined>(undefined);
  const [refusal, setRefusal] = useState<string | undefined>(undefined);
  // The host's callback is read when it is called, so a new function each render never restarts the look below.
  const decided = useRef(onDecided);
  decided.current = onDecided;
  const working = useRef(onBusy);
  working.current = onBusy;
  useEffect(() => {
    working.current?.(busy);
  }, [busy]);
  const settle = (): void => {
    runtime.daemons.nameSettled(daemon);
    decided.current?.('settled');
  };
  const asked = useRef(false);
  const chosenAtPairing = chosen !== undefined;
  useEffect(() => {
    // One look per mount, once the machine can be asked. A machine that cannot say is left alone.
    if (client === undefined || asked.current || chosenAtPairing) return;
    asked.current = true;
    void readHostFile(client).then(
      read => {
        if (!hostFileIsNamed(read)) return setReady(true);
        runtime.daemons.nameSettled(daemon);
        decided.current?.('named');
      },
      () => {
        runtime.daemons.nameSettled(daemon);
        decided.current?.('unread');
      },
    );
  }, [client, daemon, runtime, chosenAtPairing]);
  const shown =
    client !== undefined && paired !== undefined && (chosen === undefined ? ready : chosen.state === 'failed');
  // On a machine's own screens the offer is a banner and waits its turn in the queue (one banner at a time, and none
  // while setup holds the page); a host that draws it as a page of a flow has the whole page and waits for no one.
  const queued = commit === undefined && onDecided === undefined;
  const { turn } = useBanner(daemon, 'name', queued && shown);
  const visible = !queued || turn;
  useEffect(() => {
    if (!shown || !visible) return;
    runtime.daemons.nameShown(daemon);
    decided.current?.('asking');
  }, [shown, visible, runtime, daemon]);
  // The footer's Next saves what is typed: the flow calls the latest save, never one from an earlier render.
  const typed = useRef<string | undefined>(undefined);
  const footerSave = useRef<() => Promise<void>>(async () => undefined);
  const pending = useRef<Promise<void> | null>(null);
  // A flow page left without an answer (Later, or Back) is deferred: the offer to name the machine is not made again on its home.
  const wasShown = useRef(false);
  wasShown.current ||= shown;
  const inFlow = commit !== undefined;
  useEffect(() => {
    if (!inFlow) return;
    return () => {
      if (wasShown.current) runtime.daemons.nameSettled(daemon);
    };
  }, [inFlow, runtime, daemon]);
  const footer = useRef(commit);
  footer.current = commit;
  useEffect(() => {
    const register = footer.current;
    if (!shown || register === undefined) return;
    register(() => footerSave.current());
    return () => register(null);
  }, [shown]);
  if (client === undefined || paired === undefined) return null;
  if (chosen === undefined ? !ready : chosen.state !== 'failed') return null;
  if (!visible) return null;
  const writeTyped = async (): Promise<void> => {
    if (refusal !== undefined) {
      runtime.daemons.nameSettled(daemon);
      return;
    }
    const parsed = MachineNameSchema.safeParse(typed.current ?? chosen?.name ?? daemonTitle(paired));
    if (!parsed.success) {
      setProblem(parsed.error.issues[0]?.message ?? 'That name cannot be used.');
      throw new Error('Fix the machine name above, then press Next.');
    }
    setProblem(undefined);
    let etag: string;
    try {
      etag = (await readHostFile(client)).etag;
    } catch (cause) {
      throw new Error(`This machine's current name could not be read: ${sentenceOf(cause)}`);
    }
    try {
      await writeMachineName(client, parsed.data, etag);
    } catch (cause) {
      setRefusal(sentenceOf(cause));
      throw new Error('This device may not name this machine. Press Next to keep its host name.');
    }
    runtime.daemons.learnMachine(daemon, parsed.data);
    runtime.daemons.nameSettled(daemon);
  };
  // One save at a time on a flow page: Next and Enter in the field are the same act, so the second asks for the first's
  // result instead of writing the name again.
  footerSave.current = (): Promise<void> => {
    pending.current ??= writeTyped().finally(() => {
      pending.current = null;
    });
    return pending.current;
  };
  /** Enter in the field on a flow page: the same guarded save as Next, then the answer is given (ignored while one runs). */
  const submitFromFlow = (name: string): void => {
    if (pending.current !== null) return;
    typed.current = name;
    setBusy(true);
    footerSave.current().then(settle, (cause: unknown) => {
      setProblem(cause instanceof Error ? cause.message : sentenceOf(cause));
      setBusy(false);
    });
  };
  const save = async (typed: string): Promise<void> => {
    const parsed = MachineNameSchema.safeParse(typed);
    if (!parsed.success) {
      setProblem(parsed.error.issues[0]?.message ?? 'That name cannot be used.');
      return;
    }
    setProblem(undefined);
    setBusy(true);
    // The revision is read now, never kept from an earlier look: a read that failed before must not poison this save.
    let etag: string;
    try {
      etag = (await readHostFile(client)).etag;
    } catch (cause) {
      setBusy(false);
      setProblem(`This machine's current name could not be read: ${sentenceOf(cause)}`);
      return;
    }
    try {
      await writeMachineName(client, parsed.data, etag);
      runtime.daemons.learnMachine(daemon, parsed.data);
      settle();
    } catch (cause) {
      setBusy(false);
      setRefusal(sentenceOf(cause));
    }
  };
  return (
    <NameThisMachineView
      initial={chosen?.name ?? daemonTitle(paired)}
      busy={busy}
      {...(refusal === undefined ? {} : { refusal })}
      {...(problem === undefined && chosen?.problem === undefined ? {} : { problem: problem ?? chosen?.problem })}
      onSave={name => (commit === undefined ? void save(name) : submitFromFlow(name))}
      onSkip={settle}
      onValue={value => {
        typed.current = value;
      }}
      {...(commit === undefined ? {} : { footerAnswers: true })}
      {...(heading === undefined ? {} : { heading })}
    />
  );
}
