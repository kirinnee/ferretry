/**
 * THE SETUP FLOW'S ANSWER LANES: how each answer of a run is recorded, kept and tried again. `use-setup-flow.ts` owns the run (where it
 * stands, its pages, its moves) and hands the answers to this hook; nothing here moves the person.
 *
 * - A daemon step is recorded on the machine, ONE write at a time per step: while one is in flight a newer intent replaces any queued
 *   one, so the machine (which applies answers in arrival order) always ends on the latest intent and a retry sends only that.
 * - A client step is recorded on the device ledger (done) or the device's later list (later).
 * - A failed record never holds the person on a page: it is kept per step until it is saved (`failed`), and the end page says which.
 * - When the machine is back after it was away (`returns`), what it did not take is sent again by itself, each answer at most twice: the
 *   first send may still go out on the connection that died. A "later" or "skipped" goes out only when the machine has no answer to
 *   that step meanwhile: another device may have finished it, and nobody pressed anything here. While the machine is locked nothing goes
 *   out: a passkey prompt answered with "Not now" must not come back by itself.
 * - A default whose own save failed was left for later by this run and not by the person (`left`). Its record alone would say "later" of a
 *   thing nobody put off, so it is never what is sent again: the save itself is run once more (`redo`), by itself when the machine is back.
 * - `applied` lists the defaulted steps whose registered save really ran in this run and that nobody has taken over since.
 * - WHAT A PAGE DRAWS COMES FROM STATE (`answered`, `unheard`), never from the refs beside it. A ref is changed without telling React:
 *   a draw it causes nothing for may still read it, React then throws that draw away as "nothing changed" but keeps the dependencies
 *   its effects were given, and an effect that waited for the change never runs. The first setup stood on "Opening your ferret…" for
 *   good that way: nothing was left to settle, and the effect that goes to the ferret had already been counted as run.
 */
import { endpointsClient, type PluginClient } from '@ferretry/kernel/manifest';
import { useCallback, useEffect, useRef, useState } from 'react';
import { isUnknownStep, OnboardingEndpoints, type StepState } from '../../../contract/index.ts';
import { type FlowStep, type LedgerStorage, recordClientStep } from '../../lib/index.ts';
import type { Instant } from '@ferretry/std';
import { rememberLater } from './client-later.ts';
import type { Settled } from './defaults-host.tsx';
import { lastAnswerWins, mayRecord } from './flow-model.ts';
import { changeAuthorityOf, GRANTS_ROUTE } from '@ferretry/app/ui';
import { nowSaved } from './not-saved.ts';
import { forgetProjectDraft, PROJECT_SETUP_STEP } from './project-resume.ts';

/** The first read after a return may still go out on the old connection: the second one waits this long. */
const AGAIN_MS = 1_000;

/** An answer the machine did not take: shown with Try again, and the page itself is long gone. */
export interface Unsaved {
  readonly step: FlowStep;
  readonly state: Exclude<StepState, 'pending'>;
}

type HowAnswered = 'done' | 'later' | 'skipped' | 'found';

/** One step's daemon answers: at most one in flight, and the newest intent waits as the only queued one. */
interface AnswerLane {
  inFlight: boolean;
  queued: Exclude<StepState, 'pending'> | undefined;
}

/** What the answers read from the flow's surroundings, when they need it. */
interface AnswerEnv {
  readonly current: { readonly storage: () => LedgerStorage | undefined; readonly now: () => Instant };
}

/** How often one answer is sent by itself after one return of the machine. */
const SENDS_PER_RETURN = 2;

export function useAnswers(
  client: PluginClient,
  target: string | undefined,
  env: AnswerEnv,
  machine: { readonly returns: number; readonly open: boolean },
) {
  const { returns, open } = machine;
  const [failed, setFailed] = useState<Readonly<Record<string, Unsaved>>>({});
  /** Each step's answer lane (one write in flight; a newer intent replaces the queued one). Replaced on every read. */
  const lanes = useRef(new Map<string, AnswerLane>());
  /** How each machine step ended during this run, for the closing summary. */
  const [outcomes, setOutcomes] = useState<Readonly<Record<string, StepState>>>({});
  /** The defaults this run left for later because their save failed. */
  const [left, setLeft] = useState<ReadonlyMap<string, FlowStep>>(new Map());
  /** Try again was pressed for them: they run as soon as no other default is still running (use-setup-flow.ts, `redoing`). */
  const [pressed, setPressed] = useState(false);
  // Nothing left to run (a save landed late, or the person took the row over): the press is answered.
  useEffect(() => {
    if (left.size === 0) setPressed(false);
  }, [left]);
  /** The defaulted steps whose registered save really ran and resolved in this run, and that nobody has taken over since. */
  const [applied, setApplied] = useState<ReadonlySet<string>>(new Set());
  /** How each page was answered during this run (so Next after a `done()` records nothing twice, and Later may become done). */
  const answeredNow = useRef(new Map<string, HowAnswered>());
  /** The keys of `answeredNow`, for drawing (see the header). */
  const [answered, setAnswered] = useState<ReadonlySet<string>>(new Set());
  /** The machine steps whose record was sent and not answered yet, for drawing. */
  const [unheard, setUnheard] = useState<ReadonlyMap<string, FlowStep>>(new Map());

  /** How a page was answered in this run, if it was. */
  const answeredOf = useCallback((key: string): HowAnswered | undefined => answeredNow.current.get(key), []);
  /** Every page answered in this run. */
  const answeredKeys = useCallback((): IterableIterator<string> => answeredNow.current.keys(), []);
  /** A new read of the steps starts the answers afresh. */
  const reset = useCallback((): void => {
    answeredNow.current = new Map();
    lanes.current = new Map();
    setAnswered(new Set());
    setUnheard(new Map());
    setFailed({});
    setOutcomes({});
    setLeft(new Map());
    setPressed(false);
  }, []);

  /**
   * Sends one daemon answer for a step: one write in flight per step, and a newer intent replaces any queued one, so the
   * machine always ends on the latest intent whatever order replies come back in. A newer intent also withdraws the step's
   * old failure (it is no longer what the person wants), so Try again can only ever resend the latest answer.
   */
  const sendDaemon = useCallback(
    (step: FlowStep, state: Exclude<StepState, 'pending'>): void => {
      const mine = lanes.current;
      const lane = mine.get(step.key) ?? { inFlight: false, queued: undefined };
      mine.set(step.key, lane);
      lane.queued = state;
      setFailed(known =>
        step.key in known ? Object.fromEntries(Object.entries(known).filter(([key]) => key !== step.key)) : known,
      );
      setUnheard(known => new Map(known).set(step.key, step));
      if (lane.inFlight) return;
      const pump = (): void => {
        const intent = lane.queued;
        if (intent === undefined) {
          lane.inFlight = false;
          setUnheard(known => {
            const left = new Map(known);
            left.delete(step.key);
            return left;
          });
          return;
        }
        lane.queued = undefined;
        lane.inFlight = true;
        void endpointsClient(OnboardingEndpoints, client)
          .answer({ params: { plugin: step.plugin, stepId: step.id }, body: { state: intent } })
          // A step the daemon no longer knows (its plugin was turned off meanwhile) is as answered as it will ever be.
          .catch((error: unknown) => (isUnknownStep(error) ? undefined : Promise.reject(error)))
          .then(
            () => {
              if (mine !== lanes.current || lane.queued !== undefined) return;
              setOutcomes(known => ({ ...known, [step.key]: intent }));
              // The page may be gone by now: what it said was not saved is taken back.
              if (target !== undefined && intent !== 'later') nowSaved(target, step.key);
            },
            () => {
              if (mine !== lanes.current) return;
              if (lane.queued === undefined) setFailed(known => ({ ...known, [step.key]: { step, state: intent } }));
            },
          )
          .finally(() => {
            if (mine === lanes.current) pump();
            else lane.inFlight = false;
          });
      };
      pump();
    },
    [client, target],
  );

  const record = useCallback(
    (step: FlowStep, how: HowAnswered): void => {
      if (target === undefined) return;
      if (step.phase === 'daemon') {
        sendDaemon(step, how);
        return;
      }
      const daemon = step.appliesTo[0]?.daemon ?? target;
      if (how === 'later') {
        rememberLater(env.current.storage(), step.key, env.current.now());
        if (step.key === PROJECT_SETUP_STEP) forgetProjectDraft(env.current.storage(), target);
      } else if (how === 'done' || how === 'found') {
        recordClientStep(env.current.storage(), step.plugin, step.id, daemon, env.current.now());
      }
      // Answered, or not needed on this device: nothing is left to say of it.
      if (how !== 'later') nowSaved(target, step.key);
      // This device's own answers reach the closing summary from here (a machine step's come back from the machine).
      setOutcomes(known => ({ ...known, [step.key]: how }));
    },
    [env, sendDaemon, target],
  );

  /** Writes one answer unless mayRecord says no (a repeat; a final answer stands, a later one may be replaced). */
  const answer = useCallback(
    (step: FlowStep, how: HowAnswered): void => {
      const before = answeredNow.current.get(step.key);
      if (!mayRecord(step.key, before, how)) return;
      answeredNow.current.set(step.key, how);
      setAnswered(known => new Set(known).add(step.key));
      record(step, how);
    },
    [record],
  );
  /** Takes the defaults this run left for later back, as if they had not ended: the closing page then runs their saves anew. */
  const redo = useCallback((): void => {
    const keys = new Set([...left.keys()].filter(key => !unheard.has(key)));
    const others = <T>(known: Readonly<Record<string, T>>): Readonly<Record<string, T>> =>
      Object.fromEntries(Object.entries(known).filter(([key]) => !keys.has(key)));
    for (const key of keys) answeredNow.current.delete(key);
    setAnswered(known => new Set([...known].filter(key => !keys.has(key))));
    setLeft(known => new Map([...known].filter(([key]) => !keys.has(key))));
    setFailed(others);
    setOutcomes(others);
    setPressed(false);
  }, [left, unheard]);
  const retrySave = useCallback((): void => {
    for (const unsaved of Object.values(failed)) if (!left.has(unsaved.step.key)) record(unsaved.step, unsaved.state);
    if (left.size > 0) setPressed(true);
  }, [failed, left, record]);
  const failedNow = useRef(failed);
  failedNow.current = failed;
  /** The return the sends are counted for, and each step's sends since. */
  const sends = useRef({ returns: 0, of: new Map<string, number>() });
  /**
   * Whether a change nobody pressed for may go out now without a passkey prompt. The read is quiet: on a machine that locked itself
   * meanwhile it waits for the unlock without a prompt, before this page knows of the lock. Where every act asks for a passkey, or the
   * read fails, nothing goes out and it all stays named, with Try all again.
   */
  const maySend = useCallback(async (): Promise<boolean> => {
    const grants = async () => await client.call(GRANTS_ROUTE, { quiet: true });
    const may = await grants()
      .catch(async () => {
        await new Promise(resolve => setTimeout(resolve, AGAIN_MS));
        return await grants();
      })
      .catch(() => undefined);
    return changeAuthorityOf(may).kind === 'open';
  }, [client]);
  const sendAgain = useCallback(
    async (due: readonly (readonly [string, Unsaved])[]): Promise<void> => {
      // Where the last answer wins, a later over this run's own done is meant.
      const passes = ({ step, state }: Unsaved): boolean =>
        (state === 'later' || state === 'skipped') && !lastAnswerWins(step.key);
      if (!(await maySend())) return;
      const read = async () => await endpointsClient(OnboardingEndpoints, client).view({ quiet: true });
      const view = due.some(([, unsaved]) => passes(unsaved))
        ? await read()
            .catch(read)
            .catch(() => undefined)
        : undefined;
      for (const [key, unsaved] of due) {
        // Answered anew meanwhile, or the run began again: the newer intent stands.
        if (failedNow.current[key] !== unsaved) continue;
        if (!passes(unsaved)) {
          record(unsaved.step, unsaved.state);
          continue;
        }
        // What the machine has could not be read: it stays named, with Try again.
        if (view === undefined) continue;
        const has = view.steps.find(step => `${step.plugin}.${step.id}` === key)?.state;
        if (has !== 'done' && has !== 'found') {
          record(unsaved.step, unsaved.state);
          continue;
        }
        setFailed(known => Object.fromEntries(Object.entries(known).filter(([other]) => other !== key)));
        setOutcomes(known => ({ ...known, [key]: has }));
        if (target !== undefined) nowSaved(target, key);
      }
    },
    [client, maySend, record, target],
  );
  useEffect(() => {
    if (returns === 0 || !open) return;
    if (sends.current.returns !== returns) sends.current = { returns, of: new Map() };
    const { of } = sends.current;
    const due = Object.entries(failed).filter(([key]) => !left.has(key) && (of.get(key) ?? 0) < SENDS_PER_RETURN);
    if (due.length === 0) return;
    for (const [key] of due) of.set(key, (of.get(key) ?? 0) + 1);
    void sendAgain(due);
  }, [failed, left, open, returns, sendAgain]);
  const settled = useCallback(
    (step: FlowStep, how: Settled, wrote: boolean): void => {
      // Left for later and landed after all counts as the first: it was this run's save.
      const before = answeredNow.current.get(step.key);
      const first = before === undefined || before === 'later';
      answer(step, how);
      setLeft(known => {
        const next = new Map(known);
        // Only when that is what stands: a save that landed late is not undone by a second one that was refused.
        if (answeredNow.current.get(step.key) === 'later') next.set(step.key, step);
        else next.delete(step.key);
        return next;
      });
      if (first && how === 'done' && wrote) setApplied(known => new Set(known).add(step.key));
    },
    [answer],
  );
  /** The person pressed Change on a default's row: it is theirs now, so the row stops claiming this run applied it. */
  const tookOver = useCallback((key: string): void => {
    setLeft(known => new Map([...known].filter(([other]) => other !== key)));
    setApplied(known => {
      if (!known.has(key)) return known;
      const left = new Set(known);
      left.delete(key);
      return left;
    });
  }, []);

  return {
    failed,
    outcomes,
    applied,
    answered,
    unheard,
    left,
    pressed,
    redo,
    maySend,
    answeredOf,
    answeredKeys,
    sendDaemon,
    answer,
    settled,
    tookOver,
    retrySave,
    reset,
  };
}
