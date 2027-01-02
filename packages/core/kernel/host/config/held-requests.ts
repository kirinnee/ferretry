/**
 * THE HELD-EDIT REQUESTS: an edit that loosens what the machine allows is held for the owner, and until now nothing told
 * the owner. This raises ONE Request per held edit (`asks.raiseRequest`, place `request`) and ends it when the edit is
 * gone (confirmed, discarded or changed).
 *
 * - THE ASK APPROVES NOTHING. Nothing here calls `confirm` or `discard`: the Request is the owner's prompt, and Allow /
 *   Refuse are acts of a person on `POST /v1/config/confirm` and `POST /v1/config/discard` (Gate and the passkey judge
 *   them, as in Settings › Files). Answering the agenda item itself changes nothing.
 * - WHO made the edit comes from what claimed the write, never from anything a ferret wrote: the agent door tells
 *   {@link HeldRequests.writing} which ferret (its session credential) is writing which path, and the person's own save
 *   (`PUT /v1/config/file`, a press in Settings › Plugins) claims itself as the owner's. The outcome's etag binds the claim to the edit, and EVERY read of
 *   the author first waits for the writes in flight, because a file's state moves inside the write, before the door reports
 *   its etag. An edit nobody claimed (a plugin's own write, a hand edit, one made before a restart) is never called the
 *   owner's: it says so ("a later change nobody claimed"). AN OWN SAVE OVER A WAITING EDIT IS NEVER CALLED ONLY THE OWNER'S:
 *   the waiting version holds the earlier change too, so the line names its maker (or says it is not known) and lists what
 *   waited before the save, or the owner would allow somebody else's loosening as their own.
 * - A NEW ETAG IS A NEW REQUEST. Many sentences carry no value ("changed Codex hooks"), so the same words can stand for
 *   another text, and an Allow must never ride from one text to another. Only the owner's OWN save over a waiting edit keeps
 *   the Request (the owner wrote the text); every other change ends it `cleared` and raises another.
 * - A Request the daemon ended is not reused: the same edit made again raises a NEW one (raise key `<key>.<n>`). A Request is
 *   reused only when the OWNER closed it while the edit stayed held, so they are not asked twice about what they dismissed.
 * - WHAT changed is the daemon's own sentences, one line each and bounded; a sentence that looks like it carries a
 *   credential is replaced by a line that names no value. Never file text. A sentence can carry a name a ferret chose
 *   (a proxy address, a login or shell name), which is why each is bounded and filtered, not claimed to be fixed words.
 * - ONE Request per edit: its problem key is a digest of `<path>@<etag>`, and it is the Request's raise key too, so the
 *   edit is found again after a restart (the boot sweep) and a second raise of it makes nothing new.
 * - The ferret is named by CALLSIGN (`:callsign` proves and links, docs/reference-standard.md), from the Ferrets-provided
 *   `callsignOf`; one it cannot name is "a ferret (id …)" with no link.
 * - The Asks port is the structural subset this needs ({@link HeldRequestAsks}); the kernel is a leaf and imports no
 *   plugin. A test in Asks parses what is built here with Asks' own schema, so the two cannot drift.
 */
import { createHash } from 'node:crypto';
import { hiddenValue, rawTextHoldsSecret } from '@ferretry/std/credential-words';
import { definePort } from '../../contract/define.ts';
import type { HeldConfig as HeldConfigEdit, Log } from '../../contract/ports.ts';
import { cannotBeAllowed } from './held-for-agents.ts';
import { areaWords, makerOf, parseSetKey, SET_KEY_PREFIX, SET_MAX, setKeyOf } from './held-sets.ts';
import type { MakerRow } from './held-makers.ts';
import type { ConfigFileMove } from './state-change.ts';

/** What one Request line says of an option of the choice. */
interface HeldOption {
  readonly id: string;
  readonly label: string;
  readonly detail?: string;
}

/** The part of Asks' `RequestRaiseInput` this builds (Asks' own schema is the judge). */
export interface HeldRequestInput {
  readonly title: string;
  readonly premise: string;
  readonly context: string;
  readonly urgency: number;
  readonly round: {
    readonly action: {
      readonly type: 'choice';
      readonly options: HeldOption[];
      readonly recommended: string;
      readonly why: string;
    };
    readonly after: string;
  };
  readonly request: {
    readonly place: 'request';
    readonly cause: 'other';
    readonly kind: 'loosened-limit';
    readonly default: 'wait-for-reset';
    readonly problemKey: string;
    readonly yes: string[];
    readonly unlocks: string;
  };
  /** The key this Request is raised under, so a restart finds it again (per raiser: `kernel`). */
  readonly raiseKey: string;
  /** The ferret that waits on it: its chat then draws the Request where it was asked, and an item of it may show it. */
  readonly waiting?: string;
}

/** One answer of the owner's, before it is recorded (the part of Asks' `ApplyingAnswer` that is read here). */
export interface ApplyingBypass {
  readonly ask: string;
  readonly raiseKey?: string | undefined;
  readonly answer: {
    readonly effect: string;
    readonly choice?: string | undefined;
    readonly text?: string | undefined;
  };
}

/** A question of the daemon's with its own buttons (the part of Asks' `RaiseInput` this builds): what a ferret was refused is asked this way. */
export interface BypassQuestion {
  readonly kind: 'choice';
  readonly title: string;
  readonly why: string;
  readonly tabs?: { readonly name: string; readonly body: string }[];
  readonly options: { readonly label: string }[];
  readonly urgency: number;
  readonly about: { readonly kind: 'ferret'; readonly ref: string };
  readonly raisedBy: 'daemon';
}

/** The part of Asks' v2 API the raiser uses; Asks' own view is assignable to it. */
export interface HeldRequestAsks {
  raise?(input: BypassQuestion, meta: { readonly requestId: string; readonly raiseKey: string }): Promise<unknown>;
  raiseRequest?(input: HeldRequestInput, meta: { readonly requestId: string }): Promise<{ readonly id: string }>;
  endRequest?(
    ref: string,
    reason: 'resolved' | 'cleared',
    meta: { readonly requestId: string },
  ): Promise<{ readonly ended: boolean }>;
  /** Closes one because it was decided at its own place: the yes or the no, as every page then says it. `note` is why it closed, kept with it. */
  close?(
    ref: string,
    input: { readonly reason: 'approved' | 'refused' | 'withdrawn' | 'source-gone'; readonly note?: string },
    meta: { readonly requestId: string },
  ): Promise<void>;
  /** The ferret asks the same question anew: after words of the owner on it, it is theirs to answer again. */
  askedAgain?(ref: string): Promise<boolean>;
  /** Hears the owner's answer to what the kernel raised, before it is recorded: a refusal leaves the item open and is what the owner is told. */
  registerSource?(source: {
    readonly apply: (
      answer: ApplyingBypass,
    ) => Promise<'applied' | { readonly did: string } | { readonly refused: string }>;
  }): void;
  /** Types one notice into a ferret's pane once (the same `sendId` twice is one message). Present on the kernel's view of Asks. */
  tell?(ferret: string, text: string, sendId: string): Promise<'queued' | 'known'>;
  find(query: {
    readonly key?: string;
    readonly keyPrefix?: string;
    readonly state: ('open' | 'answered' | 'dismissed' | 'archived')[];
    readonly limit: number;
    readonly cursor?: string;
  }): Promise<{ readonly rows: readonly { readonly id: string }[]; readonly next: string | null }>;
  show(ref: string): Promise<{ readonly raiseKey?: string; readonly closeReason?: string } | undefined>;
}

/** Asks as the kernel binds it (the same name Asks provides under; the kernel is the needer `kernel`). */
export const HeldRequestAsksPort = definePort<HeldRequestAsks>('asks.v2');

/** Every held-edit Request's key starts with this. */
export const HELD_KEY_PREFIX = 'config-held:';

/** The part of a raise key that names the edit: a later Request for the same edit is `<key>.<n>`. */
const baseKeyOf = (raiseKey: string): string => raiseKey.split('.')[0] ?? raiseKey;

/** Which Request for an edit a raise key is (0 is the first). */
const reissueOf = (raiseKey: string): number => Number(raiseKey.split('.')[1] ?? 0);

/** The raise key of the n-th Request for one edit (0 is the first). */
const raiseKeyOf = (key: string, n: number): string => (n === 0 ? key : `${key}.${String(n)}`);

/** How many Requests one edit can have had before nothing more is raised for it (the daemon never loops on it). */
const MAX_REISSUE = 20;
/** The most items one ferret may ever have had: a long-lived lead writes many jobs, so this is a guard against a runaway, not a budget. */
const SET_ITEM_CEILING = 5000;

/** The key of ONE held edit: a digest of its path and full etag, so a changed edit is another Request. */
export const heldKeyOf = (edit: Pick<HeldConfigEdit, 'path' | 'etag'>): string =>
  `${HELD_KEY_PREFIX}${createHash('sha256').update(`${edit.path}@${edit.etag}`).digest('hex').slice(0, 24)}`;

const MAX_SENTENCES = 12;
/**
 * The longest a held sentence is drawn in a PREVIEW: the details of a Request (`context`) and its bullet list. READABLE WORDS, NOT
 * SAFETY, and NOT WHAT THE OWNER APPROVES: the page that carries Allow (`pending.changes` of the status) and the premise above the
 * button use {@link safeSentence}, whole, so a sentence is never cut where the owner decides. 320 holds the longest sentence a
 * plugin writes today (the ElevenLabs cost sentence, 286 characters).
 */
const MAX_SENTENCE = 320;
const MAX_PAGES = 25;
/** How long after a failed raise, end or sweep the next try is made (Asks may still be opening at boot). */
export const RETRY_MS = 30_000;
/** The claims kept at once (a path and an etag each); the oldest goes first. */
const MAX_CLAIMS = 200;

/** What a sentence that might carry a credential is replaced by: the fact that something did, never the value. */
export const HIDDEN_SENTENCE = 'a change that involves a credential (its value is not shown)';

/** One daemon sentence as a PREVIEW line: {@link safeSentence}, then cut at a word when it is longer than a preview holds. */
function heldSentence(sentence: string): string {
  return cutAtWord(safeSentence(sentence), MAX_SENTENCE);
}

/**
 * One daemon sentence as one safe line, WHOLE: control characters gone, a line that says nothing replaced, and anything that looks
 * like a credential replaced by {@link HIDDEN_SENTENCE} (judged on the whole line, however long). Never cut: this is what the
 * owner reads where they allow or refuse.
 */
export function safeSentence(sentence: string): string {
  const line = sentence.replaceAll(/[\p{C}\s]+/gu, ' ').trim();
  if (line === '') return 'a change this machine did not describe';
  if (rawTextHoldsSecret(line) || hiddenValue('', line, 'words')) return HIDDEN_SENTENCE;
  return line;
}

/** A line that fits `limit`, cut at a word with a `…` when it does not (the kernel is a leaf: it cannot take `clipAtWord` from Asks). */
function cutAtWord(line: string, limit: number): string {
  if (line.length <= limit) return line;
  const room = line.slice(0, limit - 1);
  const space = room.lastIndexOf(' ');
  return `${(space >= limit / 2 ? room.slice(0, space) : room).trimEnd()}…`;
}

/** The longest line the premise's first line may be: what a list shows of it (Asks' `NOTICE_LINE_LENGTH`; the kernel imports no plugin). */
const PREMISE_LINE = 160;

/** At most this many changes are said above the button; the rest are "listed below". */
const PREMISE_CHANGES = 3;

/** The closing line of every premise: nothing is in effect yet, whatever the sentences above say. */
const PREMISE_CLOSING = 'Nothing changes until you allow it.';

/** One change as a line of the premise: a capital when it starts with a plain lowercase word, and a full stop. */
const premiseLine = (sentence: string): string => {
  const said = safeSentence(sentence);
  const line = /^[a-z]+\s/u.test(said) ? said.charAt(0).toUpperCase() + said.slice(1) : said;
  return /[.!?…]$/u.test(line) ? line : `${line}.`;
};

/**
 * What the card says ABOVE the button: the first changes that fit a line, each whole on its own line, then that nothing changes
 * until the owner allows it. NOTHING IS SHORTENED: a change whose line does not fit is not shown here but counted in "and N
 * more, listed below" (the whole of it is in the details), so no id and no amount is ever cut and two logins never look alike.
 */
export function heldPremise(sentences: readonly string[]): string {
  const fits = sentences.map(premiseLine).filter(line => line.length <= PREMISE_LINE);
  const shown = fits.slice(0, PREMISE_CHANGES);
  const left = sentences.length - shown.length;
  // The first line always passes the limit: when no change fits, it is the count.
  const more =
    left === 0
      ? []
      : shown.length === 0
        ? [`${String(left)} ${left === 1 ? 'change' : 'changes'}, listed below.`]
        : [`and ${String(left)} more, listed below.`];
  return [...shown, ...more, PREMISE_CLOSING].join('\n');
}

/** The lines of the bulleted list: at most {@link MAX_SENTENCES}, the rest counted. */
export function heldChanges(sentences: readonly string[]): readonly string[] {
  const shown = sentences.slice(0, MAX_SENTENCES).map(sentence => `- ${heldSentence(sentence)}`);
  const left = sentences.length - shown.length;
  return left > 0 ? [...shown, `- and ${String(left)} more`] : shown;
}

/** Who made the edit: the ferret its credential named (by id), and what else went into the waiting version. */
export interface HeldAuthor {
  readonly ferret?: string;
  /** The owner saved the file after the edit was waiting, so the waiting version holds their own save too. */
  readonly withOwnSave?: true;
  /** The file moved again with nobody claiming the change (a hand edit, a plugin's own write). */
  readonly laterUnclaimed?: true;
  /** The owner saved over an edit nobody claimed: the waiting version holds that one too. */
  readonly earlierUnknown?: true;
  /** What the edit the owner saved over loosened: not theirs, whoever made it. */
  readonly earlier?: readonly string[];
}

/** An edit that was waiting when a write over it began: who made it and what it loosened. */
interface WaitingBefore {
  readonly author: HeldAuthor;
  readonly sentences: readonly string[];
}

/** Who made the waiting version once the owner saved over `before`: never the owner alone, unless `before` was theirs alone. */
function ownSaveOver(before: WaitingBefore | undefined): HeldAuthor {
  if (before === undefined) return { withOwnSave: true };
  const { ferret, withOwnSave, laterUnclaimed, earlierUnknown, earlier } = before.author;
  if (withOwnSave === true && ferret === undefined && earlierUnknown !== true) return { withOwnSave: true };
  // Of a version the owner already saved into, only what was not theirs is carried on.
  const foreign = withOwnSave === true ? (earlier ?? []) : before.sentences;
  return {
    ...(ferret === undefined ? { earlierUnknown: true as const } : { ferret }),
    withOwnSave: true,
    ...(laterUnclaimed === true ? { laterUnclaimed: true as const } : {}),
    ...(foreign.length === 0 ? {} : { earlier: foreign }),
  };
}

/** What claimed one write: a ferret (its id, from the session credential) or the owner's own save. */
export type HeldWriter = { readonly ferret: string } | { readonly owner: true };

/** How a ferret is named when its callsign is not known: the id, cut, and no link. */
const shortId = (ferret: string): string => ferret.slice(0, 8);

/** The words that name a ferret to the owner: its callsign (a reference that proves and links), else the id with no link. */
export const heldFerretWords = (ferret: string, callsign: string | undefined): string =>
  callsign === undefined ? `a ferret (id ${shortId(ferret)})` : `the ferret :${callsign}`;

/** What waited before the owner's own save and still does, quoted, so it is told apart from what the save itself loosens. */
function earlierWords(author: HeldAuthor, now: readonly string[]): string {
  const still = (author.earlier ?? []).filter(sentence => now.includes(sentence));
  if (still.length === 0) return '';
  const shown = still.slice(0, MAX_SENTENCES).map(sentence => `“${safeSentence(sentence).replaceAll(/[“”]/gu, '"')}”`);
  const left = still.length - shown.length;
  return ` Waiting before your save: ${shown.join('; ')}${left > 0 ? `; and ${String(left)} more` : ''}.`;
}

/** Who made the edit, in the Request's words. `now`: what the edit loosens as it waits now. */
function heldAuthorLine(author: HeldAuthor, now: readonly string[], callsign?: string): string {
  const extras = [
    ...(author.withOwnSave === true ? ['your own save'] : []),
    ...(author.laterUnclaimed === true
      ? ["a later change nobody claimed (a hand edit, or a write outside Ferretry's agent door)"]
      : []),
  ];
  if (author.ferret === undefined && author.earlierUnknown === true)
    return `Made by your own save, together with an earlier change whose maker is not known (a hand edit, or a write outside Ferretry's agent door).${earlierWords(author, now)}`;
  if (author.ferret === undefined)
    return author.withOwnSave === true
      ? 'Made by your own save.'
      : "Who made it is not known: it was made outside Ferretry's agent door, or before this daemon last started.";
  const named = `Made by ${heldFerretWords(author.ferret, callsign)} (named by its session credential)`;
  return extras.length === 0 ? `${named}.` : `${named}, and ${extras.join(', and ')}.${earlierWords(author, now)}`;
}

/**
 * The file a title names: its last segment (`limits.yaml`) when that is short, else `undefined`: the title then says "a settings
 * file" and the whole path stays in the details. Never cut.
 */
const fileInTitle = (path: string): string | undefined => {
  const name = path.split('/').at(-1) || path;
  return name.length <= 28 ? name : undefined;
};

/** The Request for one held edit, in the daemon's words only. `key` is the raise key this Request is made under. */
export function heldRequestOf(
  edit: HeldConfigEdit,
  author: HeldAuthor = {},
  key: string = heldKeyOf(edit),
  callsign?: string,
): HeldRequestInput {
  const changes = heldChanges(edit.sentences);
  const file = fileInTitle(edit.path);
  const what = edit.removal ? `The removal of \`${edit.path}\`` : `A change to \`${edit.path}\``;
  return {
    title: edit.removal
      ? `Allow removing ${file ?? 'a settings file'}?`
      : `Allow a change to ${file ?? 'a settings file'}?`,
    premise: heldPremise(edit.sentences),
    context: [
      `${what} is held.`,
      'What it changes:',
      ...changes,
      '',
      heldAuthorLine(author, edit.sentences, callsign),
      '',
      'Allow and Refuse act only from the Requests screen and from Settings › Files, which show the change as it is now. Answering this item anywhere else changes nothing.',
    ].join('\n'),
    urgency: 2,
    round: {
      action: {
        type: 'choice',
        options: [
          // Asks takes a choice only with two options and a yes that is one of them, so the option stays when the change cannot be
          // allowed here; its words say so (an answer here changes nothing, and the card has no Allow button).
          edit.sentences.some(cannotBeAllowed)
            ? {
                id: 'allow',
                label: 'Allow (not possible here)',
                detail: 'It holds something that cannot be shown: open the file and add it yourself.',
              }
            : { id: 'allow', label: 'Allow', detail: 'Put the change into effect.' },
          { id: 'refuse', label: 'Refuse', detail: 'Drop the change; the earlier version stays.' },
        ],
        recommended: 'refuse',
        why: 'Allow it only if you meant it.',
      },
      after:
        'Allow puts the change into effect; Refuse drops it. Only the Requests screen or Settings › Files does either: this answer changes nothing.',
    },
    request: {
      place: 'request',
      cause: 'other',
      kind: 'loosened-limit',
      // A Request that never expires has one default: it stays until its cause ends. Never a yes.
      default: 'wait-for-reset',
      problemKey: key,
      yes: ['allow'],
      unlocks: `Puts the change to ${file ?? 'the settings file'} into effect.`,
    },
    raiseKey: key,
    ...(author.ferret === undefined ? {} : { waiting: author.ferret }),
  };
}

/** The Request for one maker's held edits, in the daemon's words only; the page lists them as they are NOW. */
function setRequestOf(
  edits: readonly HeldConfigEdit[],
  author: HeldAuthor,
  key: string,
  callsign?: string,
): HeldRequestInput {
  // One file: the item says what a single held file says, under the maker's key.
  const only = edits.length === 1 ? edits[0] : undefined;
  if (only !== undefined) return heldRequestOf(only, author, key, callsign);
  const changes = edits.reduce((total, edit) => total + edit.sentences.length, 0);
  const sentences = edits.flatMap(edit => edit.sentences);
  const noun = changes === 1 ? 'change' : 'changes';
  return {
    title: `Allow ${String(changes)} ${noun} to ${areaWords(edits)}?`,
    premise: heldPremise(sentences),
    context: [
      `${String(edits.length)} ${edits.length === 1 ? 'file is' : 'files are'} held: ${edits.map(edit => `\`${edit.path}\``).join(', ')}.`,
      'What they change:',
      ...edits.flatMap(edit => [
        `\`${edit.path}\`${edit.removal ? ' (removes the file)' : ''}:`,
        ...heldChanges(edit.sentences),
      ]),
      '',
      heldAuthorLine(author, sentences, callsign),
      '',
      'Allow and Refuse act only from the Requests screen and from Settings › Files, which show the changes as they are now. Answering this item anywhere else changes nothing.',
    ].join('\n'),
    urgency: 2,
    round: {
      action: {
        type: 'choice',
        options: [
          { id: 'allow', label: 'Allow', detail: 'Put the changes into effect with one passkey touch.' },
          { id: 'refuse', label: 'Refuse', detail: 'Drop the changes; the earlier versions stay.' },
        ],
        recommended: 'refuse',
        why: 'Allow them only if you meant them.',
      },
      after:
        'Allow puts the changes into effect; Refuse drops them. Only the Requests screen or Settings › Files does either: this answer changes nothing.',
    },
    request: {
      place: 'request',
      cause: 'other',
      kind: 'loosened-limit',
      default: 'wait-for-reset',
      problemKey: key,
      yes: ['allow'],
      unlocks: `Puts ${String(changes)} ${noun} into effect.`,
    },
    raiseKey: key,
    ...(author.ferret === undefined ? {} : { waiting: author.ferret }),
  };
}

/** What the rest of the daemon holds of this raiser. */
export interface HeldRequests {
  /**
   * `by` is writing `path`: the agent door for a ferret (from its session credential), the person's own save for the owner.
   * Answers the settle to call when the write returns, with the etag when it was held: every read of who made an edit of
   * `path` waits for it, because the file's state moves inside the write, before the etag is known.
   */
  writing(by: HeldWriter, path: string): (heldEtag?: string) => void;
  /** Whether the owner can be told: Asks is bound and takes Requests. */
  live(): boolean;
  /** The Request and who made one held edit, for the status view (the author is one sentence the card draws as it is). */
  about(edit: Pick<HeldConfigEdit, 'path' | 'etag'>): {
    readonly ask?: string;
    readonly madeByLine: string;
    /** True when the edit is the person's OWN save and no ferret's: the Requests window then opens at once on the device they pressed on. */
    readonly ownSave?: boolean;
    /** The ferret that made it, by callsign (or its short id): one small line of the window says "Asked by <name>". */
    readonly ferretName?: string;
    /** The session id of that ferret, so its chat can draw the card where it asked. */
    readonly ferret?: string;
    /** A ferret's edit that the person's own save also went over: the window says both. */
    readonly alsoOwnSave?: boolean;
    /** Part of the edit came from outside Ferretry's agent door (a hand edit, an earlier change nobody claimed): the window says so in its small line. */
    readonly alsoOutside?: boolean;
    /**
     * True only when the daemon KNOWS that nothing else waited in the file when this edit was written and nothing was saved over it:
     * its write was claimed in this run (not read back after a restart) and no earlier edit waited. Only then does the window fold
     * the line about what No also takes back; any other case (the person's own save twice, a ferret over the person's save, a restart) leaves it in sight.
     */
    readonly alone?: boolean;
    /** The maker whose files are asked about together with this one (one item, one touch); absent: this one stands alone. */
    readonly set?: string;
  };
  /**
   * A list is about to be decided: notes who made each file (the claims fall away once a file is no longer held) and answers
   * what to call with what became of each, which tells each ferret ONCE, in one message, what the owner decided.
   */
  deciding(
    items: readonly { readonly path: string; readonly etag: string }[],
  ): (results: readonly { readonly path: string; readonly outcome: string }[]) => void;
  /** Starts listening and reconciles once (the edits already held at boot). Answers the stop. */
  start(): () => void;
}

export interface HeldRequestsOptions {
  /** The held edits now (the writer's). Absent: none. */
  held(): readonly HeldConfigEdit[];
  /** Told each file whose state moved. */
  onStateChange(listener: (plugin: string, move: ConfigFileMove) => void): () => void;
  /** Asks as bound now; absent while it is not serving. */
  asks(): HeldRequestAsks | undefined;
  /** The callsign of a ferret (Ferrets' registry, through the bound reader); absent or undefined: the id is named, no link. */
  callsignOf?(ferret: string): string | undefined;
  /** Calls `fn` once after `ms`; answers the cancel. Absent: a failed try waits for the next move or boot. */
  after?(ms: number, fn: () => void): () => void;
  /**
   * One item for what one ferret made, raised once it has been quiet for `quietMs` (at most `maxWaitMs` after its first file).
   * Absent: every held edit is its own item, as before.
   */
  readonly sets?: { readonly quietMs: number; readonly maxWaitMs: number; now(): number };
  /** Who made each held file, kept across a restart (path, etag and ferret id only: no sentence, no value). */
  readonly makers?: {
    load(): Promise<readonly MakerRow[]>;
    save(rows: readonly MakerRow[]): Promise<void>;
  };
  readonly log: Log;
}

/** The item raised for one maker's held files. */
interface TrackedSet {
  readonly id: string;
  readonly raiseKey: string;
  readonly n: number;
  /** The files (path@etag) the item was raised for, and every one added to it while it stayed open. */
  readonly covered: Set<string>;
  /** The owner closed it while these were held: they are not asked about again. */
  readonly dismissed: boolean;
}

interface Tracked {
  readonly id: string;
  /** The raise key this Request was made under (`<key>` or `<key>.<n>`). */
  readonly raiseKey: string;
  readonly path: string;
  readonly author: HeldAuthor;
  /** What the edit loosened. */
  readonly sentences: readonly string[];
}

/** Builds the raiser. Nothing runs until {@link HeldRequests.start}. */
export function heldRequests(options: HeldRequestsOptions): HeldRequests {
  /** By the edit's key ({@link heldKeyOf}). */
  const tracked = new Map<string, Tracked>();
  /** Who claimed the write that made each held etag (`<path>@<etag>`), and what was waiting in the file when it began. */
  const claims = new Map<
    string,
    { readonly by: HeldWriter; readonly before?: WaitingBefore; readonly restored?: true }
  >();
  const writes = new Map<string, Set<Promise<void>>>();
  /** The edits that reached {@link MAX_REISSUE}: said once, never looked up again. */
  const gaveUp = new Set<string>();
  /** The Requests this daemon ended: the same edit made again is a NEW Request, never one of these. */
  const ended = new Set<string>();
  let swept = false;
  let stopped = true;
  let tail: Promise<void> = Promise.resolve();
  let said = false;
  /** Set by any try that failed since the last reconcile began: another is made after {@link RETRY_MS}. */
  let trouble = false;
  let cancelRetry: (() => void) | undefined;

  /** By maker: the item raised for what that ferret made. */
  const setTracked = new Map<string, TrackedSet>();
  /** By file (path@etag): the raise key of the item that asked about it. A closed item counts for ITS files only. */
  const itemOf = new Map<string, string>();
  /** By maker: when its first and its latest file of the current job were written. */
  const quiet = new Map<string, { first: number; last: number }>();
  let cancelWake: (() => void) | undefined;
  let makersLoaded = false;
  let makersSaved = '';
  const nowMs = (): number => options.sets?.now() ?? 0;

  const claimKey = (edit: Pick<HeldConfigEdit, 'path' | 'etag'>): string => `${edit.path}@${edit.etag}`;
  const callsignOf = (ferret: string | undefined): string | undefined =>
    ferret === undefined ? undefined : options.callsignOf?.(ferret);
  /** The claim of this very version is known (made in this run) and nothing waited in the file when that write began. */
  const isAlone = (edit: Pick<HeldConfigEdit, 'path' | 'etag'>): boolean => {
    const claim = claims.get(claimKey(edit));
    return claim !== undefined && claim.before === undefined && claim.restored !== true;
  };
  /** Who made an edit nobody replaced: the writer that claimed it. */
  const claimedAuthor = (edit: Pick<HeldConfigEdit, 'path' | 'etag'>): HeldAuthor => {
    const claim = claims.get(claimKey(edit));
    if (claim === undefined) return {};
    return 'ferret' in claim.by ? { ferret: claim.by.ferret } : ownSaveOver(claim.before);
  };
  /**
   * Who made a waiting edit that replaced an earlier one of the same file. The writer that claimed it is named; the owner's own
   * save keeps the earlier maker, known or not (their text is in it); a change nobody claimed keeps the earlier ferret and SAYS it was
   * followed by one nobody claimed, never "your own save".
   */
  const carried = (edit: HeldConfigEdit, replaced: WaitingBefore | undefined): HeldAuthor => {
    const claim = claims.get(claimKey(edit));
    if (claim !== undefined && 'ferret' in claim.by) return { ferret: claim.by.ferret };
    if (claim !== undefined) return ownSaveOver(claim.before ?? replaced);
    const before = replaced?.author;
    if (before?.ferret === undefined) return {};
    return {
      ferret: before.ferret,
      ...(before.withOwnSave === true ? { withOwnSave: true as const } : {}),
      laterUnclaimed: true,
    };
  };

  /** The held edits by the one ferret that made them (at most {@link SET_MAX} each); the rest stand alone. Nothing groups when sets are off. */
  const groupsNow = (): { readonly groups: Map<string, HeldConfigEdit[]>; readonly solo: HeldConfigEdit[] } => {
    const groups = new Map<string, HeldConfigEdit[]>();
    const solo: HeldConfigEdit[] = [];
    for (const edit of options.held()) {
      const maker = options.sets === undefined ? undefined : makerOf(edit, claimedAuthor(edit));
      const list = maker === undefined ? undefined : (groups.get(maker) ?? []);
      if (maker === undefined || list === undefined || list.length >= SET_MAX) solo.push(edit);
      else {
        list.push(edit);
        groups.set(maker, list);
      }
    }
    // A set lists its files in path order, whatever order they were held in; the singles keep the held order.
    for (const list of groups.values()) list.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    return { groups, solo };
  };

  /** Brings back who made what after a restart, once: a claim already made in this run is never overwritten. */
  const loadMakers = async (): Promise<void> => {
    if (makersLoaded || options.makers === undefined) return;
    makersLoaded = true;
    try {
      for (const row of await options.makers.load()) {
        const key = `${row.path}@${row.etag}`;
        if (!claims.has(key)) claims.set(key, { by: { ferret: row.ferret }, restored: true });
        if (row.item !== undefined && !itemOf.has(key)) itemOf.set(key, row.item);
      }
      makersSaved = JSON.stringify(makerRows());
    } catch {
      // Not readable: each file is asked about alone, its maker not known, never a guessed one.
      options.log.warn('who made the held changes could not be read; each is asked about alone');
    }
  };

  /** The claims worth keeping across a restart: a ferret's own write of a file that is still held, sorted so a rewrite is not a change. */
  const makerRows = (): MakerRow[] => {
    const held = new Set(options.held().map(claimKey));
    return [...claims]
      .flatMap(([key, claim]) => {
        const at = key.lastIndexOf('@');
        return 'ferret' in claim.by && held.has(key)
          ? [
              {
                path: key.slice(0, at),
                etag: key.slice(at + 1),
                ferret: claim.by.ferret,
                ...(itemOf.has(key) ? { item: itemOf.get(key) as string } : {}),
              },
            ]
          : [];
      })
      .sort((a, b) => (a.path + a.etag < b.path + b.etag ? -1 : 1))
      .slice(0, MAX_CLAIMS);
  };

  const saveMakers = async (): Promise<void> => {
    if (options.makers === undefined) return;
    const rows = makerRows();
    const text = JSON.stringify(rows);
    if (text === makersSaved) return;
    try {
      await options.makers.save(rows);
      makersSaved = text;
    } catch {
      trouble = true;
      options.log.warn('who made the held changes could not be kept');
    }
  };

  const usable = (): (HeldRequestAsks & Required<Pick<HeldRequestAsks, 'raiseRequest' | 'endRequest'>>) | undefined => {
    const asks = options.asks();
    if (asks?.raiseRequest === undefined || asks.endRequest === undefined) return undefined;
    return asks as HeldRequestAsks & Required<Pick<HeldRequestAsks, 'raiseRequest' | 'endRequest'>>;
  };

  const end = async (
    asks: NonNullable<ReturnType<typeof usable>>,
    entry: Tracked,
    reason: 'resolved' | 'cleared',
  ): Promise<void> => {
    // Whatever the answer, this Request's edit is gone: the same edit made again is never covered by it.
    ended.add(entry.id);
    try {
      await asks.endRequest(entry.id, reason, { requestId: `kernel.held.end:${entry.id}:${reason}` });
      for (const [key, held] of tracked) if (held.id === entry.id) tracked.delete(key);
    } catch {
      // Kept: the retry, the next move, or the next boot ends it. Only the path is named.
      trouble = true;
      options.log.warn('a held-change request could not be ended', { path: entry.path });
    }
  };

  /** The Requests an earlier run of the daemon left open: kept when their edit is still held, ended when it is gone. */
  const sweep = async (
    asks: NonNullable<ReturnType<typeof usable>>,
    wanted: ReadonlyMap<string, HeldConfigEdit>,
  ): Promise<void> => {
    let cursor: string | undefined;
    for (let pages = 0; pages < MAX_PAGES; pages += 1) {
      const page = await asks.find({
        keyPrefix: HELD_KEY_PREFIX,
        state: ['open', 'answered'],
        limit: 200,
        ...(cursor === undefined ? {} : { cursor }),
      });
      for (const row of page.rows) {
        const raiseKey = (await asks.show(row.id))?.raiseKey;
        if (raiseKey === undefined) continue;
        const key = baseKeyOf(raiseKey);
        const edit = wanted.get(key);
        const entry: Tracked = {
          id: row.id,
          raiseKey,
          path: edit?.path ?? '',
          author: edit === undefined ? {} : claimedAuthor(edit),
          sentences: edit?.sentences ?? [],
        };
        const kept = tracked.get(key);
        if (kept?.id === row.id) continue;
        if (edit === undefined) await end(asks, entry, 'cleared');
        // Two open Requests for one edit (the later one is the one the daemon raised after ending the earlier): the later stays.
        else if (kept === undefined || reissueOf(kept.raiseKey) < reissueOf(raiseKey)) {
          if (kept !== undefined) await end(asks, kept, 'cleared');
          tracked.set(key, entry);
        } else await end(asks, entry, 'cleared');
      }
      if (page.next === null) return;
      cursor = page.next;
    }
  };

  /** Whether a Request this daemon did not end in this run was ended by an earlier run (its cause was gone). */
  const endedByDaemon = async (asks: NonNullable<ReturnType<typeof usable>>, id: string): Promise<boolean> =>
    ended.has(id) || (await asks.show(id))?.closeReason === 'source-gone';

  const raise = async (
    asks: NonNullable<ReturnType<typeof usable>>,
    key: string,
    edit: HeldConfigEdit,
    before: WaitingBefore | undefined,
  ): Promise<void> => {
    if (gaveUp.has(key)) return;
    try {
      const author = carried(edit, before);
      for (let n = 0; n <= MAX_REISSUE; n += 1) {
        const raiseKey = raiseKeyOf(key, n);
        const found = await asks.find({
          key: raiseKey,
          state: ['open', 'answered', 'dismissed', 'archived'],
          limit: 1,
        });
        const made = found.rows[0]?.id;
        // Closed by the OWNER while the edit stayed held: not asked twice. Ended by the daemon (decided, replaced): a new one.
        if (made !== undefined && !(await endedByDaemon(asks, made))) {
          tracked.set(key, { id: made, raiseKey, path: edit.path, author, sentences: edit.sentences });
          return;
        }
        if (made === undefined) {
          const raised = await asks.raiseRequest(heldRequestOf(edit, author, raiseKey, callsignOf(author.ferret)), {
            requestId: `kernel.held.raise:${raiseKey}`,
          });
          tracked.set(key, { id: raised.id, raiseKey, path: edit.path, author, sentences: edit.sentences });
          return;
        }
      }
      // Said once and no more: this is not a fault to retry, so it is no trouble and no 30 s warning loop.
      gaveUp.add(key);
      options.log.warn('a held change has had too many requests; no more are raised for it', { path: edit.path });
    } catch {
      // Raised again by the retry, the next move or boot. Only the path is named, never a sentence.
      trouble = true;
      options.log.warn('a held change could not be raised as a request', { path: edit.path });
    }
  };

  /** Whether the item raised for a maker is still open (the owner has not closed it). */
  const stillOpen = async (asks: NonNullable<ReturnType<typeof usable>>, raiseKey: string): Promise<boolean> =>
    (await asks.find({ key: raiseKey, state: ['open', 'answered'], limit: 1 })).rows.length > 0;

  /** The items an earlier run left open: one per maker that still holds files, the newest generation; the rest are ended. */
  const sweepSets = async (
    asks: NonNullable<ReturnType<typeof usable>>,
    groups: ReadonlyMap<string, readonly HeldConfigEdit[]>,
  ): Promise<void> => {
    let cursor: string | undefined;
    for (let pages = 0; pages < MAX_PAGES; pages += 1) {
      const page = await asks.find({
        keyPrefix: SET_KEY_PREFIX,
        state: ['open', 'answered'],
        limit: 200,
        ...(cursor === undefined ? {} : { cursor }),
      });
      for (const row of page.rows) {
        const raiseKey = (await asks.show(row.id))?.raiseKey;
        const named = raiseKey === undefined ? undefined : parseSetKey(raiseKey);
        const entry: Tracked = { id: row.id, raiseKey: raiseKey ?? '', path: '', author: {}, sentences: [] };
        const files = named === undefined ? undefined : groups.get(named.ferret);
        if (named === undefined || files === undefined) {
          await end(asks, entry, 'cleared');
          continue;
        }
        const kept = setTracked.get(named.ferret);
        // A second pass over the SAME open item (Asks failed half way at boot): it is the one kept, never ended.
        if (kept?.id === row.id) continue;
        if (kept !== undefined && kept.n >= named.n) {
          await end(asks, entry, 'cleared');
          continue;
        }
        if (kept !== undefined) await end(asks, { ...entry, id: kept.id, raiseKey: kept.raiseKey }, 'cleared');
        setTracked.set(named.ferret, {
          id: row.id,
          raiseKey: entry.raiseKey,
          n: named.n,
          covered: new Set(files.map(claimKey)),
          dismissed: false,
        });
        for (const file of files) itemOf.set(claimKey(file), entry.raiseKey);
      }
      if (page.next === null) return;
      cursor = page.next;
    }
  };

  /**
   * Raises the item for a maker's files that no item has asked about (generation `from` or later, never capped at a small
   * number: a long-lived ferret has many jobs). An item the OWNER closed counts only for the files it asked about
   * (`itemOf`): files of a later job are asked about in the next number nobody used.
   */
  const raiseSet = async (
    asks: NonNullable<ReturnType<typeof usable>>,
    ferret: string,
    edits: readonly HeldConfigEdit[],
    from: number,
  ): Promise<void> => {
    const key = setKeyOf(ferret);
    if (gaveUp.has(key)) return;
    try {
      let todo = edits;
      for (let n = from; n <= SET_ITEM_CEILING; n += 1) {
        const raiseKey = setKeyOf(ferret, n);
        const found = await asks.find({
          key: raiseKey,
          state: ['open', 'answered', 'dismissed', 'archived'],
          limit: 1,
        });
        const made = found.rows[0]?.id;
        const assign = (list: readonly HeldConfigEdit[]): void => {
          for (const edit of list) itemOf.set(claimKey(edit), raiseKey);
        };
        if (made === undefined) {
          const raised = await asks.raiseRequest(setRequestOf(todo, { ferret }, raiseKey, callsignOf(ferret)), {
            requestId: `kernel.held.raise:${raiseKey}`,
          });
          assign(todo);
          setTracked.set(ferret, {
            id: raised.id,
            raiseKey,
            n,
            covered: new Set(todo.map(claimKey)),
            dismissed: false,
          });
          quiet.delete(ferret);
          return;
        }
        if (await endedByDaemon(asks, made)) continue;
        if (await stillOpen(asks, raiseKey)) {
          // Still open (found after a restart): ours, and these files are in it.
          assign(todo);
          setTracked.set(ferret, { id: made, raiseKey, n, covered: new Set(todo.map(claimKey)), dismissed: false });
          return;
        }
        // Closed by the OWNER: it counts for the files it asked about and for no others.
        const mine = new Set(todo.filter(edit => itemOf.get(claimKey(edit)) === raiseKey).map(claimKey));
        todo = todo.filter(edit => !mine.has(claimKey(edit)));
        if (todo.length === 0) {
          setTracked.set(ferret, { id: made, raiseKey, n, covered: mine, dismissed: true });
          return;
        }
      }
      gaveUp.add(key);
      options.log.warn('held changes of one ferret have had too many requests; no more are raised for them');
    } catch {
      trouble = true;
      options.log.warn('held changes could not be raised as one request');
    }
  };

  /** One item per maker: raised once it has been quiet, never replaced when a file joins, ended when nothing of it is held. */
  const reconcileSets = async (
    asks: NonNullable<ReturnType<typeof usable>>,
    groups: ReadonlyMap<string, readonly HeldConfigEdit[]>,
  ): Promise<void> => {
    let wake: number | undefined;
    for (const [ferret, edits] of groups) {
      const kept = setTracked.get(ferret);
      if (kept !== undefined) {
        // A file that an item already asked about (this one or an earlier, closed one) is not new.
        const fresh = edits.filter(edit => !kept.covered.has(claimKey(edit)) && !itemOf.has(claimKey(edit)));
        if (fresh.length === 0) continue;
        if (!kept.dismissed && (await stillOpen(asks, kept.raiseKey))) {
          for (const edit of fresh) {
            kept.covered.add(claimKey(edit));
            itemOf.set(claimKey(edit), kept.raiseKey);
          }
          continue;
        }
        // The owner closed the item and a file arrived that it did not cover: that one is asked about, in a new item.
        setTracked.delete(ferret);
        await raiseSet(asks, ferret, fresh, kept.n + 1);
        continue;
      }
      // No item stands: only files that no item has asked about yet are asked about (a closed one counts for its own files).
      const todo = edits.filter(edit => !itemOf.has(claimKey(edit)));
      if (todo.length === 0) continue;
      const times = quiet.get(ferret);
      const sets = options.sets;
      const dueAt =
        times === undefined || sets === undefined
          ? 0
          : Math.min(times.last + sets.quietMs, times.first + sets.maxWaitMs);
      if (nowMs() < dueAt) {
        wake = Math.min(wake ?? Number.POSITIVE_INFINITY, dueAt - nowMs());
        continue;
      }
      await raiseSet(asks, ferret, todo, 0);
    }
    for (const [ferret, kept] of [...setTracked]) {
      if (groups.has(ferret)) continue;
      await end(asks, { id: kept.id, raiseKey: kept.raiseKey, path: '', author: {}, sentences: [] }, 'resolved');
      setTracked.delete(ferret);
      quiet.delete(ferret);
    }
    cancelWake?.();
    cancelWake = undefined;
    if (wake !== undefined && !stopped) cancelWake = options.after?.(wake + 1, schedule);
  };

  const reconcile = async (): Promise<void> => {
    const asks = usable();
    if (asks === undefined) {
      if (!said) options.log.info('held changes are not raised as requests: the agenda is not available');
      said = true;
      return;
    }
    said = false;
    trouble = false;
    // Who made an edit is read only after every write in flight reported its etag: a state change fires INSIDE the write.
    await Promise.all([...writes.values()].flatMap(set => [...set]));
    const { groups, solo } = groupsNow();
    const wanted = new Map(solo.map(edit => [heldKeyOf(edit), edit] as const));
    const grouped = new Set([...groups.values()].flat().map(edit => edit.path));
    if (!swept) {
      try {
        await sweep(asks, wanted);
        if (options.sets !== undefined) await sweepSets(asks, groups);
        swept = true;
      } catch {
        trouble = true;
        options.log.warn('earlier held-change requests could not be listed');
      }
    }
    // An edit of a file that already has a Request, at another etag, has REPLACED the one the Request was raised for.
    const replaced = new Map<string, Tracked>();
    for (const [key, entry] of [...tracked]) {
      if (wanted.has(key)) continue;
      const next = [...wanted].find(([nextKey, edit]) => edit.path === entry.path && !tracked.has(nextKey));
      if (next === undefined) {
        // Confirmed, discarded, or saved so it no longer loosens: its cause ended. Settled, never refused. A file that now joins
        // a maker's item was not decided: its own item is replaced.
        await end(asks, entry, grouped.has(entry.path) ? 'cleared' : 'resolved');
      } else if ('owner' in (claims.get(claimKey(next[1]))?.by ?? {})) {
        // The OWNER's own save over the waiting edit: they wrote that text, so it is the same Request, now naming the current edit.
        tracked.delete(key);
        tracked.set(next[0], {
          ...entry,
          path: next[1].path,
          author: carried(next[1], entry),
          sentences: next[1].sentences,
        });
      } else {
        // Any other change (a ferret's rewrite, a hand edit, a plugin's write) is another edit: a new Request, never an Allow that
        // rides from one text to the next.
        replaced.set(next[0], entry);
        await end(asks, entry, 'cleared');
      }
    }
    for (const [key, edit] of wanted) if (!tracked.has(key)) await raise(asks, key, edit, replaced.get(key));
    if (options.sets !== undefined) await reconcileSets(asks, groups);
    // A claim is kept only while its edit is held. The held list is read NOW, not before the raise: a write that landed while
    // the raise was out keeps its author.
    // The edits given up on are remembered while held; of those no longer held only the newest {@link MAX_CLAIMS} are.
    for (const old of gaveUp) {
      if (gaveUp.size <= MAX_CLAIMS) break;
      if (!wanted.has(old)) gaveUp.delete(old);
    }
    const keep = new Set([...wanted.values(), ...options.held()].map(claimKey));
    for (const key of [...claims.keys()]) if (!keep.has(key)) claims.delete(key);
    for (const key of [...itemOf.keys()]) if (!keep.has(key)) itemOf.delete(key);
    await saveMakers();
  };

  const schedule = (): void => {
    cancelRetry?.();
    cancelRetry = undefined;
    tail = tail
      .then(options.makers === undefined ? reconcile : () => loadMakers().then(reconcile))
      .catch(() => {
        trouble = true;
        options.log.warn('held-change requests could not be reconciled');
      })
      .then(() => {
        if (trouble && !stopped) cancelRetry = options.after?.(RETRY_MS, schedule);
      });
  };

  return {
    writing: (by, path) => {
      const { promise: open, resolve: settle } = Promise.withResolvers<void>();
      const waiting = options.held().find(edit => edit.path === path);
      const before =
        waiting === undefined
          ? undefined
          : {
              author: tracked.get(heldKeyOf(waiting))?.author ?? claimedAuthor(waiting),
              sentences: waiting.sentences,
            };
      const set = writes.get(path) ?? new Set<Promise<void>>();
      set.add(open);
      writes.set(path, set);
      return heldEtag => {
        if (heldEtag !== undefined) {
          claims.set(`${path}@${heldEtag}`, { by, ...(before === undefined ? {} : { before }) });
          if ('ferret' in by && options.sets !== undefined) {
            const at = nowMs();
            quiet.set(by.ferret, { first: quiet.get(by.ferret)?.first ?? at, last: at });
          }
          for (const key of claims.keys()) {
            if (claims.size <= MAX_CLAIMS) break;
            claims.delete(key);
          }
        }
        set.delete(open);
        if (set.size === 0) writes.delete(path);
        settle();
      };
    },
    live: () => usable() !== undefined,
    about: edit => {
      const entry = tracked.get(heldKeyOf(edit));
      const author = entry?.author ?? claimedAuthor(edit);
      const maker = groupsNow().groups;
      const set = [...maker].find(([, files]) => files.some(file => claimKey(file) === claimKey(edit)))?.[0];
      const item = set === undefined ? undefined : setTracked.get(set)?.id;
      return {
        ...(author.ferret === undefined && author.withOwnSave === true ? { ownSave: true } : {}),
        ...(author.ferret === undefined ? {} : { ferretName: callsignOf(author.ferret) ?? shortId(author.ferret) }),
        ...(author.ferret === undefined ? {} : { ferret: author.ferret }),
        ...(author.ferret !== undefined && author.withOwnSave === true ? { alsoOwnSave: true } : {}),
        ...(author.earlierUnknown === true || author.laterUnclaimed === true ? { alsoOutside: true } : {}),
        ...(isAlone(edit) ? { alone: true } : {}),
        ...(set === undefined ? {} : { set }),
        ...(item !== undefined ? { ask: item } : entry === undefined ? {} : { ask: entry.id }),
        madeByLine: heldAuthorLine(
          author,
          options.held().find(held => claimKey(held) === claimKey(edit))?.sentences ?? [],
          callsignOf(author.ferret),
        ),
      };
    },
    deciding: items => {
      const makers = new Map(
        items.flatMap(item => {
          const by = claims.get(claimKey(item))?.by;
          return by !== undefined && 'ferret' in by ? [[item.path, by.ferret] as const] : [];
        }),
      );
      const etags = new Map(items.map(item => [item.path, item.etag] as const));
      return results => {
        const told = new Map<string, { path: string; outcome: string }[]>();
        for (const result of results) {
          const ferret = makers.get(result.path);
          if (ferret !== undefined) told.set(ferret, [...(told.get(ferret) ?? []), result]);
        }
        const asks = options.asks();
        if (asks?.tell === undefined) return;
        for (const [ferret, mine] of told) {
          const say = (outcomes: readonly string[]) =>
            mine.filter(result => outcomes.includes(result.outcome)).map(result => result.path);
          const approved = say(['confirmed']);
          const refused = say(['discarded']);
          const waiting = say(['changed', 'alone', 'cannot', 'refused']);
          const gone = say(['gone']);
          const parts = [
            approved.length === 0 ? '' : `approved ${String(approved.length)} (${approved.join(', ')})`,
            refused.length === 0 ? '' : `refused ${String(refused.length)} (${refused.join(', ')})`,
            waiting.length === 0 ? '' : `left ${String(waiting.length)} waiting (${waiting.join(', ')})`,
            gone.length === 0 ? '' : `${String(gone.length)} no longer held (${gone.join(', ')})`,
          ].filter(part => part !== '');
          const text = `The owner decided on the ${String(mine.length)} held changes you made: ${parts.join('; ')}. Read them with config_read before you rely on them.`;
          const lines = mine
            .map(result => `${result.path}@${etags.get(result.path) ?? ''}:${result.outcome}`)
            .sort()
            .join('\n');
          const sendId = `kernel.held.told:${ferret}:${createHash('sha256').update(lines).digest('hex').slice(0, 24)}`;
          void asks.tell(ferret, text, sendId).catch(() => {
            options.log.warn('the ferret could not be told what the owner decided about its held changes');
          });
        }
      };
    },
    start: () => {
      stopped = false;
      const stop = options.onStateChange((_plugin, move) => {
        // Any move of a file that is held, or that holds a Request, can change what is wanted.
        // A file of a maker's item that is confirmed or discarded is no longer in the held list, and the item is ended by the next pass.
        if (
          move.change.state === 'held' ||
          setTracked.size > 0 ||
          [...tracked.values()].some(entry => entry.path === move.path)
        )
          schedule();
      });
      schedule();
      return () => {
        stopped = true;
        stop();
        cancelRetry?.();
        cancelRetry = undefined;
      };
    },
  };
}
