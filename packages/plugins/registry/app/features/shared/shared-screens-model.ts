/**
 * What the member's screens say and decide, as pure functions: the join steps' copy, the countdown's
 * spoken thresholds, how a publisher's answer becomes a card, and which items a registry lists.
 *
 * The sentences a publisher or the controller already owns stay in `shared-model.ts`; only words that
 * belong to a screen live here.
 */

import type { SharedRegistryManifestEntry, ShareLinkSeed } from '../../../contract/wire/index.ts';
import { revealHidden } from '../../../contract/wire/index.ts';
import { registryItemKindLabel } from '../../../contract/words.ts';
import { fingerprintHead, type MemberSubscription } from '../../lib/member-keys.ts';
import type { Attempt, RedeemOutcome, SharedBrowse, SharedRegistryView } from './shared-controller.ts';
import {
  JOIN_REFUSED_SENTENCE,
  type PasskeyWindow,
  type Problem,
  redeemedSentence,
  WINDOW_CLOSED_SENTENCE,
} from './shared-model.ts';

export const TRY_AGAIN = 'Try again';
export const BACK_TO_START = 'Back to start';
export const BACK_TO_MACHINES = '‹ Your machines';
export const JOIN_BUTTON = 'Join';
export const JOINING = 'Joining…';
export const JOIN_NOTHING_SENT = 'Nothing is sent until you tap Join.';
export const JOIN_TITLE = 'Join this registry';
export const INVALID_TITLE = 'This link does not work';
export const OLD_KEY_NOTE =
  'This browser has an old key for this publisher, and the publisher refused it. It is only replaced after you join.';
export const PASSKEY_ADDED = 'Passkey added. Now unlock with it.';
export const OPEN_SHARED = 'Open Subscriptions';
export const ADD_FROM_LINK = 'Add what is in this link';
export const ADDING = 'Adding…';
export const UNLOCK_THEN_LINK = 'Unlock with your passkey first. Then add what is in this link.';
export const UNLOCKED_THEN_LINK = 'Unlocked. Now add what is in this link.';
export const REDEEM_LOCKED_SENTENCE = 'Unlock with your passkey first, then open the link again.';
export const WORKING = 'Working…';
export const NO_ITEMS = 'This registry has no items yet.';
export const LOADING_REGISTRIES = 'Reading what is shared with you…';
export const CONFIRM_FORGET = 'Remove this key from this browser?';
export const CONFIRM_FORGET_YES = 'Yes, forget it';
export const CONFIRM_LEAVE = 'Unsubscribe from this publisher?';
export const CONFIRM_LEAVE_YES = 'Yes, unsubscribe';
export const KEEP = 'Keep it';
export const RENAME = 'Rename';
export const SAVE_NAME = 'Save name';
export const CANCEL = 'Cancel';
export const NAME_LABEL = 'Your name for this publisher';
export const NAME_PROBLEM = 'Use between 1 and 60 characters.';
export const NAME_NOT_SAVED = 'That name was not saved. Try again.';
export const INSTALL_ON_MACHINE = 'Install on a machine';
export const INSTALL_ON_LABEL = 'Install on';
export const OPENING_ITEM = 'Opening…';
export const NOT_PAIRED_NOTE = 'To install this, pair a machine with this browser first.';

/** A sentence with one person's name in it, kept in three pieces so the screen can set the name in bold. */
export interface NamedSentence {
  readonly before: string;
  /** The name as it is shown: every hidden character already spelled out. */
  readonly name: string;
  readonly after: string;
}

/** The sentence as plain text: a title, a label or a test reads it in one piece. */
export const plainSentence = (sentence: NamedSentence): string => `${sentence.before}${sentence.name}${sentence.after}`;

/** Who the person is signing in as, and where. `machine` is the machine's name, or its address until it has told us. */
export const signingInAs = (memberLabel: string, machine: string): NamedSentence => ({
  before: "You're signing in as ",
  name: revealHidden(memberLabel),
  after: ` on ${revealHidden(machine)}.`,
});

/** A first invite for this person: no passkey of theirs exists yet. */
export const createPasskeyFor = (memberLabel: string): NamedSentence => ({
  before: 'Create a passkey for ',
  name: revealHidden(memberLabel),
  after: ". You'll use it to sign in here.",
});

/** A later invite: one of the person's passkeys vouches for this browser. */
export const signInWithPasskey = (memberLabel: string): NamedSentence => ({
  before: 'Sign in with your ',
  name: revealHidden(memberLabel),
  after: ' passkey to add this browser.',
});

/** Who to ask for a fresh start: the invite's sender is the only person this browser knows of before joining. */
export const INVITE_SENDER = 'the person who sent you this link';

/** This device cannot sign the publisher's challenge: none here, dismissed, or not the one asked for. */
export const noPasskeyHere = (memberLabel: string, owner: string): NamedSentence => {
  const name = revealHidden(memberLabel);
  return {
    before: 'This invite is for ',
    name,
    after: `. Use ${name}'s passkey (on another device: choose "use a phone or tablet"), or ask ${owner} to let you set up a new one.`,
  };
};

export const SIGN_IN_BUTTON = 'Sign in with passkey';

/** The host of the publisher's address, to read beside the fingerprint. */
export function shareHost(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

interface JoinFacts {
  readonly host: string;
  readonly fingerprint: string;
  readonly fingerprintFull: string;
}

/** What a person can compare before joining: where the link points and the start of the fingerprint. */
export function joinFacts(seed: ShareLinkSeed): JoinFacts {
  return {
    host: shareHost(seed.daemonUrl),
    fingerprint: fingerprintHead(seed.daemonId),
    fingerprintFull: seed.daemonId,
  };
}

/** The countdown's spoken line. It changes at a threshold only, so a screen reader is not read to every second. */
export function windowAnnouncement(window: PasskeyWindow): string {
  if (!window.open) return WINDOW_CLOSED_SENTENCE;
  return window.urgent ? 'Less than a minute left to add a passkey.' : '';
}

/** `null` when a label is fine to keep, else the sentence. */
export function nameProblem(label: string): string | null {
  const length = label.trim().length;
  return length >= 1 && length <= 60 ? null : NAME_PROBLEM;
}

export function kindLabel(kind: SharedRegistryManifestEntry['kind']): string {
  return registryItemKindLabel(kind);
}

export interface ItemLine {
  readonly entry: SharedRegistryManifestEntry;
  readonly title: string;
  readonly summary: string;
}

export function itemLine(entry: SharedRegistryManifestEntry): ItemLine {
  return {
    entry,
    title: `${revealHidden(entry.name)} · ${kindLabel(entry.kind)}`,
    summary: revealHidden(entry.summary),
  };
}

/** One sentence for a withdrawn item one of this person's machines installed: what still works, and what does not. */
export const withdrawnInstalledLine = (name: string, parked = false): string =>
  parked
    ? `${name} was withdrawn by the publisher. Its code plugin is parked: it is stopped and gets no updates, and it can't be installed again.`
    : `${name} was withdrawn by the publisher. If you installed it, it keeps working but gets no updates; it can't be installed again.`;

/** The sentence for what a paired machine installed from a publisher that ended this person's access: it keeps working, with no updates. */
export const ENDED_ACCESS_SENTENCE = 'The publisher ended your access. No more updates.';

/** "pdf-tools: The publisher ended your access. No more updates.": one installed copy, named, beside its Remove. */
export const endedAccessInstalledLine = (name: string): string => `${name}: ${ENDED_ACCESS_SENTENCE}`;

/** A registry that stopped answering, said once: when it last did, and that what is installed carries on. */
export const stoppedAnsweringLine = (label: string, since: string | undefined): string =>
  since === undefined
    ? `${label} is not answering. Your copies keep working.`
    : `${label} has not answered since ${since}. Your copies keep working.`;

/** What a registry says of the items its publisher took out. The signed list keeps their ids, never their names. */
export interface WithdrawnSummary {
  /** Items one of this person's machines installed: named from the machine's own record. */
  readonly installed: readonly { readonly itemId: string; readonly name: string }[];
  /** How many more were withdrawn, said once ("more" when an installed one is named above it), or `null`. */
  readonly rest: string | null;
}

export function withdrawnSummary(
  withdrawn: readonly { readonly itemId: string }[],
  installed: ReadonlyMap<string, string>,
): WithdrawnSummary {
  const mine = withdrawn.flatMap(entry => {
    const name = installed.get(entry.itemId);
    return name === undefined ? [] : [{ itemId: entry.itemId, name: revealHidden(name) }];
  });
  const others = withdrawn.length - mine.length;
  return {
    installed: mine,
    rest:
      others === 0
        ? null
        : `${others} ${mine.length > 0 ? 'more ' : ''}${others === 1 ? 'item was' : 'items were'} withdrawn by the publisher. ${others === 1 ? 'It' : 'They'} can't be installed.`,
  };
}

type RegistryBlock =
  | {
      readonly kind: 'problem';
      readonly registryId: string;
      readonly name: string;
      readonly sentence: string;
      readonly view?: SharedRegistryView;
    }
  | {
      readonly kind: 'ok';
      readonly registryId: string;
      readonly name: string;
      readonly view: SharedRegistryView;
      readonly items: readonly ItemLine[];
      readonly withdrawn: readonly { readonly itemId: string }[];
    };

/** A registry that did not verify shows only its problem. One that did shows its items and nothing else. */
export function registryBlock(view: SharedRegistryView): RegistryBlock {
  const name = revealHidden(view.name);
  if (view.problem !== undefined || view.manifest === undefined)
    return {
      kind: 'problem',
      registryId: view.registryId,
      name,
      sentence: view.problem ?? '',
      ...(view.saved === undefined ? {} : { view }),
    };
  return {
    kind: 'ok',
    registryId: view.registryId,
    name,
    view,
    items: view.manifest.items.map(itemLine),
    withdrawn: view.manifest.withdrawn,
  };
}

/** What one publisher's card shows, from the answer to "what is shared with me". */
export type CardState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'ok'; readonly blocks: readonly RegistryBlock[]; readonly notice?: string }
  | { readonly kind: 'locked' }
  | { readonly kind: 'offline' }
  | { readonly kind: 'failed'; readonly sentence: string }
  | { readonly kind: 'refused' };

const problemState = (problem: Problem): CardState => {
  if (problem.kind === 'locked') return { kind: 'locked' };
  if (problem.kind === 'unreachable') return { kind: 'offline' };
  return { kind: 'failed', sentence: problem.sentence };
};

export function cardState(attempt: Attempt<SharedBrowse>): CardState {
  if (attempt.kind === 'refused') return { kind: 'refused' };
  if (attempt.kind === 'failed') return problemState(attempt.problem);
  return {
    kind: 'ok',
    blocks: attempt.value.registries.map(registryBlock),
    ...(attempt.value.notice === undefined ? {} : { notice: attempt.value.notice }),
  };
}

/** A stored copy's age is explicitly its last successful answer, never the last attempted refresh. */
export function savedCopyAge(checkedAt: string, now: Date): string {
  const minutes = Math.max(0, Math.floor((now.getTime() - Date.parse(checkedAt)) / 60_000));
  if (minutes < 1) return 'just now';
  const amount = minutes < 60 ? minutes : minutes < 1440 ? Math.floor(minutes / 60) : Math.floor(minutes / 1440);
  const unit = minutes < 60 ? 'minute' : minutes < 1440 ? 'hour' : 'day';
  return `${amount} ${unit}${amount === 1 ? '' : 's'} ago`;
}

export function savedCopySize(size: number): string {
  if (size < 1024) return `${size} B`;
  return size < 1024 * 1024 ? `${(size / 1024).toFixed(1)} KB` : `${(size / (1024 * 1024)).toFixed(1)} MB`;
}

/** Removal clears this browser's saved data immediately, including the list still visible in memory. */
export function withoutSavedCopy(state: CardState, registryId: string): CardState {
  if (state.kind !== 'ok') return state;
  const blocks = state.blocks.flatMap(block => {
    if (block.registryId !== registryId || block.view === undefined) return [block];
    if (block.view.offline === true) return [];
    const { saved: _saved, ...view } = block.view;
    return [{ ...block, view }];
  });
  return blocks.length === 0 ? { kind: 'offline' } : { ...state, blocks };
}

/** Whether a subscription can be asked for anything: a refused one is shown as refused, and asked nothing. */
export const isRefused = (subscription: MemberSubscription): boolean => subscription.status === 'refused';

interface RedeemView {
  readonly kind: 'added' | 'refused' | 'locked';
  readonly sentence: string;
}

/** What opening a link with a key already here came to, said in one sentence and one of three ways. */
export function redeemView(outcome: RedeemOutcome): RedeemView {
  if (outcome.kind === 'added' && outcome.response !== undefined)
    return { kind: 'added', sentence: redeemedSentence(outcome.response) };
  const sentence = outcome.sentence ?? JOIN_REFUSED_SENTENCE;
  return sentence === REDEEM_LOCKED_SENTENCE
    ? { kind: 'locked', sentence: UNLOCK_THEN_LINK }
    : { kind: 'refused', sentence };
}
