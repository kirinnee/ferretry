/**
 * A login's spend budget, edited (docs/budgets.md): four dollar fields — daily and weekly, a trigger
 * and a hard limit each — that start from the budget IN EFFECT (never the text on disk) and are saved as that ONE login's
 * entry through Usage's own route (`PATCH /v1/usage/budget`), exactly as `fy login budget` saves it. So the file's rules
 * hold unchanged: adding or lowering a limit applies at once; raising or removing one is HELD, the tighter budget stays in
 * effect (the field goes back to it, and the waiting value stands beside the field), and it is confirmed here — with this
 * device's passkey when the daemon asks for one, which the shell's client raises without this panel seeing it. A change that
 * waits for ANOTHER login is neither put into effect nor discarded by the save; one that waits for THIS login is replaced
 * by it, which the panel says before the press and the answer says after.
 *
 * The first budget saved from here also sends `usage.yaml`'s `timeZone`, from the zone this device reports, as its OWN
 * second call. Like any zone change it is held for the owner: a zone can move a day boundary, so a first one set
 * unconfirmed could reset a day already over budget.
 */

import { SettingGroup, SettingRow, SettingSaveBar } from '@ferretry/app';
import { Button } from '@ferretry/app/ui';
import { FILE_PROBLEM_WORDS, replacedWaitingWords, savedBesideWaitingWords } from '@ferretry/kernel/contract';
import type { LoginBudget } from '@ferretry/plugin-logins/contract';
import { useCallback, useEffect, useRef, useState } from 'react';
import { type LiveUsageClient, useConfigFileChanges } from '../../hooks/use-config-file-changes.ts';
import { saveBudgetTimeZone, saveLoginBudget } from '../../lib/budget-save-client.ts';
import {
  type BudgetDraft,
  type BudgetLimits,
  budgetChip,
  budgetDraftChanged,
  budgetInEffectView,
  budgetDraftProblem,
  budgetOfDraft,
  budgetZoneWords,
  DRAFT_KEYS,
  limitsDraft,
  KEEP_WAITING_WORDS,
  keepLabel,
  REPLACES_WAITING_WORDS,
  waitingLimitWords,
} from '../../lib/budget-model.ts';
import {
  type ConfigFileView,
  configErrorCode,
  confirmHeld,
  readConfigFile,
  reasonOf,
} from '../../lib/config-files-client.ts';
import { readLoginBudget, readMachineTimeZone } from '../../lib/usage-file.ts';
import { BudgetMeter } from './budget-meter.tsx';

/** The one file the budgets and their time zone live in (`config/usage.yaml`). */
const USAGE_FILE = 'usage.yaml';

/** One file a save wrote but the daemon held for the owner. */
interface HeldEdit {
  readonly path: string;
  readonly etag: string;
  readonly changes: readonly string[];
}

/** What the last save came to. `pending` is a raise, a removal or a zone change, waiting for the owner. */
type SaveState =
  | { readonly status: 'idle' }
  | { readonly status: 'saving' }
  | { readonly status: 'applied' }
  | { readonly status: 'pending'; readonly held: readonly HeldEdit[] }
  | { readonly status: 'invalid'; readonly sentence: string; readonly held: readonly HeldEdit[] }
  | { readonly status: 'conflict'; readonly held: readonly HeldEdit[]; readonly keep?: true }
  | { readonly status: 'failed'; readonly sentence: string; readonly held: readonly HeldEdit[] };

const IDLE: SaveState = { status: 'idle' };

/** What the daemon said about the rest of the file after a save: what still waits, what this save replaced, whether the file has a problem. */
interface SaveNotes {
  readonly waiting: readonly string[];
  readonly replaced: readonly string[];
  readonly problem: boolean;
  /** Why the time zone (the second call) was not saved, when the login's own budget was. */
  readonly zoneNotSaved?: string;
  /**
   * This save put the login's own budget into effect, so a zone that was not saved can say so. Only the save's own notes carry it:
   * once a frame resets the notes nothing is said about the budget again (it may have been held, confirmed or changed since).
   */
  readonly budgetInEffect?: true;
}

/** What the page knows of the file on disk: whether a change waits in it, and what it says for this login and for the zone. */
interface DiskView {
  readonly waiting: boolean;
  /** The file is on disk. When it is not and its removal waits, no button can take the removal out of the file: Keep is not offered. */
  readonly exists: boolean;
  /** The file does not check: its last good version stays in effect and nothing newer is. */
  readonly invalid: boolean;
  readonly draft: BudgetDraft | null;
  readonly zone: string | undefined | null;
}

/**
 * The files a save wrote and the daemon held, whatever came after: a save that wrote the zone (held) and then
 * failed on the login file still has the zone waiting, and it must stay in front of the owner here.
 */
const heldOf = (save: SaveState): readonly HeldEdit[] => ('held' in save ? save.held : []);

/** A budget write this app could never make well-formed was refused: the daemon says where. */
const refusedState = (cause: unknown, held: readonly HeldEdit[], keep = false): SaveState => {
  const code = configErrorCode(cause);
  if (code === 'config_invalid') return { status: 'invalid', sentence: reasonOf(cause), held };
  if (code === 'config_conflict') return { status: 'conflict', held, ...(keep ? { keep: true as const } : {}) };
  return { status: 'failed', sentence: reasonOf(cause), held };
};

const CONFLICT_WORDS =
  'The budgets file changed on the machine, so nothing was saved. What you typed is kept. Check what is in effect now, then press Save again.';

/** After a 409 on Keep nothing was typed, so the words name the button; once nothing waits any more there is no button to press. */
const keepConflictWords = (stillWaits: boolean): string =>
  `The budgets file changed on the machine, so nothing was saved. Check what is in effect now${
    stillWaits ? ', then press Keep again if you still want it' : ''
  }.`;

const FIELD_HINT = 'Dollars, above 0. Leave a field empty for no limit; the hard limit is never below the trigger.';

/**
 * One period's row: its name on the left, its two limits side by side as the control (Trigger, then Hard limit), the
 * way every other setting puts its control beside its label. On a phone the two fields wrap under the name.
 */
function BudgetPeriodRow({
  period,
  legend,
  hint,
  draft,
  waiting,
  now,
  disabled,
  onField,
}: {
  readonly period: 'daily' | 'weekly';
  readonly legend: string;
  readonly hint: string;
  readonly draft: BudgetDraft;
  /** The value that WAITS for the owner beside a field (empty string: no limit), by field; absent: nothing waits there. */
  readonly waiting: Readonly<Partial<Record<keyof BudgetDraft, string>>>;
  /** After a 409: the value NOW in effect beside a field whose typed value differs (empty string: no limit); absent otherwise. */
  readonly now: Readonly<Partial<Record<keyof BudgetDraft, string>>>;
  readonly disabled: boolean;
  readonly onField: (key: keyof BudgetDraft, value: string) => void;
}) {
  const fields: ReadonlyArray<readonly [keyof BudgetDraft, string]> =
    period === 'daily'
      ? [
          ['dailyTrigger', 'Trigger'],
          ['dailyHard', 'Hard limit'],
        ]
      : [
          ['weeklyTrigger', 'Trigger'],
          ['weeklyHard', 'Hard limit'],
        ];
  return (
    <SettingRow
      name={legend}
      hint={hint}
      wide
      dataAttributes={{ 'data-budget-period': period, 'data-usage-stack': '' }}
      control={() => (
        <span className="fy-usage-budget-fields">
          {fields.map(([key, label]) => (
            <label key={key} className="flex min-w-0 flex-col gap-1">
              <span className="text-meta text-muted">{label}</span>
              <input
                className="kt-input w-full min-w-0"
                type="text"
                inputMode="decimal"
                autoComplete="off"
                spellCheck={false}
                aria-label={`${legend} ${label}, in dollars`}
                placeholder="none"
                disabled={disabled}
                value={draft[key]}
                data-budget-input={key}
                onChange={event => onField(key, event.target.value)}
              />
              {now[key] === undefined ? null : (
                <span className="text-meta text-warn" data-budget-now={key}>
                  {now[key] === '' ? 'Now in effect: no limit' : `Now in effect: $${now[key]}`}
                </span>
              )}
              {waiting[key] === undefined ? null : (
                <span className="text-meta text-warn" data-budget-waiting={key}>
                  {waitingLimitWords(waiting[key] as string)}
                </span>
              )}
            </label>
          ))}
        </span>
      )}
    />
  );
}

/** What a Confirm press came to: idle, in flight, or the sentence that says why it did not land. */
type ConfirmState = 'idle' | 'busy' | { readonly failed: string };

/** The login a budget belongs to, as the editor needs it: its id, a name for it, and where its budget stands. */
export interface BudgetLogin {
  readonly id: string;
  readonly budget?: LoginBudget | undefined;
}

/** What is IN EFFECT for a login, as the daemon's view says (`GET /v1/usage/budgets`): never the meter's measurement. */
export interface BudgetInEffect {
  readonly limits: BudgetLimits | undefined;
  /** The zone `usage.yaml` names; `undefined` when it names none. */
  readonly timeZone: string | undefined;
  /** The etag of the text on disk these were read with: every save sends it. */
  readonly etag: string;
}

/** One login's budget editor (the Budgets tab lists one per login). */
export function BudgetEditor({
  credential,
  inEffect,
  label = 'Spend budget',
  machineName,
  online,
  client,
  onChanged,
  deviceTimeZone = Intl.DateTimeFormat().resolvedOptions().timeZone,
}: {
  readonly credential: BudgetLogin;
  /** The limits, zone and etag in effect: what the fields start from and what a save is built on. */
  readonly inEffect: BudgetInEffect;
  /** The group's heading: the login's name where the Budgets tab lists several. */
  readonly label?: string;
  readonly machineName: string;
  readonly online: boolean;
  /** This daemon's client; the file is read and written through it. */
  readonly client: LiveUsageClient;
  /** The machine's reads are made again after a save, so the meter shows what is in effect. */
  readonly onChanged: () => unknown;
  /* `onChanged` answers `false` when the read it made failed. */
  /** Supplied in tests; the zone this device reports, written to usage.yaml on a first save. */
  readonly deviceTimeZone?: string;
}) {
  // The fields the person typed in, by name: every other field is what is IN EFFECT now (it follows a change made elsewhere).
  const [draft, setDraft] = useState<Partial<BudgetDraft> | null>(null);
  const [save, setSave] = useState<SaveState>(IDLE);
  const [confirming, setConfirming] = useState<ConfirmState>('idle');
  const [notes, setNotes] = useState<SaveNotes | null>(null);
  /** After a 409: whether the read again is done, and whether it failed (then no old value is called current). */
  const [conflictRead, setConflictRead] = useState<{ readonly done: boolean; readonly failed: boolean } | null>(null);
  const [disk, setDisk] = useState<DiskView | null>(null);
  const budget = credential.budget;
  /** The etags of the files this panel's own saves left: their frames are not "a change made elsewhere". */
  const own = useRef(new Set<string>());
  // What waits on disk is read to SAY so; the fields start from what is in effect and a save never sends this text.
  // A value is "waiting" only when the file's state is `pending`, and the problem line shows only when it is `invalid`.
  const applyDisk = useCallback(
    (file: ConfigFileView): void => {
      const waiting = file.state === 'pending';
      const login = waiting ? readLoginBudget(file.text, credential.id) : undefined;
      setDisk({
        waiting,
        exists: file.exists,
        invalid: file.state === 'invalid',
        draft: waiting && login !== null ? limitsDraft(login) : null,
        zone: waiting ? readMachineTimeZone(file.text) : undefined,
      });
    },
    [credential.id],
  );
  // Only the NEWEST read counts (two frames close together start two); a read that fails keeps what the page already shows.
  const newestRead = useRef(0);
  const readFile = useCallback(
    (then: (file: ConfigFileView) => void): (() => void) => {
      newestRead.current += 1;
      const mine = newestRead.current;
      let stale = false;
      readConfigFile(client, USAGE_FILE).then(
        file => {
          if (!stale && mine === newestRead.current) then(file);
        },
        () => undefined,
      );
      return () => {
        stale = true;
      };
    },
    [client],
  );
  const readDisk = useCallback((): (() => void) => readFile(applyDisk), [readFile, applyDisk]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `budget` is read nowhere inside, on purpose: when the machine's reads are made again (after a save) the disk is read again with them.
  useEffect(readDisk, [readDisk, budget]);
  // The file moved (this panel's own save, another device, `fy`, a confirm, a hand edit): ALWAYS read what is in effect and what waits
  // again. A confirm does not change the text, so its frame carries the SAME etag as a held save of this panel: an etag alone proves
  // nothing. The notes of the last save stay only while what is read still agrees with them (the same etag AND the file is still
  // pending exactly when they say something waits); otherwise they and the Confirm button go. A draft the person typed stays theirs.
  const notesNow = useRef<SaveNotes | null>(null);
  notesNow.current = notes;
  useConfigFileChanges(client, USAGE_FILE, () => {
    void onChanged();
    readFile(file => {
      applyDisk(file);
      const said = notesNow.current;
      const agrees =
        said !== null &&
        own.current.has(file.etag) &&
        (file.state === 'pending') === said.waiting.length > 0 &&
        (file.state === 'invalid') === said.problem;
      if (agrees) return;
      // "was not saved: reason" (a refusal, a conflict, a zone that did not go through) is kept until the next save starts or a
      // field is typed in: a fresh read of the file, after a 409 above all, does not wipe it. Only what a read can make UNTRUE goes:
      // the notes of a save that said something waits or was replaced, and a "waiting" state with its Confirm button.
      setNotes(previous =>
        previous?.zoneNotSaved === undefined
          ? null
          : { waiting: [], replaced: [], problem: false, zoneNotSaved: previous.zoneNotSaved },
      );
      setSave(previous => (previous.status === 'applied' || previous.status === 'pending' ? IDLE : previous));
      setConfirming('idle');
    });
  });
  const inEffectDraft = limitsDraft(inEffect.limits);
  /** The value waiting beside each field whose waiting value differs from the one in effect. */
  const waitingBeside: Partial<Record<keyof BudgetDraft, string>> = {};
  if (disk?.draft != null)
    for (const key of DRAFT_KEYS) if (disk.draft[key] !== inEffectDraft[key]) waitingBeside[key] = disk.draft[key];
  const thisLoginWaits = Object.keys(waitingBeside).length > 0;
  const current: BudgetDraft = { ...inEffectDraft, ...draft };
  const problem = budgetDraftProblem(current);
  const changed = budgetDraftChanged(current, inEffect.limits);
  /** Keep is offered only when it can do what it says: something of THIS login waits, nothing is typed, and the file is on disk (a removal that waits is not taken out by a save). */
  const keepOffered = thisLoginWaits && !changed && problem === null && online && disk?.exists === true;
  const removing = changed && budgetOfDraft(current) === undefined;
  const saving = save.status === 'saving';
  const held = budgetChip(budget);
  /** The meter as drawn: spend and reset times from the measurement, the limits from what is in effect. */
  const shown = budgetInEffectView(budget, inEffect.limits);
  /** After a 409: beside each field the person typed that differs, the value now in effect. */
  const nowInEffect: Partial<Record<keyof BudgetDraft, string>> = {};
  const conflictShown = save.status === 'conflict' && conflictRead?.done === true && !conflictRead.failed;
  if (conflictShown && draft !== null)
    for (const key of DRAFT_KEYS)
      if (draft[key] !== undefined && draft[key] !== inEffectDraft[key]) nowInEffect[key] = inEffectDraft[key];

  const setField = (key: keyof BudgetDraft, value: string): void => {
    setDraft({ ...draft, [key]: value });
    setSave(IDLE);
    setConfirming('idle');
  };

  /** A 409 means the file moved: read what is in effect again (the typed fields stay), and never send by itself.
   * The fields show what is in effect only after a read that SUCCEEDED: before it, and after a failed one, nothing is said to be current. */
  const refused = async (cause: unknown, keep: boolean): Promise<void> => {
    setSave(refusedState(cause, [], keep));
    if (configErrorCode(cause) === 'config_conflict') {
      setConflictRead({ done: false, failed: false });
      const read = await onChanged();
      setConflictRead({ done: true, failed: read === false });
    }
  };

  const saveBudget = async (): Promise<void> => {
    if (problem !== null || !changed || saving) return;
    setSave({ status: 'saving' });
    setNotes(null);
    let answer: Awaited<ReturnType<typeof saveLoginBudget>>;
    try {
      // ONE login's whole entry, made from the fields (which started from what is in effect), in ONE call.
      answer = await saveLoginBudget(client, credential.id, budgetOfDraft(current), inEffect.etag, inEffect.limits);
    } catch (cause) {
      await refused(cause, false);
      return;
    }
    let last = answer;
    let zoneNotSaved: string | undefined;
    // The zone every budget on this machine counts in: sent from this device when none is in effect and none already waits,
    // with the first budget save (docs/budgets.md), as its OWN second call (any zone change is held; it must not hold the budget).
    if (answer.timeZone === undefined && (disk?.zone ?? undefined) === undefined) {
      try {
        last = await saveBudgetTimeZone(client, deviceTimeZone, answer.etag, inEffect.timeZone);
      } catch (cause) {
        zoneNotSaved = reasonOf(cause);
      }
    }
    own.current.add(answer.etag);
    own.current.add(last.etag);
    setNotes({
      waiting: last.waiting,
      replaced: [...answer.replaced, ...(last === answer ? [] : last.replaced)],
      problem: last.problem,
      ...(zoneNotSaved === undefined ? {} : { zoneNotSaved }),
      ...(answer.outcome === 'applied' ? { budgetInEffect: true as const } : {}),
    });
    // The field goes back to what is IN EFFECT (it is drawn from the machine's reads again): a held raise waits beside it.
    setDraft(null);
    const held: HeldEdit[] =
      answer.outcome === 'pending' || last.outcome === 'pending'
        ? [{ path: USAGE_FILE, etag: last.etag, changes: last.waiting }]
        : [];
    setSave(held.length > 0 ? { status: 'pending', held } : { status: 'applied' });
    await onChanged();
  };

  /**
   * Keep: nothing is typed, and the person says the limits IN EFFECT are what they want. It is sent as their own word, which
   * replaces what waits. It is its OWN path, ONE call about this login's limits and nothing else: it never reaches the time
   * zone call, so a button that promises to keep what is in effect can never start a change of the zone.
   */
  const keepBudget = async (): Promise<void> => {
    if (problem !== null || changed || saving) return;
    setSave({ status: 'saving' });
    setNotes(null);
    let answer: Awaited<ReturnType<typeof saveLoginBudget>>;
    try {
      answer = await saveLoginBudget(client, credential.id, budgetOfDraft(current), inEffect.etag, inEffect.limits);
    } catch (cause) {
      await refused(cause, true);
      return;
    }
    own.current.add(answer.etag);
    setNotes({
      waiting: answer.waiting,
      replaced: answer.replaced,
      problem: answer.problem,
      ...(answer.outcome === 'applied' ? { budgetInEffect: true as const } : {}),
    });
    setDraft(null);
    setSave(
      answer.outcome === 'pending'
        ? { status: 'pending', held: [{ path: USAGE_FILE, etag: answer.etag, changes: answer.waiting }] }
        : { status: 'applied' },
    );
    await onChanged();
  };

  /** Set the moment Confirm is pressed, so a second press in the same frame (before the screen redraws) confirms nothing twice. */
  const confirmRunning = useRef(false);
  const confirmPending = async (): Promise<void> => {
    const waiting = heldOf(save);
    if (waiting.length === 0 || confirmRunning.current) return;
    confirmRunning.current = true;
    try {
      await confirmAll(waiting);
    } finally {
      confirmRunning.current = false;
    }
  };
  const confirmAll = async (waiting: ReturnType<typeof heldOf>): Promise<void> => {
    setConfirming('busy');
    // One confirmation per held file, in the order they were written; the first that fails stops it.
    for (const edit of waiting) {
      const sentence = await confirmHeld(client, edit);
      if (sentence !== null) {
        setConfirming({ failed: sentence });
        return;
      }
    }
    setConfirming('idle');
    setNotes(null);
    if (save.status === 'pending') {
      setSave({ status: 'applied' });
      setDraft(null);
    } else if ('held' in save) setSave({ ...save, held: [] });
    await onChanged();
  };

  const pending = heldOf(save);
  /** The file does not check (read from disk) or the last answer said it has a problem: its last good version stays in effect. */
  const fileProblem = notes?.problem === true || disk?.invalid === true;
  /** What the last save has to say beyond "saved": something beside it still waits, something was replaced, or the zone was not saved. */
  const sayAfterSave =
    notes !== null &&
    (notes.replaced.length > 0 ||
      notes.zoneNotSaved !== undefined ||
      (save.status === 'applied' && notes.waiting.length > 0));
  const hasNotes =
    problem !== null || save.status === 'invalid' || save.status === 'conflict' || save.status === 'failed';
  return (
    <div className="min-w-0" data-budget-editor={credential.id}>
      <SettingGroup
        label={label}
        saves="on-save"
        foot={
          <SettingSaveBar
            // Written but held for the owner (the confirm row above says so): nothing more to save until it is confirmed.
            dirty={changed && save.status !== 'pending'}
            saving={saving}
            saved={save.status === 'applied' && !changed}
            blocked={!online || problem !== null}
            saveLabel={removing ? 'Remove budget' : 'Save budget'}
            discardLabel="Undo"
            savedWords="In effect"
            saveMarks={{ 'data-change-submit': '' }}
            discardMarks={{ 'data-budget-undo': '' }}
            wordsMarks={save.status === 'applied' && !changed ? { 'data-budget-save': 'applied' } : {}}
            onSave={() => void saveBudget()}
            onDiscard={() => {
              setDraft(null);
              setSave(IDLE);
              setConfirming('idle');
            }}
          />
        }
      >
        {held === null && shown === undefined ? null : (
          <li className="flex min-w-0 flex-col gap-2 px-panel py-3">
            {held === null ? null : (
              <p
                role="status"
                className={
                  held.tone === 'err'
                    ? 'm-0 text-cell font-semibold leading-base text-err'
                    : 'm-0 text-cell font-semibold leading-base text-warn'
                }
                data-budget-held=""
              >
                {held.label}
              </p>
            )}
            {shown === undefined ? null : <BudgetMeter budget={shown} machineName={machineName} />}
          </li>
        )}
        <BudgetPeriodRow
          period="daily"
          legend="Daily"
          hint="Dollars spent per day"
          draft={current}
          waiting={waitingBeside}
          now={nowInEffect}
          disabled={saving}
          onField={setField}
        />
        <BudgetPeriodRow
          period="weekly"
          legend="Weekly"
          hint="Dollars spent per week"
          draft={current}
          waiting={waitingBeside}
          now={nowInEffect}
          disabled={saving}
          onField={setField}
        />
        <li className="flex min-w-0 flex-col gap-1 px-panel py-3">
          <p className="m-0 text-meta leading-base text-muted" data-budget-hint="">
            {FIELD_HINT}
          </p>
          <p className="m-0 text-meta leading-base text-muted" data-budget-zone="">
            {budgetZoneWords(budget, deviceTimeZone, inEffect.timeZone, typeof disk?.zone === 'string')}
          </p>
          {thisLoginWaits ? (
            <p className="m-0 text-meta leading-base text-warn" data-budget-replaces="">
              {changed ? REPLACES_WAITING_WORDS : keepOffered ? KEEP_WAITING_WORDS : null}
            </p>
          ) : null}
          {keepOffered ? (
            <div>
              <Button
                type="button"
                data-budget-keep=""
                busy={saving}
                disabled={saving}
                onClick={() => void keepBudget()}
              >
                {keepLabel(waitingBeside, inEffectDraft)}
              </Button>
            </div>
          ) : null}
        </li>
        {!sayAfterSave && !fileProblem ? null : (
          <li role="status" className="flex min-w-0 flex-col gap-1 px-panel py-3" data-budget-notes="">
            {notes !== null && save.status === 'applied' && notes.waiting.length > 0 ? (
              <p className="m-0 text-cell leading-base text-warn" data-budget-beside="">
                {savedBesideWaitingWords(notes.waiting)}
              </p>
            ) : null}
            {notes === null || notes.replaced.length === 0 ? null : (
              <p className="m-0 text-cell leading-base text-fg" data-budget-replaced="">
                {replacedWaitingWords(notes.replaced)}
              </p>
            )}
            {fileProblem ? (
              <p className="m-0 text-cell leading-base text-err" data-budget-file-problem="">
                {FILE_PROBLEM_WORDS}
              </p>
            ) : null}
            {notes?.zoneNotSaved === undefined ? null : (
              <p className="m-0 text-cell leading-base text-err" data-budget-zone-failed="">
                {notes.budgetInEffect === true
                  ? 'The budget is in effect, but the time zone was not saved: '
                  : 'The time zone was not saved: '}
                {notes.zoneNotSaved}
              </p>
            )}
          </li>
        )}
        {hasNotes ? (
          <li className="flex min-w-0 flex-col gap-1 px-panel py-3">
            {problem === null ? null : (
              <p role="alert" className="m-0 text-cell leading-base text-err" data-budget-problem="">
                {problem}
              </p>
            )}
            {save.status === 'invalid' ? (
              <p role="alert" className="m-0 text-cell leading-base text-err" data-budget-save="invalid">
                {save.sentence}
              </p>
            ) : null}
            {save.status === 'conflict' ? (
              <p role="alert" className="m-0 text-cell leading-base text-warn" data-budget-save="conflict">
                {save.keep === true ? keepConflictWords(keepOffered) : CONFLICT_WORDS}
              </p>
            ) : null}
            {save.status === 'conflict' && conflictRead?.failed === true ? (
              <p role="alert" className="m-0 text-cell leading-base text-err" data-budget-now-unknown="">
                Could not read what is in effect now.
              </p>
            ) : null}
            {save.status === 'failed' ? (
              <p role="alert" className="m-0 text-cell leading-base text-err" data-budget-save="failed">
                {save.held.length === 0 ? 'Nothing was saved.' : 'The budget was not saved.'} {save.sentence}
              </p>
            ) : null}
          </li>
        ) : null}
        {pending.length > 0 ? (
          <li role="status" className="flex min-w-0 flex-col gap-2 bg-warn-bg px-panel py-3" data-budget-save="pending">
            <span className="text-ui leading-base text-fg">
              {save.status === 'pending' ? 'Saved' : 'Written'} — waiting for your confirmation:{' '}
              {pending.flatMap(edit => edit.changes).join('; ')}
            </span>
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="primary"
                className="min-h-[44px]"
                data-budget-confirm=""
                busy={confirming === 'busy'}
                busyLabel="Confirming…"
                onClick={() => void confirmPending()}
              >
                Confirm
              </Button>
              {typeof confirming === 'object' ? (
                <span
                  role="alert"
                  className="min-w-0 break-words text-cell leading-base text-err"
                  data-budget-confirm-failed=""
                >
                  {confirming.failed}
                </span>
              ) : null}
            </div>
          </li>
        ) : null}
      </SettingGroup>
    </div>
  );
}
