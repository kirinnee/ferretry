import { describe, expect, test } from 'bun:test';
import {
  codeOfRefusal,
  PULLS_CODES,
  refusedSentence,
  refusedWords,
  unreadWords,
  whyRefused,
} from '../../contract/index.ts';

const ORG_BODY = {
  message:
    'Although you appear to have the correct authorization credentials, the `acme` organization has enabled OAuth App access restrictions, meaning that data access to third-parties is limited.',
};
const REPO = { owner: 'acme', name: 'vault' } as const;

describe('why GitHub refused a read: three different things, three different words', () => {
  test('a 401 is a sign-out, a 404 is "cannot see", a plain 403 is "cannot see", a 403 naming an organization’s rule is the organization', () => {
    expect(whyRefused(401, undefined)).toBe('signed-out');
    expect(whyRefused(404, { message: 'Not Found' })).toBe('cannot-see');
    expect(whyRefused(403, { message: 'Resource not accessible by personal access token' })).toBe('cannot-see');
    expect(whyRefused(403, ORG_BODY)).toBe('org-blocked');
    // Single sign-on is its own reason: the cure is to allow the sign-in for the organization, not to ask an owner to allow Ferretry.
    expect(whyRefused(403, { message: 'Resource protected by organization SAML enforcement.' })).toBe('sso-needed');
    expect(whyRefused(403, { message: 'Must authenticate through single sign-on' })).toBe('sso-needed');
    expect(whyRefused(403, undefined)).toBe('cannot-see');
  });

  test('a limit, an outage or a success is not a refusal', () => {
    for (const status of [200, 304, 422, 429, 500, 502]) expect(whyRefused(status, ORG_BODY)).toBeUndefined();
  });

  test('each reason has its own code; the two old codes keep their meaning', () => {
    expect(codeOfRefusal('signed-out', 401)).toBe(PULLS_CODES.signedOut);
    expect(codeOfRefusal('org-blocked', 403)).toBe(PULLS_CODES.orgBlocked);
    expect(codeOfRefusal('sso-needed', 403)).toBe(PULLS_CODES.ssoNeeded);
    expect(codeOfRefusal('cannot-see', 404)).toBe(PULLS_CODES.notFound);
    expect(codeOfRefusal('cannot-see', 403)).toBe(PULLS_CODES.denied);
  });

  test('the words tell the three apart, and only the sign-out says to connect again', () => {
    const signedOut = refusedWords(PULLS_CODES.signedOut, REPO)?.text ?? '';
    const cannotSee = refusedWords(PULLS_CODES.denied, REPO)?.text ?? '';
    const org = refusedWords(PULLS_CODES.orgBlocked, REPO);
    expect(signedOut).toContain('no longer accepts');
    expect(signedOut).toContain('Connect the account again');
    expect(cannotSee).toContain('cannot see acme/vault');
    expect(cannotSee).not.toContain('Connect the account again');
    expect(org?.text).toContain('acme has not allowed Ferretry');
    expect(org?.text).not.toContain('Connect the account again');
    // The one thing to do is a link to where the organization's owner allows it.
    expect(org?.link?.href).toBe('https://github.com/organizations/acme/settings/oauth_application_policy');
    expect(refusedWords(PULLS_CODES.notFound, REPO)?.text).toBe(cannotSee);
  });

  test('single sign-on says to sign in with it first and then connect again, with the link, and is never "Ferretry is not allowed"', () => {
    const sso = refusedWords(PULLS_CODES.ssoNeeded, REPO);
    expect(sso?.text).toContain('acme asks for single sign-on');
    // An account connected through GitHub has no Configure SSO button: sign in with SSO first, then connect again. A hand-made token does.
    expect(sso?.text).toContain('Sign in to acme with single sign-on on GitHub, then connect the account again');
    expect(sso?.text).toContain('For a token you made yourself, press Configure SSO');
    expect(sso?.text).not.toContain('has not allowed Ferretry');
    expect(sso?.text).not.toContain('does not change that');
    expect(sso?.link?.href).toBe('https://github.com/orgs/acme/sso');
  });

  test('without a repository the words still say it, and a code that is not a refusal has no refusal words', () => {
    expect(refusedWords(PULLS_CODES.denied)?.text).toContain('cannot see this repository');
    expect(refusedWords(PULLS_CODES.orgBlocked)?.link).toBeUndefined();
    expect(refusedWords(PULLS_CODES.paused)).toBeUndefined();
    expect(refusedSentence(PULLS_CODES.orgBlocked, REPO)).toContain('/organizations/acme/settings/');
    expect(refusedSentence(PULLS_CODES.github)).toBeUndefined();
  });

  test('a code of ours never reaches a screen, whatever the code', () => {
    for (const code of [...Object.values(PULLS_CODES), 'pulls_from_a_newer_daemon']) {
      expect(unreadWords(code, REPO).text).not.toContain('pulls_');
      expect(unreadWords(code, REPO).text.length).toBeGreaterThan(10);
    }
  });
});
