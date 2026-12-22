import { PageFactsSchema } from '@ferretry/core-vault/contract';
import { z } from 'zod';
import type { CaptchaAnswer, CaptchaWidget } from '../../challenges/solver-page.ts';
import type { ElementTarget } from './element.ts';
import type { NavigationEvidence } from './navigation-evidence.ts';

/**
 * THE INPUT BRIDGE'S SEAM INTO THE AGENT BROWSER (docs/input-requests.md, "Pages").
 *
 * Three calls, each on ONE page, each run in that page's own queue so no agent act lands between them:
 *
 * - {@link BrowserInputFieldsPort.inputObserve}: what the fields the agent pointed at really are — the page's
 *   origin and document, and per field the frame, the node, the attributes, the box. The browser decides all
 *   of it; the agent's pointer (a ref or a selector) only says where to look.
 * - {@link BrowserInputFieldsPort.inputRefind}: the fields a card showed, found AGAIN after the page changed under it
 *   (a re-render replaced the node, a reload made a new document): the approved node if it is still there, else the
 *   agent's pointer when it names exactly one such field, else the one visible look-alike with the same tag and
 *   attributes in the page's main frame. It is looked at exactly as `inputObserve` looks, so its identity is the node
 *   Playwright holds; it never types.
 * - {@link BrowserInputFieldsPort.inputShot}: a picture of the part of the page the fields are in, for the
 *   owner's card, taken BEFORE anything is typed.
 * - {@link BrowserInputFieldsPort.inputType}: the one write. It checks the page against `expected` first (the
 *   same document, the same nodes with the same attributes) and writes nothing when anything differs. Then
 *   for each value in order it focuses the node, confirms the focus landed there, selects what the field
 *   holds and inserts the text; Enter in the last field when `submit`.
 *
 * A VALUE CROSSES THIS SEAM ONLY IN `inputType`'s `values`. It is never logged, never in an error message
 * and never in an answer: the answer is one of four words.
 *
 * REUSABLE: anything that must put an owner-supplied value into a page field (the secure-copy paste, &F230)
 * goes through the `input.targets:page` adapter (`../adapter.ts`), which stands on this, so the binding check
 * runs for every such write.
 */

/** One field to look at: the card's field id and the agent's pointer to its element. */
export interface BrowserInputFieldPointer {
  readonly id: string;
  readonly target: ElementTarget;
}

/** The Vault's page facts, with a machine password change's approved session identity carried into its worker write. */
export const BrowserInputFactsSchema = PageFactsSchema.extend({
  sessionAccount: z.string().min(1).max(512).optional(),
});
export type BrowserInputFacts = z.infer<typeof BrowserInputFactsSchema>;

/**
 * What a look found. `missing` names a field whose element is not on the page (a stale ref, a selector that
 * matches nothing): nothing is asked of the owner for a field that is not there.
 */
export type BrowserInputObservation =
  /** `ambiguous` (a re-find only): more than one field on the page could be this one, so the facts are what the card SHOWS and are never written to. */
  | { readonly ok: true; readonly facts: BrowserInputFacts; readonly ambiguous?: true }
  | { readonly ok: false; readonly missing: string };

/** One value for one field, by the card's field id. */
export interface BrowserInputValue {
  readonly field: string;
  readonly text: string;
}

/**
 * What came of the write: `typed`; `target_changed` / `target_gone` (NOTHING was written: the page or a node
 * differs from `expected`, or the page is closed); `uncertain` (a write began and did not finish cleanly — part
 * of the values may be in the page, so it is never retried).
 */
export type BrowserInputOutcome = 'typed' | 'target_changed' | 'target_gone' | 'uncertain';

/** A PNG of the part of the page around the fields, and where that part is in viewport CSS pixels. */
export interface BrowserInputShot {
  readonly pngBase64: string;
  readonly clip: { readonly x: number; readonly y: number; readonly w: number; readonly h: number };
}

/** Which document a page is showing now: a navigation since the owner's value was typed changes `navigationId`. */
export interface BrowserInputDocument {
  readonly navigationId: string;
  /** The host the page is on now (`accounts.google.com`): a login's facts watch it leave the sign-in hosts. */
  readonly host?: string;
  /** The top-level origin the page is on now (scheme, host, port), as the browser says it; absent when it is not an http(s) one. */
  readonly origin?: string;
  /** The hosts of the frames inside the page (each frame's effective one: `about:blank` frames take their parent's). */
  readonly frameHosts?: readonly string[];
  /** A frame whose host cannot be told (a `data:` frame, an address with none) or more frames than are looked at. */
  readonly framesUnreadable?: true;
  /**
   * Whether the page, or a frame of it, carries the pairing-screen marker (`PAIRING_SCREEN_META_NAME`): it shows a live
   * pairing code or its QR, so no agent may read or picture it. Read by a DOM search, never a page script; absent means
   * it does not. `true` also when the browser could not say (fail closed).
   */
  readonly pairingScreen?: boolean;
  /**
   * How many times a code has come on screen in the page's documents (the sighting count that outlives the marker), so a
   * read that began on an unmarked page knows when one was shown meanwhile. `-1`: the browser could not say.
   */
  readonly pairingSeen?: number;
  /**
   * Where the TARGET has been, from the browser's own frame events (`./navigation-evidence.ts`): the origins its frames
   * committed and when, how many frame events it has seen, and whether any address it committed carried the pairing
   * fragment. Page script cannot write it, and a navigation or a swapped frame leaves a mark in it that the DOM does not.
   * Absent: the browser kept none, and a guard that needs it refuses.
   */
  readonly navigation?: NavigationEvidence;
}

/**
 * A grant fill's check before its page hold ends (`inputClear`): each password field it typed into, by node. NEVER
 * THE VALUE: a field that is still connected and holds anything is emptied, whatever it holds.
 */
export interface BrowserInputClearJob {
  readonly navigationId: string;
  readonly fields: readonly { readonly frameId: string; readonly backendNodeId: number }[];
}

/** `cleared`: a field still held a value and is empty now; `moved`: none holds one; `unknown`: it can't be told. */
export type BrowserInputClearOutcome = 'cleared' | 'moved' | 'unknown';

/** A provider whose own sign-in page shows a push number (push-number.ts). */
export type PushNumberProvider = 'okta' | 'microsoft' | 'google' | 'duo';

/**
 * One look at a page for the number a push approval shows (docs/input-requests.md, "Approve on your phone"), as the
 * BROWSER answers it: where the page is (its origin and document, read before and after the look), which provider's
 * challenge the document is when one's document test held, and the number when one was found. The daemon decides
 * whether to believe it (the origin and the session's scripts); the browser only reads.
 */
export interface BrowserPushNumberRead {
  /** `scheme://host[:port]` of the page, from the browser. */
  readonly origin: string;
  /** The document the look was made in, read before it; a different one after is `missing: 'changed'`. */
  readonly navigationId: string;
  /** The provider whose challenge this document is, when its document test held (with or without a number). */
  readonly provider?: PushNumberProvider;
  /** The number: 1 to 6 digits, from the provider's own view, visible and no one can type into, in the main frame. */
  readonly number?: { readonly value: string; readonly from: PushNumberProvider; readonly frameOrigin: string };
  /** Why there is no number: none recognised, or the page changed meanwhile. */
  readonly missing?: 'none-found' | 'changed';
}

/** The most of each part of a page (text, snapshot, markup) the daemon looks at for a value after a sign-in. */
export const BROWSER_INPUT_TEXT_MAX_CHARS = 400_000;

export interface BrowserInputFieldsPort {
  /** The page's current document, cheaply: no field is looked at. */
  inputDocument(pageId: string): Promise<BrowserInputDocument>;
  /**
   * What a ferret's read of the page could show (visible text, accessibility snapshot, markup; see `readInputText`),
   * for the DAEMON's own yes-or-no look for a just-typed value after a sign-in. Never published: no route or tool
   * returns it.
   */
  inputText?(pageId: string): Promise<string>;
  /** The dummy probe (`probeInputFields`): `hidden`, `shown` or `aborted`. The throwaway value is no secret. */
  inputProbe?(
    pageId: string,
    expected: BrowserInputFacts,
    fieldIds: readonly string[],
    dummy: string,
  ): Promise<'hidden' | 'shown' | 'aborted'>;
  /**
   * The push number the page shows (`readPushNumber`): a provider's own challenge view only, never an element a ferret
   * points at. Absent: this browser cannot read one, and no card shows one.
   */
  pushNumberRead?(pageId: string): Promise<BrowserPushNumberRead>;
  /**
   * The solvable check the page shows (`probeCaptcha`): its kind, site key, action and the page's address. Never page
   * content beyond the widget's own markers. `undefined` when there is none (D7).
   */
  captchaProbe?(pageId: string): Promise<(CaptchaWidget & { readonly pageUrl: string }) | undefined>;
  /** Hands the solver's token to the page's widget (`injectCaptchaToken`): only whether the page took it comes back. */
  captchaInject?(pageId: string, answer: CaptchaAnswer): Promise<boolean>;
  inputObserve(pageId: string, fields: readonly BrowserInputFieldPointer[]): Promise<BrowserInputObservation>;
  /**
   * The fields `expected` describes, found again in the page as it is now. Each field: the node the card showed, if
   * it is still that field (same frame origin, tag and attributes, visible); else the page's one visible look-alike.
   * None is `missing`; several, or a search the page disturbed, is `ambiguous`: the facts then name one candidate to SHOW
   * (the agent's pointer only chooses which) and the Vault never writes to it.
   */
  inputRefind(
    pageId: string,
    expected: BrowserInputFacts,
    fields: readonly BrowserInputFieldPointer[],
  ): Promise<BrowserInputObservation>;
  inputShot(pageId: string, facts: BrowserInputFacts): Promise<BrowserInputShot>;
  inputType(
    pageId: string,
    expected: BrowserInputFacts,
    values: readonly BrowserInputValue[],
    submit: boolean,
  ): Promise<BrowserInputOutcome>;
  /**
   * A grant fill, before its write (`armInputFields`): checks the page against `expected` as a write does, then arms a
   * `pagehide` listener in an isolated world of each named password field's frame that empties every password input
   * when the page is hidden (the back/forward cache would otherwise keep the value). Its own call: a browser that
   * cannot arm leaves the method out, and the daemon then types nothing. `armed`, or `refused` with nothing armed.
   */
  inputArm?(pageId: string, expected: BrowserInputFacts, fieldIds: readonly string[]): Promise<'armed' | 'refused'>;
  /**
   * A grant fill's check before its page hold ends (`clearInputFields`): a typed password field that still holds a
   * value is emptied. Absent: this browser can't, so a grant fill on a page types nothing.
   */
  inputClear?(pageId: string, job: BrowserInputClearJob): Promise<BrowserInputClearOutcome>;
}

/** The longest side of a field shot, in CSS pixels: enough to see the form, not the whole page. */
export const BROWSER_INPUT_SHOT_MAX_SIDE = 900;
/** The margin kept around the fields' boxes in a shot. */
export const BROWSER_INPUT_SHOT_MARGIN = 48;

/**
 * The worker's JSON-line methods behind the port, one per call: `inputDocument` `{ pageId }` answers
 * `{ document: { navigationId } }` (the main frame's loaderId); `inputObserve` `{ pageId, fields }` answers
 * `{ observation }`; `inputRefind` `{ pageId, expected, fields }` answers `{ observation }`; `inputShot`
 * `{ pageId, facts }` answers `{ shot }`; `inputType` `{ pageId, expected, values, submit }` answers `{ outcome }`;
 * `inputArm` `{ pageId, expected, fieldIds }` answers `{ outcome }`; `inputClear` `{ pageId, job }` answers `{ outcome }`.
 * Each answer is parsed by the daemon before it is believed.
 */
export const BROWSER_INPUT_WORKER_METHODS = {
  document: 'inputDocument',
  observe: 'inputObserve',
  refind: 'inputRefind',
  shot: 'inputShot',
  type: 'inputType',
  text: 'inputText',
  probe: 'inputProbe',
  arm: 'inputArm',
  clear: 'inputClear',
  pushNumber: 'pushNumberRead',
  captchaProbe: 'captchaProbe',
  captchaInject: 'captchaInject',
} as const;
