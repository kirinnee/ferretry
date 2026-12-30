/**
 * "Let the Warden watch your ferrets?" — the Warden's first-run page, drawn in the setup rail (Advanced) and, for a machine set
 * up before, as the one quiet offer (`offer`: no step host, its own buttons). Three stacked cards (the shell's ChoiceCards),
 * each with one line of what it is FOR; the full one is marked "Recommended" and nothing that costs money is picked for the
 * person. Under the cards, for the cards that need them:
 *   - the Jev key, asked HERE whether Voice is on or off (`JevKeyField`: masked, to the secret store only, never a file);
 *   - the LLM Warden's account, small model and daily limit (`LlmSection`);
 *   - one plain line when the machine may hold the change for the owner (`heldLine`).
 * "Skip" is always there: the Warden goes on with rules. No dead end.
 *
 * Choosing writes nothing. The page registers what Next must SAVE (`step.commit`, contract rule 8): ONLY the keys the answer
 * owns (`patchFor`), and, when the Jev key is stored but not named in it, naming it IN THE SAME WRITE (`nameJevKey`). What the
 * kernel HOLDS for the owner is said once in the footer line. A Jev answer with no key asks ONCE, in the footer line, "Go on
 * without a Jev key?": Next again says yes. A person's answer (Save, Skip, No) is recorded in the machine's own record
 * (`setup-answer`): `warden.yaml` cannot say it, because the setup's default writes that file too.
 */
import { ChoiceList, StepDemo } from '@ferretry/app';
import { isStepUpRefusal } from '@ferretry/app/ui';
import type { StepHost } from '@ferretry/kernel/contract';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { WardenSetupAnswer } from '../../../contract/setup-answer.ts';
import type { PickerAccount } from '../../lib/account-picker.ts';
import type { JevStored } from '../../lib/jev-key.ts';
import type { SetupAnswerRead } from '../../lib/setup-answer.ts';
import type { WardenClient } from '../../lib/warden-client.ts';
import type { WardenConfig } from '../../wire.ts';
import { ActionButton, Button } from '../../ui.ts';
import { JevKeyField } from './jev-key-field.tsx';
import { LlmSection, MACHINE_DEFAULT, type LlmDraft, startingDraft, usableAccounts } from './llm-section.tsx';
import { WardenDemo } from './warden-demo.tsx';
import {
  choiceLine,
  UNREADABLE_FILE_LINE,
  UNREADABLE_SAVE_LINE,
  FILE_READABLE_AGAIN_LINE,
  USUAL_CAPS,
  choiceOf,
  choiceSpends,
  heldLine,
  parseDailyLimit,
  patchFor,
  WARDEN_CHOICES,
  type WardenChoice,
  type WardenFileRead,
  type WardenLlmPick,
  wardenFileExists,
} from './warden-step-model.ts';
import './warden-step.css';

/** What the page reads and writes, so a test hands its own: the Warden's routes, `warden.yaml` as written, the key, the accounts, the record. */
export interface WardenStepDeps {
  readonly client: WardenClient;
  readonly readFile: () => Promise<WardenFileRead>;
  /** Whether the Jev key is stored (and named), from the secret store: independent of Voice. */
  readonly readKey: (named: 'named' | 'not_named' | undefined) => Promise<JevStored>;
  /** Files the key in the secret store. The value is never kept. */
  readonly putKey: (value: string) => Promise<void>;
  /** Where to get a key, when the machine says. */
  readonly keyUrl?: string | undefined;
  /** This machine's runtimes, or `off`. */
  readonly readAccounts: () => Promise<readonly PickerAccount[] | 'off'>;
  readonly readAnswer: () => Promise<SetupAnswerRead | 'unreadable'>;
  readonly writeAnswer: (answer: WardenSetupAnswer) => Promise<void>;
  /** Whether a save that turns something on will ask this device for a passkey now (read when a paid choice is picked). Absent: nothing is said before the press. */
  readonly readPasskeyAsked?: (() => Promise<{ readonly asked: boolean; readonly seen: string }>) | undefined;
  /** How long a save may wait for the machine before the page says so and gives Next back (a passkey tap takes a while). Tests shorten it. */
  readonly saveWaitMs?: number | undefined;
  /** How soon a save that has not answered says what it may be waiting for. Tests shorten it. */
  readonly noticeMs?: number | undefined;
}

/** How soon, with no answer yet, the page says what the save may be waiting for. */
const WAIT_NOTICE_MS = 1_500;

/** What the frame's own status line says on the wait: the likeliest reason, short. */
const SAVE_BUSY = 'Waiting for the machine. If it asks for your passkey, confirm it there.';

/** Said at once when a save does not answer quickly: the likeliest reason, and the way out. Never a silent dark button. */
/** The one line on the page after a passkey was not given (Cancel, or no passkey): what is true now and what to press. */
const NOTHING_SAVED = 'Nothing is saved yet. Press Next to try again, or Skip for now.';

const PASSKEY_AHEAD =
  'Saving this may ask for your passkey. If this device has none, add one in Settings first, or press Skip for now.';

const SAVE_WAITING =
  'Waiting for the machine. If it asks for your passkey, confirm it there. A device with no passkey cannot confirm: press Skip for now, or add a passkey in Settings.';

/** How long Next waits for the machine's answer to a save before the page says it did not answer. */
const SAVE_WAIT_MS = 30_000;

/** What the page says when the save got no answer: never a silent dark button. Nothing is claimed saved. */
const SAVE_NO_ANSWER =
  'The machine did not answer in time, so nothing is confirmed saved. If it was waiting for your passkey, this device has none or it was not confirmed. Press Next to try again, or Skip for now.';

/** The save's answer, or a refusal with `SAVE_NO_ANSWER` when none comes in time (the write itself is not cancelled). */
const answeredWithin = <T,>(work: Promise<T>, ms: number): Promise<T> =>
  new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(SAVE_NO_ANSWER)), ms);
    work.then(
      value => {
        clearTimeout(timer);
        resolve(value);
      },
      cause => {
        clearTimeout(timer);
        reject(cause);
      },
    );
  });

export interface WardenStepPageProps {
  readonly deps: WardenStepDeps;
  readonly step?: StepHost | undefined;
  /** The one quiet offer: no step host; the page draws its own Save, Skip and No thanks, and calls `onClose` when it is over. */
  readonly offer?: { readonly onClose: () => void } | undefined;
}

const reasonOf = (cause: unknown): string => (cause instanceof Error ? cause.message : String(cause));

/** What Next says, once, when Jev is picked and no key is saved: the answer to it is Next again (or Skip). */
const NO_KEY_QUESTION =
  'No Jev key yet. Press Next again to save what you chose: Jev stays off until a key is there. Or paste a key above, or press Skip.';
const NO_KEY_QUESTION_OFFER =
  'No Jev key yet. Press Save again to save what you chose: Jev stays off until a key is there. Or paste a key above, or choose Rules only.';

/** What the page says when the machine wants a passkey for the save (the shell's own words for a step-up). */
const STEP_UP_LINE =
  'Part of this page needs you to confirm it’s you. If this device has no passkey, add one in Settings, or press Skip for now.';
const STEP_UP_PRESS = 'Confirm it’s you';

/** What Next says, once, when the kernel held the save for the owner: the next Next goes on (the write is not repeated). */
const heldNotice = (held: readonly string[]): string =>
  `Waiting for your approval: ${held.join(' ')} Press Next to go on.`;

interface Loaded {
  readonly config: WardenConfig;
  /** The file cannot be read: the numbers in `config.caps` are the machine's fail-closed ones, not a price. */
  readonly unreadable: boolean;
  readonly fresh: boolean;
  readonly accounts: readonly PickerAccount[] | 'off';
}

export function WardenStepPage({ deps, step, offer }: WardenStepPageProps) {
  const [choice, setChoice] = useState<WardenChoice | null>(null);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [stored, setStored] = useState<JevStored>('unknown');
  const [llm, setLlm] = useState<LlmDraft>({ agent: null, model: '', limit: '2' });
  const [failed, setFailed] = useState<string | null>(null);
  const [line, setLine] = useState<string | null>(null);
  const [stepUp, setStepUp] = useState(false);
  const commit = useRef<(() => Promise<void>) | null>(null);
  const inflight = useRef<Promise<void> | null>(null);
  const [saving, setSaving] = useState(false);
  const [skipAsked, setSkipAsked] = useState(false);
  const [waiting, setWaiting] = useState<string | null>(null);
  const [passkeyAsked, setPasskeyAsked] = useState(false);
  const [passkeySeen, setPasskeySeen] = useState<string | null>(null);
  const [confirmError, setConfirmError] = useState<string | null>(null);
  /** A press was refused: the frame's note stands over the end of the page, so the page keeps room under its last button. */
  const [refused, setRefused] = useState(false);
  const asked = useRef(false);
  const heldSaid = useRef(false);
  /** Whether the person pressed Skip: the answer recorded is then `skipped`. */
  const skipping = useRef(false);
  /**
   * The save in flight can be taken back BEFORE it is sent: Skip and No thanks abort it. The request a passkey holds is the same request
   * when the passkey comes, so a late yes after an abort sends nothing. Leaving the page aborts nothing: a Save is a Save.
   */
  const sendAbort = useRef<AbortController | null>(null);

  const load = useCallback(async (): Promise<void> => {
    setFailed(null);
    try {
      const [file, view, accounts, answer] = await Promise.all([
        deps.readFile(),
        deps.client.config(),
        deps.readAccounts().catch((): 'off' => 'off'),
        deps.readAnswer(),
      ]);
      // In the setup rail, a person who answered before is not asked again. (The offer is only mounted when nobody did.)
      if (offer === undefined && (answer === 'saved' || answer === 'skipped' || answer === 'declined')) {
        step?.skip('already-set');
        return;
      }
      setLoaded({
        config: view.config,
        unreadable: view.unreadable === true,
        fresh: !wardenFileExists(file),
        accounts,
      });
      setStored(await deps.readKey(view.jevKey));
      setChoice(choiceOf(view.config));
      setLlm(
        startingDraft(
          accounts === 'off' ? [] : accounts,
          (view.unreadable === true ? USUAL_CAPS : view.config.caps).investigationUsdPerDay,
          view.config.accounts,
          view.config.layers.llm,
        ),
      );
      step?.ready();
    } catch (cause) {
      setFailed(reasonOf(cause));
      // What could not be read is not set: the save says so, and the step is left for later.
      step?.commit(() => Promise.reject(new Error(reasonOf(cause))));
      step?.ready();
    }
  }, [deps, step, offer]);

  // A paid choice turns something on, which is a loosening: say BEFORE the press that the passkey will be asked for, never after a dark button.
  const readAhead = deps.readPasskeyAsked;
  useEffect(() => {
    if (choice === null || !choiceSpends(choice) || readAhead === undefined) return;
    let live = true;
    void readAhead().then(
      ahead => {
        if (!live) return;
        setPasskeyAsked(ahead.asked);
        setPasskeySeen(ahead.seen);
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [choice, readAhead]);

  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void load();
  }, [load]);

  /** The key the person saves: filed, then read again, so the row and the next save know it is there. */
  const saveKey = useCallback(
    async (value: string): Promise<void> => {
      await deps.putKey(value);
      const view = await deps.client.config();
      setStored(await deps.readKey(view.jevKey));
      asked.current = false;
      setLine(null);
    },
    [deps],
  );

  // What Next (or the offer's Save) writes follows the pick.
  useEffect(() => {
    if (choice === null || loaded === null) return;
    const said = (view: { readonly held?: readonly string[] | undefined }): void => {
      if (view.held === undefined || view.held.length === 0) return;
      heldSaid.current = true;
      throw new Error(heldNotice(view.held));
    };
    const save = async (signal: AbortSignal): Promise<void> => {
      if (heldSaid.current) return;
      const answer: WardenSetupAnswer = skipping.current ? 'skipped' : 'saved';
      // Asked fresh at the press for the free card as well: the file may have broken while the page was open.
      const fresh = await deps.client.config();
      const unreadable = loaded.unreadable || fresh.unreadable === true;
      // Skip is never a dead end: a file that broke meanwhile gets the record alone, never a write.
      if (skipping.current && unreadable) {
        await deps.writeAnswer('skipped').catch(() => undefined);
        return;
      }
      // The file was fixed since the page loaded: the numbers on this page are the machine's shut ones, so nothing is sent with them.
      // The page is read anew and the person looks at their own limits, then presses Next again.
      if (loaded.unreadable && fresh.unreadable !== true) {
        // Said on the page itself too: the page is drawn anew (the pick is gone) and the frame's note is redrawn with it.
        setLine(FILE_READABLE_AGAIN_LINE);
        void load();
        throw new Error(FILE_READABLE_AGAIN_LINE);
      }
      let pick: WardenLlmPick | undefined;
      if (choice === 'llm') {
        const account = usableAccounts(loaded.accounts === 'off' ? [] : loaded.accounts).find(
          candidate => candidate.wrapper === llm.agent,
        );
        const limit = parseDailyLimit(llm.limit);
        // The account the machine already names stands even when it cannot run now: it is kept, never swapped.
        const kept = llm.agent !== null && loaded.config.accounts[0]?.agent === llm.agent;
        const byDefault = llm.agent === MACHINE_DEFAULT;
        if (account === undefined && !kept && !byDefault)
          throw new Error(
            loaded.fresh
              ? 'There is no account to investigate with. Press Skip to go on with rules.'
              : 'There is no account to investigate with. Press Skip to leave things as they are.',
          );
        if (!limit.ok) throw new Error(limit.why);
        pick = {
          agent: byDefault ? undefined : (account?.wrapper ?? (llm.agent as string)),
          ...(llm.model === '' ? {} : { model: llm.model }),
          dailyUsd: limit.usd,
        };
      }
      let nameKey = false;
      if (choiceSpends(choice)) {
        // The key is read fresh: it may have been saved in the row since the page loaded.
        const view = await deps.client.config();
        const key = await deps.readKey(view.jevKey);
        if (key === 'missing' && !asked.current) {
          asked.current = true;
          throw new Error(offer === undefined ? NO_KEY_QUESTION : NO_KEY_QUESTION_OFFER);
        }
        nameKey = key === 'not_named';
      }
      const patch = patchFor(choice, { base: loaded.config, fresh: loaded.fresh, llm: pick });
      // A page opened and saved untouched writes nothing new: no change and no key to name is no request.
      const nothing = Object.keys(patch).length === 0 && !nameKey;
      // A file the machine cannot read is never written over by a setup page: what the owner wrote in it stays as it is.
      if (unreadable && !nothing) throw new Error(UNREADABLE_SAVE_LINE);
      // The person said no while the key was being read: nothing is sent, so no passkey is asked for what they skipped.
      if (signal.aborted) return;
      const result = nothing ? {} : await deps.client.updateConfig(patch, { nameJevKey: nameKey, signal });
      // And no "saved" replaces a "skipped" that came while the write was held.
      if (signal.aborted) return;
      // The person's answer is the machine's record; a record that could not be written costs only a second offer.
      await deps.writeAnswer(answer).catch(() => undefined);
      said(result);
    };
    const attempt = async (signal: AbortSignal): Promise<void> => {
      setRefused(false);
      try {
        await save(signal);
        setStepUp(false);
      } catch (cause) {
        // A save the person skipped ends quietly: it is not an error to show on the page they have left.
        if (signal.aborted) return;
        setRefused(true);
        if (!isStepUpRefusal(cause)) throw cause;
        // Said on the page itself, not only in the thrown text: a person who pressed Cancel in the passkey dialog must read why nothing was saved.
        setLine(NOTHING_SAVED);
        setStepUp(true);
        throw new Error(STEP_UP_LINE);
      }
    };
    const registered = (): Promise<void> => {
      if (inflight.current !== null) return inflight.current;
      setSaving(true);
      // The controller belongs to the ATTEMPT, not to the wait: a write that waits for a passkey past the 30 s is still the same request,
      // so a new press ends the old attempt first, and Skip or No thanks can still end it.
      sendAbort.current?.abort();
      const controller = new AbortController();
      sendAbort.current = controller;
      const attempted = attempt(controller.signal);
      const ended = (): void => {
        if (sendAbort.current === controller) sendAbort.current = null;
      };
      attempted.then(ended, ended);
      const run = answeredWithin(attempted, deps.saveWaitMs ?? SAVE_WAIT_MS);
      inflight.current = run;
      // No answer yet: say what it may be waiting for, and show the wait on Next.
      let noticed = false;
      const notice = setTimeout(() => {
        noticed = true;
        setWaiting(SAVE_WAITING);
        step?.busy(SAVE_BUSY);
      }, deps.noticeMs ?? WAIT_NOTICE_MS);
      const clear = (): void => {
        clearTimeout(notice);
        if (noticed) {
          setWaiting(null);
          step?.busy(null);
        }
        if (inflight.current === run) inflight.current = null;
        setSaving(false);
      };
      run.then(clear, clear);
      return run;
    };
    commit.current = registered;
    step?.commit(registered);
  }, [choice, loaded, llm, deps, step, offer, load]);

  /** The person's own press of Next (the offer's Save): the same registered save, then on. */
  const confirm = useCallback(async (): Promise<void> => {
    const run = commit.current;
    if (run === null || inflight.current !== null) return;
    setConfirmError(null);
    step?.busy('Saving…');
    try {
      await run();
    } catch (cause) {
      const said = reasonOf(cause);
      if (said === STEP_UP_LINE) setConfirmError(null);
      else {
        setConfirmError(said);
        setLine(said);
      }
      step?.busy(null);
      return;
    }
    step?.busy(null);
    step?.done();
    step?.next();
    offer?.onClose();
  }, [step, offer]);

  /**
   * Skip: recorded as skipped, and never a dead end, whatever is missing or still open. On a machine WITH a `warden.yaml` it writes the
   * record alone (what the file says stays); only without a file are the rules written. A save that is still open is not waited for
   * (it may be waiting for a passkey): it is ABORTED, so what it had not yet sent is never sent, and nothing is written back.
   */
  const skip = useCallback((): void => {
    skipping.current = true;
    heldSaid.current = false;
    asked.current = true;
    // A save that is still open (waiting for a passkey, in or past the 30 s) is ended, never waited for, and Skip then does what it does
    // everywhere: a machine with a file keeps it (the record alone), a machine without one gets the rules, by a request of its own.
    const open = inflight.current !== null || sendAbort.current !== null;
    sendAbort.current?.abort();
    inflight.current = null;
    if (open) {
      step?.busy(null);
      setWaiting(null);
    }
    if (loaded !== null && !loaded.fresh) {
      void (async () => {
        await deps.writeAnswer('skipped').catch(() => undefined);
        step?.done();
        step?.next();
        offer?.onClose();
      })();
      return;
    }
    setChoice('rules');
    setSkipAsked(true);
  }, [deps, step, offer, loaded]);
  // The save follows the pick: it is registered by the effect above in the SAME render this one runs in, so the press goes on from here, never on a timer.
  useEffect(() => {
    if (!skipAsked || choice !== 'rules' || loaded === null) return;
    setSkipAsked(false);
    void confirm();
  }, [skipAsked, choice, loaded, confirm]);

  const decline = useCallback(async (): Promise<void> => {
    sendAbort.current?.abort();
    await deps.writeAnswer('declined').catch(() => undefined);
    offer?.onClose();
  }, [deps, offer]);

  if (failed !== null)
    return (
      <div className="wd-step" data-onboarding-step="warden.warden">
        <p role="alert" className="wd-step__line">
          {failed}
        </p>
        <div className="wd-step__note">
          <ActionButton onAction={load} busyLabel="Reading…">
            Try again
          </ActionButton>
        </div>
      </div>
    );
  if (choice === null || loaded === null) return null;

  const dailyUsd = (() => {
    const parsed = parseDailyLimit(llm.limit);
    return parsed.ok ? parsed.usd : undefined;
  })();
  const held = heldLine(choice, loaded.fresh ? undefined : loaded.config, dailyUsd);

  return (
    <div className="wd-step" data-onboarding-step="warden.warden">
      <ChoiceList
        label="How the Warden helps"
        mode="one"
        groups={[
          {
            id: 'warden',
            label: 'How the Warden helps',
            options: WARDEN_CHOICES.map(copy => ({
              id: copy.id,
              title: copy.title,
              value: choiceLine(copy, loaded.unreadable ? USUAL_CAPS : loaded.config.caps),
              ...(copy.recommended === true ? { badge: 'Recommended' } : {}),
            })),
          },
        ]}
        value={choice}
        onChange={next => {
          // A new pick starts the key question over.
          asked.current = false;
          heldSaid.current = false;
          skipping.current = false;
          setStepUp(false);
          setConfirmError(null);
          setLine(null);
          setChoice(next as WardenChoice);
        }}
      />
      {offer === undefined ? (
        <StepDemo>
          <WardenDemo key={choice} choice={choice} />
        </StepDemo>
      ) : null}
      {choiceSpends(choice) ? <JevKeyField stored={stored} keyUrl={deps.keyUrl} onSave={saveKey} /> : null}
      {choice === 'llm' ? (
        <LlmSection
          accounts={loaded.accounts}
          draft={llm}
          onChange={setLlm}
          keeps={!loaded.fresh}
          offerDefault={loaded.config.layers.llm && loaded.config.accounts.length === 0}
        />
      ) : null}
      {!loaded.fresh && !loaded.config.enabled ? (
        <p className="wd-step__line" data-warden-off="">
          The Warden is switched off on this machine. Saving here turns it on.
        </p>
      ) : null}
      {held === undefined ? null : (
        <p className="wd-step__line" data-warden-held="">
          {held}
        </p>
      )}
      {loaded.unreadable ? (
        <p role="status" className="wd-step__line" data-tone="warn" data-warden-unreadable="">
          {UNREADABLE_FILE_LINE}
        </p>
      ) : null}
      {passkeySeen === null ? null : <span hidden data-warden-grants={passkeySeen} />}
      {passkeyAsked && choiceSpends(choice) && !loaded.unreadable ? (
        <p role="status" className="wd-step__line" data-warden-passkey-ahead="">
          {PASSKEY_AHEAD}
        </p>
      ) : null}
      {waiting === null ? null : (
        <p role="status" className="wd-step__line" data-warden-waiting="">
          {waiting}
        </p>
      )}
      {line === null ? null : (
        <p role="alert" className="wd-step__line">
          {line}
        </p>
      )}
      {stepUp ? (
        <div className="wd-step__note" data-warden-unlock="">
          <Button variant="primary" busy={saving} busyLabel="Saving…" onClick={() => void confirm()}>
            {STEP_UP_PRESS}
          </Button>
          {confirmError === null ? null : (
            <p role="alert" className="wd-step__line">
              {confirmError}
            </p>
          )}
        </div>
      ) : null}
      {offer !== undefined ? (
        <div className="wd-step__note" data-warden-actions="">
          <Button variant="primary" busy={saving} busyLabel="Saving…" onClick={() => void confirm()}>
            Save
          </Button>
          <ActionButton variant="quiet" onAction={decline} busyLabel="Saving…">
            No thanks
          </ActionButton>
        </div>
      ) : choiceSpends(choice) ? (
        <div className="wd-step__note" data-warden-actions="">
          <Button variant="quiet" onClick={skip}>
            {loaded.fresh ? 'Skip: rules only' : 'Skip: change nothing'}
          </Button>
        </div>
      ) : null}
      <div className="wd-step__room" aria-hidden="true" data-warden-room="" data-refused={refused ? '' : undefined} />
    </div>
  );
}
