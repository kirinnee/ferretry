/**
 * THE STEP A SIGN-IN PAGE IS AT (W1-16, docs/input-requests.md "The recipe reads each step"). Browsers reads what a page
 * asks for, by what each box is FOR (its purpose, label and role), and answers one {@link BrowserStepReading}; Accounts
 * decides what the machine may do with it. A reading never carries a value, an address or a word of page text beyond a
 * bounded, normalised consent line: a stop's reason is one of a fixed set of sentences.
 */

/** One visible box a sign-in page shows, as its attributes say what it is for. Never its value. */
export interface BrowserStepInput {
  readonly selector: string;
  readonly role?: string;
  readonly type?: string;
  readonly autocomplete?: string;
  readonly label?: string;
  readonly name?: string;
  readonly id?: string;
  readonly inputmode?: string;
  readonly maxlength?: string;
  readonly minlength?: string;
  /** The page's own bounded summary of the field's `passwordrules`: never the attribute's text. */
  readonly rules?: BrowserPasswordLimits;
  /** The page could not normalise the field's `passwordrules` (too long to read): generation must refuse. */
  readonly rulesUnreadable?: true;
  readonly formAction?: string;
  /** The box's `pattern` takes digits only (`\\d*`, `[0-9]{1}`): a fact the page reduced to one flag, never the attribute. */
  readonly digits?: true;
}

/** What the page offered, ready to read: the boxes, the account entries, and the consent screen's lines when it is one. */
export interface BrowserStepEvidence {
  readonly inputs: readonly BrowserStepInput[];
  readonly buttons: readonly {
    readonly selector: string;
    readonly auth?: boolean;
    /** Exact account entries matching the cleared account's name, by position. */
    readonly mentions?: readonly number[];
  }[];
  readonly chooser: boolean;
  /** A heading, legend or label of the page names a code ("Enter the code"): one flag, never the words. */
  readonly codeHeading?: true;
  /** The page asks for a person's passkey or "verify it's you". */
  readonly verify: boolean;
  /** A consent screen's asked-for lines (list items AND the paragraphs beside them); absent when the page is not a consent screen. */
  readonly consent?: readonly string[];
  /** The page could not give every line (more than 20, or a line over 2000 characters): the reader then stops, never compares part of the list. */
  readonly consentCut?: boolean;
  /** The consent screen's one allow button, when exactly one is; absent: none could be told. */
  readonly allow?: string;
}

/** A box the machine would fill, by the role the reader proved for it. */
export interface BrowserStepField {
  readonly selector: string;
  readonly role: 'username' | 'password' | 'code';
}

/** Normalised password constraints, never a field value. An empty class list permits no generated character. */
export interface BrowserPasswordLimits {
  readonly minLength?: number;
  readonly maxLength?: number;
  readonly classes?: ('upper' | 'lower' | 'digit' | 'special')[];
  /** The site's rules could not be read whole: nothing may be generated for it, and nothing falls back to defaults. */
  readonly unreadable?: true;
}

/** The kinds of step the reader tells apart. `login` is a username and a password on one page. */
export type BrowserStepKind = 'username' | 'password' | 'login' | 'code' | 'picker' | 'consent';

/**
 * Why a page is unknown, a closed set: `verify` (a person's step), `signup` (it asks to CREATE a password), `unclear-box`
 * (a box it cannot tell, or one that reads as two things), `mixed` (a combination of boxes no sign-in step is), `no-step`
 * (nothing it can read as a step), `consent-unread` (a consent screen whose asks it could not list).
 */
export type BrowserStepUnknown = 'verify' | 'signup' | 'unclear-box' | 'mixed' | 'no-step' | 'consent-unread';

export type BrowserStepReading =
  | {
      readonly kind: 'username' | 'password' | 'login' | 'code';
      readonly fields: readonly BrowserStepField[];
      readonly limits?: BrowserPasswordLimits;
    }
  /** An account chooser: `choose` is the entry for the cleared account when exactly one entry is it, else absent. */
  | { readonly kind: 'picker'; readonly choose?: string }
  /** A consent screen: its asks, and the one allow button (absent when none could be told: then the machine stops). */
  | { readonly kind: 'consent'; readonly asks: readonly string[]; readonly allow?: string }
  | { readonly kind: 'unknown'; readonly why: BrowserStepUnknown };

/**
 * WHAT A CHANGE-PASSWORD PAGE ASKS (W4-1b): read by what each box is FOR (`autocomplete=current-password` / `new-password`), never
 * by its label. A box with no stated purpose, a third password box or a page that asks for a person's step is `unknown`: the
 * machine then stops, and nothing is typed. A reading carries selectors and the site's own limits, never a value.
 */
export type BrowserChangeReading =
  | {
      readonly kind: 'form';
      /** The box for the password now in force; absent when the page does not ask for it. */
      readonly current?: string;
      /** The new-password box (the first one when the page asks twice). */
      readonly next: string;
      /** The second new-password box, when the page asks to type it again. */
      readonly confirm?: string;
      /** The site's own limits on the new password: the generator starts from them. */
      readonly limits?: BrowserPasswordLimits;
    }
  | { readonly kind: 'unknown'; readonly why: 'verify' | 'no-form' | 'unclear-box' };
