import { PanelSlot, useSlotHasPanels, useSlotHasUsablePanels } from '@ferretry/app';
import {
  type ChosenFerretAccount,
  type ContinuePick,
  type HandedTask,
  NEW_FERRET_ACCOUNT_SLOT,
  NEW_FERRET_CONTINUE_SLOT,
  type NewFerretContinueSlotProps,
  NEW_FERRET_PROJECT_SLOT,
  type MessageBoxFile,
  type NewFerretAccountSlotProps,
  type NewFerretProjectSlotProps,
} from '@ferretry/core-ferrets/contract';
import { type ComponentType, useCallback, useEffect, useRef, useState } from 'react';
import type { LiveFerretsClient } from '../../lib/client.ts';
import { Button, FastSwitch, Loading, ModelSelect, SelectBox, useNow } from '../../ui.ts';
import { FerretField } from './ferret-field.tsx';
import { FirstMessageBox, toInitialAttachments } from './first-message-box.tsx';
import { FolderPicker } from './folder-picker.tsx';
import { daemonHomeHref, ferretChatHref, addLoginHref } from './hrefs.ts';
import {
  canStartFerret,
  emptyNewFerretDraft,
  type NewFerretDraft,
  adoptHeld,
  isRestoredWithFiles,
  knownByAttempt,
  wordsDigest,
  sealedAttempt,
  type StartAttempt,
  startAttemptFor,
  startIsOver,
  startWasRefused,
  startFerret,
} from './new-ferret-draft.ts';
import { MoreOptions } from './more-options.tsx';
import { openForm, useKeptForm } from './use-kept-form.ts';
import { type FolderRead, LOADING_FOLDERS, readRecentFolders } from './recent-folders.ts';
import { type AccountSlotProps, ShellAccountSlot } from './shell-account-slot.tsx';

/** The runtime a first run makes for Claude Code — the example a person can actually type. */
const FIRST_RUN_RUNTIME = 'claude-default';

/**
 * How long the page waits for the fields' first reads before it draws the form anyway. A read that never answers must
 * not hold the whole page; past this the form shows what it has (a field still reading says so in its own place).
 */
const FIELDS_READ_LIMIT_MS = 10_000;

/** The one sentence about what fast mode costs: shown beside Start while Fast is on, and always the switch's description. */
const FAST_COST_NOTE = 'Fast mode can cost more.';

type TextDraftField = Exclude<keyof NewFerretDraft, 'mode' | 'fast' | 'remoteControl'>;

const fieldId = (field: TextDraftField): string => `fy-new-ferret-${field}`;

/** The first start went through and the words changed since: nothing goes away. It is no error, so the page says it in its own line. */
class WentThrough extends Error {}

/** The sentence saying why Start is unavailable, and the button's description. */
const CREATE_BLOCKER_ID = 'fy-new-ferret-create-blocker';

/**
 * What the plain Folder box says while empty (no Projects plugin): both spellings of it (the picker and the fallback)
 * accept a typed path, so both say so; the picker's list is the easy way on a phone, and typing is always the way out.
 */
const TYPED_PATH_PLACEHOLDER = 'Full path, e.g. /home/you/my-project';
const PICKED_PATH_PLACEHOLDER = 'Choose a folder, or type its full path';

const CONTINUE_LIST_ID = 'fy-new-ferret-continue-list';

/** The Runtime label's id, which the picker (or its typed fallback) is named by. */
const RUNTIME_LABEL_ID = 'fy-new-ferret-runtime-label';

/** The model box's suggestion list, referenced by the input's own `list`. */
const MODEL_LIST_ID = 'fy-new-ferret-model-options';

/** Codex has no Remote Control surface, so its ferrets can never ask for one. */
const REMOTE_CONTROL_CODEX_REASON = 'Codex has no Remote Control.';

/**
 * WHAT A CHOSEN RUNTIME MAY DO TO THE MODEL BOX, WHICH IS EXACTLY ONE THING.
 *
 * It may suggest. It may not write: a blank model means "this runtime's own default", the daemon resolves that itself,
 * and typing the default in would turn it into a pin the reader never asked for. A wrapper name alone is not enough
 * either: in a control whose typed value is its output, a reader who chose one runtime and then typed another has
 * changed the answer, and the first runtime's models no longer describe the ferret this form is about to start.
 */
const chosenForDraft = (chosen: ChosenFerretAccount | null, runtime: string): ChosenFerretAccount | null =>
  chosen === null || chosen.wrapper !== runtime.trim() ? null : chosen;

/**
 * Whether the runtime's model list is a FENCE rather than a suggestion: a native runtime, or a login with a model catalogue
 * that does not take typed ids. The daemon refuses a start naming a model outside such a list, so a model typed for another
 * runtime must never ride along into one (`glm-5.3` chosen for Z.ai, then sent to a MiniMax login).
 */
const listFencesModel = (account: ChosenFerretAccount): boolean =>
  (account.kind !== 'claude-code' && account.kind !== 'codex') ||
  (account.modelCatalog !== undefined && !account.modelCatalog.customIds);

/** A listed available model, or one the login's live list adds (the select box offers those too). */
const offersModel = (account: ChosenFerretAccount, model: string): boolean =>
  account.models.some(offered => offered.id === model.trim() && offered.available) ||
  account.live?.list?.ids.includes(model.trim()) === true;

const modelSuggestions = (account: ChosenFerretAccount | null): readonly string[] =>
  account === null ? [] : account.models.filter(model => model.available).map(model => model.id);

/**
 * The model box's placeholder, from the same chosen runtime under the same fence — or nothing at all. A placeholder is
 * not a value, so naming the runtime's own default here pins nothing; it tells a reader what a blank box will get them.
 */
const modelPlaceholder = (account: ChosenFerretAccount | null): string =>
  account?.defaultModel ? `default: ${account.defaultModel}` : '';

/**
 * ONE CONTROL HEIGHT for the whole form. A button is exactly `--control-h` tall while a field grows past it by its own padding, so the
 * form raises the token for everything inside it: never under the style's own height, nor under a finger's 44px target.
 */
const ONE_HEIGHT = '[--control-h:max(var(--control-h-desktop),2.25rem,var(--target-floor))]';

const MODE_ID = 'fy-new-ferret-mode';
const FAST_REASON_ID = 'fy-new-ferret-fast-reason';

/** Why the chosen model cannot launch in fast mode, or nothing when it can or nobody can say. */
const fastUnavailableReason = (account: ChosenFerretAccount | null, typed: string): string | undefined => {
  if (account === null) return undefined;
  const id = typed.trim() === '' ? (account.defaultModel ?? undefined) : typed.trim();
  const model = account.models.find(candidate => candidate.id === id);
  return model?.fast === false ? `${model.label ?? model.id} has no fast mode.` : undefined;
};

/**
 * The one quiet line under a catalog login's model picker, there from the first draw: the live list's own line replaces
 * these words once a list has been read, so the row never appears or disappears when the list answers.
 */
const catalogModelNote = (account: ChosenFerretAccount, model: string): string =>
  model !== ''
    ? 'Only for this ferret.'
    : account.requiresModel
      ? 'This runtime has no default model.'
      : startsOnWords(account);

/** What a blank model box starts on, in one sentence: the default the picker shows, else the tool's own; never a promise about a model that is not named. */
const startsOnWords = (account: Pick<ChosenFerretAccount, 'defaultModel' | 'ownDefault'>): string =>
  account.defaultModel !== null
    ? `Starts on ${account.defaultModel} unless you pick another.`
    : account.ownDefault === true
      ? "Starts on the tool's own default unless you pick another."
      : 'Used unless you pick another.';

/** The two modes as the Mode picker lists them: the word the whole product uses, and what it means to the person starting one. */
const MODES = [
  { value: 'auto', label: 'Auto', hint: 'Works through your request on its own' },
  { value: 'interactive', label: 'Interactive', hint: 'A live chat you type into' },
] as const satisfies readonly {
  readonly value: NewFerretDraft['mode'];
  readonly label: string;
  readonly hint: string;
}[];

/**
 * Why `Start ferret` cannot be pressed yet, in the reader's words — or `null` when it can. `canStartFerret` owns the
 * decision; this only names it, checking the same facts in the same order so the sentence can never describe a
 * different blocker from the one actually holding the button.
 */
const createBlocker = (
  draft: NewFerretDraft,
  submitting: boolean,
  noRunnableAccount: boolean,
  awaitingPick: boolean,
  whereOffered: boolean,
): string | null => {
  if (submitting) return null;
  // Continue mode starts a ferret only from a conversation: until one is picked, Start would start a fresh one.
  if (awaitingPick) return 'Pick a conversation to continue.';
  if (draft.runtime.trim() === '') {
    return noRunnableAccount ? 'No runtime can run a ferret yet. Add a login first.' : 'Choose a runtime first.';
  }
  // With Projects' panel the field is "Works in" (a folder OR a project), so the sentence must not name a folder box.
  if (draft.folder.trim() === '') {
    return whereOffered ? 'Choose where it works first.' : 'Choose the folder it works in first.';
  }
  return draft.mode === 'auto' && draft.prompt.trim() === '' ? 'Say what it should do first.' : null;
};

export interface NewFerretPageProps {
  /** The daemon this page is on: the slot's panels are drawn for it. */
  readonly daemon: string;
  /** The per-daemon client; every read and the one write go through it by route key. */
  readonly client: LiveFerretsClient;
  /** Receives in-app addresses: where a started ferret's chat is, and where the no-runtime notice sends a person to add a login. */
  readonly onNavigate: (path: string) => void;
  /** "← Home": a step back through history when that is where the reader came from. Absent, an ordinary `onNavigate`. */
  readonly onBack?: (path: string) => void;
  /** Where "back" leads and what it is called. Absent, the daemon's home. */
  readonly backPlace?: { readonly path: string; readonly label: string };
  /**
   * The runtime a Launch button named (`?agent=` on this page's address). A HINT ONLY: the runtime picker fills it in
   * when it offers that runtime as usable and ignores it otherwise. Nothing starts from it.
   */
  readonly initialAgent?: string;
  /**
   * The folder a project's "Start a ferret here" named (`?folder=`). A PREFILL ONLY: it starts in the Works in field and
   * the daemon's start route still decides whether it may be used.
   */
  readonly initialFolder?: string;
  /** Words another page handed over in the app (`newFerretHandoff`): they start in the prompt box, editable; nothing starts from them. */
  readonly initialPrompt?: string;
  /** The task those words came with: the ferret started here gets it, unless the person takes it off. */
  readonly initialTask?: HandedTask;
  /** Open on the list of past conversations (`?continue=1`: the Runtimes and setup links to it). */
  readonly initialContinue?: boolean;
  /** Which history entry shows this page (the router's `entryKey`): what tells a reload from the same link pressed again. */
  readonly entry?: string;
  /** What draws the runtime field's slot. The shell's by default; a test hands a stand-in. */
  readonly AccountSlot?: ComponentType<AccountSlotProps>;
}

/**
 * The new-ferret page.
 *
 * NOTHING ON THIS SCREEN WRITES TO THE HOST EXCEPT `Start ferret`. Choosing a recent folder registers nothing,
 * choosing a runtime probes nothing, and mounting the form runs no check — the reads behind the pickers (the ferret
 * list, the roster, the projects and one folder-present check for the project Works in is filled with) are all the
 * traffic it causes.
 */
export function NewFerretPage({
  daemon,
  client,
  onNavigate,
  onBack = onNavigate,
  backPlace,
  initialAgent,
  initialFolder,
  initialPrompt,
  initialTask,
  initialContinue = false,
  entry,
  AccountSlot = ShellAccountSlot,
}: NewFerretPageProps) {
  // What was typed here before a reload stands in the box again; nothing starts from it.
  const [opened] = useState(() =>
    openForm(
      daemon,
      {
        ...(entry === undefined ? {} : { entry }),
        ...(initialAgent === undefined ? {} : { agent: initialAgent }),
        ...(initialFolder === undefined ? {} : { folder: initialFolder }),
      },
      initialPrompt,
      initialTask,
    ),
  );
  const [draft, setDraft] = useState<NewFerretDraft>(opened.draft);
  const [submitting, setSubmitting] = useState(false);
  const attempt = useRef<StartAttempt | undefined>(opened.attempt);
  // Files the box holds now (told by it), and a start that carried files and was cut off by a reload: its files are gone and must be added again.
  const [heldFiles, setHeldFiles] = useState(0);
  // The shared message box carries its own Start: then the page's own button is left out (one Start, not two).
  const [boxDrawn, setBoxDrawn] = useState(false);
  const heldRef = useRef(0);
  const running = useRef<Promise<void> | undefined>(undefined);
  const [wentThrough, setWentThrough] = useState<string | null>(null);
  // Raised by the page's own Start when the shared box is drawn: the box then sends (it holds the files).
  const [press, setPress] = useState(0);
  const [errorCode, setErrorCode] = useState<string | null>(null);
  const [lostFiles, setLostFiles] = useState(opened.attempt?.withFiles === true || (opened.kept?.files ?? 0) > 0);
  const [error, setError] = useState<string | null>(null);
  const [started, setStarted] = useState<{ readonly id: string; readonly notice: string } | null>(null);
  const [chosenRuntime, setChosenRuntime] = useState<ChosenFerretAccount | null>(null);
  const [noRunnableAccount, setNoRunnableAccount] = useState(false);
  const [folders, setFolders] = useState<FolderRead>(LOADING_FOLDERS);
  // A past conversation picked from the Continue list: it fills the form, and Start starts with it named so it resumes.
  const [picked, setPicked] = useState<ContinuePick | null>(opened.picked);
  // Which of the two ways in the page is on: a fresh conversation, or one picked from the Continue list.
  const [starting, setStarting] = useState<'new' | 'continue'>(
    initialContinue || opened.picked !== null ? 'continue' : 'new',
  );
  const kept = useKeptForm({
    daemon,
    client,
    opened,
    draft,
    picked,
    // The number is kept while the files are gone (a reload says so until they are added again or the person says without them).
    fileCount: heldFiles > 0 ? heldFiles : lostFiles ? Math.max(1, opened.kept?.files ?? 0) : 0,
    onStartedBefore: () => {
      attempt.current = undefined;
      setLostFiles(false);
      setPicked(null);
      setStarting('new');
      // What the address names is this form's own, not the started one's.
      const named = initialFolder === undefined ? {} : { folder: initialFolder, folderExact: initialFolder };
      setDraft(current => ({ ...emptyNewFerretDraft, runtime: current.runtime, ...named }));
    },
  });
  const continueOffered = useSlotHasPanels(NEW_FERRET_CONTINUE_SLOT);
  const whereOffered = useSlotHasPanels(NEW_FERRET_PROJECT_SLOT);
  // THE FORM IS DRAWN ONCE, FROM WHAT THE FIELDS READ. The runtime roster and the registered projects decide what the
  // form first shows (the runtime, Project or Folder), so until both fields that read them have said so the page shows
  // ONE centred loading state and nothing else; the fields stay mounted (hidden) so their reads run meanwhile. A field
  // nothing draws (its plugin is off here) has nothing to wait for. Once drawn the form never goes back to the loader.
  const accountReads = useSlotHasUsablePanels(daemon, NEW_FERRET_ACCOUNT_SLOT);
  const whereReads = useSlotHasUsablePanels(daemon, NEW_FERRET_PROJECT_SLOT);
  const [accountRead, setAccountRead] = useState(false);
  const [whereRead, setWhereRead] = useState(false);
  const [gaveUp, setGaveUp] = useState(false);
  const accountSettled = useCallback(() => setAccountRead(true), []);
  const whereSettled = useCallback(() => setWhereRead(true), []);
  const drawn = useRef(false);
  if (gaveUp || ((!accountReads || accountRead) && (!whereReads || whereRead))) drawn.current = true;
  const formDrawn = drawn.current;
  useEffect(() => {
    if (formDrawn) return undefined;
    const timer = setTimeout(() => setGaveUp(true), FIELDS_READ_LIMIT_MS);
    return () => clearTimeout(timer);
  }, [formDrawn]);
  const pick = (next: ContinuePick | null): void => {
    setPicked(next);
    setError(null);
    // The pick is in the form: the list gives way to a one-line "Continuing" so the form is what the page shows.
    setDraft(current => {
      const { harnessConversation: _before, conversationSource: _source, harness: _harness, ...rest } = current;
      if (next === null) return { ...rest, folder: '', folderExact: undefined };
      // The conversation brings its folder; a runtime of another harness cannot resume it, so that one is cleared.
      return {
        ...rest,
        folder: next.folder,
        folderExact: next.folder,
        runtime: next.harness === picked?.harness ? current.runtime : '',
        harnessConversation: next.conversation,
        ...(next.source === undefined ? {} : { conversationSource: next.source }),
        harness: next.harness,
      };
    });
  };

  const chooseStart = (choice: 'new' | 'continue'): void => {
    if (choice === starting) return;
    // Going back to a new conversation drops a pick: no conversation is sent and no harness limits the runtime. With NO
    // pick there is nothing derived from a conversation to drop, and the Folder (a `?folder=` prefill or typed) stays.
    if (choice === 'new' && picked !== null) pick(null);
    setStarting(choice);
  };

  // The Folder box's catalogue: one read of the daemon's ferrets. A failure is a status, never a throw.
  useEffect(() => {
    let live = true;
    readRecentFolders(client).then(
      recent => {
        if (live) setFolders({ status: 'ready', folders: recent, error: null });
      },
      (caught: unknown) => {
        if (live)
          setFolders(current => ({
            status: 'error',
            folders: current.folders,
            error: caught instanceof Error && caught.message !== '' ? caught.message : null,
          }));
      },
    );
    return () => {
      live = false;
    };
  }, [client]);

  const update = (field: TextDraftField, value: string): void => setDraft(current => ({ ...current, [field]: value }));
  const chooseRuntime = (next: ChosenFerretAccount | null): void => {
    setChosenRuntime(next);
    if (next !== null && listFencesModel(next))
      setDraft(current =>
        current.model !== '' && !offersModel(next, current.model) ? { ...current, model: '' } : current,
      );
  };
  // Continue is a way in only while the list is offered (the switch is drawn); on it, nothing starts before a pick.
  const awaitingPick = continueOffered && starting === 'continue' && picked === null;
  const chosen = chosenForDraft(chosenRuntime, draft.runtime);
  const needsModel =
    (chosen?.requiresModel === true && draft.model.trim() === '') ||
    (chosen !== null && listFencesModel(chosen) && draft.model.trim() !== '' && !offersModel(chosen, draft.model));
  // The picker changes the runtime first and tells this page what it chose a render later: in between, the model on the
  // form belongs to the runtime it was typed for, so nothing is sent until the new account has been told.
  const awaitingAccount = chosenRuntime !== null && chosen === null;
  // A start cut off by a reload had files; Start waits until they are added again (or the person says to go on without), so nothing goes out missing them.
  const filesBlocker = lostFiles
    ? 'The page was reloaded and its files are gone. Add the files again, or start without them.'
    : heldFiles > 0 && draft.prompt.trim() === ''
      ? 'Say what it should do with the files first.'
      : null;
  const canSubmit =
    canStartFerret(draft, submitting) && !awaitingPick && !needsModel && !awaitingAccount && filesBlocker === null;
  const homePath = daemonHomeHref(daemon);
  const back = backPlace ?? { path: homePath, label: '← Home' };
  const now = useNow();
  const models = modelSuggestions(chosen);
  const blocker = needsModel
    ? 'Choose a model before creating this ferret.'
    : (createBlocker(draft, submitting, noRunnableAccount, awaitingPick, whereOffered) ??
      (submitting ? null : filesBlocker));
  // A model the panel says has no fast mode cannot be launched with it, so the switch says why it is unavailable and
  // the request never carries it (the daemon would refuse it too).
  const fastReason = fastUnavailableReason(chosen, draft.model);
  const remoteControlReason = chosen?.kind === 'codex' ? REMOTE_CONTROL_CODEX_REASON : undefined;
  // The typed model box says only where blank is unclear; a catalog's select box always carries its own line (see `catalogModelNote`).
  // No runtime picked yet: a model belongs to a runtime, so the box says so in itself and waits, instead of standing empty with a hint.
  const awaitingRuntime = chosen === null && draft.runtime.trim() === '';
  const typedModelNote =
    awaitingRuntime || chosen?.modelCatalog !== undefined
      ? undefined
      : chosen?.requiresModel === true
        ? 'This runtime has no default model.'
        : chosen === null
          ? 'Leave it empty for the default.'
          : chosen.defaultModel === null && chosen.ownDefault !== true
            ? 'Leave it empty for the default.'
            : startsOnWords(chosen);
  const typedRuntime = (
    <input
      className="kt-input w-full font-mono"
      id={fieldId('runtime')}
      onChange={event => update('runtime', event.target.value)}
      placeholder={`e.g. ${FIRST_RUN_RUNTIME}`}
      value={draft.runtime}
    />
  );
  const slot: NewFerretAccountSlotProps = {
    value: draft.runtime,
    onValueChange: value => update('runtime', value),
    onChosen: chooseRuntime,
    onSettled: accountSettled,
    fallbackId: fieldId('runtime'),
    labelId: RUNTIME_LABEL_ID,
    fallbackPlaceholder: `e.g. ${FIRST_RUN_RUNTIME}`,
    noAccounts: (
      <NoFerretAccounts onOpenSettings={() => onNavigate(addLoginHref(daemon))} onShown={setNoRunnableAccount} />
    ),
    // The runtime this form was kept with is the person's own pick, as one a Launch button named is: never moved for them.
    ...(opened.draft.runtime !== ''
      ? { preferred: opened.draft.runtime }
      : initialAgent === undefined
        ? {}
        : { preferred: initialAgent }),
    ...(picked === null ? {} : { harness: picked.harness }),
  };

  /** Starts the ferret with these files. A refusal throws its sentence (the box shows it); a button without a box shows it in the page. */
  const run = (files: readonly MessageBoxFile[]): Promise<void> => {
    // A press while a start is still going out is that start (its answer is this press's answer): two presses at once are one request.
    if (running.current !== undefined) return running.current;
    const going = startOnce(files).finally(() => {
      running.current = undefined;
    });
    running.current = going;
    return going;
  };
  const startOnce = async (files: readonly MessageBoxFile[]): Promise<void> => {
    if (!canSubmit) throw new Error(blocker ?? 'This is not ready to start yet.');
    setSubmitting(true);
    setError(null);
    setErrorCode(null);
    try {
      // No file, no wait: two presses at once are one request (nothing is awaited before the attempt is taken).
      const initial = files.length === 0 ? [] : await toInitialAttachments(files);
      const sent = {
        ...draft,
        fast: draft.fast && fastReason === undefined,
        remoteControl: draft.remoteControl && remoteControlReason === undefined,
      };
      // The attempt is kept until a start succeeds: a resubmit of the same draft after a lost answer is the same
      // request (same id), so the daemon answers the ferret it already started instead of starting a second one.
      // With files only the request's id and the body's digest are kept over a reload, never the files.
      const before = attempt.current;
      const fresh = startAttemptFor(sent, before, initial);
      attempt.current = fresh;
      // The same files again after a reload are the SAME start: the held request id, so the daemon answers the ferret it has.
      const tried = adoptHeld(await sealedAttempt(fresh), before);
      attempt.current = tried;
      // A DIFFERENT start while a restored one is still open: the daemon is asked once more, and a ferret it knows (in any state) is opened.
      if (isRestoredWithFiles(before) && tried.requestId !== before.requestId) {
        const known = await knownByAttempt(client, before);
        if (known !== undefined) {
          attempt.current = undefined;
          // The words as they were sent (the "Start without them" case): that ferret is the one wanted. Words CHANGED since are the next
          // ferret's: nothing goes away, the box keeps them and the files, the link to the first ferret stands, and the next press is a new start.
          // Compared with what that start was SENT with (its digest), never with the words kept last; no digest counts as changed.
          const sentWith = before.words;
          const nowWords = await wordsDigest(sent);
          if (sentWith !== undefined && nowWords !== undefined && sentWith === nowWords) {
            kept.started(sent);
            onNavigate(ferretChatHref(daemon, known));
            return;
          }
          // The kept start is taken out at once and the form written with the new words (a reload then finds nothing to compare).
          kept.refusedStart();
          setLostFiles(false);
          setWentThrough(known);
          throw new WentThrough('This new message is still here; press Start again to send it as another ferret.');
        }
      }
      // What this start is sent WITH is kept beside its request id: a reload compares the words then with it.
      const words = await wordsDigest(sent);
      const keptTried = words === undefined ? tried : { ...tried, words };
      attempt.current = keptTried;
      kept.sending(keptTried);
      const { id, notice } = await startFerret(client, sent, attempt.current, initial).catch(
        async (failure: unknown) => {
          // The daemon proved that id's ferret failed at its start and is over: the same words go once more, as a new start.
          if (!startIsOver(failure)) throw failure;
          // Taken before anything is awaited: a second press at once finds this attempt and is the same request. What is held is "the same"
          // when it carries the id that is over (compared by id: a press at once holds an equal copy, not this object).
          const held = attempt.current;
          const next = startAttemptFor(sent, held?.requestId === keptTried.requestId ? undefined : held, initial);
          attempt.current = next;
          const again = await sealedAttempt(next);
          const againKept = words === undefined ? again : { ...again, words };
          attempt.current = againKept;
          kept.sending(againKept);
          return await startFerret(client, sent, againKept, initial);
        },
      );
      attempt.current = undefined;
      kept.started(sent);
      // The ferret is running, just without something it asked for (Fast): say so in one line and let the person open it.
      if (notice !== undefined) setStarted({ id, notice });
      else onNavigate(ferretChatHref(daemon, id));
    } catch (caught) {
      if (startWasRefused(caught)) kept.refusedStart();
      setSubmitting(false);
      if (!(caught instanceof WentThrough)) setError(caught instanceof Error ? caught.message : String(caught));
      setErrorCode(
        typeof caught === 'object' && caught !== null && 'code' in caught
          ? String((caught as { code: unknown }).code)
          : null,
      );
      throw caught;
    }
  };
  const submit = async (): Promise<void> => {
    if (!canSubmit) return;
    await run([]).catch(() => undefined);
  };

  const promptWords =
    picked !== null ? 'What should it do next?' : draft.mode === 'interactive' ? 'First message' : 'Describe the task…';
  const start = (
    <Button
      aria-describedby={blocker === null ? undefined : CREATE_BLOCKER_ID}
      busy={submitting}
      disabled={!canSubmit}
      // With the shared box drawn the press goes through it (it holds the files); without, the page sends the words itself.
      onClick={() => (boxDrawn ? setPress(count => count + 1) : void submit())}
      type="button"
      variant={canSubmit || submitting ? 'primary' : 'outline'}
    >
      {submitting ? 'Starting…' : 'Start ferret'}
    </Button>
  );
  const fast = (
    <span className="contents" data-new-ferret-fast="">
      <FastSwitch
        ariaLabel="Fast mode"
        disabled={fastReason !== undefined}
        disabledReason={fastReason ?? FAST_COST_NOTE}
        onPress={() => setDraft(current => ({ ...current, fast: !current.fast }))}
        pressed={draft.fast && fastReason === undefined}
        reasonId={FAST_REASON_ID}
        variant="field"
      />
      <span className="sr-only" id={FAST_REASON_ID}>
        {fastReason ?? FAST_COST_NOTE}
      </span>
    </span>
  );
  const notes = (
    <>
      {draft.fast && fastReason === undefined ? <span data-new-ferret-fast-cost="">{FAST_COST_NOTE}</span> : null}
      {blocker !== null ? (
        <span id={CREATE_BLOCKER_ID}>
          {blocker}
          {lostFiles ? (
            <button
              className="ml-2 min-h-[44px] text-ui font-medium text-fg underline sm:min-h-0"
              data-new-ferret-without-files=""
              onClick={() => setLostFiles(false)}
              type="button"
            >
              Start without them
            </button>
          ) : null}
        </span>
      ) : chosen === null ? null : (
        // The tiles may be below the fold: which one is chosen is said beside Start, where it is about to matter.
        <span data-new-ferret-on="">On {chosen.displayName}</span>
      )}
    </>
  );
  const promptLabelId = `${fieldId('prompt')}-label`;
  const plainBox = (
    <textarea
      className="block max-h-[50dvh] !min-h-[7.5rem] w-full resize-y border-0 bg-transparent p-0 text-fg [field-sizing:content] placeholder:text-muted"
      id={fieldId('prompt')}
      onChange={event => update('prompt', event.target.value)}
      placeholder={promptWords}
      rows={5}
      value={draft.prompt}
    />
  );
  const promptBox = (
    <FirstMessageBox
      busy={submitting}
      daemon={daemon}
      fallback={plainBox}
      labelledBy={promptLabelId}
      formKey={kept.formId}
      onDrawn={drawn => {
        setBoxDrawn(drawn);
        // The box went away with files in it: they are gone, and Start waits (never a start without the photo that was added).
        if (!drawn && heldRef.current > 0) {
          heldRef.current = 0;
          setHeldFiles(0);
          setLostFiles(true);
        }
      }}
      onFiles={files => {
        heldRef.current = files.length;
        setHeldFiles(files.length);
        if (files.length > 0) setLostFiles(false);
      }}
      sendFromHost={press}
      onSend={run}
      onWords={words => update('prompt', words)}
      placeholder={promptWords}
      sendLabel="Start ferret"
      words={draft.prompt}
      {...(blocker === null ? {} : { blocked: blocker })}
    />
  );
  const promptLabel = (
    <label className="text-ui font-semibold text-fg" htmlFor={fieldId('prompt')} id={promptLabelId}>
      What should it do?
      {draft.mode === 'interactive' ? <span className="ml-2 text-meta font-normal text-muted">optional</span> : null}
    </label>
  );
  const continuing =
    picked === null ? null : (
      <p
        className="m-0 mb-2 flex items-center justify-between gap-sm text-meta leading-base text-fg-soft"
        data-new-ferret-picked={picked.key}
      >
        <span className="min-w-0 [overflow-wrap:anywhere]">Continuing: {picked.title}</span>
        <button
          className="min-h-[44px] shrink-0 px-2 text-ui font-medium text-fg underline sm:min-h-0"
          onClick={() => pick(null)}
          type="button"
        >
          Choose another
        </button>
      </p>
    );
  const forTask =
    draft.task === undefined ? null : (
      <p
        className="m-0 mb-2 flex items-center justify-between gap-sm text-meta leading-base text-fg-soft"
        data-new-ferret-task={draft.task.id}
      >
        <span className="min-w-0 [overflow-wrap:anywhere]">
          For task &amp;{draft.task.id}: {draft.task.title}
        </span>
        <button
          className="min-h-[44px] shrink-0 px-2 text-ui font-medium text-fg underline sm:min-h-0"
          onClick={() => setDraft(({ task: _off, ...rest }) => rest)}
          type="button"
        >
          Not for it
        </button>
      </p>
    );
  // The ferret this page started, or the one a start before the reload turned out to have started.
  const said =
    started ??
    (kept.startedBefore === null ? null : { id: kept.startedBefore, notice: 'Your ferret has already started.' });
  const outcome = (
    <>
      {wentThrough === null ? null : (
        <div className="mt-2 flex flex-wrap items-center justify-between gap-sm" data-new-ferret-went-through="">
          <p className="m-0 min-w-0 text-ui leading-base text-fg-soft" role="status">
            Your first start went through.
          </p>
          <Button onClick={() => onNavigate(ferretChatHref(daemon, wentThrough))} type="button" variant="outline">
            Open that ferret
          </Button>
        </div>
      )}
      {error ? (
        <div
          className="mt-2 rounded-panel border border-err-border bg-err-bg px-panel py-row-y text-ui text-err"
          role="alert"
        >
          {error}
        </div>
      ) : null}
      {kept.refused ? (
        <p className="m-0 mt-2 text-meta leading-base text-warn" data-new-ferret-unkept="" role="status">
          This device has no room to keep this text. A reload would lose it.
        </p>
      ) : null}
      {said === null ? null : (
        <div className="mt-2 flex flex-wrap items-center justify-between gap-sm">
          <p
            className="m-0 min-w-0 basis-full text-ui leading-base text-fg-soft [overflow-wrap:anywhere] sm:basis-0 sm:flex-1"
            data-new-ferret-notice=""
            role="status"
          >
            {said.notice}
          </p>
          <Button onClick={() => onNavigate(ferretChatHref(daemon, said.id))} type="button" variant="primary">
            Open ferret
          </Button>
        </div>
      )}
    </>
  );
  const fields = (
    <>
      <FerretField inputId={fieldId('folder')} label={whereOffered ? 'Works in' : 'Folder'}>
        {whereOffered ? (
          // Projects' panel: the project (or folder) picker and its quiet line. It puts the label's id on its main
          // control and only proposes a folder through `onPick`.
          <PanelSlot
            daemon={daemon}
            props={
              {
                daemon,
                value: draft.folder,
                id: fieldId('folder'),
                recent: folders.folders?.map(folder => folder.path) ?? [],
                onPick: folder => setDraft(current => ({ ...current, folder, folderExact: folder })),
                onSettled: whereSettled,
              } satisfies NewFerretProjectSlotProps
            }
            slot={NEW_FERRET_PROJECT_SLOT}
          />
        ) : (
          <FolderPicker
            id={fieldId('folder')}
            label="Folder"
            onValueChange={value => update('folder', value)}
            placeholder={
              folders.folders === null && folders.status === 'error' ? TYPED_PATH_PLACEHOLDER : PICKED_PATH_PLACEHOLDER
            }
            read={folders}
            value={draft.folder}
          />
        )}
        {errorCode === 'folder' && error ? (
          <p className="m-0 mt-1 text-meta leading-base text-err" data-new-ferret-folder-error="" role="alert">
            {error}
          </p>
        ) : null}
      </FerretField>
      <FerretField
        inputId={fieldId('model')}
        label="Model"
        {...(typedModelNote === undefined ? {} : { note: typedModelNote })}
      >
        {chosen?.modelCatalog === undefined ? (
          <>
            {models.length === 0 ? null : (
              <datalist id={MODEL_LIST_ID}>
                {models.map(model => (
                  <option key={model} value={model} />
                ))}
              </datalist>
            )}
            <input
              className="kt-input w-full font-mono"
              id={fieldId('model')}
              disabled={awaitingRuntime}
              list={models.length === 0 ? undefined : MODEL_LIST_ID}
              onChange={event => update('model', event.target.value)}
              placeholder={awaitingRuntime ? 'Choose a runtime first' : modelPlaceholder(chosen)}
              value={draft.model}
            />
          </>
        ) : (
          // A login with a model catalog (docs/model-catalog.md): exactly its models.
          <ModelSelect
            key={chosen.wrapper}
            customIds={chosen.modelCatalog.customIds}
            defaultModel={chosen.defaultModel}
            defaultLabel={chosen.requiresModel ? 'Choose a model' : 'Default'}
            idleNote={catalogModelNote(chosen, draft.model)}
            id={fieldId('model')}
            models={chosen.models}
            onChange={value => update('model', value)}
            {...(chosen.live === undefined
              ? {}
              : { live: { ...chosen.live, now, providerLabel: chosen.modelCatalog.label } })}
            value={draft.model}
          />
        )}
      </FerretField>
      <FerretField inputId={MODE_ID} label="Mode" note={MODES.find(mode => mode.value === draft.mode)?.hint}>
        <SelectBox
          id={MODE_ID}
          label="Mode"
          onChange={value =>
            setDraft(current => ({ ...current, mode: value === 'interactive' ? 'interactive' : 'auto' }))
          }
          options={MODES}
          searchable="never"
          value={draft.mode}
        />
      </FerretField>
    </>
  );
  const body = (
    <div className="grid gap-5">
      <div>
        <div className="mb-1.5">{promptLabel}</div>
        {forTask}
        {continuing}
        <div className={boxDrawn ? undefined : 'kt-composer'} data-new-ferret-composer="">
          {promptBox}
          <div className="mt-2 flex flex-wrap items-center gap-sm">
            {boxDrawn ? null : fast}
            <p className="order-first m-0 min-w-0 basis-full text-meta leading-base text-muted empty:hidden sm:order-none sm:basis-0 sm:flex-1 sm:text-right [&>span+span]:ml-2">
              {notes}
            </p>
            <span className="ml-auto">{started === null ? start : null}</span>
          </div>
        </div>
        {outcome}
      </div>
      <div className="grid grid-cols-1 gap-x-4 gap-y-4 sm:grid-cols-3" data-new-ferret-fields="">
        {fields}
      </div>
      {/* Fast is a setting of the runtime, not of the message: with the shared box it stands under the fields, where it belongs. */}
      {boxDrawn ? <div data-new-ferret-fast-row="">{fast}</div> : null}
      {/* Below the row, across it all: every runtime is on the page, so its length must push nothing the others need. */}
      <FerretField inputId={fieldId('runtime')} label="Runtime" labelId={RUNTIME_LABEL_ID}>
        <AccountSlot daemon={daemon} fallback={typedRuntime} slot={slot} />
      </FerretField>
      <MoreOptions
        onRemoteControlToggle={() => setDraft(current => ({ ...current, remoteControl: !current.remoteControl }))}
        onTitleChange={value => update('title', value)}
        remoteControl={draft.remoteControl && remoteControlReason === undefined}
        remoteControlReason={remoteControlReason}
        title={draft.title}
      />
    </div>
  );

  return (
    <main
      aria-labelledby="new-ferret-heading"
      className="mx-auto flex h-full min-h-0 w-full max-w-[800px] flex-1 flex-col overflow-y-auto px-3 pb-3"
    >
      <div className="mb-4 mt-0 flex min-h-control items-center gap-2.5 sm:mt-3">
        <button className="text-meta text-muted hover:text-fg" onClick={() => onBack(back.path)} type="button">
          {back.label}
        </button>
        {/* The phone's top bar already says "New ferret", so the page's own heading is for a screen reader only there. */}
        <h1
          className="sr-only m-0 min-w-0 flex-1 truncate text-title font-semibold tracking-tight sm:not-sr-only"
          id="new-ferret-heading"
        >
          New ferret
        </h1>
        {continueOffered && formDrawn ? (
          <button
            className="ml-auto min-h-[var(--target-floor)] shrink-0 text-meta text-muted hover:text-fg"
            data-new-ferret-switch={starting}
            onClick={() => chooseStart(starting === 'continue' ? 'new' : 'continue')}
            type="button"
          >
            {starting === 'continue' ? 'Start a new one' : 'Continue a chat'}
          </button>
        ) : null}
      </div>

      {formDrawn ? null : <Loading kind="page" label="Reading this machine…" />}
      {awaitingPick && formDrawn ? (
        <section aria-label="Continue a conversation" data-new-ferret-continue="" id={CONTINUE_LIST_ID}>
          <PanelSlot
            daemon={daemon}
            props={{ picked: null, onPick: pick } satisfies NewFerretContinueSlotProps}
            slot={NEW_FERRET_CONTINUE_SLOT}
          />
        </section>
      ) : null}
      {/* Hidden, never unmounted, while the fields are first read or a conversation is being chosen: the words typed and
          every pick stay as they were. */}
      <div
        className={ONE_HEIGHT}
        data-new-ferret-form={formDrawn ? 'drawn' : 'reading'}
        {...(formDrawn && !awaitingPick ? {} : { hidden: true, style: { display: 'none' } })}
      >
        {body}
      </div>
    </main>
  );
}

/**
 * The Runtime field's place when the picker found NO runtime that can run a ferret: one sentence and one way forward,
 * rather than an empty list. Runtimes are added in Settings › Runtimes. The picker draws this node; the page hears
 * `onShown` so Start can say why it is unavailable.
 */
function NoFerretAccounts({
  onOpenSettings,
  onShown,
}: {
  readonly onOpenSettings: () => void;
  /** Told while this notice is on screen. */
  readonly onShown: (shown: boolean) => void;
}) {
  useEffect(() => {
    onShown(true);
    return () => onShown(false);
  }, [onShown]);
  return (
    <div
      className="flex flex-wrap items-center justify-between gap-sm rounded-panel border border-border-strong bg-surface-2 px-panel py-row-y"
      data-new-ferret-no-accounts=""
    >
      <p className="m-0 min-w-[14rem] flex-1 text-ui leading-base text-fg-soft">
        No runtime on this machine can run ferrets yet. Add a login (Claude Code or Codex) and it appears here, ready.
      </p>
      <Button onClick={onOpenSettings} type="button" variant="primary">
        Add a login
      </Button>
    </div>
  );
}
