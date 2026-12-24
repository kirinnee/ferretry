/**
 * ONE OPEN ASK (owner, 2026-12-23: "agenda is just a smaller view of a convo"): what is asked, over the ferret's REAL composer.
 *
 * One column, always in this order (`ask-view.ts` decides the words, this file only places them):
 *
 *   head    the topic (short; two lines at most), a clock (Later), "…" (Skip, Later at…, Copy link, Not needed) and an X; under it only a state that matters (snoozed until, answered), never who, when or its number
 *   about · background (closed when long) · where we are, each with a quiet "Ask" that quotes it into the composer
 *   need    WHAT I NEED FROM YOU: the ask, then the options BELOW it, all the same size, my pick marked (Skip, Later and Not needed are the clock and "…" on top)
 *   more    the ferret's further tabs, closed until opened
 *   reply   that ferret's own composer (Conversation's panel in the `agenda.conversation` slot), always on screen, never scrolled away
 *
 * A REPLY IS AN ORDINARY MESSAGE in that ferret's conversation, which names the ask. There is no second text box: words typed below
 * travel with whichever answer is pressed, and an ask that wants words (a question) is answered by Send itself. Only where no
 * composer can be drawn (a machine's own ask, a machine without Conversation) does an answer that needs words get a box of its own.
 *
 * An answer shows at once (the ask leaves every list the moment it is given); once the machine has it the page leaves by itself, back to where it was opened, which says "With your ferret: <answer>". A
 * refusal says the machine's own words and the ask is back where it was. An ask another plugin owns draws that plugin's card
 * by its RAISER (`ask-renderers.tsx`), in the place of the options.
 */

import {
  type KeyboardEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { flushSync } from 'react-dom';
import { AGENDA_CONVERSATION_SLOT, type AgendaConversationSlotProps } from '../../../contract/index.ts';
import { useAgendaReferenceFacts } from '../../hooks/use-agenda-reference-facts.ts';
import { useAsk } from '../../hooks/use-ask.ts';
import { useAskTabs } from '../../hooks/use-ask-tabs.ts';
import { useKept } from '../../hooks/use-kept.ts';
import { agendaReferenceSurface } from '../../lib/agenda-references.ts';
import { type AgendaRound, type AgendaRoundReply, answerAgendaRound, roundMatch } from '../../lib/agenda-round.ts';
import type { AgendaRuntime } from '../../lib/agenda-runtime.ts';
import { mayHaveArrived } from '../../lib/agenda-call.ts';
import { useAgendaLinks } from '../../lib/agenda-links.ts';
import type { AnswerOutcome } from '../../lib/ask-answers.ts';
import { laterAct } from '../../lib/later-act.ts';
import { filesLine } from '../../lib/answer-files.ts';
import { noteAnswered, noteApproved } from '../../lib/answered-notice.ts';
import { closedWord } from '../../lib/closed-words.ts';
import { choiceSent, NOT_SURE, type Sent } from '../../lib/answer-words.ts';
import {
  type AskAnswer,
  askAnswers,
  boardOf,
  descriptionTextTarget,
  formAnswer,
  isMachineAsk,
  notNeededBody,
} from '../../lib/ask-answer.ts';
import { pacificMoment } from '../../lib/ask-time.ts';
import { heldChangeHref, isHeldChange, OPEN_HELD_LABEL } from '../../lib/held-change.ts';
import { laterUntil, useSortPreferences } from '../../lib/sort-preferences.ts';
import {
  aboutOf,
  backgroundOf,
  isLong,
  isWhereTab,
  needOf,
  plainTitle,
  quotesPart,
  recommendedOf,
  sectionQuote,
} from '../../lib/ask-view.ts';
import { ferretLabel } from '../../lib/ferret-names.ts';
import {
  Button,
  composeQuotedDraft,
  composerQuoteTarget,
  type ComposerQuoteTarget,
  setComposerMarks,
  daemonFerretScope,
  PanelSlot,
  ReferenceSurfaceProvider,
  useFerretWorkspace,
  useProjectReferences,
  useReferenceSurface,
  useRouter,
  useSlotHasUsablePanels,
  WorkProse,
} from '../../shell.ts';
import { WhatChanged } from '../changes/what-changed.tsx';
import { DeckReporter } from '../deck/deck-reporter.tsx';
import type { AskDeckSeam, LaterAct } from '../deck/deck-seam.ts';
import { AgendaRoundForm, AgendaRoundWords, roundChoices, roundIsOpen, useAgendaRound } from './agenda-round.tsx';
import { AskHead } from './ask-head.tsx';
import { type AskChoice, AskNeed } from './ask-need.tsx';
import { askFormFor, askFromOf } from './ask-renderers.tsx';
import { forgetKept } from '../../hooks/use-kept.ts';
import { currentRound, itemPageOf } from '../../lib/item-page.ts';
import { itemDraftKey } from './item/item-sections.tsx';
import { ItemRound } from './item/item-round.tsx';
import { AskSection } from './ask-section.tsx';
import { AskLaterBar, AskTools, OwnTime } from './ask-top.tsx';
import { AskForm } from './ask-form.tsx';
import { useOlderForm } from '../../hooks/use-older-form.ts';

/** Where an answer stands on this page. */
type Phase =
  | { readonly kind: 'idle' }
  | { readonly kind: 'sending' }
  | { readonly kind: 'sent'; readonly maybe: boolean }
  | { readonly kind: 'refused'; readonly message: string };

const wordsOf = (failure: unknown): string =>
  failure instanceof Error && failure.message !== '' ? failure.message : 'The machine did not take that answer.';

export interface AskPageProps {
  readonly runtime: AgendaRuntime;
  readonly ask: string;
  /** Where the X goes. */
  readonly onBack: () => void;
  /** Sort quickly: the deck this page is a card of (`features/deck`). Without it the page is exactly the page. */
  readonly deck?: AskDeckSeam | undefined;
  /** Sort quickly: Skip goes on to the next item and sends nothing. On its own the page's Skip is the way back. */
  readonly onSkip?: (() => void) | undefined;
  /** What the X is called: where it goes ("Back to the chat"). */
  readonly closeLabel?: string;
}

/** What the ask's words may link to: the ferrets this machine names, the projects it holds and, for an ask from a ferret, that ferret's files. */
function AskReferences({
  runtime,
  ferret,
  children,
}: {
  readonly runtime: AgendaRuntime;
  readonly ferret: string | undefined;
  readonly children: ReactNode;
}) {
  const { navigate } = useRouter();
  const workspace = useFerretWorkspace();
  const subject = useMemo(
    () =>
      ferret === undefined
        ? undefined
        : {
            id: ferret,
            showFiles: () => {
              if (workspace?.ferret === ferret) workspace.showPanel('files');
            },
          },
    [ferret, workspace],
  );
  const facts = useAgendaReferenceFacts(runtime, navigate, subject);
  const outer = useReferenceSurface();
  // `+project`: proved by the owner of the project list on THIS machine, unless the surface the ask sits in already proves it.
  const projects = useProjectReferences(facts.daemonId, ferret, navigate);
  const surface = useMemo(
    () => ({
      ...(outer.projectReferenceResolver === undefined ? projects : {}),
      ...agendaReferenceSurface(outer, facts),
    }),
    [outer, facts, projects],
  );
  return <ReferenceSurfaceProvider surface={surface}>{children}</ReferenceSurfaceProvider>;
}

/** How long the message box may take to say whether it takes words, before an answer gets a box of its own. */
const COMPOSER_WAIT_MS = 4_000;

/** An answer is words; a file or a place in the box goes only with a message, so an answer never leaves it behind unsaid. */
const HOLDS_MORE =
  'An answer is words only. Take the file or place out of the message box, or send it as a message first.';

/** What the press took from the box: the box it holds (its one guard) and the files of that moment, or the sentence that says why no answer goes. */
type Taken =
  | {
      readonly ok: true;
      readonly ids: readonly string[];
      readonly box: ComposerQuoteTarget | null;
      readonly token?: number | undefined;
    }
  | { readonly ok: false; readonly stop: string };
type Held = Extract<Taken, { readonly ok: true }>;
const NO_FILES: Held = { ok: true, ids: [], box: null };

/** The wire's refusal of a field it does not know (a machine older than this app) reads as this, only when files were sent. */
const NOT_SAVED = 'Your files are not saved yet, so nothing was sent. Try again in a moment.';
const BOX_CHANGED =
  'The files in the box changed while your answer was being prepared, so nothing was sent. Press again.';
const TODO_NO_FILES = 'A to-do cannot take files yet. Send the file as a message first.';
const TODO_AGAIN = 'Press Mark all as done again.';
const CANNOT_TAKE_FILES = 'This answer cannot take files. Send them as a message first.';
const STILL_READING = 'Still reading what you sent before.';
const STILL_UPLOADING = 'One file is still uploading. Press again when it is done.';
const sendingLine = (files: number): string =>
  files === 0 ? 'Sending your answer…' : `Sending your answer with ${files} file${files === 1 ? '' : 's'}…`;
const isNotSent = (failure: unknown): boolean => (failure as { notSent?: boolean } | null)?.notSent === true;
const OLDER_MACHINE = ' If this machine is older than this app, update the machine to answer with files.';

/** Escape belongs to a field or an editor that has the focus (it may leave a mode there); on a button or a link it closes the page. */
const ownsKeys = (target: EventTarget): boolean =>
  target instanceof HTMLElement && target.closest('input, textarea, select, [contenteditable]') !== null;

/** What a round's reply sent, for "With your ferret: …" (or "Sent to your ferret." for a form). */
const roundSent = (round: AgendaRound, reply: AgendaRoundReply): Sent | undefined =>
  reply.type === 'choice' && round.action.type === 'choice'
    ? choiceSent(round.action.options.find(option => option.id === reply.choice)?.label)
    : reply.type === 'got-it'
      ? choiceSent('Got it')
      : reply.type === 'form'
        ? { sent: 'form' }
        : undefined;

/** What a Later left: when the item comes back (the machine has it), and whether another act on it is on its way. */
interface LaterState {
  readonly at: Date;
  readonly busy: boolean;
}

export function AskPage({ runtime, ask: id, onBack, onSkip, closeLabel = 'Back to the agenda', deck }: AskPageProps) {
  const { row, read, reload } = useAsk(runtime, id);
  const links = useAgendaLinks();
  const { navigate } = useRouter();
  const names = useSyncExternalStore(runtime.names.subscribe, runtime.names.getSnapshot, runtime.names.getSnapshot);
  useEffect(() => {
    void runtime.names.read(runtime.client);
  }, [runtime]);
  /** The words typed where no composer can take them (see the header). */
  const [text, setText] = useKept<string>(runtime.store, `${runtime.connection.daemonId}/${id}/words`);
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' });
  /** A line about the composer: what to type first, or that a reply went. */
  const [hint, setHint] = useState<string | null>(null);
  /** Which button was pressed, so only that one spins while the answer is on its way. */
  const [pressed, setPressed] = useState<string | null>(null);
  /** "Not needed" was pressed on this version: the item is closed by the next press, and a rewrite takes the question away. */
  const [sureOf, setSureOf] = useState<number | null>(null);
  /** The Later this page sent, for "Back at … · Change · Undo". */
  const [later, setLater] = useState<LaterState | null>(null);
  /** A Later's own refusal or doubt, in words. */
  const [laterNote, setLaterNote] = useState<string | null>(null);
  /** The field for a time of the owner's own is open. */
  const [own, setOwn] = useState(false);
  const daemon = runtime.connection.daemonId;
  const shown = read.kind === 'ready' ? read.ask : undefined;
  const subject = shown ?? row;
  const tabs = useAskTabs(runtime, id, shown === undefined || shown.type === 'input' ? undefined : shown.version);
  /** An agenda ask (an E7a object, whoever raised it) is answered in its own round, never with the generic Done row. */
  const agenda = subject?.type === 'agenda';
  const [roundTurn, setRoundTurn] = useState(0);
  // Read again after a reply, and when the ask itself was rewritten.
  const round = useAgendaRound(runtime, id, agenda, `${roundTurn}:${shown?.version ?? 0}`);
  /** An older form (a form ask that is no agenda object): its fields stand on the page, read from the ferret's own item. */
  const olderForm = useOlderForm(
    runtime,
    subject?.state === 'open' && shown !== undefined && shown.type === 'form' && !agenda && !isMachineAsk(shown)
      ? { ferret: boardOf(shown), id, version: shown.version }
      : undefined,
  );
  // A NEW open round (rewritten since, or the next one after a reply) starts with nothing pressed and no "Sent" lock; a refusal's
  // words stay until the next press, so the owner can read why the round moved on.
  const roundEtag = round.kind === 'ready' && round.round.state === 'open' ? round.round.etag : undefined;
  const lastEtag = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (roundEtag === undefined) return;
    if (lastEtag.current !== undefined && lastEtag.current !== roundEtag) {
      setPhase(held => (held.kind === 'sent' ? { kind: 'idle' } : held));
      setPressed(null);
    }
    lastEtag.current = roundEtag;
  }, [roundEtag]);

  // ---- THE COMPOSER BELOW: that ferret's own, drawn by Conversation ------------------------------------------------
  const from = subject === undefined ? undefined : askFromOf(subject, names);
  const ferret = from?.ferret;
  // Never beside a secret: a password typed into a chat box would go to the ferret as a message (guarantee I109).
  const hasConversation = useSlotHasUsablePanels(daemon, AGENDA_CONVERSATION_SLOT);
  const drawsComposer = hasConversation && ferret !== undefined && subject?.type !== 'input';
  /** Whether that composer can take words, as Conversation says it (a stopped, unread or moved ferret takes none); unknown until it does. */
  const [usable, setUsable] = useState<boolean | undefined>(undefined);
  const canType = drawsComposer && usable === true;
  // Conversation's half can fail to load, or its first read can hang: then nothing ever says so, and the answer must not wait for it.
  const [waited, setWaited] = useState(false);
  const unsaid = drawsComposer && usable === undefined;
  useEffect(() => {
    if (!unsaid) return undefined;
    const timer = setTimeout(() => setWaited(true), COMPOSER_WAIT_MS);
    return () => clearTimeout(timer);
  }, [unsaid]);
  /** A box of its own only where no composer can take the words, and never taken away with words in it. */
  const ownBox = !drawsComposer || usable === false || (unsaid && waited) || text !== '';
  const composer = useCallback(
    () => (ferret === undefined ? null : composerQuoteTarget(daemonFerretScope({ daemonId: daemon }, ferret, id))),
    [daemon, ferret, id],
  );
  const words = (): string => text.trim() || (composer()?.draft().trim() ?? '');
  // The ferret runs again: what was typed in the box of our own goes into its composer, so only one box ever holds the answer.
  const sending = phase.kind === 'sending';
  useEffect(() => {
    if (!canType || sending || text === '') return;
    const box = composer();
    if (box === null) return;
    box.replaceDraft([box.draft().trim(), text.trim()].filter(part => part !== '').join('\n\n'));
    setText(() => '');
  }, [canType, composer, sending, setText, text]);
  /**
   * WHAT IS IN THE BOX IS A QUESTION from the moment a part of the ask is asked about (or quoted) until the box is empty or the owner says
   * it is the answer: Send then sends a message. Kept with the words over the X, and no late receipt changes it.
   */
  const [draftIs, setDraftIs] = useKept<'question' | 'answer'>(runtime.store, `${daemon}/${id}/draft`);
  const [asked, setAsked] = useState(0);
  const asking = draftIs === 'question';
  /** The pick that waits because words are typed: a round's reply is a pick and nothing else, and nothing typed is left behind unsaid. */
  const [heldPick, setHeldPick] = useState<{ readonly etag: string; readonly reply: AgendaRoundReply } | null>(null);
  // Words in the composer, held as state so the line "your words are not sent with this" shows BEFORE the press, as he types.
  const [typedWords, setTypedWords] = useState(false);
  useEffect(() => {
    setTypedWords((composer()?.draft().trim() ?? '') !== '');
  }, [composer]);
  /** The word typed to confirm a risky yes: for the round it was typed on, and never kept past the page. */
  const [confirming, setConfirming] = useState<{ readonly etag: string; readonly typed: string }>({
    etag: '',
    typed: '',
  });
  const onDraft = useCallback(
    (typed: string): void => {
      setTypedWords(typed.trim() !== '');
      // Once asked, still a question with the quote taken out of it: until it is sent (the box empties) or the owner says otherwise.
      setDraftIs(held => (typed.trim() === '' ? '' : held === '' && quotesPart(typed) ? 'question' : held));
      // Other words, other question: a pick held back for the last ones is pressed again.
      setHeldPick(null);
    },
    [setDraftIs],
  );
  const askAbout = useCallback(
    (label: string, part: string): void => {
      const box = composer();
      box?.replaceDraft(composeQuotedDraft(box.draft(), sectionQuote(label, part)));
      setDraftIs(() => 'question');
      setAsked(count => count + 1);
    },
    [composer, setDraftIs],
  );
  const onAsk = canType ? askAbout : undefined;

  /** When a Later with no other word comes back: this device's own choice (Settings), the same as in the deck. */
  const sorting = useSortPreferences();
  const usualLater = (now: Date): Date => laterUntil(sorting.later, now);
  /** In a deck whose owner chose the menu: the page's clock and "…" put the item off through the deck. */
  const inMenu = deck?.laterAt !== undefined && sorting.show === 'menu';
  /** Set the moment a press starts, so a second press in the same frame (before the page redraws) sends nothing. */
  const giving = useRef(false);
  /** This page has put the round off once: its etag has moved, so the next Later reads it again. */
  const parked = useRef(false);
  /** False once this page is gone: a late reply never takes the owner away from whatever they opened since. */
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);
  // An ask this page saw OPEN that its writer then closes with the owner's yes (a repository's commands approved on the page): at THAT
  // moment, and only if nothing is unsent, the page leaves by itself and the place it goes back to says "Approved: <title>". With words
  // or a file unsent, or a send on its way, it stays, says so on itself, keeps every word usable, and never leaves later by itself.
  // A closed ask opened from the Log never leaves.
  const sawOpen = useRef(false);
  const wordsNow = useRef(words);
  wordsNow.current = words;
  const [approvedStays, setApprovedStays] = useState<string | null>(null);
  useEffect(() => {
    if (shown === undefined) return;
    if (shown.state === 'open') {
      sawOpen.current = true;
      return;
    }
    if (!sawOpen.current || shown.closeReason !== 'approved' || deck !== undefined || !here.current) return;
    sawOpen.current = false;
    // The page cannot know the draft when the message box belongs on it but is not mounted, or has not said yet whether it is usable.
    const cannotKnow = drawsComposer && usable !== false && (composer() === null || usable === undefined);
    const unsent = cannotKnow || wordsNow.current() !== '' || composer()?.holdsMore?.() === true || giving.current;
    if (unsent) {
      setApprovedStays(shown.title);
      return;
    }
    noteApproved(shown.title);
    onBack();
  }, [shown, deck, onBack, composer, drawsComposer, usable]);
  /**
   * WHAT THIS PRESS TAKES FROM THE BOX, read ONCE at the press, under the box's ONE guard (taken at once, before anything can wait): from here
   * to a definite outcome the whole box stands still, so what is sent is what was read. A place never goes with an answer; a file still
   * uploading, waiting or failed stops the press with a sentence. A composer that cannot hold a guard (older) keeps today's rule: anything in
   * the box beyond words stops the answer.
   */
  const takeBox = (): Taken => {
    const box = composer();
    if (box === null) return NO_FILES;
    if (box.grab === undefined)
      return box.holdsMore?.() === true ? { ok: false, stop: HOLDS_MORE } : { ok: true, ids: [], box };
    const grabbed = box.grab(sendingLine);
    if (!grabbed.ok) return { ok: false, stop: grabbed.why };
    const files = grabbed.files;
    // A file named in an earlier answer must wear its mark before a new answer can take it: until the rounds are read, no press takes files.
    const unread = files.ids.length > 0 && agenda && round.kind !== 'ready';
    const stop = unread
      ? STILL_READING
      : files.place
        ? HOLDS_MORE
        : files.failed
          ? 'A file did not go up. Take it out of the box or try it again, then answer.'
          : files.pending
            ? STILL_UPLOADING
            : undefined;
    if (stop !== undefined) {
      box.free?.(grabbed.token);
      return { ok: false, stop };
    }
    return { ok: true, ids: files.ids, box, token: grabbed.token };
  };
  /** The machine's own copy of this box must name exactly these files, and the same mounted box must still show them right before the request. */
  const confirmBox = async (taken: Held): Promise<void> => {
    if (taken.ids.length === 0) return;
    if ((await taken.box?.confirmIds?.(taken.ids, taken.token)) !== true)
      throw Object.assign(new Error(NOT_SAVED), { notSent: true });
  };
  /** The last look, in the SAME step as the request (no await between this and the call): from the live state of this very box, for this very press. */
  const lastLook = (taken: Held): void => {
    if (taken.ids.length === 0) return;
    if (taken.box?.same?.(taken.ids, taken.token) !== true)
      throw Object.assign(new Error(BOX_CHANGED), { notSent: true });
  };
  const give = async (
    key: string,
    body: ReturnType<AskAnswer['body']>,
    said = '',
    sent?: Sent,
    held: Held = NO_FILES,
  ): Promise<void> => {
    const files = held.ids;
    // An answer that cannot carry files (Need more info, a dismissal) never takes them: the press does nothing but say so, and nothing is cleared.
    // Asked BEFORE the deck is told anything, so nothing is left to give back there.
    if (files.length > 0 && body.action !== 'resolve') {
      held.box?.free?.(held.token);
      setHint(CANNOT_TAKE_FILES);
      return;
    }
    if (subject === undefined || giving.current || deck?.onSending(id) === false) {
      held.box?.free?.(held.token);
      return;
    }
    giving.current = true;
    setHint(null);
    setPressed(key);
    setPhase({ kind: 'sending' });
    try {
      await confirmBox(held);
      const withFiles = files.length > 0 && body.action === 'resolve' ? { ...body, attachmentIds: [...files] } : body;
      lastLook(held);
      const outcome = await runtime.answers.give(daemon, subject, withFiles);
      // The words went with the answer: they leave the composer, unless something else was typed meanwhile or nobody knows they arrived.
      const box = composer();
      if (outcome === 'sent' && said !== '' && box?.draft().trim() === said) {
        // The card or the page is gone at once: the cleared box is drawn first, so its saved draft is cleared too and never comes back.
        flushSync(() => box.replaceDraft('', { focus: false }));
      }
      if (outcome === 'sent') setText(typed => (typed.trim() === said ? '' : typed));
      // Only a plain yes lets the files go, exactly the PRESSED ones, cleared through the shared draft and acknowledged before the page leaves;
      // on a doubt everything stays and the same press can be repeated.
      if (outcome === 'sent' && files.length > 0) await held.box?.release?.(files, held.token);
      // An older form's kept picks (its key is the form's own) go the same way, once the machine has said yes.
      if (outcome === 'sent') forgetKept(runtime.store, `${daemon}/${id}/form`);
      // Not needed, Skip and every other act the machine took also ends the round for good: what was kept for it leaves this device.
      if (outcome === 'sent' && readyRound !== undefined) {
        forgetKept(runtime.store, itemDraftKey(daemon, id, currentRound(readyRound)));
        forgetKept(runtime.store, `${daemon}/${readyRound.id}/form/${readyRound.agenda.rounds.length}`);
      }
      setPhase({ kind: 'sent', maybe: outcome === 'maybe' });
      reload();
      // The machine has it. In a deck the deck moves on (its own bar says what was sent); on its own the page leaves by itself, and the
      // place it goes back to says what was sent. A doubt stays, with its sentence.
      if (outcome === 'sent') {
        if (deck !== undefined) deck.onSent(id, sent);
        else {
          noteAnswered(sent);
          if (here.current) onBack();
        }
      } else deck?.onUnknown(id);
    } catch (failure) {
      deck?.onRefused(id);
      setPhase({
        kind: 'refused',
        message: files.length > 0 && !isNotSent(failure) ? `${wordsOf(failure)}${OLDER_MACHINE}` : wordsOf(failure),
      });
      // A changed ask is a usual reason for a refusal: what is on screen is read afresh.
      reload();
    } finally {
      // Free on every outcome: yes, a refusal, a doubt, a failure. A box that has gone away is not touched.
      held.box?.free?.(held.token);
      giving.current = false;
    }
  };
  /** Presses one answer with the words that are typed; an answer that needs words asks for them first, in the composer. */
  const press = (answer: AskAnswer): void => {
    const taken = takeBox();
    if (!taken.ok) {
      setHint(taken.stop);
      return;
    }
    const said = words();
    if (answer.needsText && said === '') {
      taken.box?.free?.(taken.token);
      const box = composer();
      box?.replaceDraft(box.draft());
      setHint(`Write it in the message box below, then press ${answer.label}.`);
      return;
    }
    void give(answer.key, answer.body(said), said, choiceSent(answer.label), taken);
  };
  /** A to-do's "Mark all as done" waits for its ticks: the box as it was at the press, until its answer (or its refusal). */
  const todoPress = useRef<{ readonly had: boolean; readonly instance: object | null } | null>(null);
  /** The box of a to-do's press is gone, another one stands for the item, it holds something now, or this page left: its answer does not go. */
  const todoMoved = (pressed: { readonly had: boolean; readonly instance: object | null }): boolean => {
    const box = composer();
    return (
      !here.current ||
      (pressed.had && box === null) ||
      (box?.instance ?? null) !== pressed.instance ||
      box?.holdsMore?.() === true
    );
  };
  /** The deck's lock was taken when "Mark all as done" was pressed, before the answer itself. */
  const deckHeld = useRef(false);
  /** The press of "Mark all as done": the deck locks now, not after the ticks (a swipe in between could otherwise lose the answer). */
  const working = (on: boolean): boolean => {
    // "Mark all as done" waits for its ticks BEFORE the answer takes the box: a file in the box would be taken after that wait, as a batch the
    // owner may have changed or left. A to-do's finish never takes files: the press stops here (in a deck or on its own), says so, and nothing is ticked.
    if (on && composer()?.holdsMore?.() === true) {
      setHint(TODO_NO_FILES);
      return false;
    }
    // What the box was when the press was made: the answer after the ticks goes only into the SAME box and only while it still holds nothing.
    todoPress.current = on ? { had: composer() !== null, instance: composer()?.instance ?? null } : null;
    if (deck === undefined) return true;
    if (on) {
      if (deckHeld.current) return true;
      if (deck.onSending(id) === false) return false;
      deckHeld.current = true;
      return true;
    }
    // The ticks did not all come back: nothing is sent, and the deck opens again.
    if (deckHeld.current) {
      deckHeld.current = false;
      deck.onRefused(id);
    }
    return true;
  };
  const choose = async (held: AgendaRound, reply: AgendaRoundReply, without = false): Promise<void> => {
    if (giving.current) {
      working(false);
      return;
    }
    // The answer of a to-do's "Mark all as done" never picks up a batch of its own: a file that came in during the ticks, a box that is gone, or
    // one that shows another item stops it. The ticks stay; the owner presses again.
    const pressed = todoPress.current;
    todoPress.current = null;
    if (pressed !== null && todoMoved(pressed)) {
      working(false);
      setHint(TODO_AGAIN);
      return;
    }
    if (words() !== '' && !without) {
      working(false);
      setHint(null);
      setHeldPick({ etag: held.etag, reply });
      return;
    }
    // A Later is no answer: it never takes files, and the files stay where they are.
    // A to-do's finish takes no batch after its ticks: its request carries no files at all.
    const taken: Taken = reply.type === 'later' || pressed !== null ? NO_FILES : takeBox();
    if (!taken.ok) {
      working(false);
      setHint(taken.stop);
      return;
    }
    setHeldPick(null);
    // A to-do's "Mark all as done" took the deck's lock when it was pressed (it waits for its ticks first): that lock is this send's.
    if (!deckHeld.current && deck?.onSending(id) === false) {
      taken.box?.free?.(taken.token);
      return;
    }
    deckHeld.current = false;
    giving.current = true;
    let sentIds: readonly string[] = [];
    setHint(null);
    setPressed(reply.type === 'choice' ? reply.choice : reply.type);
    setPhase({ kind: 'sending' });
    try {
      await confirmBox(taken);
      lastLook(taken);
      // The last look of a to-do, in the same step as the request.
      if (pressed !== null && todoMoved(pressed)) throw Object.assign(new Error(TODO_AGAIN), { notSent: true });
      sentIds = taken.ids;
      await answerAgendaRound(runtime.client, held, reply, sentIds);
      // The machine has it: exactly the PRESSED files leave the box, acknowledged by the shared draft before the page leaves.
      if (sentIds.length > 0) await taken.box?.release?.(sentIds, taken.token);
      // The machine has TAKEN it: what was kept on this device for this round goes now, before the page leaves (an effect of a closing page may never run).
      forgetKept(runtime.store, itemDraftKey(daemon, id, currentRound(held)));
      forgetKept(runtime.store, `${daemon}/${held.id}/form/${held.agenda.rounds.length}`);
      setPhase({ kind: 'sent', maybe: false });
      reload();
      setRoundTurn(turn => turn + 1);
      // In a deck the deck moves on; on its own the page leaves by itself, only while it is still open on this item.
      if (deck !== undefined) deck.onSent(id, roundSent(held, reply));
      else {
        noteAnswered(roundSent(held, reply));
        if (here.current) onBack();
      }
    } catch (failure) {
      // A refusal says its status; a line that broke without one leaves nobody knowing whether the machine took it.
      if (mayHaveArrived(failure)) deck?.onUnknown(id);
      else deck?.onRefused(id);
      // Nothing is in flight any more: the same button can be pressed again, and the round is read afresh (a stale etag is why a reply is refused).
      setPressed(null);
      setPhase({
        kind: 'refused',
        message: sentIds.length > 0 && !isNotSent(failure) ? `${wordsOf(failure)}${OLDER_MACHINE}` : wordsOf(failure),
      });
      setRoundTurn(turn => turn + 1);
    } finally {
      taken.box?.free?.(taken.token);
      giving.current = false;
    }
  };
  const onKeyDown = (event: KeyboardEvent<HTMLElement>): void => {
    // A menu drawn over the page still bubbles its keys here (a portal): they are the menu's.
    if (event.key !== 'Escape' || event.defaultPrevented || !(event.target instanceof Node)) return;
    if (!event.currentTarget.contains(event.target) || ownsKeys(event.target)) return;
    // An open menu (Later) closes first; its own listener hears the key after this one.
    if (event.currentTarget.querySelector('[aria-haspopup][aria-expanded="true"]') !== null) return;
    event.preventDefault();
    onBack();
  };

  // A file already named in a recorded answer of this item wears a quiet line in the box. Nothing is removed: the owner decides (it goes
  // again if he leaves it, seen and wanted).
  const sentBefore =
    (agenda && round.kind === 'ready' ? round.round : undefined)?.agenda.rounds
      .flatMap(each => each.reply?.answer.attachmentIds ?? [])
      .join(',') ?? '';
  useEffect(() => {
    if (sentBefore === '' || ferret === undefined) return;
    setComposerMarks(
      daemonFerretScope({ daemonId: daemon }, ferret, id),
      sentBefore.split(','),
      'went with your last answer',
    );
  }, [sentBefore, daemon, ferret, id]);

  if (subject === undefined) {
    return (
      <section aria-label="Open ask" className="fy-page-fill fy-ask-page" data-ask-page="" onKeyDown={onKeyDown}>
        <article className="kt-panel fy-ask-sheet">
          <AskHead
            closeLabel={closeLabel}
            onClose={onBack}
            title={read.kind === 'reading' ? 'Opening…' : read.kind === 'gone' ? 'Not here any more' : 'Not read'}
          />
          <p className="fy-ask-page__line" role={read.kind === 'reading' ? 'status' : 'alert'}>
            {read.kind === 'reading'
              ? 'Reading…'
              : read.kind === 'gone'
                ? 'That ask isn’t on this machine any more.'
                : 'Couldn’t read that ask.'}
          </p>
        </article>
      </section>
    );
  }

  const open = subject.state === 'open';
  // Facts still on their way hold the answers back: a rewritten ask is never approved beside what the last version said.
  const sendable =
    phase.kind !== 'sending' && phase.kind !== 'sent' && tabs.state !== 'reading' && later?.busy !== true;
  const who = ferretLabel(names, ferret);
  const drawn =
    shown === undefined || (from === undefined && shown.raiser !== 'mcp' && shown.raiser !== 'loops')
      ? {}
      : askFormFor(daemon, shown, from ?? { ferret: '', ferretName: '' });
  // A closed approval of repository files (or of a Loops watch or stopped loop) is a record: what was asked about, never the live card, which could approve what is there now.
  const forms: ReturnType<typeof askFormFor> =
    !open && (shown?.raiser === 'mcp' || shown?.raiser === 'loops') && drawn.planForm !== undefined ? {} : drawn;
  /** Another plugin draws this ask's own part: it says the background itself. */
  const owned = forms.planForm !== undefined || forms.inputForm !== undefined || forms.details !== undefined;
  /** The plugin that owns the answer draws its own controls: a generic button or box beside them would answer past it. */
  const answersItself = forms.planForm !== undefined || forms.inputForm !== undefined;
  const card = owned ? (
    <>
      {forms.details}
      {forms.planForm}
      {forms.inputForm}
    </>
  ) : undefined;
  const answers = shown === undefined || !open || answersItself || olderForm.state !== 'none' ? [] : askAnswers(shown);
  /** An ask that is answered in words has one answer, and the composer's own Send is it. */
  const inWords = answers.length === 1 && answers[0]?.needsText === true ? answers[0] : undefined;
  const recommended = recommendedOf(
    shown?.recommendation,
    answers.map(answer => answer.label),
  );
  const details = new Map((shown?.options ?? []).map(option => [option.label, option.description]));
  const readyRound = agenda && round.kind === 'ready' ? round.round : undefined;
  // An item page decides who draws the answers by its TYPE, never by the round's action: a to-do and a long form are answered by their own
  // parts (ticks and Mark all as done, sections and Send), so this page draws no choice and no round form for them.
  const itemPage = readyRound === undefined ? undefined : itemPageOf(readyRound);
  const itemAnswers = itemPage?.type === 'todo' || itemPage?.type === 'long-form';
  const match = readyRound === undefined ? undefined : roundMatch(readyRound);
  const confirmTyped = confirming.etag === readyRound?.etag ? confirming.typed : '';
  /** A held configuration change is opened, never answered here: one button, to its card in Settings › Files. */
  const heldChange =
    open && subject !== undefined && isHeldChange({ raiser: subject.raiser, raiseKey: shown?.raiseKey });
  const choices: readonly AskChoice[] = heldChange
    ? [{ key: 'open-held', label: OPEN_HELD_LABEL, onPress: () => navigate(heldChangeHref(daemon)) }]
    : readyRound !== undefined && open
      ? itemAnswers
        ? []
        : roundChoices(readyRound, reply => {
            // In a deck a round's own Later carries a time too (the deck's default), never the daemon's 14 days.
            if (reply.type === 'choice' && reply.choice === match?.yes) {
              // The button is off until the word is right; the word goes with this one pick and nowhere else.
              if (confirmTyped.trim() === match.text) void choose(readyRound, { ...reply, match: match.text });
            } else if (reply.type !== 'later') void choose(readyRound, reply);
            else void choose(readyRound, { type: 'later', until: usualLater(new Date()).toISOString() });
          })
      : inWords !== undefined && !ownBox
        ? []
        : answers.map(answer => ({
            key: answer.key,
            label: answer.label,
            detail: details.get(answer.label),
            recommended: answer.label === recommended.label,
            onPress: () => press(answer),
          }));
  const need = shown === undefined ? undefined : needOf(shown);
  const about = shown === undefined || readyRound !== undefined ? undefined : aboutOf(shown);
  const background = shown === undefined || owned || agenda ? undefined : backgroundOf(shown.context);
  const where = tabs.tabs.filter(isWhereTab);
  const more = tabs.tabs.filter(tab => !isWhereTab(tab));
  /** A notice is read, never put off; a plugin that takes the answer itself offers its own No (MCP's cards have none). */
  const putOff =
    open && shown !== undefined && shown.type !== 'notice' && (forms.planForm === undefined || shown.raiser === 'mcp');
  /**
   * LATER from the clock or "…": sent at once through the page's own answers, never held back by the words in the box. The page stays,
   * says when the item is back, and offers Change and Undo; a refusal or a doubt says so in words.
   */
  /** Puts the item off until `until` (an instant), or brings it back (`null`): an agenda round by its own reply, the rest by the owner's snooze. */
  const laterWith = async (until: string | null): Promise<AnswerOutcome> => {
    if (subject === undefined) return 'maybe';
    if (!agenda) return await laterAct(runtime, daemon, subject, undefined, until);
    if (readyRound === undefined) throw new Error('The item could not be read.');
    const seen = { round: readyRound, again: parked.current };
    // Set before it goes: a Later nobody knows about may have moved the etag too.
    if (until !== null) parked.current = true;
    const outcome = await laterAct(runtime, daemon, subject, seen, until);
    setRoundTurn(turn => turn + 1);
    return outcome;
  };
  const snooze = async (until: Date | null, keep: LaterState | null): Promise<void> => {
    // ONE ACT AT A TIME: an answer and a Later never travel together.
    if (subject === undefined || giving.current) return;
    giving.current = true;
    setLaterNote(null);
    setLater(held => (held === null ? { at: until ?? new Date(), busy: true } : { ...held, busy: true }));
    try {
      const outcome = await laterWith(until?.toISOString() ?? null);
      if (outcome === 'maybe') {
        // Nobody knows it arrived: only a Later the machine confirmed says "Back at"; this one says it is not sure.
        setLaterNote(NOT_SURE);
        setLater(keep === null ? null : { ...keep, busy: false });
      } else setLater(until === null ? null : { at: until, busy: false });
    } catch (failure) {
      setLater(keep === null ? null : { ...keep, busy: false });
      setLaterNote(wordsOf(failure));
      reload();
    } finally {
      giving.current = false;
    }
  };
  /** Only a notice has no clock; an agenda round is put off by its own reply, which needs the round read and open. */
  const canLater = putOff && sendable && (!agenda || (readyRound !== undefined && roundIsOpen(readyRound)));
  /** Sort quickly: the one thing a swipe can do for this item, a Later the machine takes; `null` where it cannot. */
  const deckLater: LaterAct | null = deck === undefined || !open || !canLater ? null : laterWith;
  const sure = shown !== undefined && sureOf === shown.version && sendable;
  const closeAsNotNeeded = (): void => {
    if (shown === undefined) return;
    if (composer()?.holdsMore?.() === true) {
      setHint(HOLDS_MORE);
      return;
    }
    const said = shown.type === 'input' ? '' : words();
    void give('not-needed', notNeededBody(shown, said), said, choiceSent('Not needed'));
  };
  const copyLink = (): void => {
    // The item's own address: in a deck the page's is the list's.
    const own = new URL(links.ask(daemon, boardOf(subject), subject.id), window.location.origin);
    void navigator.clipboard?.writeText(own.href).then(
      () => setHint('Link copied.'),
      () => setHint('Could not copy the link.'),
    );
  };
  // In a deck the page draws "…" once (Skip, Copy link, Not needed) and no clock: the deck's one Later is its swipe, with its own bar, Change and Undo.
  /** What is on screen, in one word: the item's version and its round's. The deck puts off only what was seen. */
  const seenVersion = `${shown?.version ?? 0}:${readyRound?.etag ?? ''}`;
  const tools =
    open && shown !== undefined ? (
      <AskTools
        disabled={!sendable}
        laterAt={usualLater}
        onCopyLink={copyLink}
        onLater={
          canLater && deck === undefined
            ? at => void snooze(at, later)
            : canLater && inMenu
              ? at => deck?.laterAt?.({ id, version: seenVersion }, at)
              : undefined
        }
        onNotNeeded={
          putOff && (!agenda || readyRound !== undefined) && sendable ? () => setSureOf(shown.version) : undefined
        }
        onOwnTime={() => setOwn(true)}
        // A notice on its own page has no Skip (the X does the same); in a deck Skip stays, or the menu mode would have no way on.
        onSkip={shown.type === 'notice' && deck === undefined ? undefined : (onSkip ?? onBack)}
      />
    ) : undefined;
  // Nothing is replied to a held change, so no "After you reply" line.
  const after = heldChange ? undefined : readyRound?.agenda.rounds.at(-1)?.after;
  const note = (
    <>
      {inWords !== undefined && !ownBox && sendable ? (
        asking ? (
          <p className="fy-ask-page__line" data-ask-asking="" role="status">
            Send asks your question; this stays open.{' '}
            <Button onClick={() => setDraftIs(() => 'answer')} size="sm" type="button" variant="quiet">
              It is my answer
            </Button>
          </p>
        ) : (
          <p className="fy-ask-page__line" data-ask-in-words="">
            Write your answer in the message box below.
          </p>
        )
      ) : null}
      {ownBox && (olderForm.state !== 'none' || answers.some(answer => answer.needsText) || text !== '') ? (
        <textarea
          aria-label="Your answer"
          className="fy-ask-page__note"
          onChange={event => {
            const typed = event.target.value;
            setText(() => typed);
          }}
          placeholder="Your answer"
          value={text}
        />
      ) : null}
      {heldPick === null || !open || readyRound?.etag !== heldPick.etag ? null : (
        <p className="fy-ask-page__line" data-ask-held="" role="status">
          This pick cannot carry the words in the message box. Send them first, or{' '}
          <Button
            busy={sending}
            disabled={!sendable || !roundIsOpen(readyRound)}
            onClick={() => void choose(readyRound, heldPick.reply, true)}
            size="sm"
            type="button"
            variant="quiet"
          >
            pick without them
          </Button>
        </p>
      )}
      {own ? (
        <OwnTime
          onCancel={() => setOwn(false)}
          onPick={at => {
            setOwn(false);
            // A card is put off only through its deck, also when the setting changed while this was open.
            if (deck !== undefined) deck.laterAt?.({ id, version: seenVersion }, at);
            else void snooze(at, later);
          }}
        />
      ) : null}
      {later === null ? null : (
        <AskLaterBar
          back={later.at}
          busy={later.busy}
          onChange={at => void snooze(at, later)}
          onUndo={() => void snooze(null, later)}
        />
      )}
      {laterNote === null ? null : (
        <p className="fy-ask-page__line" data-ask-later-note="" role="status">
          {laterNote}
        </p>
      )}
      {hint === null ? null : (
        <p className="fy-ask-page__line" data-ask-hint="" role="status">
          {hint}
        </p>
      )}
      {phase.kind === 'sending' ? (
        <p className="fy-ask-page__line" role="status">
          Sending…
        </p>
      ) : null}
      {phase.kind === 'sent' ? (
        <p className="fy-ask-page__sent" data-ask-sent="" role="status">
          {phase.maybe
            ? 'Sent — the machine may already have had it.'
            : pressed === 'not-needed'
              ? 'Closed as not needed.'
              : 'Sent'}
        </p>
      ) : null}
      {phase.kind === 'refused' ? (
        <p className="fy-ask-page__error" data-ask-refused="" role="alert">
          {phase.message}
        </p>
      ) : null}
    </>
  );
  const slot: AgendaConversationSlotProps | undefined =
    ferret === undefined
      ? undefined
      : {
          ferret,
          ask: subject.id,
          onUsable: setUsable,
          onDraft,
          asked,
          topic: plainTitle(subject.title),
          onReplied: () => {
            setHint(
              `Sent${who === undefined ? '' : ` to ${who}`}. ${open ? 'This stays open until you answer it.' : ''}`.trim(),
            );
          },
          // Send is the answer until the ask is closed: while one is on its way, or sent, another press is never a second message.
          // Before the whole ask is read nobody knows whether Send answers it: it waits, rather than go out as the wrong one.
          ...((inWords !== undefined || (open && shown === undefined)) && !asking
            ? {
                answerForm: () => {
                  if (inWords === undefined)
                    throw new Error(
                      read.kind === 'failed'
                        ? 'What is asked could not be read. Press Try again above first.'
                        : 'Still reading what is asked. Try again in a moment.',
                    );
                  if (tabs.state === 'reading')
                    throw new Error('Still reading the ferret’s notes. Try again in a moment.');
                  if (giving.current || !sendable) throw new Error('Your answer is on its way.');
                  const taken = takeBox();
                  if (!taken.ok) throw new Error(taken.stop);
                  const said = words();
                  if (said === '') {
                    taken.box?.free?.(taken.token);
                    throw new Error('Write your answer first.');
                  }
                  void give(inWords.key, inWords.body(said), said, undefined, taken);
                },
              }
            : {}),
        };

  return (
    // Escape closes the page, unless a field in it has the focus.
    <section
      aria-label="Open ask"
      className="fy-page-fill fy-ask-page"
      data-ask={subject.id}
      data-ask-page=""
      onKeyDown={onKeyDown}
    >
      <article className="kt-panel fy-ask-sheet">
        <AskHead closeLabel={closeLabel} onClose={onBack} title={plainTitle(subject.title)} tools={tools}>
          {!open ? (
            <p className="fy-ask-page__meta" data-ask-closed="">
              {approvedStays === null ? closedWord(subject) : `Approved: ${approvedStays}`}
              {shown === undefined || filesLine(shown.answer) === undefined ? null : (
                <span data-ask-files=""> · {filesLine(shown.answer)}</span>
              )}
            </p>
          ) : later === null && subject.waiting === 'snoozed' && subject.snoozedUntil !== undefined ? (
            <p className="fy-ask-page__meta">snoozed until {pacificMoment(subject.snoozedUntil)}</p>
          ) : null}
        </AskHead>
        <AskReferences ferret={subject.from} runtime={runtime}>
          <div className="fy-ask-parts">
            {read.kind === 'failed' ? (
              <div className="fy-ask-page__error" role="alert">
                Couldn’t read the whole ask: showing its summary.{' '}
                <Button data-ask-read-again="" onClick={reload} size="sm" type="button" variant="quiet">
                  Try again
                </Button>
              </div>
            ) : null}
            {shown === undefined || about === undefined ? null : (
              <div data-ask-why="">
                <AskSection
                  docKey={`agenda:${id}:why`}
                  label="What this is about"
                  onAsk={onAsk}
                  part="about"
                  // A plugin may change how a NOTICE's description is drawn, open or closed, and no other kind of ask's (a question,
                  // an option, an answer or the record of what was approved is drawn exactly as written).
                  postProcessing={descriptionTextTarget(shown.type)}
                  text={about}
                />
              </div>
            )}
            {background === undefined ? null : (
              <AskSection
                docKey={`agenda:${id}:context`}
                label="Background"
                onAsk={onAsk}
                part="background"
                shut={isLong(background)}
                text={background}
              />
            )}
            {readyRound === undefined ? null : (
              <AgendaRoundWords daemon={daemon} id={id} onAsk={onAsk} round={readyRound} />
            )}
            {agenda && round.kind === 'ready' && round.lost === true ? (
              <p className="fy-ask-page__error" data-round-lost="" role="alert">
                Couldn’t read this agenda again, so this may be out of date.{' '}
                <Button onClick={round.retry} size="sm" type="button" variant="quiet">
                  Try again
                </Button>
              </p>
            ) : null}
            {readyRound === undefined ? null : (
              <ItemRound
                disabled={phase.kind === 'sending' || phase.kind === 'sent' || !roundIsOpen(readyRound)}
                sendDisabled={!sendable || !roundIsOpen(readyRound)}
                onAnswer={(held, reply) => void choose(held, reply, true)}
                onAsk={onAsk}
                onRefresh={() => setRoundTurn(turn => turn + 1)}
                onWorking={working}
                wordsStay={text.trim() !== '' || typedWords}
                pressed={phase.kind === 'sending' ? pressed : null}
                read={readyRound}
                runtime={runtime}
              />
            )}
            {agenda && round.kind === 'reading' ? <p role="status">Reading…</p> : null}
            {agenda && round.kind === 'failed' ? (
              <p className="fy-ask-page__error" data-round-failed="">
                Couldn’t read this agenda’s round.{' '}
                {round.retry === undefined ? null : (
                  <Button onClick={round.retry} size="sm" type="button" variant="quiet">
                    Try again
                  </Button>
                )}
              </p>
            ) : null}
            {where.map(tab => (
              <AskSection
                docKey={`agenda:${id}:tab:${tab.name}`}
                key={tab.name}
                label="Where we are"
                onAsk={onAsk}
                part="where"
                text={tab.body}
              />
            ))}
            {tabs.state === 'reading' ? (
              <p className="fy-ask-page__line" role="status">
                Reading the ferret’s notes…
              </p>
            ) : null}
            {tabs.state === 'failed' ? (
              <div className="fy-ask-page__error" data-ask-tabs-failed="" role="alert">
                Couldn’t read the ferret’s notes on this. They may say where things stand.{' '}
                <Button onClick={tabs.again} size="sm" type="button" variant="quiet">
                  Try again
                </Button>
              </div>
            ) : null}
            {!open || shown === undefined ? (
              <>
                {/* What another plugin drew for it stays readable: what was approved, or how it ended. */}
                {card}
                {need === undefined || owned ? null : (
                  <AskSection docKey={`agenda:${id}:need`} label="What I needed from you" part="needed" text={need} />
                )}
                <div className="fy-ask-page__after">{note}</div>
              </>
            ) : (
              <AskNeed
                asksNothing={shown.type === 'notice'}
                // ONE Later per item, with a time, Change and Undo: the clock's on the page, the deck's own in a deck. A round's own Later button is not drawn beside it.
                choices={readyRound?.action.type === 'later' && (deck !== undefined || canLater) ? [] : choices}
                disabled={!sendable || (readyRound !== undefined && !roundIsOpen(readyRound))}
                titled={itemPage === undefined}
                closing={
                  sure
                    ? {
                        close: () => {
                          setSureOf(null);
                          closeAsNotNeeded();
                        },
                        keep: () => setSureOf(null),
                      }
                    : undefined
                }
                confirm={
                  match === undefined || heldChange || readyRound === undefined
                    ? undefined
                    : {
                        key: match.yes,
                        text: match.text,
                        typed: confirmTyped,
                        onTyped: typed => {
                          setConfirming({ etag: readyRound.etag, typed });
                          // Another word: a pick that waits for the message box is pressed again.
                          setHeldPick(null);
                        },
                      }
                }
                note={note}
                onAsk={onAsk === undefined ? undefined : () => onAsk('What I need from you', need ?? subject.title)}
                owned={card}
                pressed={phase.kind === 'sending' ? pressed : null}
                whyLabel={readyRound === undefined && recommended.label === undefined ? 'My pick:' : 'Why:'}
                why={readyRound?.action.type === 'choice' ? readyRound.action.why : recommended.why}
              >
                {need === undefined || owned || itemPage !== undefined ? null : (
                  <WorkProse docKey={`agenda:${id}:need`} text={need} />
                )}
                {shown.type === 'input' ? <p data-ask-input-note="">Answer it in its input form.</p> : null}
                {olderForm.state === 'reading' ? (
                  <p className="fy-ask-page__line" data-ask-form-reading="" role="status">
                    Reading the questions…
                  </p>
                ) : null}
                {olderForm.state === 'failed' ? (
                  <p className="fy-ask-page__error" data-ask-form-failed="" role="alert">
                    Couldn’t read the questions.{' '}
                    <Button
                      onClick={() => {
                        olderForm.again();
                        reload();
                      }}
                      size="sm"
                      type="button"
                      variant="quiet"
                    >
                      Try again
                    </Button>
                  </p>
                ) : null}
                {olderForm.state === 'ready' ? (
                  <AskForm
                    disabled={!sendable}
                    fields={olderForm.fields}
                    key={`${id}@${shown.version}`}
                    keptKey={`${daemon}/${id}/form`}
                    onSend={reply => {
                      if (composer()?.holdsMore?.() === true) {
                        setHint(HOLDS_MORE);
                        return;
                      }
                      const said = words();
                      // A stale "words" flag must never send every field skipped: nothing picked and nothing written is nothing.
                      if (Object.keys(reply.values).length === 0 && said === '') return;
                      const made = formAnswer(shown, olderForm.fields, reply, said);
                      if ('over' in made) {
                        setHint(`Too long by ${made.over} characters: shorten your words, nothing was sent.`);
                        return;
                      }
                      void give('form', made.body, said, { sent: 'form' });
                    }}
                    owner={runtime.store}
                    sending={phase.kind === 'sending'}
                    // Only a yes lets the kept picks go: an answer nobody knows arrived keeps them.
                    taken={phase.kind === 'sent' && !phase.maybe}
                    typed={(typedWords || text.trim() !== '') && words() !== ''}
                    wordsStay={false}
                  />
                ) : null}
                {readyRound === undefined || itemAnswers ? null : (
                  <AgendaRoundForm
                    daemon={daemon}
                    disabled={!sendable || !roundIsOpen(readyRound)}
                    onSend={reply => void choose(readyRound, reply, true)}
                    owner={runtime.store}
                    round={readyRound}
                    sending={phase.kind === 'sending'}
                    taken={phase.kind === 'sent'}
                    wordsStay={text.trim() !== '' || typedWords}
                  />
                )}
              </AskNeed>
            )}
            {after === undefined ? null : (
              <p className="fy-ask-page__line" data-agenda-after="">
                After you reply: {after}
              </p>
            )}
            {more.map(tab => (
              <AskSection
                docKey={`agenda:${id}:tab:${tab.name}`}
                key={tab.name}
                label={tab.name}
                onAsk={onAsk}
                part="tab"
                shut
                text={tab.body}
              />
            ))}
            {/* After everything above it, so its arrival moves nothing. */}
            {subject.type === 'topic' || subject.type === 'agenda' ? (
              <WhatChanged
                id={subject.id}
                key={`${subject.type}:${subject.id}`}
                kind={subject.type}
                runtime={runtime}
                version={shown === undefined ? '' : String(shown.version)}
              />
            ) : null}
          </div>
        </AskReferences>
      </article>
      {deck === undefined ? null : <DeckReporter deck={deck} id={id} later={deckLater} version={seenVersion} />}
      {drawsComposer && slot !== undefined ? (
        <div className="fy-ask-reply" data-ask-reply="">
          <PanelSlot daemon={daemon} props={{ ...slot }} slot={AGENDA_CONVERSATION_SLOT} subject={ferret} />
        </div>
      ) : null}
    </section>
  );
}
