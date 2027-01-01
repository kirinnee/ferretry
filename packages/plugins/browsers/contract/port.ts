/**
 * Browsers' port (§2.3): the agent browser's lifecycle and the pages a ferret holds, by id and name. Never a URL, a
 * title or page text: page metadata is a `reads` act and leaves only through the act runner (§4.7).
 */
import { defineEvent, definePort, type FerretId } from '@ferretry/kernel/contract';
import { z } from 'zod';
import { BrowserPageIdSchema, type BrowserStateView, type SurfaceNameSchema } from './wire.ts';
import type {
  BrowserChangeReading,
  BrowserPasswordLimits,
  BrowserStepField,
  BrowserStepKind,
  BrowserStepReading,
} from './step.ts';
import type { BrowserElementTarget } from './wire/target.ts';

export interface BrowserPageRef {
  readonly id: z.infer<typeof BrowserPageIdSchema>;
  readonly name?: z.infer<typeof SurfaceNameSchema>;
  readonly incognito?: true;
}

/**
 * Why a browser under a ferret's pane was left alone, a closed set (never free text, never argv): `not-proved` (the
 * fresh re-proof said it is not that browser under that pane, threw, or Terminals was off), `gone` (no such process
 * any more), `tool-running` (a tool command runs under the pane and may be using it), `invalid-pid` (1 or below, or
 * not a whole number, reported as -1), `signal-refused` (proved, but the SIGTERM did not land).
 */
export const LeftAloneWhySchema = z.enum(['not-proved', 'gone', 'tool-running', 'invalid-pid', 'signal-refused']);
export type LeftAloneWhy = z.infer<typeof LeftAloneWhySchema>;

/** What one close of a ferret's leftover browsers did: how many closed, and each pid it left alone and why. */
export interface LeftoverBrowsersClosed {
  readonly closed: number;
  readonly leftAlone: readonly { readonly pid: number; readonly why: LeftAloneWhy }[];
}

/** Why a page may not be used for a secure copy right now, as the browser tools word it. */
export type BrowserCopyRefusalCode = 'taken_over' | 'forbidden' | 'not_found' | 'unavailable';

/**
 * One element of a page, read for a secure copy in that page's own queue (docs/secure-copy.md, "Capturing"): the value, and
 * where it was read, or why not. THE VALUE CROSSES THIS SEAM ONCE, here, to the service that seals it; it is never logged and
 * never in an error. `editable`: the element, or one it sits in, is editable, so its text is whatever was typed there.
 */
export type BrowserCopyAnswer =
  | {
      readonly ok: true;
      readonly value: string;
      /** The page's id, beside the key the agent named it by. */
      readonly pageId: string;
      /** `scheme://host[:port]` of the page. */
      readonly origin: string;
      /** `scheme://host[:port]` of the frame the element is in: the page's own, or one from another site. */
      readonly frameOrigin: string;
      /** The document the value was read from: it changes with every navigation. */
      readonly navigationId: string;
      readonly editable?: true;
    }
  | { readonly ok: false; readonly reason: 'missing' | 'empty' | 'changed' }
  | { readonly ok: false; readonly reason: 'refused'; readonly code: BrowserCopyRefusalCode; readonly message: string };

/**
 * What a copy does INSIDE the page's queue: the owner's checks before the read (given the page's current document; a
 * refusal throws), and `seal` right after a read that found a value, before the queue moves on, so an act queued behind the
 * copy already meets the mask.
 */
export interface BrowserCopyQueue {
  readonly guard?: (page: { document(): Promise<string | undefined> }) => Promise<void>;
  seal(read: Extract<BrowserCopyAnswer, { readonly ok: true }>): void;
}

/** What Accounts tells Browsers about the copies that live, so their pages stay closed (never a value). */
export interface BrowserSealedPages {
  /**
   * A copy named `copy` now lives for `ferret` and sits on pages of these origins (none for a command's). `until` answers
   * when it ends, or nothing once it has: a discarded or expired copy lifts its pages at once.
   */
  hold(ferret: FerretId, copy: string, origins: readonly string[], until: () => number | undefined): void;
  /**
   * A paste of the copy is about to land on a page whose document (and the frame the field is in) are at these origins: they
   * join the copy's. Told INSIDE the page's own write turn, BEFORE the bytes can land, with the origins as the page's own
   * browser reports them there; it throws when it cannot record them, and then nothing is written.
   */
  pastedOn(ferret: FerretId, copy: string, origins: readonly string[], until: () => number | undefined): void;
  /** Every copy of this ferret's is let go of (its session ended). */
  drop(ferret: FerretId): void;
}

/** Whether a ferret may paste into one of its pages, and the key that names it, or why not. */
export type BrowserPasteTarget =
  | { readonly ok: true; readonly key: string }
  | { readonly ok: false; readonly code: BrowserCopyRefusalCode; readonly message: string };

/**
 * SECURE COPY'S REACH INTO THE AGENT BROWSER (docs/secure-copy.md). Handed to Accounts ALONE (`perNeeder`): no other
 * plugin's port carries it. Every call checks, before it acts, what a browser tool checks: the Browsers switch, a page of
 * the ferret's own (opened, handed, or a popup of those) and nobody holding it, and repeats the takeover check inside the
 * page's queue.
 */
export interface BrowsersCopyApi {
  copyRead(
    ferret: FerretId,
    key: string,
    target: BrowserElementTarget,
    part: 'text' | 'value' | 'attribute',
    attribute: string | undefined,
    queue: BrowserCopyQueue,
  ): Promise<BrowserCopyAnswer>;
  /**
   * What the agent browser's CLIPBOARD holds, read in the worker's own context and nowhere else (docs/secure-copy.md,
   * "Capturing"): the page `key` is cleared and queued as for `copyRead`, the clipboard is read and then EMPTIED, so the
   * value is no longer in the browser for a page's paste to carry into something the agent reads. No agent page is ever
   * granted clipboard-read. While it runs, `browser.eval` is refused on every page of the ferret. The answer is the same
   * as a page copy's (`origin` is the page's), or a refusal: a real window on this computer's own clipboard is refused.
   */
  clipboardRead(ferret: FerretId, key: string, queue: BrowserCopyQueue): Promise<BrowserCopyAnswer>;
  /** The page a paste may go to, cleared as a browser tool would, and the key the daemon knows it by. */
  pasteTarget(ferret: FerretId, key: string): Promise<BrowserPasteTarget>;
  /**
   * Which pages hold a sealed value (docs/secure-copy.md, "Pages that hold a value"). While a copy lives, an agent's read,
   * script, console, network, picture or text wait on a page of one of these origins is refused with a sentence that says why
   * and until when, and a picture of ANY page whose text shows a live copy is withheld. A person's own calls pass.
   */
  readonly sealed: BrowserSealedPages;
  /** Whether a person holds this page right now (any page not found counts as held: nothing is pasted there). */
  takenOver(ferret: FerretId, key: string): Promise<boolean>;
}

/**
 * WHAT A PAGE SHOWS WHEN IT ASKS TO SIGN IN (W-124 U7): facts only, read by Browsers' recogniser (`challenges/recognise.ts`)
 * from the page's own document and handed to Accounts, which decides. It carries hosts, labels the page shows and selectors:
 * never a value a field holds. It reaches Accounts alone and no tool answer, so a label stays inside the daemon.
 */
export interface BrowserLoginFacts {
  readonly url: string;
  /** `host[:port]` of the page's top frame. */
  readonly host: string;
  /** A visible password box is on the page. */
  readonly passwordForm: boolean;
  /** The visible boxes a sign-in types into, by what each takes. */
  readonly fields: readonly { readonly selector: string; readonly role: 'username' | 'password' | 'code' }[];
  /** What can be pressed: a link, a button or a form's submit, with where it leads (`host`) when it leads anywhere. */
  readonly buttons: readonly {
    readonly selector: string;
    readonly label: string;
    readonly host?: string;
    readonly url?: string;
    /** Sign-in wording or an authentication destination, rather than an unrelated provider link. */
    readonly signIn?: boolean;
    readonly auth?: boolean;
    /** Exact account entries matching `names`, by position (the label itself may read masked). */
    readonly mentions?: readonly number[];
  }[];
  /** The page asks for a passkey, a security key or "to verify it's you": a person's step, never an automated one. */
  readonly verify: boolean;
  readonly login: boolean;
  readonly chooser: boolean;
  /** What step the page is at (W1-16): read by what each box is for. Absent: not read, which a caller treats as unknown. */
  readonly step?: BrowserStepReading;
  /**
   * The same reading without the page's words (W1-16 `verify`): present only when the words said "verify" (a passkey link beside
   * the boxes). A sign-in run counts a confident step here whatever the words beside it say; a saved-account recovery keeps `step`.
   */
  readonly boxesStep?: BrowserStepReading;
  /** W4-1b: the page is a change-password form, read by the stated purpose of its boxes. Absent on any other page. */
  readonly change?: BrowserChangeReading;
  /** Exact visible account names (positions in the reader's names); no raw page text. */
  readonly accounts?: readonly number[];
}

/** The identity that holds a site's sign-in, several (never a silent pick) or none (the built-in `agent`). */
export type BrowserIdentityAnswer =
  | { readonly identity: string }
  | { readonly ambiguous: readonly string[] }
  | { readonly none: true };

/** The one step Accounts asks of the page next. A step names a selector or a sign-in; it never carries a value. */
export type BrowserRecoveryAct =
  | {
      readonly do: 'click';
      readonly selector: string;
      /** Actual landing origins, checked before any further recovery step. */
      readonly origins: readonly string[];
      readonly provider: boolean;
    }
  /** Raise the Vault's input card for this sign-in on the page: a standing rule fills it, else the owner's card waits. */
  | {
      readonly do: 'raise';
      readonly signIn: string;
      /** The boxes the step reader proved for this step (W1-16): the card asks for exactly these. Absent: the login facts' fields. */
      readonly fields?: readonly BrowserStepField[];
      /**
       * The site's own password sign-in, of an account the owner is asked for first: the WHOLE sign-in may be one request, which
       * the owner answers with one press on this account (the Vault's `openSignIn` with `signIn`). Where no such run can be opened,
       * and when this is absent, it is a card for this step alone.
       */
      readonly whole?: true;
    }
  /**
   * The page needs a person (a passkey, "verify it's you"): hand it to the owner, press nothing. `because: 'authority'`:
   * the press (provider button or chooser) is one no existing approval covers for this profile and chain, so the owner
   * decides it instead.
   */
  | {
      readonly do: 'hand-over';
      readonly because?: 'authority';
      /** W1-16: the machine stopped at this step, and why, in a fixed sentence (never page text). Absent: a passkey or verify. */
      readonly stop?: { readonly step: string; readonly why: string };
    }
  | { readonly do: 'none' };

/**
 * WHAT ACCOUNTS ANSWERS BROWSERS ABOUT WHICH IDENTITY A SITE LIVES IN AND HOW A LOGIN PAGE IS SIGNED BACK IN, told to Browsers
 * by Accounts alone (`BrowsersApi.identities`). Absent, `browser_open` is what it was: the built-in `agent`, nothing clicked.
 */
export interface BrowserIdentityGuide {
  /** `browser_open` with no identity named: which identity holds `host`'s sign-in. */
  identityFor(host: string): Promise<BrowserIdentityAnswer>;
  /** The account names a login page's buttons may show for a recovery of `from` in `identity`: asked about, never answered back. */
  names(ask: { readonly identity: string; readonly from: string }): Promise<readonly string[]>;
  /**
   * The canonical sign-in ROOT that signs `from` back in, in `identity`: the provider's sign-in for a site that goes through
   * one, the site's own for a password sign-in. Two sites under one provider share a root, so Browsers runs ONE recovery
   * (and asks the owner once) for both. Nothing: the graph names none, and Browsers keys the recovery by the site instead.
   */
  root?(ask: { readonly identity: string; readonly from: string }): Promise<string | undefined>;
  /**
   * The next step for a page in `identity` that began at `from` (the site the ferret opened) and now shows `facts`; only for
   * an identity and host the graph already proved. Every click it asks for is on the security log before it is answered —
   * except a `probe`, which only asks whether anything is to be done (taken without the profile's turn) and logs nothing.
   */
  next(ask: {
    readonly ferret: string;
    readonly identity: string;
    readonly from: string;
    readonly facts: BrowserLoginFacts;
    readonly probe?: true;
  }): Promise<BrowserRecoveryAct>;
  /**
   * The ONE saved sign-in (an id) the owner's one press may sign in with on a login page at `origin` that a ferret opened itself, by
   * the choice `sign_in` makes; a ferret never names it. Nothing, or absent: no clear one, and the page is asked as ever.
   */
  savedFor?(ask: {
    readonly ferret: string;
    readonly identity: string;
    readonly origin: string;
  }): Promise<string | undefined>;
  /**
   * Asked once before a page is signed back in, and answered when this sign-in's turn on the page's browser profile comes
   * (it waits, bounded, behind one already running there). Optional: absent, there is no turn to wait for.
   */
  beginSignIn?(ask: { readonly ferret: string; readonly page: string }): Promise<BrowserSignInLease>;
  /**
   * Told once a page that showed a login (a sign-out the ferret ran into, or a page opened signed out) is signed back in
   * at `host`: Accounts puts it on the security log, names only. Optional: absent, nothing is logged.
   */
  signedBack?(ask: { readonly ferret: string; readonly identity: string; readonly host: string }): Promise<void>;
  /**
   * Whether the identity observer saw this page SIGNED IN at `host`: a saved login was delivered into the page and the page
   * moved on to the site, at or after `since` (ms, the recovery's start): an earlier mark proves nothing. Browsers logs a sign-back-in
   * only on a yes; a page that merely shows no login control is not proof.
   * Optional: absent, nothing is verified and nothing is logged.
   */
  signedIn?(ask: {
    readonly page: string;
    readonly identity: string;
    readonly host: string;
    readonly since: number;
  }): Promise<boolean>;
  /**
   * Told when a page shows a login wall at `host`: Accounts forgets any earlier "signed in" proof for that page, so a mark from
   * before the sign-out can never vouch for the sign-back-in. Optional: absent, nothing is forgotten (`since` still guards).
   */
  walled?(ask: { readonly page: string; readonly identity: string; readonly host: string }): Promise<void>;
  /**
   * The steps one recovery READ, in order (W1-16): kind and exact origin, and a consent screen's normalised lines. Never a value.
   * Accounts turns a new order into a proposal for the owner; it never applies one. Optional: absent, nothing is kept.
   */
  seen?(ask: {
    readonly ferret: string;
    readonly identity: string;
    readonly from: string;
    readonly steps: readonly BrowserSeenStep[];
  }): Promise<void>;
  /**
   * The machine's own window stopped (W1-17): Accounts raises ONE request for the owner (with the picture) and answers with its
   * id and the owner's choice. Optional: absent, or `undefined` back (it could not raise one), the stop is what it was: the page
   * is handed over and the ferret is told.
   */
  stopped?(ask: BrowserStopAsk): Promise<BrowserStopRaised | undefined>;
}

/**
 * THE MACHINE STOPPED (W1-17): its own sign-in window reached a step it will not take (a screen it cannot read, a host the recipe
 * is not bound to, a consent screen asking for more). Browsers tells Accounts WHERE and WHY, with the machine's own picture of the
 * window (taken through the ordinary picture act, so the boxes holding a secret are painted over), and Accounts raises ONE request.
 * Names and a fixed sentence only: never page text, never a value. The picture is a base64 PNG, held in Accounts' memory until the
 * request settles.
 */
export interface BrowserStopAsk {
  readonly ferret: string;
  /** The browser profile the window is in. */
  readonly identity: string;
  /** The page's host at the stop. */
  readonly host: string;
  /** The step kind it stopped at, or `unknown` / `host`. */
  readonly step: string;
  /** The machine's own sentence for why it stopped. */
  readonly why: string;
  readonly picture?: string;
  /** The sign-in the machine was running, by id. */
  readonly signIn?: string;
}

/** The owner's answer: `finish` (they take the window, the machine re-checks), `stop` (close it), or `gone` (no answer will come). */
export type BrowserStopChoice = 'finish' | 'stop' | 'gone';

/** The one request raised for a stop: its ask id, and what the owner chose. `choice` never rejects. */
export interface BrowserStopRaised {
  readonly request: string;
  readonly choice: Promise<BrowserStopChoice>;
}

/** A step a recovery read: its kind (never `unknown`), the exact origin it was on, and a consent screen's lines. */
export interface BrowserSeenStep {
  readonly origin: string;
  readonly kind: BrowserStepKind;
  readonly asks?: readonly string[];
  readonly limits?: import('./step.ts').BrowserPasswordLimits;
}

/**
 * One sign-in's turn on its browser profile: Accounts runs ONE login at a time per profile. `refused` is the sentence to tell
 * the ferret (nothing was started); otherwise `release` is called once when the sign-in ends, whatever way it ends.
 */
export type BrowserSignInLease =
  | {
      readonly release: () => void;
      /** Whether this turn is still the profile's: false once it was released or dropped at its hold limit. Absent: always. */
      readonly live?: () => boolean;
    }
  | { readonly refused: string };

/**
 * THE MACHINE'S OWN SIGN-IN WINDOW (W1-14): Accounts has cleared a sign-in for `ferret` in `profile`, and Browsers opens ITS OWN
 * page there (never one the ferret holds), runs the recovery on it, and closes it. Names only, both ways: no value, no address
 * beyond the host Accounts named, no page text. `signed-in` only on the identity observer's proof since the run began.
 */
export type BrowserMachineSignInAnswer =
  | { readonly status: 'signed-in' }
  /** The owner has this request to answer (their input card); the window stays until it settles, then closes. */
  | { readonly status: 'waiting'; readonly request: string }
  /** Why it stopped, in a fixed sentence a ferret can act on. */
  | {
      readonly status: 'stopped';
      readonly why: string;
      /** The page showed no sign-in step, so nothing was asked and nothing was typed. */
      readonly noStep?: true;
      /**
       * The page the address led to belongs to a saved account: the host of its sign-in step (`auth.example.com`), never an address.
       * Nothing was asked and nothing was typed: Accounts chooses the account for THAT host and goes on by its switch.
       */
      readonly savedAt?: string;
    };

/** What the owner cleared for a machine sign-in, by id only: the sign-in to run and the sign-ins (it and its providers) it may raise. */
export interface BrowserClearedSignIn {
  readonly signIn: string;
  readonly nodes: readonly string[];
  /**
   * The exact origins each node's recipe is bound to (W1-15), by node id: every step runs only where the page's top-level origin
   * AND the origin of the document it acts in are one of its node's. A node with none (its recipe needs approval) runs nothing.
   */
  readonly hosts: Readonly<Record<string, readonly string[]>>;
}

/**
 * THE VALUES THE MACHINE'S OWN CHANGE WINDOW TYPES (W4-1b). They are closures so a value exists only at the moment of the one
 * write and only inside the daemon: Accounts makes, opens and seals them, Browsers types them into the page it opened itself,
 * and none of them is ever returned, logged or shown to a ferret or the app.
 */
export interface BrowserChangeValues {
  /** The approved account name, kept inside the daemon for account-specific evidence. */
  readonly username: () => Promise<string | undefined>;
  /** The password in force now, or `undefined` when the account holds none. */
  readonly current: () => Promise<string | undefined>;
  /**
   * Makes the NEW password for the form just read and seals it as pending, then hands it for the one write. `limits` are what the
   * site's own box allows. `undefined`: refused (rules that cannot be read or met), and nothing is typed.
   */
  readonly next: (limits: BrowserPasswordLimits | undefined) => Promise<string | undefined>;
}

/** Where and why the machine stopped, in a fixed sentence, with its masked picture of the window (W1-17). Never page text, never a value. */
export interface BrowserChangeStop {
  readonly status: 'stopped';
  readonly step: string;
  readonly why: string;
  readonly picture?: string;
  /** The new password was typed into the site before it stopped: the site may already hold it. */
  readonly typed: boolean;
  /** A safely read same-origin page showed no change form: another approved page may be tried. Never set for an unreadable or off-origin page. */
  readonly noForm?: true;
}

/** `submitted`: the new password was typed and the form pressed; whether the site took it is for the verify to say. */
export type BrowserChangeAnswer = { readonly status: 'submitted' } | BrowserChangeStop;

/** `verified`: a fresh sign-in with the pending password worked. Anything else is a stop and the pending stays pending. */
export type BrowserVerifyAnswer = { readonly status: 'verified' } | BrowserChangeStop;

/** Accounts' one door to the machine's own window; present for Accounts only. */
export interface BrowsersMachineSignIn {
  run(ask: {
    readonly ferret: FerretId;
    readonly profile: string;
    readonly host: string;
    /** What the owner cleared, by id only: the sign-in to run and the sign-ins (it and its providers) the run may raise. Anything else stops. */
    readonly cleared: BrowserClearedSignIn;
  }): Promise<BrowserMachineSignInAnswer>;
  /**
   * `sign_in` with NO saved account: the machine's own window opens `url` (https only, its path kept) in `profile`, reads it, and takes
   * one sign-in to its end as the Vault's one request (docs/input-requests.md, "A sign-in is one request"). `waiting` carries that
   * request; `stopped` says in a fixed sentence why none was opened (for a page with no sign-in step: ask for the login page's
   * address). The window closes when the run ends and the profile stays signed in. Optional: absent, the call stays `stopped`.
   */
  fresh?(ask: {
    readonly ferret: FerretId;
    readonly profile: string;
    readonly url: string;
    /** The one saved, Ask first sign-in `sign_in` chose here (an id): the owner's one press on the request signs in with it. */
    readonly signIn?: string;
  }): Promise<BrowserMachineSignInAnswer>;
  /**
   * W4-1b: the machine's own window opens `url` (a host-bound https page of `host`; the site's `/.well-known/change-password`, which a browser follows to the real page) in `profile`, reads it as a change-password form and
   * types the current and the new password. The page the machine opens is never one a ferret holds.
   */
  change?(ask: {
    readonly ferret: FerretId;
    readonly profile: string;
    readonly host: string;
    readonly url: string;
    /** Tried only when `url` shows no change form: the owner's recorded change page (the same rules: https, this host). */
    readonly fallback?: string;
    readonly values: BrowserChangeValues;
  }): Promise<BrowserChangeAnswer>;
  /**
   * W4-1b: a FRESH sign-in with the pending password, in a window that holds none of the change window's session (an incognito
   * page). `verified` requires submitting the pending password and positive evidence of the approved signed-in account.
   */
  verify?(ask: {
    readonly ferret: FerretId;
    readonly profile: string;
    readonly host: string;
    readonly url: string;
    readonly username: () => Promise<string | undefined>;
    readonly password: () => Promise<string | undefined>;
  }): Promise<BrowserVerifyAnswer>;
}

/** Where Accounts hands Browsers its guide. */
export interface BrowsersIdentities {
  guide(guide: BrowserIdentityGuide): void;
}

/** Profile identity only, scoped to this machine. Login coordination keys on this, never on a page or session. */
export interface BrowserProfileScopePort {
  /** Only an owned page positively known to use the profile; absent for unknown/incognito contexts or closed/foreign pages. */
  profileOf(ferret: FerretId, key: string): Promise<string | undefined>;
}

/** The browser program of one yes, as it runs there: what it writes, what it is told, and its end. */
export interface PlaceProcess {
  readonly output: ReadableStream<Uint8Array>;
  write(text: string): void;
  close(): void;
  readonly ended: Promise<{ readonly code: number | null; readonly sentence: string }>;
}

/** Where the browser of one yes stands, and what this side must ask before anything goes there. */
export interface BrowserPlace {
  /** One for each yes: pages opened with the same key stand in one browser and share its sign-ins. */
  readonly key: string;
  /** The computer as a person knows it. It labels every page there. */
  readonly name: string;
  /** Starts the browser there. Every check of the yes, and the line that writes it down, is the lender's. */
  start(ask: {
    readonly view: { readonly width: number; readonly height: number };
    readonly prefix: string;
  }): Promise<
    { readonly ok: true; readonly process: PlaceProcess } | { readonly ok: false; readonly sentence: string }
  >;
  /** The names of the stored secrets these words hold; `undefined` when nobody can tell. */
  secretsIn(words: readonly string[]): Promise<readonly string[] | undefined>;
}

/** Browsers on other computers under the owner's yes (docs/remotes.md). Handed to worker-access ALONE (`perNeeder`), which holds the yeses. */
export interface BrowsersPlaces {
  /** Opens a page there for a ferret. It is that ferret's own page from then on, for the same tools as every other. */
  open(
    ferret: FerretId,
    place: BrowserPlace,
    ask: { readonly name: string; readonly url: string },
  ): Promise<{ readonly ok: true } | { readonly ok: false; readonly sentence: string }>;
  /** Ends the browser of one yes. `sentence` is what its pages say. */
  end(key: string, sentence: string): Promise<void>;
}

export interface BrowsersApi {
  /** Browsers on other computers, under a yes: present for worker-access only. */
  readonly places?: BrowsersPlaces;
  /** Per-profile coordination seam for Accounts. It conveys ownership, without implementing a login lock. */
  readonly profiles?: BrowserProfileScopePort;
  /** Secure copy's reach (docs/secure-copy.md): present for Accounts only. */
  readonly copy?: BrowsersCopyApi;
  /** Which identity a site lives in and how a login page is signed back in (W-124 U7): present for Accounts only. */
  readonly identities?: BrowsersIdentities;
  /** The machine's own window for a cleared sign-in (W1-14): present for Accounts only. */
  readonly signIn?: BrowsersMachineSignIn;
  state(): Promise<BrowserStateView>;
  /** The pages one ferret holds, by id and name only. */
  pagesOf(ferret: FerretId): Promise<readonly BrowserPageRef[]>;
  /**
   * The ferret's LIVE pages that stand with the owner: a page it asked the owner to look at, or one the owner took over
   * (a takeover ends the ask, so the ask alone is not the answer). Ids and names only, like {@link pagesOf}: no address,
   * no title. A control record or a page list that cannot be read THROWS, never an empty list. Optional: an absent method
   * means the reader cannot tell, and a reader that needs the answer treats that as held (the Warden's move rule).
   */
  pagesWithOwner?(ferret: FerretId): Promise<readonly BrowserPageRef[]>;
  /**
   * The ADDRESS of the page `name` that `ferret` holds, as `scheme://host[:port]` only (never a path, query or fragment:
   * what a page's address carries is the page's to say). THE AGENT-CONTROL GATE IS ASKED HERE, live on every call:
   * with "What agents may control › Browsers" off (or undetermined) it refuses with `ApiError(403,
   * agentControlRefusal('browser'), 'forbidden')`, and no address leaves. Only a page the ferret itself holds is
   * answered, found in ITS own listing and nowhere else; no such page, a page that is a person's or is held by one, or a
   * page with no http(s) address yet answers `undefined`. Present for Accounts only; optional, an absent method offers no address.
   */
  pageAddressOf?(ferret: FerretId, name: string): Promise<string | undefined>;
  /**
   * Whether this host shares its loopback ports with other local users: the machine's `browserPorts` is anything but
   * `random` (today's `FleetLoginService` reading). Logins takes it as an optional use (lead decision 19, L2); an
   * absent method means the host is treated as shared, which fails closed.
   *
   * GAP (ports-pending, Browsers): Provided to Logins alone, and it always answers `shared: true` (fails closed):
   * Browsers has no read of the machine's `browserPorts` and must not depend on Runtimes to get one. The real fact
   * arrives when Runtimes carries `browserPorts`, without Browsers depending on Runtimes.
   */
  browserPorts?(): Promise<{ readonly shared: boolean }>;
  /**
   * Close the browsers a ferret launched that still run under its own pane, read afresh at this moment (today's
   * `closeLeftoverBrowsers`). ONLY A PID IT CAN PROVE IS SIGNALLED: each is re-proved by Terminals immediately before
   * its SIGTERM (same pid and start, still a top-level browser in THAT pane's tree, no tool command running) — never
   * the ferret itself, never a helper's browser, never anything outside its tree. Every other one is left alone and
   * reported in `leftAlone`, and the rest are still tried. Terminals off: `{ closed: 0, leftAlone: [] }`. Throws only
   * when the pane's tree could not be read at all.
   */
  closeLeftoverBrowsers(ferret: FerretId): Promise<LeftoverBrowsersClosed>;
}

export const BrowsersPort = definePort<BrowsersApi>('browsers');

/**
 * A page opened or closed, a person took the browser over or handed it back, or an agent is driving a page (the
 * "Ferret is typing here" marker). `updated`: a page's title, address or tab icon moved (told by the worker, at most about twice a
 * second per page; it carries none of them). Read the port for the truth.
 */
export const PageChanged = defineEvent(
  'browsers.page-changed',
  z.strictObject({
    ferret: z.string().min(1),
    page: BrowserPageIdSchema,
    change: z.enum(['opened', 'closed', 'taken-over', 'handed-back', 'handed-over', 'asked', 'driving', 'updated']),
  }),
);
