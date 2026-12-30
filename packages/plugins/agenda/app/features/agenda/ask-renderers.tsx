/**
 * THE PART OF AN ASK ANOTHER PLUGIN DRAWS (§5.2): an ask whose answer is not the Agenda's to take — a staged 2FA seed, an
 * approve-on-phone, a ferret's task or paste plan, a sign-in rule suggestion, a recipe proposal, a typed value for a prompt —
 * is answered with its owner's own controls, through that owner's routes. Each is mounted by its RENDERER KEY, so the owner
 * draws it and this half imports none of them.
 *
 * **WHO DRAWS IT IS DECIDED BY THE ASK'S RAISER, never by its raise key** (C5 rv1): a raise key is any string its raiser
 * chooses, so a key that merely looks like Accounts' would otherwise be drawn with Accounts' real Approve controls for a real
 * plan or proposal id. The raiser is the plugin that raised the ask through the Asks port; nobody can raise as another.
 * The raise key is then handed to the renderer as DATA (`raiseKey`): the renderer reads its card from it.
 *
 * - `accounts` → `ask:sign-in-approval` (its cards are read from the key by Accounts' own renderer).
 * - `vault` → `ask:input`: the owner of input requests draws the form; where Vault is not installed an input card shows its
 *   words and the answer row only.
 * - `mcp` → `ask:overnight-sign-ins`: supplemental rows; Agenda keeps its ordinary Done, Skip and Snooze controls. Within raiser
 *   `mcp` and only there, the raise key chooses the SLOT: a key of the repository-files approval (`mcp.repo-files:`) is drawn in the
 *   `plan` slot, which replaces the generic answer row (its Approve and Reject would approve nothing: the approval is MCP's own
 *   route). The renderer key stays the one; MCP's half dispatches on the raise key it is handed. Its other asks ("Sign in again")
 *   have no card: their own words say what to do, so nothing is claimed for them.
 *
 * - `ferrets` → `ask:due-ferrets`: the list of what is due to be deleted, with a Keep press each and the item's two buttons (its own doors).
 *
 * An ask whose raiser draws nothing keeps the page's own words and buttons: nothing extra is drawn.
 */

import type { ReactNode } from 'react';
import type { AskFull, AskRow } from '../../../contract/index.ts';
import { signInProblemKey } from '@ferretry/core-asks/contract/v2';
import { ferretOf } from '../../lib/ask-answer.ts';
import { type FerretName, ferretLabel } from '../../lib/ferret-names.ts';
import { RendererView } from '../../shell.ts';

/** The plugin that raised the ask (`AskFull.raiser`, A1a's fix round): read through one function so the field has one home. */
export const raiserOf = (ask: Pick<AskFull, 'type'> & { readonly raiser?: string | undefined }): string | undefined =>
  ask.raiser;

/** Accounts' renderer for the asks its sign-ins, plans and phone approvals raise. */
const SIGN_IN_APPROVAL_RENDERER = 'ask:sign-in-approval';
/** The input-request owner's renderer for a value typed into a prompt. */
const INPUT_RENDERER = 'ask:input';

/** Which renderer a raiser draws with, and where on the page. */
const RENDERERS: Readonly<Record<string, { readonly key: string; readonly slot: 'plan' | 'input' | 'details' }>> = {
  accounts: { key: SIGN_IN_APPROVAL_RENDERER, slot: 'plan' },
  vault: { key: INPUT_RENDERER, slot: 'input' },
  mcp: { key: 'ask:overnight-sign-ins', slot: 'details' },
  loops: { key: 'ask:loops', slot: 'plan' },
  ferrets: { key: 'ask:due-ferrets', slot: 'plan' },
};

/** The raise-key prefix of MCP's repository-files approval asks (`mcp.repo-files:<hash>`). */
const MCP_REPO_FILES_PREFIX = 'mcp.repo-files:';

/** The raise-key prefix of MCP's evening list of sign-ins (`mcp.evening:<day>`). */
const MCP_EVENING_PREFIX = 'mcp.evening:';

/** The raise-key prefix of Accounts' "link a site to a browser identity again" ask (accounts/contract/sign-in-approval-keys.ts `identityRelinkKey`). */
const ACCOUNTS_RELINK_PREFIX = 'accounts.identity-relink:';

/** The raise-key prefix of Ferrets' notice of which ferrets are due to be deleted (ferrets/contract/due-ferrets.ts `DELETE_WARNING_KEY`). */
const FERRETS_DUE_PREFIX = 'ferrets.delete-warning:';

/** The raise-key prefixes of Loops' own cards (a watch waiting for approval, a stopped loop): only these get a card, every other Loops key keeps the ordinary buttons. */
const LOOPS_CARD_PREFIXES = ['loops.watch:', 'loops.held:'] as const;

/**
 * Whether the item's context stands FIRST, over what is asked: a watch, whose owner reads what it is for before the command. Every other item a plugin
 * draws keeps its context to that plugin.
 */
export const contextStandsFirst = (
  ask: Pick<AskFull, 'type' | 'raiseKey'> & { readonly raiser?: string | undefined },
): boolean => isWatchAsk({ raiser: raiserOf(ask), raiseKey: ask.raiseKey });

/** A watch that waits for a yes: a Request whose card its own plugin draws. A list row names no raise key, only the mark, and of Loops nothing else has one. */
export const isWatchAsk = (ask: {
  readonly raiser?: string | undefined;
  readonly raiseKey?: string | null | undefined;
  readonly request?: 'own' | undefined;
}): boolean => ask.raiser === 'loops' && (ask.request === 'own' || ask.raiseKey?.startsWith('loops.watch:') === true);

/**
 * Whether the item stays in front of the owner after their yes: its card then says what the yes has begun, and until when it can still be changed (the
 * day the first old ferrets go). Any other item an approval closes leaves its page by itself.
 */
export const staysAfterYes = (
  ask: Pick<AskFull, 'type' | 'raiseKey'> & { readonly raiser?: string | undefined },
): boolean => raiserOf(ask) === 'ferrets' && ask.raiseKey?.startsWith(FERRETS_DUE_PREFIX) === true;

/** Where a raiser's renderer is drawn: its own slot, except that one raiser (MCP) lets the raise key pick it, or none. */
const slotFor = (
  raiser: string,
  slot: 'plan' | 'input' | 'details',
  raiseKey = '',
): 'plan' | 'input' | 'details' | undefined => {
  // Accounts' link-again ask is informational: the list says Open, so its page keeps the ordinary Approve, Reject and Not needed beside the card.
  if (raiser === 'accounts' && raiseKey.startsWith(ACCOUNTS_RELINK_PREFIX)) return 'details';
  if (raiser === 'loops') return LOOPS_CARD_PREFIXES.some(prefix => raiseKey.startsWith(prefix)) ? 'plan' : undefined;
  if (raiser === 'ferrets') return raiseKey.startsWith(FERRETS_DUE_PREFIX) ? slot : undefined;
  if (raiser !== 'mcp') return slot;
  if (raiseKey.startsWith(MCP_REPO_FILES_PREFIX)) return 'plan';
  return raiseKey.startsWith(MCP_EVENING_PREFIX) ? slot : undefined;
};

/** The problem key of the Request Logins raises for the sign-ins that end soon (`ask-ahead.ts`). */
const AHEAD_PROBLEM = signInProblemKey('renewals', 'machine');

/** A page of Settings an item of the program can lead to. */
export type WayPage = 'logins' | 'warden';

/** The raise keys of Logins' quiet lines about automatic moves, and the pages each one speaks of (the moves line may carry the sentence about jobs too). */
const MOVES_WAYS: Readonly<Record<string, readonly WayPage[]>> = {
  'logins.moves-allowed': ['logins', 'warden'],
  'logins.moves-jobs': ['warden'],
  'logins.moves-stop-jobs': ['warden'],
};

/**
 * THE PAGES OF SETTINGS THAT AN ITEM THE PROGRAM RAISED IS ABOUT, decided by who raised it and its key and by nothing in its words: a row's raiser is the
 * plugin's own (a ferret cannot write it), and a ferret's item of the same words has none. Logins' lines about moves, by their exact key, and the sign-in
 * it asks for ahead of time: it has no raise key, so the mark is the Request's own problem key ({@link AHEAD_PROBLEM}), read with the item; a keyless item
 * of Logins of another sort has none. It names no single login anywhere but in its text, so its way is to the list.
 */
export const waysOf = (ask: {
  readonly raiser?: string | undefined;
  readonly raisedBy?: string | undefined;
  readonly raiseKey?: string | null | undefined;
  /** `request.problemKey` of the item's read, when it is a Request. */
  readonly problemKey?: string | undefined;
}): readonly WayPage[] => {
  if (ask.raiser !== 'logins' || ask.raisedBy !== 'daemon') return [];
  if (ask.raiseKey === undefined || ask.raiseKey === null) return ask.problemKey === AHEAD_PROBLEM ? ['logins'] : [];
  return MOVES_WAYS[ask.raiseKey] ?? [];
};

/** An input request's id: 32 hex digits, the id the input form routes by. */
const REQUEST_ID = /^[0-9a-f]{32}$/u;

/** The input request an `input` ask was raised for: the id its raise key ends with (`vault.input:<request id>`). */
const inputRequestOf = (raiseKey: string | undefined): string | undefined => {
  const tail = raiseKey?.startsWith('vault.input:') === true ? raiseKey.slice('vault.input:'.length) : '';
  return REQUEST_ID.test(tail) ? tail : undefined;
};

/** Who an ask is from, for the renderer that draws part of it: the ferret's id and spoken name, and its project. */
export interface AskFrom {
  readonly ferret: string;
  readonly ferretName: string;
  readonly projectId?: string | undefined;
}

/** Who an ask is from, by id and by name (`ferretOf`: the answer board and the renderer read the same ferret). */
export const askFromOf = (
  ask: Pick<AskRow, 'from' | 'about'>,
  names: ReadonlyMap<string, FerretName>,
): AskFrom | undefined => {
  const ferret = ferretOf(ask);
  return ferret === undefined ? undefined : { ferret, ferretName: ferretLabel(names, ferret) ?? '' };
};

/** What a renderer is handed: the ask's words, who it is from, and its raise key. */
export interface RendererValue {
  /** The ask's own id (machine-wide): how the input host finds the request an ask was raised for (a v2 ask carries no ref), and how a card opens the Requests modal on it. */
  readonly ask?: string;
  readonly ref: { readonly kind: string; readonly request?: string };
  readonly raiseKey: string;
  readonly subject: string;
  readonly why?: string;
  readonly context?: string;
  readonly ferret: string;
  readonly ferretName: string;
  readonly projectId?: string;
  /** Where the ask stands as a Request: the owner's card calls it once its answer went through. */
  readonly onAnswered?: () => void;
}

/** Raisers whose card is drawn on an item that names no ferret: the machine itself asks. */
const WITHOUT_FERRET: ReadonlySet<string | undefined> = new Set(['mcp', 'loops', 'ferrets']);
export const drawnWithoutFerret = (raiser: string | undefined): boolean => WITHOUT_FERRET.has(raiser);

/** Which owner draws this ask's own part, and with what; `undefined` for an ask the Agenda answers alone. */
export const askRendererFor = (
  ask: Pick<AskFull, 'id' | 'title' | 'why' | 'context' | 'type' | 'raiseKey'> & {
    readonly raiser?: string | undefined;
  },
  from: AskFrom,
): { readonly key: string; readonly value: RendererValue; readonly slot: 'plan' | 'input' | 'details' } | undefined => {
  const raiser = raiserOf(ask);
  const renderer = raiser === undefined ? undefined : RENDERERS[raiser];
  // An unknown raiser draws nothing, and so does a plugin's renderer for an ask of the wrong kind (only Vault's raise inputs).
  if (renderer === undefined || (renderer.slot === 'input' && ask.type !== 'input')) return undefined;
  const slot = slotFor(raiser ?? '', renderer.slot, ask.raiseKey);
  if (slot === undefined) return undefined;
  const request = renderer.slot === 'input' ? inputRequestOf(ask.raiseKey) : undefined;
  return {
    key: renderer.key,
    slot,
    value: {
      ask: ask.id,
      ref: { kind: renderer.slot === 'input' ? 'input' : 'ask', ...(request === undefined ? {} : { request }) },
      raiseKey: ask.raiseKey ?? '',
      subject: ask.title,
      ...(ask.why === undefined ? {} : { why: ask.why }),
      ...(ask.context === undefined ? {} : { context: ask.context }),
      ferret: from.ferret,
      ferretName: from.ferretName,
      ...(from.projectId === undefined ? {} : { projectId: from.projectId }),
    },
  };
};

/** The owner's answer form, or supplemental details that retain Agenda's ordinary answer controls. */
export const askFormFor = (
  daemon: string,
  ask: Pick<AskFull, 'id' | 'title' | 'why' | 'context' | 'type' | 'raiseKey'> & {
    readonly raiser?: string | undefined;
  },
  from: AskFrom,
  onAnswered?: () => void,
): { readonly inputForm?: ReactNode; readonly planForm?: ReactNode; readonly details?: ReactNode } => {
  const owned = askRendererFor(ask, from);
  if (owned === undefined) return {};
  // Loops' item says what to type in its own words: when its renderer is hidden or not there, those stored words are shown (the generic
  // controls still cannot approve the watch or lift the hold: the page treats the card as the answer).
  const fallback =
    ask.raiser === 'loops' ? (
      <div data-ask-fallback="loops">
        {[ask.why, ...(ask.context ?? '').split('\n')]
          .filter((line): line is string => line !== undefined && line.trim() !== '')
          .map(line => (
            <p key={line}>{line}</p>
          ))}
      </div>
    ) : undefined;
  const drawn = (
    <RendererView
      daemon={daemon}
      rendererKey={owned.key}
      value={{ ...owned.value, daemon, ...(onAnswered === undefined ? {} : { onAnswered }) }}
      fallback={fallback}
    />
  );
  return owned.slot === 'input'
    ? { inputForm: drawn }
    : owned.slot === 'details'
      ? { details: drawn }
      : { planForm: drawn };
};
