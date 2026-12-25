import { z } from 'zod';
import { LoginFieldRoleSchema } from './login-entries.ts';

/**
 * THE WORDS AND LIMITS A PRE-APPROVED FILL SHARES (the checks the task plans carried that the switch and the grant do
 * not own). Task plans are gone (owner ruling 17 Dec, "Task plans: dropped. A grant covers what a plan pre-approved."):
 * what is left here is what a standing sign-in rule still reads, until the rules go too, and the terminal-tool list
 * every grant fill obeys. The Vault keeps a text copy of the three declarations it needs (`vault-parity.test.ts`).
 */

/**
 * The terminal tools a pre-approved sign-in may be for: setuid-root programs that read the password with getpass. Any
 * other program runs in an environment and with config files the ferret controls (`LD_PRELOAD`, a registry in
 * `~/.npmrc`, `ProxyCommand` in `~/.ssh/config`), so proving WHICH file runs says nothing about where the password
 * goes.
 */
export const GRANT_TERMINAL_TOOLS = ['sudo', 'su', 'doas'] as const;

/** Whether a terminal place key (`sudo@studio-box`) is for a tool a grant may cover. A key with no host is no terminal key. */
const grantCoversTool = (placeKey: string): boolean => {
  const at = placeKey.indexOf('@');
  return (
    at > 0 && at < placeKey.length - 1 && (GRANT_TERMINAL_TOOLS as readonly string[]).includes(placeKey.slice(0, at))
  );
};

/**
 * Whether match keys are ones a pre-approval of this kind may fill at: a page only at web hosts (never a `tool@host`), a
 * terminal only at `sudo`, `su` or `doas` on a host.
 */
export const grantKeysFitLine = (kind: 'sign-in' | 'terminal-sign-in', keys: readonly string[]): boolean =>
  keys.length > 0 && keys.every(key => (kind === 'sign-in' ? !key.includes('@') : grantCoversTool(key)));

/** Most characters in one line of a rule's summary: the daemon's words for one thing it covers. */
export const RULE_SUMMARY_LINE_MAX_CHARS = 240;

/** A field a sign-in fills: the account's username, its password, or a code Ferretry makes from its 2FA key. */
export const SignInFieldSchema = LoginFieldRoleSchema;
export type SignInField = z.infer<typeof SignInFieldSchema>;

/**
 * WHY A PRE-APPROVAL DID NOT FILL. Each has one fixed sentence ({@link grantMissWords}); the ferret is told nothing
 * about which.
 */
export const GRANT_MISS_REASONS = [
  'expired',
  'other-session',
  'stopped',
  'used-up',
  'sign-in-gone',
  'place-changed',
  'recipe-changed',
  'not-here',
  'field-not-covered',
  'code-not-ticked',
  'ferret-named-another',
  'account-lacks-field',
  'rate',
  'not-https',
  'frame',
  'password-field',
  'field-hidden',
  'challenge',
  'scripted',
  'code-target',
  'form-changed',
  'form-unseen',
  'not-proved',
  'not-system',
  'did-not-move-on',
  'suspended',
  'out-of-scope',
  'account-changed',
  'factor-changed',
  'proof-invalid',
  'no-history',
  'code-without-sign-in',
  'scripted-origin',
  'program-changed',
] as const;
const GrantMissReasonSchema = z.enum(GRANT_MISS_REASONS);
export type GrantMissReason = z.infer<typeof GrantMissReasonSchema>;

/**
 * The misses that SUSPEND a standing rule: every later fill under it asks. There is no resume; a rule approved again is
 * a new passkey.
 */
export const GRANT_STOPPING_REASONS = [
  'place-changed',
  'recipe-changed',
  'form-changed',
  'did-not-move-on',
  'account-changed',
  'factor-changed',
  'proof-invalid',
  'scripted-origin',
  'program-changed',
] as const satisfies readonly GrantMissReason[];

/**
 * The sentence for each reason, as the owner reads it after "Your standing rule for this sign-in didn't apply: ".
 * `not-here` has none: the rule was not about that place, so there is nothing to say on the card. A new reason fails
 * typecheck until it has words.
 */
const GRANT_MISS_WORDS = {
  expired: 'the rule had expired',
  'other-session': "it doesn't cover this ferret's session or project",
  stopped: 'it was suspended earlier',
  'used-up': 'its uses were all spent',
  'sign-in-gone': 'the sign-in was removed or moved to another account',
  'place-changed': "the sign-in's login domains changed since you approved it",
  'recipe-changed': "the sign-in's recipe changed since you approved it",
  'field-not-covered': 'the input asks for a field the rule does not cover',
  'code-not-ticked': 'the input asks for a code, and you did not tick codes for this rule',
  'ferret-named-another': 'the ferret named another account for this input',
  'account-lacks-field': "the account doesn't hold a value this input needs",
  rate: 'too many sign-ins were filled in the last hour',
  'not-https': 'the page is not on https',
  frame: 'a field is in a frame from another site',
  'password-field': 'the password field is not a visible password box',
  'field-hidden': 'a field is hidden or covered',
  challenge: 'the page is showing a human check',
  scripted: 'the ferret ran a page script in this session',
  'code-target': 'the code field did not check out',
  'form-changed': 'the sign-in form changed since you approved it',
  'form-unseen': "this form has not been filled yet, and you haven't said yes to it",
  'not-proved': "Ferretry couldn't prove which program is asking",
  'not-system': 'the program asking is not sudo, su or doas running as root',
  'did-not-move-on': "the page didn't move on, so Ferretry emptied the password field",
  suspended: 'it was suspended earlier',
  'out-of-scope': "it doesn't cover this ferret's session or project",
  'account-changed': "the account's name or username changed since you approved it",
  'factor-changed': "the account's 2FA keys changed since you approved it",
  'proof-invalid': 'your passkey approval of it no longer checks out',
  'no-history': "you haven't signed in to this form yourself from the app yet",
  'code-without-sign-in': 'the input asks for a code outside a sign-in the rule filled',
  'scripted-origin': 'a ferret ran a page script on this site',
  'program-changed': 'the program reading the terminal changed while Ferretry was typing',
} as const satisfies Record<Exclude<GrantMissReason, 'not-here'>, string>;

/** The owner's sentence for a reason, or `undefined` for one that draws no line (`not-here`). */
export const grantMissWords = (reason: GrantMissReason): string | undefined =>
  reason === 'not-here' ? undefined : GRANT_MISS_WORDS[reason];

/** Whether a miss leaves a standing rule suspended: a stopping reason, one already suspended, or the sign-in gone. */
export const ruleMissSuspends = (reason: GrantMissReason): boolean =>
  reason === 'suspended' ||
  reason === 'sign-in-gone' ||
  (GRANT_STOPPING_REASONS as readonly GrantMissReason[]).includes(reason);

/** A pre-approval note as {@link grantMissLineFor} reads it: whether a standing rule filled the card, and why it did not. */
export interface GrantMissNote {
  readonly by: 'rule';
  readonly outcome: 'filled' | 'did-not-apply';
  readonly reason?: GrantMissReason | undefined;
}

/**
 * THE OWNER'S LINE for a standing rule that did not apply: "Your standing rule for this sign-in didn't apply: … The
 * rule is suspended until you approve it again." `undefined` for a fill, a note with no reason, or `not-here`. Never
 * for the ferret: it is told nothing about a rule at all.
 */
export function grantMissLineFor(note: GrantMissNote): string | undefined {
  if (note.outcome !== 'did-not-apply' || note.reason === undefined) return undefined;
  const words = grantMissWords(note.reason);
  if (words === undefined) return undefined;
  const after =
    note.reason === 'sign-in-gone'
      ? ' The rule is suspended.'
      : ruleMissSuspends(note.reason)
        ? ' The rule is suspended until you approve it again.'
        : '';
  return `Your standing rule for this sign-in didn't apply: ${words}.${after}`;
}

/**
 * THE OWNER'S LINE for a card a standing rule filled, with the place when it is known (`github.com`, `sudo@studio-box`).
 * A rule fill's agenda card closes in the words a tap fill closes with, because every ferret can read every agenda
 * (C26): this line is drawn on the owner's input card only.
 */
export function grantFilledLineFor(_note: { readonly by: 'rule' }, place?: string): string {
  const at = place === undefined || place === '' ? '' : ` on ${place}`;
  return `Filled under your standing sign-in rule${at}.`;
}

/**
 * WHAT A STANDING RULE CAN'T COVER, listed under "You'll still be asked" on every rule sheet: one list, so the sheet and
 * the words cannot drift.
 */
const STILL_ASKED_ITEMS: readonly { readonly what: string; readonly instead: string }[] = [
  { what: 'Push approvals (Okta Verify, Duo, a Google prompt)', instead: 'you approve on your phone' },
  { what: 'Security keys and passkeys', instead: 'handed to you; passkeys stay off in the agent browser' },
  { what: 'Captchas and human checks', instead: 'the ferret asks you to do it' },
  { what: 'A sign-in whose form changed since you approved it', instead: 'the rule stops and asks' },
  { what: 'ssh, scp, npm or docker login, gh and any program but sudo, su and doas', instead: 'the normal input' },
  { what: 'SMS and email codes, and a code you did not tick', instead: 'the ferret reads its inbox, or you type it' },
];

/** The "You'll still be asked" items a rule sheet lists, in order. */
export const stillAskedFor = (): readonly { readonly what: string; readonly instead: string }[] => STILL_ASKED_ITEMS;
