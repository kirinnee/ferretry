import type { FerretId } from '@ferretry/kernel/contract';
import type {
  BrowserChangeAnswer,
  BrowserChangeStop,
  BrowserChangeValues,
  BrowserIdentityGuide,
  BrowserLoginFacts,
  BrowserVerifyAnswer,
} from '../../contract/port.ts';
import type { PageLifetime } from '../pages/lifetime.ts';
import type { RecoveryControl, RecoverySnapshot } from './recovery-page.ts';

/**
 * THE MACHINE'S OWN CHANGE-PASSWORD WINDOW (W4-1b, https://ferretry-secrets.pages.dev/accounts/ "Generator and change password").
 * Accounts has the owner's ONE yes and has found the change page; Browsers opens ITS OWN window there (never a page a ferret
 * holds), reads it as a change form by the stated purpose of its boxes, types the current and the new password, presses the form
 * and closes the window. A second, fresh window (incognito: none of the first one's session) then signs in with the PENDING password,
 * and only that proves it.
 *
 * - HOST-BOUND: the page is `https` on exactly `host`, the page's own host is checked again after every read, and a page that
 *   moved to another host stops the run before anything is typed there.
 * - USE, NEVER READ: values arrive as closures, are typed once into this window and are never returned, logged or put in a stop's
 *   sentence. A stop is a fixed sentence and the machine's own picture (the sensitive boxes painted over), never page text.
 * - ONE LOGIN AT A TIME PER PROFILE: the change window takes the profile's turn like any sign-in (`beginSignIn`), and releases it.
 * - UNCLEAR OR FAILED STOPS: nothing is retried, nothing is guessed; the caller keeps the old password current.
 */

/** What the machine needs of one window it opened: reading it, typing into it, and its picture. Narrow so a test can fake a site. */
export interface ChangePage {
  /** The page's login facts now, or `undefined` when it cannot be read. */
  read(names?: readonly string[]): Promise<RecoverySnapshot | undefined>;
  /** Navigates within the origin fence installed before this window first loaded. */
  navigate(url: string): Promise<void>;
  /** Types each value into the box at its selector in the page as `snapshot` read it, then presses the form when `submit`. */
  type(
    snapshot: RecoverySnapshot,
    values: readonly { readonly selector: string; readonly text: string }[],
    submit: boolean,
  ): Promise<'typed' | 'refused' | 'uncertain'>;
  /** The machine's masked picture of the window (base64 PNG); nothing when it cannot be taken. */
  picture(snapshot: RecoverySnapshot): Promise<string | undefined>;
}

export interface MachineChangePorts {
  /** "What agents may control › Browsers" for this ferret, asked live. */
  readonly allowed: (ferret: string) => Promise<boolean>;
  readonly open: (ask: {
    readonly ferret: string;
    readonly identity: string;
    readonly url: string;
    readonly incognito?: true;
    readonly boundOrigin: string;
  }) => Promise<{ readonly id: string; readonly lifetime: PageLifetime | undefined } | undefined>;
  readonly close: (ferret: string, page: string) => Promise<void>;
  readonly control: (ferret: string, page: string, lifetime: PageLifetime | undefined) => RecoveryControl;
  /** The window as the machine reads and writes it. */
  readonly pageOf: (
    ask: {
      readonly ferret: string;
      readonly page: string;
      readonly identity: string;
      readonly host: string;
      readonly url: string;
    },
    control: RecoveryControl,
  ) => ChangePage;
  readonly guide: () => BrowserIdentityGuide | undefined;
  readonly sleep: (ms: number) => Promise<void>;
}

const SETTLE_MS = 250;
const SETTLE_TRIES = 12;
const MAX_VERIFY_STEPS = 3;

const OFF =
  'The owner has turned off "What agents may control › Browsers", so the machine cannot open a window to change it.';
const NO_PAGE = 'The browser opened no window to change the password in.';
const BAD_URL = "The change page is not an https page of this account's own site, so the machine did not open it.";
const MOVED = 'the page moved to another site, so nothing was typed';
const NO_FORM = 'the page shows no change-password form the machine can read by the purpose of its boxes';
const UNREADABLE = "the site's password rules could not be read in full, so no password was made";
const NO_CURRENT = 'the account holds no password to type as the current one';
const NO_NEXT = 'no new password could be made that meets what the site allows';
const NOT_TYPED = 'the page changed or could not be written to, so nothing was typed';
const PARTLY = 'the page could not be written to cleanly: part of it may have been typed';
const LEASE = 'another sign-in on this browser profile kept its turn too long';
const FAILED = 'the machine could not finish in its own window';

const stop = (step: string, why: string, typed = false, picture?: string, noForm = false): BrowserChangeStop => ({
  status: 'stopped',
  step,
  why,
  typed,
  ...(picture === undefined ? {} : { picture }),
  ...(noForm ? { noForm: true as const } : {}),
});

/** A `https` address on exactly this host, or nothing. */
export function boundUrl(url: string, host: string): URL | undefined {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' && parsed.host === host.toLowerCase() && !parsed.username && !parsed.password
      ? parsed
      : undefined;
  } catch {
    return undefined;
  }
}

/** The page's facts, read until `done` says they are what was waited for (or the tries are used up): the last read, if any. */
async function settled(
  ports: Pick<MachineChangePorts, 'sleep'>,
  page: ChangePage,
  done: (facts: BrowserLoginFacts) => boolean,
  names: readonly string[] = [],
): Promise<RecoverySnapshot | undefined> {
  let last: RecoverySnapshot | undefined;
  for (let attempt = 0; attempt < SETTLE_TRIES; attempt += 1) {
    last = await page.read(names).catch(() => undefined);
    if (last !== undefined && done(last.facts)) return last;
    await ports.sleep(SETTLE_MS);
  }
  return last;
}

/** The page is the site itself with no field, login, chooser or verification showing. */
const siteClear = (facts: BrowserLoginFacts, host: string): boolean =>
  boundUrl(facts.url, host) !== undefined &&
  facts.host === host.toLowerCase() &&
  facts.fields.length === 0 &&
  !facts.login &&
  !facts.chooser &&
  !facts.passwordForm &&
  !facts.verify;

/** Opens the machine's window, runs `work` in it, and always closes it and gives the profile's turn back. */
async function inWindow<T extends { readonly status: string }>(
  ports: MachineChangePorts,
  ask: { readonly ferret: string; readonly profile: string; readonly host: string; readonly url: string },
  incognito: boolean,
  work: (page: ChangePage) => Promise<T | BrowserChangeStop>,
): Promise<T | BrowserChangeStop> {
  const { ferret, profile, host, url } = ask;
  if (boundUrl(url, host) === undefined) return stop('host', BAD_URL);
  if (!(await ports.allowed(ferret).catch(() => false))) return stop('off', OFF);
  const opened = await ports
    .open({
      ferret,
      identity: profile,
      url,
      boundOrigin: new URL(url).origin,
      ...(incognito ? { incognito: true as const } : {}),
    })
    .catch(() => undefined);
  if (opened === undefined) return stop('open', NO_PAGE);
  const lease = incognito
    ? { release: () => undefined }
    : await ports.guide()?.beginSignIn?.({ ferret, page: opened.id });
  try {
    if (lease !== undefined && 'refused' in lease) return stop('turn', LEASE);
    const page = ports.pageOf(
      { ferret, page: opened.id, identity: profile, host, url },
      ports.control(ferret, opened.id, opened.lifetime),
    );
    return await work(page);
  } catch {
    return stop('unknown', FAILED);
  } finally {
    if (lease !== undefined && 'release' in lease) lease.release();
    await ports.close(ferret, opened.id).catch(() => undefined);
  }
}

/** A stop at `snapshot`, with the machine's picture of it. */
async function stoppedAt(
  page: ChangePage,
  snapshot: RecoverySnapshot | undefined,
  step: string,
  why: string,
  typed = false,
  noForm = false,
) {
  const picture = snapshot === undefined ? undefined : await page.picture(snapshot).catch(() => undefined);
  return stop(step, why, typed, picture, noForm);
}

/**
 * Opens the change page, reads the form and types. `submitted` is only "the form was pressed": whether the site took the new
 * password is the verify's to say, never this window's.
 */
export async function machineChange(
  ports: MachineChangePorts,
  ask: {
    readonly ferret: FerretId | string;
    readonly profile: string;
    readonly host: string;
    readonly url: string;
    /** Tried only when `url` shows no change form. */
    readonly fallback?: string;
    readonly values: BrowserChangeValues;
  },
): Promise<BrowserChangeAnswer> {
  const first = await changeAt(ports, ask, ask.url);
  if (first.status === 'stopped' && first.noForm === true && ask.fallback !== undefined)
    return await changeAt(ports, ask, ask.fallback);
  return first;
}

/** One window on one candidate page. */
async function changeAt(
  ports: MachineChangePorts,
  ask: {
    readonly ferret: FerretId | string;
    readonly profile: string;
    readonly host: string;
    readonly values: BrowserChangeValues;
  },
  url: string,
): Promise<BrowserChangeAnswer> {
  const { host, values } = ask;
  const username = await values.username().catch(() => undefined);
  if (username === undefined || username.trim() === '')
    return stop('account', 'the approved account has no username to prove its signed-in session');
  const answer = await inWindow<{ readonly status: 'submitted' }>(
    ports,
    { ...ask, url, ferret: ask.ferret },
    true,
    async page => {
      let snapshot = await settled(
        ports,
        page,
        facts => boundUrl(facts.url, host) === undefined || facts.change !== undefined || facts.step !== undefined,
        [username],
      );
      if (
        snapshot !== undefined &&
        snapshot.facts.change === undefined &&
        ['login', 'username', 'password'].includes(snapshot.facts.step?.kind ?? '') &&
        boundUrl(snapshot.facts.url, host) !== undefined
      ) {
        const signed = await proveSignIn(ports, page, host, username, values.current, snapshot);
        if (signed.status !== 'verified') return signed;
        await page.navigate(url);
        snapshot = await settled(
          ports,
          page,
          facts => facts.change !== undefined || boundUrl(facts.url, host) === undefined,
          [username],
        );
      }
      if (snapshot === undefined) return await stoppedAt(page, undefined, 'unknown', NO_FORM, false, true);
      if (boundUrl(snapshot.facts.url, host) === undefined || snapshot.facts.host !== host.toLowerCase())
        return await stoppedAt(page, snapshot, 'host', MOVED);
      const form = snapshot.facts.change;
      if (form?.kind !== 'form') return await stoppedAt(page, snapshot, 'unknown', NO_FORM, false, true);
      if (!snapshot.facts.accounts?.includes(0))
        return await stoppedAt(
          page,
          snapshot,
          'account',
          'the site did not prove that this session belongs to the approved account',
        );
      if (form.limits?.unreadable === true) return await stoppedAt(page, snapshot, 'password', UNREADABLE);
      const current = form.current === undefined ? undefined : await values.current().catch(() => undefined);
      if (form.current !== undefined && current === undefined)
        return await stoppedAt(page, snapshot, 'password', NO_CURRENT);
      const next = await values.next(form.limits).catch(() => undefined);
      if (next === undefined) return await stoppedAt(page, snapshot, 'password', NO_NEXT);
      const typing = [
        ...(form.current === undefined || current === undefined ? [] : [{ selector: form.current, text: current }]),
        { selector: form.next, text: next },
        ...(form.confirm === undefined ? [] : [{ selector: form.confirm, text: next }]),
      ];
      const typed = await page.type(snapshot, typing, true).catch(() => 'uncertain' as const);
      if (typed === 'refused') return await stoppedAt(page, snapshot, 'password', NOT_TYPED);
      if (typed === 'uncertain') return await stoppedAt(page, snapshot, 'password', PARTLY, true);
      return { status: 'submitted' as const };
    },
  );
  return answer;
}

/**
 * A FRESH sign-in with the pending password, in an incognito window (none of the change window's session): the page must show a
 * login, the machine types the username and then the password the way the page asks (together or one after the other), and only a
 * page that then shows the site with nothing left to sign in to is `verified`. A code, a passkey or a screen it cannot read stops it.
 */
export async function machineVerify(
  ports: MachineChangePorts,
  ask: {
    readonly ferret: FerretId | string;
    readonly profile: string;
    readonly host: string;
    readonly url: string;
    readonly username: () => Promise<string | undefined>;
    readonly password: () => Promise<string | undefined>;
  },
): Promise<BrowserVerifyAnswer> {
  const username = await ask.username().catch(() => undefined);
  if (username === undefined || username.trim() === '')
    return stop('account', 'the approved account has no username to prove its sign-in');
  return await inWindow<{ readonly status: 'verified' }>(
    ports,
    { ...ask, ferret: ask.ferret },
    true,
    async page => await proveSignIn(ports, page, ask.host, username, ask.password),
  );
}

/** A password MUST have been submitted; only then may exact visible account evidence complete this sign-in. */
async function proveSignIn(
  ports: MachineChangePorts,
  page: ChangePage,
  host: string,
  username: string,
  password: () => Promise<string | undefined>,
  initial?: RecoverySnapshot,
): Promise<BrowserVerifyAnswer> {
  let snapshot =
    initial ??
    (await settled(ports, page, facts => boundUrl(facts.url, host) === undefined || facts.step !== undefined, [
      username,
    ]));
  for (let step = 0; step < MAX_VERIFY_STEPS; step += 1) {
    if (snapshot === undefined) return await stoppedAt(page, undefined, 'unknown', FAILED);
    if (boundUrl(snapshot.facts.url, host) === undefined || snapshot.facts.host !== host.toLowerCase())
      return await stoppedAt(page, snapshot, 'host', MOVED);
    const reading = snapshot.facts.step;
    if (reading === undefined || reading.kind === 'unknown')
      return await stoppedAt(page, snapshot, 'unknown', 'the page shows no sign-in the machine can read');
    if (reading.kind !== 'login' && reading.kind !== 'username' && reading.kind !== 'password')
      return await stoppedAt(
        page,
        snapshot,
        reading.kind,
        'the site asks for more than a username and password: that is yours to do',
      );
    const typing: { selector: string; text: string }[] = [];
    for (const field of reading.fields) {
      if (field.role === 'code')
        return await stoppedAt(page, snapshot, 'code', 'the site asks for a person to finish the sign-in');
      const text = field.role === 'username' ? username : await password().catch(() => undefined);
      if (text === undefined)
        return await stoppedAt(page, snapshot, reading.kind, 'the account holds nothing to type for this step');
      typing.push({ selector: field.selector, text });
    }
    if (typing.length === 0) return await stoppedAt(page, snapshot, reading.kind, NOT_TYPED);
    const typed = await page.type(snapshot, typing, true).catch(() => 'uncertain' as const);
    if (typed !== 'typed') return await stoppedAt(page, snapshot, reading.kind, NOT_TYPED, typed === 'uncertain');
    const before = snapshot;
    const passwordTyped = reading.fields.some(field => field.role === 'password');
    snapshot = await settled(
      ports,
      page,
      facts =>
        boundUrl(facts.url, host) === undefined ||
        (siteClear(facts, host) && facts.accounts?.includes(0) === true) ||
        JSON.stringify(facts.fields) !== JSON.stringify(before.facts.fields),
      [username],
    );
    if (
      passwordTyped &&
      snapshot !== undefined &&
      siteClear(snapshot.facts, host) &&
      snapshot.facts.accounts?.includes(0)
    )
      return { status: 'verified' };
    if (passwordTyped) break;
  }
  return await stoppedAt(page, snapshot, 'unknown', 'the sign-in with the password did not prove the approved account');
}
