/**
 * Why GitHub refused a read, and the one set of words for it. A refusal is one of three different things, and the person does a
 * different thing for each, so no screen may say "none" or "refused" for them:
 *
 * - `signed-out` (401): GitHub no longer accepts the account's sign-in: connect the account again.
 * - `org-blocked` (403 naming an organization's own rule): the organization has not allowed Ferretry: one of its owners must,
 *   and signing in again changes nothing.
 * - `cannot-see` (any other 403, or 404): this account cannot see the repository (another owner's private repository, or a
 *   missing permission): signing in again changes nothing either.
 *
 * GitHub's own text is read here to tell them apart and is never passed on. A code of ours (`pulls_*`) never reaches a screen:
 * `refusedWords` is what each screen shows.
 */
import { PULLS_CODES, type PullsCode } from './policy.ts';

export type WhyRefused = 'signed-out' | 'sso-needed' | 'org-blocked' | 'cannot-see';

/** What GitHub says (in its own words) when an organization's rule, not the account, is what stops a read. */
const ORG_RULE = /oauth app access restrictions|third.?party (?:application|app)s?|access restrictions/iu;
/** What GitHub says when the organization asks for single sign-on and the sign-in is not yet allowed for it. */
const SSO_RULE = /saml|single sign.?on/iu;

/** The reason for a 401, 403 or 404; `undefined` for any other status (a limit, an outage: those are not a refusal). */
export function whyRefused(status: number, body: unknown): WhyRefused | undefined {
  if (status === 401) return 'signed-out';
  if (status === 404) return 'cannot-see';
  if (status !== 403) return undefined;
  const message = typeof body === 'object' && body !== null ? (body as { message?: unknown }).message : undefined;
  if (typeof message !== 'string') return 'cannot-see';
  // The single sign-on case is checked first: its text can also say "access restrictions", and its cure differs.
  return SSO_RULE.test(message) ? 'sso-needed' : ORG_RULE.test(message) ? 'org-blocked' : 'cannot-see';
}

/** The code each reason is carried as. The two old codes keep their meaning: a 404 is `notFound`, any other 403 is `denied`. */
export function codeOfRefusal(why: WhyRefused, status: number): PullsCode {
  if (why === 'signed-out') return PULLS_CODES.signedOut;
  if (why === 'org-blocked') return PULLS_CODES.orgBlocked;
  if (why === 'sso-needed') return PULLS_CODES.ssoNeeded;
  return status === 404 ? PULLS_CODES.notFound : PULLS_CODES.denied;
}

export interface RepoName {
  readonly owner: string;
  readonly name: string;
}

export interface RefusedWords {
  readonly text: string;
  /** The place the one thing to do is done, when there is one. */
  readonly link?: { readonly href: string; readonly label: string };
}

/** Where an organization's owner allows a third-party application. */
export const orgAllowLink = (owner: string): string =>
  `https://github.com/organizations/${encodeURIComponent(owner)}/settings/oauth_application_policy`;

/** Where a person starts a single sign-on session for an organization that asks for it. */
export const ssoLink = (owner: string): string => `https://github.com/orgs/${encodeURIComponent(owner)}/sso`;

const SIGNED_OUT_WORDS =
  'GitHub no longer accepts this account’s sign-in. Connect the account again in Settings › GitHub accounts.';

/**
 * The words for a code of ours, or `undefined` for a code that is not a refusal (a pause, no account, an outage: those have
 * their own words). `repo` names what was refused when the screen knows it.
 */
export function refusedWords(code: string, repo?: RepoName): RefusedWords | undefined {
  const named = repo === undefined ? 'this repository' : `${repo.owner}/${repo.name}`;
  switch (code) {
    case PULLS_CODES.signedOut:
      return { text: SIGNED_OUT_WORDS };
    case PULLS_CODES.ssoNeeded:
      // GitHub's own rule: an app signed in through GitHub gets the organization's right at the moment it is authorized, with an active
      // single sign-on session (the organization's /sso page); only a token a person made by hand has a "Configure SSO" button.
      return repo === undefined
        ? {
            text: 'The organization asks for single sign-on. Sign in to it with single sign-on on GitHub, then connect the account again. For a token you made yourself, press Configure SSO beside it and Authorize the organization.',
          }
        : {
            text: `${repo.owner} asks for single sign-on. Sign in to ${repo.owner} with single sign-on on GitHub, then connect the account again. For a token you made yourself, press Configure SSO beside it and Authorize ${repo.owner}.`,
            link: { href: ssoLink(repo.owner), label: `Sign in to ${repo.owner} with single sign-on` },
          };
    case PULLS_CODES.orgBlocked:
      return repo === undefined
        ? {
            text: 'The organization has not allowed Ferretry. One of its owners can allow it under third-party application access in its settings. Connecting the account again does not change that.',
          }
        : {
            text: `${repo.owner} has not allowed Ferretry. One of its owners can allow it. Connecting the account again does not change that.`,
            link: { href: orgAllowLink(repo.owner), label: 'Where an owner allows it' },
          };
    case PULLS_CODES.notFound:
    case PULLS_CODES.denied:
      return {
        text: `This account cannot see ${named}. Give the account access to it on GitHub (another owner’s private repository is not shown until its owner lets the account in). Connecting the account again does not change that.`,
      };
    default:
      return undefined;
  }
}

/** The same words as one sentence for a daemon answer: the link, when there is one, stands at the end. */
export function refusedSentence(code: string, repo?: RepoName): string | undefined {
  const words = refusedWords(code, repo);
  return words === undefined ? undefined : words.link === undefined ? words.text : `${words.text} ${words.link.href}`;
}

/**
 * Why a read did not answer, for ANY code of ours: the refusals above, and the words the other codes always had. A code this
 * build does not know (a newer daemon) reads as "could not be read", never as the code itself.
 */
export function unreadWords(code: string, repo?: RepoName): RefusedWords {
  const refused = refusedWords(code, repo);
  if (refused !== undefined) return refused;
  switch (code) {
    case PULLS_CODES.noAccount:
      return { text: 'No GitHub account is linked to this repository.' };
    case PULLS_CODES.paused:
      return { text: 'Paused to stay inside GitHub’s limit. It will read again soon.' };
    case PULLS_CODES.refused:
      return { text: 'That GitHub read could not be made.' };
    default:
      return { text: 'GitHub could not answer.' };
  }
}
