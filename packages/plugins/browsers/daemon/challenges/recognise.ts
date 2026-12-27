import type { PageFacts } from '@ferretry/core-vault/contract';
import type { BrowserLoginFacts } from '../../contract/port.ts';
import type { BrowserStepEvidence, BrowserStepInput } from '../../contract/step.ts';
import { readChange } from './change-reader.ts';
import { CONSENT_LINE_MAX, CONSENT_LINES_MAX, readStep } from './step-reader.ts';
import { getDomain } from 'tldts';

/** A challenge a page shows, as the card and the view name it (`PageFacts.challenge`). */
export type BrowserChallenge = NonNullable<PageFacts['challenge']>;
type BrowserChallengeProvider = BrowserChallenge['provider'];

/**
 * Whether a page appears to be asking the person on it to prove they are human — so the view can say so
 * and hand the page to its owner, who solves it themselves.
 *
 * RECOGNISED HERE, ANSWERED ELSEWHERE. This reads only what the browser already knows about a page — its address,
 * its title and the addresses of its frames — and runs nothing inside it. It does not solve, skip or disguise
 * itself past a challenge; it tells a person, and only where stealth is in effect does `solver.ts` act on it.
 *
 * A HINT, NOT A VERDICT. A widget that is present but invisible (reCAPTCHA v3, an invisible hCaptcha) is
 * deliberately not flagged, because nothing is being asked of anyone yet; a challenge served in a shape this
 * list has not seen is not flagged either. The view words it as "appears to be".
 *
 * A SUB-REQUEST CHALLENGE counts too. Some sites let the document load but answer every script and stylesheet with
 * a 403 carrying `cf-mitigated: challenge`: a script load cannot show a challenge, so the page is simply blank. That
 * is reported as Cloudflare when a first-party script or stylesheet was challenged, or when the page has no visible
 * text and any was. A page with text and only a blocked third-party tracker is not flagged. The facts are the sub-request's
 * status, one header and its address; no body is read.
 *
 * Pure, and its one runtime import (the public suffix list, to tell one site from another) is bundled, because the
 * browser worker program runs it too.
 */
export interface BrowserChallengeEvidence {
  readonly url: string;
  readonly title: string;
  readonly frameUrls: readonly string[];
  /** Addresses of script and stylesheet sub-requests the page's document made that were answered 403 `cf-mitigated: challenge`. */
  readonly challengedSubresources?: readonly string[];
  /** Whether the page shows no (or almost no) visible text; read only when a sub-request was challenged. */
  readonly blankBody?: boolean;
}

/** The most challenged sub-request addresses a page's record keeps, first-party and other counted apart. */
const CHALLENGED_KEEP = 16;
/** Visible characters or fewer that still count as a blank page. */
export const BLANK_BODY_CHARS = 20;

/** Whether a sub-request's answer is a challenge in place of the script or stylesheet that was asked for. */
export function isChallengedSubresource(answer: {
  readonly type: string;
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
}): boolean {
  if (answer.status !== 403 || (answer.type !== 'script' && answer.type !== 'stylesheet')) return false;
  for (const [name, value] of Object.entries(answer.headers))
    if (name.toLowerCase() === 'cf-mitigated') return value.trim().toLowerCase() === 'challenge';
  return false;
}

/** An address without its fragment: what a navigation and the document it commits are matched on. */
function withoutFragment(address: string): string {
  const at = address.indexOf('#');
  return at === -1 ? address : address.slice(0, at);
}

/**
 * The challenged sub-requests of the page's COMMITTED document.
 *
 * First-party ones (same registrable domain as the document, public suffixes included) are kept apart from the
 * rest, each bounded, so a page that fires a flood of challenged trackers cannot push a first-party challenge out.
 * A navigation clears the record only when the document it asked for COMMITS: a navigation that never commits (an
 * HTTP 204, a download) leaves the current page's evidence in place, and a same-document change (a history
 * `pushState`) is no navigation at all.
 */
export class SubresourceChallenges {
  private readonly first: string[] = [];
  private readonly other: string[] = [];
  /** The addresses of the navigation now under way, redirects included, waiting to commit. */
  private pending: string[] = [];

  /** A main-frame navigation request went out: a fresh one replaces the last, a redirect hop joins its chain. */
  navigating(url: string, redirect: boolean): void {
    this.pending = redirect ? [...this.pending, withoutFragment(url)] : [withoutFragment(url)];
  }

  /** The main frame committed `url`: a new document if a navigation asked for it, otherwise the same one. */
  committed(url: string): void {
    // Chrome's own error page stands in for a navigation that failed: it is a committed document too.
    if (!this.pending.includes(withoutFragment(url)) && !url.startsWith('chrome-error:')) return;
    this.pending = [];
    this.first.length = 0;
    this.other.length = 0;
  }

  /** A script or stylesheet of the document at `documentUrl` was challenged. */
  observe(url: string, documentUrl: string): void {
    const document = parsed(documentUrl);
    const target = parsed(url);
    const mine = document !== undefined && target !== undefined && sameSite(target.hostname, document.hostname);
    const kept = mine ? this.first : this.other;
    if (kept.length < CHALLENGED_KEEP && !kept.includes(url)) kept.push(url);
  }

  urls(): readonly string[] {
    return [...this.first, ...this.other];
  }
}

/** The registrable domain of a host under the public suffix list, private suffixes (`github.io`) included. */
function siteOf(host: string): string | null {
  return getDomain(host, { allowPrivateDomains: true });
}

/** Whether two hosts are one site: the same host, or one registrable domain (`app.abc.de` and `static.abc.de`). */
export function sameSite(a: string, b: string): boolean {
  if (a === b) return true;
  const site = siteOf(a);
  return site !== null && site === siteOf(b);
}

/** Titles a "checking your browser" page or a captcha wall shows while it is up. */
const CLOUDFLARE_TITLE = /^(?:just a moment|attention required! \| cloudflare)/i;
const HUMAN_CHECK_TITLE =
  /\b(?:verify (?:that )?you(?:'|’)?re (?:a )?human|verify you are (?:a )?human|are you a (?:robot|human)|robot check)\b/i;

function parsed(value: string): URL | undefined {
  try {
    return new URL(value);
  } catch {
    return undefined;
  }
}

const hostIs = (url: URL, domain: string): boolean => url.hostname === domain || url.hostname.endsWith(`.${domain}`);

/** A visible captcha widget in a frame: who serves it, or `undefined` for anything else. */
function frameProvider(url: URL): BrowserChallengeProvider | undefined {
  const href = url.href;
  if (hostIs(url, 'challenges.cloudflare.com')) return 'cloudflare';
  // The reCAPTCHA checkbox lives in its `anchor` frame; an invisible one (v3, invisible v2) says so in the
  // frame's own address and asks nobody anything until it escalates — into the same anchor or a `bframe`
  // that is then shown, which the checkbox case already covers.
  if (
    (hostIs(url, 'google.com') || hostIs(url, 'recaptcha.net')) &&
    /\/recaptcha\/(?:api2|enterprise)\/anchor/.test(url.pathname) &&
    !href.includes('size=invisible')
  )
    return 'recaptcha';
  if (hostIs(url, 'hcaptcha.com') && href.includes('frame=checkbox') && !href.includes('size=invisible'))
    return 'hcaptcha';
  if (hostIs(url, 'captcha-delivery.com')) return 'datadome';
  if (hostIs(url, 'arkoselabs.com') || hostIs(url, 'funcaptcha.com')) return 'arkose';
  if (hostIs(url, 'px-cdn.net') || hostIs(url, 'px-cloud.net'))
    return url.hostname.startsWith('captcha') ? 'perimeterx' : undefined;
  return undefined;
}

/** The page itself is the challenge: an interstitial that stands in for the page that was asked for. */
function pageProvider(url: URL | undefined, title: string): BrowserChallengeProvider | undefined {
  if (url !== undefined) {
    if (url.pathname.includes('/cdn-cgi/challenge-platform/')) return 'cloudflare';
    if (/^(?:www\.)?google\.[a-z.]+$/.test(url.hostname) && url.pathname.startsWith('/sorry/')) return 'google';
  }
  if (CLOUDFLARE_TITLE.test(title.trim())) return 'cloudflare';
  if (HUMAN_CHECK_TITLE.test(title)) return 'other';
  return undefined;
}

/** A first-party script or stylesheet challenged, or any of them on a page with nothing to read. */
function subresourceChallenged(evidence: BrowserChallengeEvidence, page: URL | undefined): boolean {
  const challenged = evidence.challengedSubresources ?? [];
  if (challenged.length === 0) return false;
  if (evidence.blankBody === true) return true;
  if (page === undefined) return false;
  return challenged.some(address => {
    const url = parsed(address);
    return url !== undefined && sameSite(url.hostname, page.hostname);
  });
}

export function recogniseBrowserChallenge(evidence: BrowserChallengeEvidence): BrowserChallenge | undefined {
  const address = parsed(evidence.url);
  const page = pageProvider(address, evidence.title);
  if (page !== undefined) return { provider: page };
  if (subresourceChallenged(evidence, address)) return { provider: 'cloudflare' };
  for (const frame of evidence.frameUrls) {
    const url = parsed(frame);
    const provider = url === undefined ? undefined : frameProvider(url);
    if (provider !== undefined) return { provider };
  }
  return undefined;
}

/**
 * WHAT A PAGE SHOWS WHEN IT ASKS TO SIGN IN (W-124 U7), as facts for Accounts, which decides what to do: a password or
 * one-time-code box, the visible username box, what can be pressed with where it leads, and whether the page asks for a
 * passkey or "to verify it's you" (a person's step). It answers FACTS ONLY: it presses nothing, types nothing and names no
 * provider. Which button is a provider's is Accounts' table's to say, never this file's.
 *
 * {@link loginEvidenceSource} is a fixed read of the document (no write, no value of any field; a selector is a structural path
 * so a masked value can never edit it), run in the
 * page's isolated world by the tool service on its own behalf, never from an agent's call; {@link recogniseLogin} bounds and
 * checks what it handed back, so a page that answers nonsense reads as "no login page". `names` are the account names Accounts
 * asks about: the worker masks any value it ever typed out of a page's text, so a button that shows one reads as "[redacted]"
 * there; the page says which names a button's label mentions (by position) and the label itself stays masked.
 */
export const loginEvidenceSource = (names: readonly string[]): string => `() => {
  const names = ${JSON.stringify(names.map(name => name.toLowerCase()))};
  const accountNames = ${JSON.stringify(names)};
  const shown = element => {
    const box = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    return box.width > 0 && box.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
  };
  const path = element => {
    const parts = [];
    for (let node = element; node && node.nodeType === 1 && node !== document.documentElement; node = node.parentElement) {
      let index = 1;
      for (let before = node.previousElementSibling; before; before = before.previousElementSibling)
        if (before.tagName === node.tagName) index += 1;
      parts.unshift(node.tagName.toLowerCase() + ':nth-of-type(' + index + ')');
    }
    return parts.join(' > ');
  };
  const hostOf = value => { try { return new URL(value, location.href).host; } catch { return ''; } };
  const fields = [...document.querySelectorAll('input')].filter(shown).flatMap(input => {
    const type = (input.getAttribute('type') || 'text').toLowerCase();
    const hint = (input.getAttribute('autocomplete') || '').toLowerCase();
    const name = ((input.name || '') + ' ' + (input.id || '')).toLowerCase();
    if (type === 'password') return [{ selector: path(input), role: 'password' }];
    if (hint.includes('one-time-code')) return [{ selector: path(input), role: 'code' }];
    if (type === 'email' || hint.includes('username') || hint.includes('email') || (type === 'text' && /user|email|login/.test(name)))
      return [{ selector: path(input), role: 'username' }];
    return [];
  });
  // A site's passwordrules text is read WHOLE here and only its bounded summary leaves the page: at most two numbers and four
  // named classes. A rule too long to read, or whose work would not fit, is "unreadable": the reply says so and never carries the text.
  const classNames = ['upper', 'lower', 'digit', 'special'];
  const count = text => /^\\d+$/u.test(text.trim()) ? Math.min(Number.MAX_SAFE_INTEGER, Number(text.trim())) : undefined;
  const summarise = text => {
    if (text === '') return undefined;
    if (text.length > ${PASSWORD_RULES_MAX}) return null;
    let minLength; let maxLength; let allowed; const required = [];
    for (const part of text.split(';')) {
      const colon = part.indexOf(':');
      if (colon < 0) continue;
      const name = part.slice(0, colon).trim().toLowerCase();
      const value = part.slice(colon + 1).trim();
      const length = count(value);
      if (name === 'minlength' && length !== undefined) minLength = Math.max(minLength === undefined ? 0 : minLength, length);
      if (name === 'maxlength' && length !== undefined) maxLength = Math.min(maxLength === undefined ? length : maxLength, length);
      if (name !== 'allowed' && name !== 'required') continue;
      const named = value.toLowerCase().split(',').flatMap(token => {
        const word = token.trim();
        return word === 'ascii-printable' || word === 'unicode' ? classNames : classNames.filter(each => each === word);
      });
      if (name === 'allowed') allowed = (allowed || []).concat(named); else required.push(...named);
    }
    const classes = allowed === undefined ? undefined : classNames.filter(each => allowed.includes(each) || required.includes(each));
    if (minLength === undefined && maxLength === undefined && classes === undefined) return undefined;
    return { ...(minLength === undefined ? {} : { minLength }), ...(maxLength === undefined ? {} : { maxLength }), ...(classes === undefined ? {} : { classes }) };
  };
  const rulesOf = input => {
    const summary = summarise(input.getAttribute('passwordrules') || '');
    return summary === null ? { rulesUnreadable: true } : summary === undefined ? {} : { rules: summary };
  };
  const labelOf = input => {
    const by = input.getAttribute('aria-labelledby');
    const named = by ? by.split(/\\s+/).map(id => (document.getElementById(id) || {}).innerText || '').join(' ') : '';
    const own = input.labels && input.labels[0] ? input.labels[0].innerText : '';
    return (own || input.getAttribute('aria-label') || named || input.placeholder || '').replace(/\\s+/g, ' ').trim().slice(0, 120);
  };
  const inputs = [...document.querySelectorAll('input')].filter(shown).slice(0, 12).map(input => ({
    selector: path(input), role: input.getAttribute('role') || '', type: input.getAttribute('type') || 'text', autocomplete: input.getAttribute('autocomplete') || '',
    label: labelOf(input), name: input.name || '', id: input.id || '', inputmode: input.getAttribute('inputmode') || '',
    maxlength: input.getAttribute('maxlength') || '', minlength: input.getAttribute('minlength') || '',
    ...rulesOf(input), formAction: input.form ? hostOf(input.form.action) : '',
    digits: /^(?:\\d|\\[0-9\\])[*+]?(?:\\{\\d+(?:,\\d*)?\\})?$/.test(input.getAttribute('pattern') || ''),
  }));
  // A heading, a legend or a group's label that names a code: one flag, no words leave the page.
  const codeHeading = [...document.querySelectorAll('h1, h2, h3, legend, [role=heading], [role=group][aria-label], [role=group][aria-labelledby]')].filter(shown)
    .some(each => /\\b(?:code|one-time|verification|otp)\\b/i.test(((each.innerText || '') + ' ' + (each.getAttribute('aria-label') || '')).slice(0, 300)));
  const pageText = (document.body ? document.body.innerText : '').slice(0, 32000);
  // A consent screen is OAuth-shaped: an authorize address (where "accept" may be the button), or a form or dialog that owns
  // the allow button AND says what it asks; a cookie banner's "Accept all" on a sign-in page is neither.
  const asks = /\\b(?:wants? to|would like to|is requesting|requests?|permissions?|authori[sz]e)\\b/i;
  const oauthUrl = /\\/(?:oauth2?|authori[sz]e|consent|grant)\\b|[?&](?:client_id|response_type|scope)=/i.test(location.pathname + location.search);
  const allowing = asks.test(pageText.slice(0, 4000))
    ? [...document.querySelectorAll('button, [role=button], input[type=submit]')].filter(shown).filter(each => {
      const label = each.innerText || each.value || '';
      if (oauthUrl) return /\\b(?:allow|authori[sz]e|accept|grant)\\b/i.test(label);
      const owner = each.closest('form, [role=dialog]');
      return /\\b(?:allow|authori[sz]e|grant)\\b/i.test(label) && owner !== null && asks.test(owner.innerText || '');
    }) : [];
  const asking = allowing.length > 0;
  // What a screen asks is its list items AND the paragraphs beside them (a scope stated in a <p> is still asked for).
  // Fail closed: the page says when it cut the list (more than 20 lines, or a line over 2000 characters), so a screen whose
  // scopes were not all read is never taken for one that matches what the owner approved.
  const lines = asking ? [...document.querySelectorAll('main li, form li, [role=dialog] li, [role=listitem], main p, form p, [role=dialog] p')].filter(shown)
    .map(each => (each.innerText || '').trim()).filter(line => line !== '') : undefined;
  const consent = lines === undefined ? undefined : lines.slice(0, 21).map(line => line.slice(0, 2001));
  const consentCut = lines === undefined ? undefined : lines.length > 20 || lines.some(line => line.length > 2000);
  const allow = allowing.length === 1 ? path(allowing[0]) : undefined;
  const buttons = [...document.querySelectorAll('a[href], button, [role=button], input[type=submit], input[type=button]')]
    .filter(shown).slice(0, 40).map(element => {
      const label = (element.innerText || element.value || element.getAttribute('aria-label') || '').replace(/\\s+/g, ' ').trim();
      const form = element.closest('form');
      const target = element.tagName === 'A' ? element.href : (element.formAction || (form ? form.action : ''));
      const exact = label.toLowerCase().replace(/^(?:continue as|sign in as|use)\\s+/, '');
      const mentions = names.flatMap((name, index) => (exact === name ? [index] : []));
      return { selector: path(element), label: label.slice(0, 120), host: target ? hostOf(target) : '', url: target, mentions };
    });
  // Only the active session's own, explicitly named account area can identify it. A name elsewhere on the page, or even
  // an ordinary username next to a logout link, says nothing about which account authenticated in this fresh context.
  const sessionSelector = ['nav', 'section', 'header', 'aside', 'form', '[role=navigation]', '[role=menu]', '[role=region]']
    .flatMap(selector => [selector + '[aria-label]', selector + '[aria-labelledby]']).join(', ');
  const sessionArea = element => element.closest(sessionSelector);
  const sessionName = area => {
    const by = area.getAttribute('aria-labelledby');
    const references = by ? by.trim().split(/\\s+/).map(id => document.getElementById(id)).filter(Boolean) : [];
    return (references.length > 0 ? references.map(element => element.textContent || '').join(' ') : area.getAttribute('aria-label') || '')
      .replace(/\\s+/g, ' ').trim();
  };
  const namedSession = area => /^(?:account|your account|current account|session|user account)$/i.test(sessionName(area));
  const signOuts = [...document.querySelectorAll('a, button, [role=button]')].filter(shown)
    .filter(element => /^(?:sign out|log out|logout)$/i.test((element.innerText || element.getAttribute('aria-label') || '').trim()));
  const area = signOuts.length === 1 ? sessionArea(signOuts[0]) : null;
  const sessionNamed = area && shown(area) && namedSession(area);
  // A shared sign-out says nothing about how many identities are active. Read every explicitly named session area,
  // while keeping public content, unrelated regions and editable statements outside this evidence.
  const statements = region => [...region.querySelectorAll('p, span, a, [aria-label]')].filter(shown)
      .filter(element => sessionArea(element) === region && (!element.closest('form') || element.closest('form') === region) && !element.closest('input, textarea, [contenteditable]:not([contenteditable=false])') && !element.querySelector('input, textarea, [contenteditable]:not([contenteditable=false])'))
      .map(element => ({ region, text: (element.innerText || '').replace(/\\s+/g, ' ').trim() }))
      .filter(entry => /^signed in as\\s+\\S/i.test(entry.text));
  const regions = [...document.querySelectorAll(sessionSelector)].filter(shown);
  const unresolved = regions.some(region => sessionName(region) === '' && statements(region).length > 0);
  const identities = sessionNamed ? regions.filter(namedSession).flatMap(statements) : [];
  const identity = !unresolved && identities.length === 1 && identities[0].region === area ? identities[0].text.replace(/^signed in as\\s+/i, '') : undefined;
  const accounts = accountNames.flatMap((name, index) => identity === name ? [index] : []);
  const answer = { accounts, host: location.host, url: location.href, fields, inputs, codeHeading, consent, consentCut, allow, buttons, text: pageText };
  // The reply stays inside the budget the daemon reads whole; over it, the page says so and sends nothing else.
  return JSON.stringify(answer).length > ${LOGIN_REPLY_MAX} ? { host: location.host, url: location.href, unreadable: true } : answer;
}`;

/** The longest passwordrules text the page reads; a longer one is unreadable (never clipped, never sent). */
export const PASSWORD_RULES_MAX = 16_384;
/** The largest reply the page sends; the worker clips at {@link PAGE_SCRIPT_MAX_RESULT_CHARS}, so this stays well under. */
const LOGIN_REPLY_MAX = 150_000;

/** A passkey, a security key or "confirm it's you": the page wants a person, so nothing is pressed for them. */
const VERIFY_WORDING =
  /\b(?:passkeys?|security key|touch id|windows hello|(?:verify|confirm) (?:that )?it(?:(?:'|’)?s| is) you)\b/i;
const MAX_LOGIN_FIELDS = 8;
const MAX_LOGIN_BUTTONS = 40;
const LOGIN_FIELD_ROLES: ReadonlySet<unknown> = new Set(['username', 'password', 'code']);
const SIGN_IN_WORDING = /\b(?:sign\s*in|log\s*in|continue with)\b/i;
/** Known authentication endpoints; a logout or ordinary profile/repository URL never qualifies. */
export const loginAddress = (url: string): boolean => {
  const path = parsed(url)?.pathname ?? '';
  return /(?:^|\/)(?:authorize|authorization|oauth2?|login|signin|sign-in|sessions?|choose|chooser|accountchooser|selectaccount|identifier|challenge|passkey|verify|totp)(?:\/|$)/i.test(
    path,
  );
};

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;
const nonEmpty = (value: unknown, max: number): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= max;

/** The login facts of what the page read answered, or `undefined` when it is not an answer this file knows. */
export function recogniseLogin(read: unknown): BrowserLoginFacts | undefined {
  if (!isRecord(read) || !nonEmpty(read.host, 255) || !nonEmpty(read.url, 8192)) return undefined;
  const address = parsed(read.url);
  if (read.unreadable === true && address !== undefined && ['http:', 'https:'].includes(address.protocol))
    return unreadableFacts(address.href, read.host);
  if (
    address === undefined ||
    !['http:', 'https:'].includes(address.protocol) ||
    address.host !== read.host.toLowerCase()
  )
    return undefined;
  const fields: BrowserLoginFacts['fields'][number][] = [];
  for (const each of Array.isArray(read.fields) ? read.fields.slice(0, MAX_LOGIN_FIELDS) : [])
    if (isRecord(each) && nonEmpty(each.selector, 512) && LOGIN_FIELD_ROLES.has(each.role))
      fields.push({ selector: each.selector, role: each.role as BrowserLoginFacts['fields'][number]['role'] });
  const buttons: BrowserLoginFacts['buttons'][number][] = [];
  for (const each of Array.isArray(read.buttons) ? read.buttons.slice(0, MAX_LOGIN_BUTTONS) : [])
    if (isRecord(each) && nonEmpty(each.selector, 512) && typeof each.label === 'string')
      buttons.push({
        selector: each.selector,
        label: each.label.slice(0, 120),
        ...(nonEmpty(each.host, 255) ? { host: each.host } : {}),
        ...(nonEmpty(each.url, 8192) ? { url: each.url } : {}),
        signIn: SIGN_IN_WORDING.test(each.label) || (typeof each.url === 'string' && loginAddress(each.url)),
        auth: typeof each.url === 'string' && loginAddress(each.url),
        ...(Array.isArray(each.mentions) ? { mentions: each.mentions.filter(Number.isSafeInteger).slice(0, 8) } : {}),
      });
  const verify = typeof read.text === 'string' && VERIFY_WORDING.test(read.text);
  const inputs = stepInputs(read.inputs);
  const change = readChange({ inputs, verify });
  const consent = Array.isArray(read.consent) ? consentOf(read.consent, read.consentCut === true) : {};
  const chooser =
    loginAddress(address.href) ||
    (typeof read.text === 'string' && /\b(?:choose|select) an account\b/i.test(read.text));
  const evidence = {
    inputs,
    buttons,
    chooser,
    ...consent,
    ...(read.codeHeading === true ? { codeHeading: true as const } : {}),
    ...(nonEmpty(read.allow, 512) ? { allow: read.allow } : {}),
  };
  return {
    ...(Array.isArray(read.accounts)
      ? { accounts: read.accounts.filter(index => Number.isSafeInteger(index) && index >= 0).slice(0, 8) }
      : {}),
    url: address.href,
    host: read.host.toLowerCase(),
    step: readStep({ ...evidence, verify }),
    // A second reading for a sign-in run only: the boxes alone, whatever words ("Sign in with a passkey") sit beside them. The
    // saved-account recovery keeps `step` as it was.
    ...(verify ? { boxesStep: readStep({ ...evidence, verify: false }) } : {}),
    passwordForm: fields.some(field => field.role === 'password'),
    fields,
    buttons,
    verify,
    login:
      fields.some(field => field.role === 'password') || buttons.some(button => SIGN_IN_WORDING.test(button.label)),
    chooser,
    ...(change.kind === 'form' ? { change } : {}),
  };
}

/** A page whose reply could not be read whole: nothing but a refusal to generate (`unreadable`) and where it was. */
export function unreadableFacts(url: string, host: string): BrowserLoginFacts {
  return {
    url,
    host: host.toLowerCase(),
    step: { kind: 'password', fields: [], limits: { unreadable: true } },
    passwordForm: false,
    fields: [],
    buttons: [],
    verify: false,
    login: false,
    chooser: false,
  };
}

/**
 * The consent lines the page read, with whether the list was cut short. A page that says it cut, or that sent more than
 * {@link CONSENT_LINES_MAX} lines or a line over {@link CONSENT_LINE_MAX} characters, is cut: the reader then stops
 * (`consent-unread`), never compares a partial list.
 */
function consentOf(read: readonly unknown[], said: boolean): Pick<BrowserStepEvidence, 'consent' | 'consentCut'> {
  const lines = read.filter((line): line is string => typeof line === 'string');
  const cut = said || read.length > CONSENT_LINES_MAX || lines.some(line => line.length > CONSENT_LINE_MAX);
  return { consent: lines.slice(0, CONSENT_LINES_MAX), ...(cut ? { consentCut: true } : {}) };
}

const STEP_INPUTS_MAX = 12;
const RULE_CLASSES = ['upper', 'lower', 'digit', 'special'] as const;

/** The summary a page sent for a field's rules, or nothing when it is not exactly that shape (never the text itself). */
function rulesSummary(read: unknown): BrowserStepInput['rules'] {
  if (!isRecord(read)) return undefined;
  const number = (value: unknown): number | undefined =>
    typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
  const [minLength, maxLength] = [number(read.minLength), number(read.maxLength)];
  const classes = Array.isArray(read.classes)
    ? RULE_CLASSES.filter(name => (read.classes as unknown[]).includes(name))
    : undefined;
  return {
    ...(minLength === undefined ? {} : { minLength }),
    ...(maxLength === undefined ? {} : { maxLength }),
    ...(classes === undefined ? {} : { classes: [...classes] }),
  };
}

/** The boxes the page read answered: text is bounded; the page has already reduced password rules to their bounded summary. */
function stepInputs(read: unknown): BrowserStepInput[] {
  const word = (value: unknown): string | undefined =>
    typeof value === 'string' && value !== '' ? value.slice(0, 128) : undefined;
  const boxes: BrowserStepInput[] = [];
  for (const each of Array.isArray(read) ? read.slice(0, STEP_INPUTS_MAX) : []) {
    if (!isRecord(each) || !nonEmpty(each.selector, 512)) continue;
    const [type, autocomplete, label, name, id, inputmode, maxlength, minlength, formAction, role] = [
      'type',
      'autocomplete',
      'label',
      'name',
      'id',
      'inputmode',
      'maxlength',
      'minlength',
      'formAction',
      'role',
    ].map(key => word(each[key]));
    const rules = rulesSummary(each.rules);
    const rulesUnreadable = each.rulesUnreadable === true;
    boxes.push({
      ...(each.digits === true ? { digits: true as const } : {}),
      selector: each.selector,
      ...(role === undefined ? {} : { role }),
      ...(type === undefined ? {} : { type }),
      ...(autocomplete === undefined ? {} : { autocomplete }),
      ...(label === undefined ? {} : { label }),
      ...(name === undefined ? {} : { name }),
      ...(id === undefined ? {} : { id }),
      ...(inputmode === undefined ? {} : { inputmode }),
      ...(maxlength === undefined ? {} : { maxlength }),
      ...(minlength === undefined ? {} : { minlength }),
      ...(rules === undefined ? {} : { rules }),
      ...(rulesUnreadable ? { rulesUnreadable } : {}),
      ...(formAction === undefined ? {} : { formAction }),
    });
  }
  return boxes;
}
