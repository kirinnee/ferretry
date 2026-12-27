import {
  isSignInOrigin,
  SIGN_IN_PRESSED_MAX_LENGTH,
  type SignInEndDetail,
  type SignInPageStep,
  type SignInRun,
} from '@ferretry/core-vault/contract';
import type { BrowserStepReading } from '../../contract/step.ts';
import { loginAddress } from '../challenges/recognise.ts';
import type { RecoverySnapshot, Settled } from './recovery-page.ts';
import { sameSite } from './same-site.ts';

/**
 * THE DRIVE OF ONE SIGN-IN RUN (docs/input-requests.md, "A sign-in is one request", Browsers' part). It READS the tab, hands what
 * it read to the Vault's {@link SignInRun}, WAITS for the page to move, and decides whether the sign-in WORKED. It holds no value
 * and never asks for one: the Vault types and submits (`run.step`), and this file presses and types nothing at all.
 *
 * It is built on `RecoveryPage` (`DriveTab`): the same guard, lifetime and document checks as the recovery that signs a saved
 * account back in, so a read of a page that changed under it fails instead of being believed.
 *
 * WORKED needs all five facts, and one missing is `unclear` (nothing offered for saving, no way kept):
 *  1. the Vault typed and submitted the last step;
 *  2. a new document or a new address after it;
 *  3. two looks, 2 seconds apart, with no sign-in step, no chooser, no verification, no password form and no sign-in address;
 *  4. the tab is on the address the run began for, the one it came from, or another page of the same site (`sameSite`); the end
 *     says where it landed when that is not the address it began for;
 *  5. nobody but the Vault acted on the tab since the last typed value. Two exceptions: a ferret that ONLY pressed buttons on this
 *     run's own addresses ("Stay signed in?") (the looks then count from its last press, and the end says so, `pressed`), and a
 *     person's step the machine ASKED for (`run.person`, the tab handed over and given back): the looks start from the hand-back.
 *
 * A page that needs a PERSON (a passkey, "is it you", a consent screen, a phone number, a box the reader cannot tell) is the
 * owner's: the Vault says so on the card and the tab is handed over, never pressed. A page that needs a PRESS or a LOOK (an
 * account chooser, an error, "Continue with ...") goes back to the ferret through `run.yours`, and only once no typed secret
 * stands in it; the next readable step takes it again. The ferret is never held up: any act of its there that is no press ends the
 * run at once, and three minutes end it too.
 *
 * WHAT COUNTS AS A STEP is the reader's boxes, judged by this file: a passkey link beside the boxes does not make the page a
 * verification (`boxesStep`); an email box is a sign-in only with evidence of one (a password form, a login, a chooser or a
 * sign-in address), else the page is just the site; and a step seen again in the SAME document counts as again only after 6
 * quiet seconds, because the page may still be working.
 */

/** What this drive needs of the tab: `RecoveryPage` has exactly these. */
export interface DriveTab {
  read(names: readonly string[]): Promise<RecoverySnapshot | undefined>;
  handOver(snapshot: RecoverySnapshot): Promise<{ readonly handedBack: Settled } | void>;
  /** The page's live lifetime id; none once the tab is gone. */
  readonly lifetimeId: string | undefined;
}

/**
 * One act on the tab by anyone but the Vault: the ferret's (`click` is a press; anything else that writes is `other`: a key,
 * a fill, a navigation, a script, an upload, a second tab it opened) or the owner's (they took the tab over). `label` is the
 * pressed button's accessible name, as the page says it: a claim, never trusted. A press names its `selector` (the label is found in
 * what the drive read before); an `other` that opened a page elsewhere names its `address`, and counts only when that is this run's site
 * (the ferret's work in another tab stays free).
 */
export type TabAct =
  | { readonly by: 'ferret'; readonly what: 'click'; readonly selector?: string; readonly label?: string }
  | { readonly by: 'ferret'; readonly what: 'other'; readonly address?: string }
  | { readonly by: 'owner' };

export interface SignInDrivePorts {
  readonly tab: DriveTab;
  readonly run: SignInRun;
  /** The address the run began for, and the one of the page that opened it (the same one unless a provider is signed in to). */
  readonly began: string;
  readonly opener: string;
  /** The tab is a ferret's page: a page that needs a press can go back to it. The machine's own window has no ferret to give it to. */
  readonly ferretTab: boolean;
  /** The account names the reader marks on a chooser; none for a sign-in without a saved account. */
  readonly names: readonly string[];
  /**
   * What was done to the tab by anyone but the Vault AFTER act number `after` (numbers only grow, so nothing slips when the daemon
   * trims its list), in order, and the newest number there is (of any tab: the next call asks after it). `Infinity` asks for the newest only.
   */
  readonly acts: (after: number) => { readonly list: readonly TabAct[]; readonly newest: number };
  /** A ferret's act on this tab is still running: the landing waits for it. */
  readonly busy?: () => boolean;
  /** The profile's login turn is still this run's. */
  readonly turn: () => boolean;
  readonly sleep: (ms: number) => Promise<void>;
  readonly nowMs: () => number;
  /**
   * Today's push reader: whether this page is a provider's "approve on your phone" view, and the number it shows (1 to 3 digits;
   * none when it could not be read). `undefined`: not such a page. The sign-in's own card shows the number, so no separate phone
   * card is raised in a run. Absent: no page is read as one.
   */
  readonly phone?: (look: RecoverySnapshot) => Promise<{ readonly number?: string } | undefined>;
}

/** The fixed sentences. None carries page text. */
export const DRIVE_WORDS = {
  turnLost:
    'The sign-in turn on this browser profile ended before the sign-in could go on. Nothing more was typed or pressed.',
  tabGone: 'The tab closed before the sign-in ended. Nothing more was typed.',
  failed: 'The machine could not finish the sign-in. Nothing more was typed or pressed. Read the page.',
  unreadable: 'The page could not be read safely, so nothing was typed. Read the page.',
  notAStep: "No sign-in step was showing on that page. Open the address of the site's login page itself and try again.",
  address: 'The sign-in page is not on an address a value may go to, so nothing was typed.',
  ownerTook: 'The owner took the tab over, so the machine cannot tell whether the sign-in worked.',
  tainted:
    'Something else acted on the tab after the last value, so the machine cannot tell whether the sign-in worked.',
  ferretWorking: 'The ferret went on with its own work on this tab, so the machine stopped. Nothing more was typed.',
  notSure: 'The machine could not tell that the sign-in worked.',
  tooLong: 'The sign-in took too long, so the machine stopped.',
  tooMany: 'The site kept asking for the same step, so the machine stopped.',
  /** What the ferret is told when the tab is given back to it (`run.yours`). */
  needsPress:
    'This page needs a press. If it asks to stay signed in or to trust this browser, choose No or Not now unless the owner said otherwise. Then wait again with input_wait. If you are signed in already, go on with your work; this ends by itself.',
} as const;

const LOOK_GAP_MS = 2_000;
const POLL_MS = 500;
const CHANGE_WAIT_MS = 20_000;
const YOURS_POLL_MS = 2_000;
/** While the Vault's step waits for the owner, the page is read this often: it may move on meanwhile. */
const WATCH_MS = 2_000;
/** The same step in the SAME document counts as again only after the page was quiet this long since the submit. */
const AGAIN_AFTER_MS = 6_000;
/** A new document is read as a step only once it stood still for this long. */
const SETTLED_MS = 500;
const UNREADABLE_MAX = 4;
const STEP_CALLS_MAX = 24;
/** After `moved` the page is let load this long, and a page that keeps moving is given up after this many in a row. */
const MOVED_WAIT_MS = 500;
const MOVED_MAX = 40;
const PERSON_MAX = 3;
const SETTLE_LOOKS = 2;
/** The whole drive: the Vault allows 15 minutes to the first value and 15 after it; it ends first, this is the floor under it. */

const WHOLE_MS = 31 * 60_000;
const PHONE_WAIT_MS = 5 * 60_000;
/** A ferret holds the tab at most this long: its own work comes first. */
const YOURS_WAIT_MS = 3 * 60_000;
/** A page that shows the site with nothing to sign in to, but not as a landing after the last value: how long to wait for one. */
const CLEAR_WAIT_MS = 30_000;

/** The button's words as the owner may read them: one line of plain text, cut. `true` when it has none. */
export function pressedWords(label: string | undefined): string | true {
  const line = (label ?? '')
    .replaceAll(/[\p{Cc}\p{Cf}]+/gu, ' ')
    .replaceAll(/\s+/gu, ' ')
    .trim();
  return line === '' ? true : Array.from(line).slice(0, SIGN_IN_PRESSED_MAX_LENGTH).join('').trimEnd();
}

/** What one read of the tab means for the drive. */
type Look =
  | { readonly kind: 'step'; readonly step: SignInPageStep; readonly origin: string }
  | { readonly kind: 'refused'; readonly why: string }
  | { readonly kind: 'person'; readonly origin: string }
  | { readonly kind: 'press'; readonly origin: string }
  | { readonly kind: 'clear'; readonly origin: string };

/** What the drive remembers that changes how a page reads. */
interface Context {
  /** A step was typed and the pages since were only presses or a person's step: a lone code box then is the next step of the same sign-in. */
  readonly prevWasStep: boolean;
}
const NOTHING_BEFORE: Context = { prevWasStep: false };

/** The page is the site with nothing to sign in to: no step, no chooser, no verification, no password form, not a sign-in address. */
function clearPage(look: RecoverySnapshot): boolean {
  const { facts } = look;
  return (
    facts.step?.kind === 'unknown' &&
    facts.step.why === 'no-step' &&
    facts.fields.length === 0 &&
    !facts.passwordForm &&
    !facts.chooser &&
    !facts.verify &&
    !facts.login &&
    !loginAddress(facts.url)
  );
}

const originOf = (look: RecoverySnapshot): string | undefined => {
  try {
    const own = new URL(look.facts.url).origin;
    // The browser's own word and the address the page read from must be the same string, or nothing is believed.
    return look.top === own ? own : undefined;
  } catch {
    return undefined;
  }
};

const STEP_KINDS: ReadonlySet<string> = new Set(['username', 'password', 'login', 'code']);

/**
 * What the page is read as, for this drive only. When the page's words said "verify" (a passkey link beside the boxes) but its
 * boxes read as one confident step, the boxes count. A saved-account recovery keeps the other reading (`facts.step`).
 */
function readingOf(look: RecoverySnapshot): BrowserStepReading | undefined {
  const { facts } = look;
  if (facts.verify && facts.boxesStep !== undefined && STEP_KINDS.has(facts.boxesStep.kind)) return facts.boxesStep;
  return facts.step;
}

/** Evidence that a page with a username box is a sign-in: a password form, a login, a chooser or a sign-in address. */
const signInEvidence = (look: RecoverySnapshot): boolean =>
  look.facts.login || look.facts.chooser || look.facts.passwordForm || loginAddress(look.facts.url);

function classify(look: RecoverySnapshot, context: Context): Look {
  const origin = originOf(look);
  if (origin === undefined) return { kind: 'refused', why: DRIVE_WORDS.unreadable };
  const reading = readingOf(look);
  if (reading === undefined) return { kind: 'refused', why: DRIVE_WORDS.unreadable };
  switch (reading.kind) {
    case 'username':
    case 'password':
    case 'login':
    case 'code': {
      // An email box on a page with no sign-in about it (a newsletter, "invite by email") is the site, not a step. A lone code
      // box counts on a sign-in address, or when it follows directly on a step the Vault typed.
      if (reading.kind === 'username' && !signInEvidence(look)) return { kind: 'clear', origin };
      if (reading.kind === 'code' && !loginAddress(look.facts.url) && !context.prevWasStep)
        return { kind: 'clear', origin };
      if (!isSignInOrigin(origin)) return { kind: 'refused', why: DRIVE_WORDS.address };
      return {
        kind: 'step',
        origin,
        step: { kind: reading.kind, origin, fields: reading.fields.map(f => ({ role: f.role, selector: f.selector })) },
      };
    }
    case 'consent':
      return { kind: 'person', origin };
    case 'picker':
      return { kind: 'press', origin };
    case 'unknown':
      if (reading.why === 'no-step') return clearPage(look) ? { kind: 'clear', origin } : { kind: 'press', origin };
      // verify, signup, unclear-box, mixed, consent-unread: only a person can say what these ask for.
      return { kind: 'person', origin };
  }
}

/** The step this page is at, when the reader is sure of it and a value may go to it: what a run is opened for. Nothing otherwise. */
export function readableStep(
  look: RecoverySnapshot,
): { readonly step: SignInPageStep; readonly origin: string } | undefined {
  const here = classify(look, NOTHING_BEFORE);
  return here.kind === 'step' ? { step: here.step, origin: here.origin } : undefined;
}

/** What the page shows, as one string: a document and the step it is at. A page that moved has another. */
const keyOf = (look: RecoverySnapshot): string => `${look.document}\n${JSON.stringify(readingOf(look))}`;

type Ended = 'done';

/** Runs one sign-in to its end. It resolves when the run is over, saying whether a value was typed; it never throws, and it ends the run exactly once. */
export async function driveSignIn(ports: SignInDrivePorts): Promise<{ readonly typed: boolean }> {
  const { run, tab } = ports;
  let over = false;
  void run.over.then(() => {
    over = true;
  });
  const end = async (how: 'worked' | 'unclear' | 'stopped', detail?: SignInEndDetail): Promise<Ended> => {
    await run.end(how, detail).catch(() => undefined);
    return 'done';
  };

  const startedAt = ports.nowMs();
  const runOrigins = new Set<string>([ports.began, ports.opener]);
  let seen = ports.acts(Number.POSITIVE_INFINITY).newest;
  let typedAny = false;
  /** Every address a value was TYPED at (a person's step, done by hand, is not one): "one site" is judged over these. */
  const typedOrigins = new Set<string>();
  /** The page as it was when the last value went in: what "a new document or a new address" is measured against. */
  let baseline: { readonly document: string; readonly url: string } | undefined;
  let typedAt = 0;
  let stepCalls = 0;
  let movedRow = 0;
  let personCalls = 0;
  let unreadable = 0;
  let closed = 0;
  let ferretHas = false;
  let openSince = 0;
  let phoneSince: number | undefined;
  let lastOrigin: string = ports.began;
  let lastKey: string | undefined;
  let changedAt = ports.nowMs();
  /** Why this run can no longer end as `worked`. */
  let spoiled: string | undefined;
  let pressedLabel: string | undefined;
  let clearSince: number | undefined;
  let pressedAfterTyped = false;
  /** The look before this one was a step the Vault typed. */
  let prevWasStep = false;
  /** A person's step the machine asked for was just handed back: a password box after it is the site asking again. */
  let afterPerson = false;
  /** The labels of the buttons seen on the pages read so far, by selector: a press names a selector, never its words. */
  const buttonLabels = new Map<string, string>();

  const markNow = (): void => {
    seen = ports.acts(Number.POSITIVE_INFINITY).newest;
  };

  /**
   * What was done to the tab since the last mark. Judged against "nobody but the Vault since the last typed value" once a value
   * went in; and whatever the ferret did that is no press is told to the caller at once (it ends a run the ferret was given).
   */
  const absorb = (look: RecoverySnapshot): boolean => {
    const { list: fresh, newest } = ports.acts(seen);
    seen = newest;
    const origin = originOf(look);
    let ferretWorked = false;
    for (const act of fresh) {
      // A page the ferret opened on another site is its own work, not this tab's.
      if (
        act.by === 'ferret' &&
        act.what === 'other' &&
        act.address !== undefined &&
        !sameSite(act.address, ports.began)
      )
        continue;
      if (act.by === 'ferret' && act.what === 'other') ferretWorked = true;
      if (!typedAny) continue;
      if (act.by === 'owner') spoiled ??= DRIVE_WORDS.ownerTook;
      else if (act.what === 'other') spoiled ??= DRIVE_WORDS.tainted;
      else {
        // A press is allowed only while the tab is on an address of this run, before and after it.
        if (!runOrigins.has(lastOrigin) || origin === undefined || !runOrigins.has(origin))
          spoiled ??= DRIVE_WORDS.tainted;
        pressedAfterTyped = true;
        pressedLabel = act.label ?? (act.selector === undefined ? undefined : buttonLabels.get(act.selector));
      }
    }
    return ferretWorked;
  };

  const read = async (): Promise<RecoverySnapshot | undefined> => {
    const look = await tab.read(ports.names).catch(() => undefined);
    for (const button of look?.facts.buttons ?? [])
      if (buttonLabels.size < 200) buttonLabels.set(button.selector, button.label);
    return look;
  };

  /** After a typed step: wait until the page moves (a new document or address, or a changed shape), 20 seconds at most. */
  const untilChanged = async (before: RecoverySnapshot): Promise<void> => {
    const until = ports.nowMs() + CHANGE_WAIT_MS;
    while (!over && ports.nowMs() < until) {
      await ports.sleep(POLL_MS);
      const now = await read();
      if (now === undefined) return;
      if (now.document !== before.document || now.facts.url !== before.facts.url) return;
      if (JSON.stringify(now.facts.step) !== JSON.stringify(before.facts.step)) return;
    }
  };

  /**
   * The Vault's step may wait minutes for the owner, and the page may move meanwhile: it is read every 2 seconds, and a page that
   * settled on something else is what the next call of the run is about (it takes the place of the waiting one).
   */
  const stepAnswer = async (
    at: SignInPageStep,
    from: RecoverySnapshot,
  ): Promise<'typed' | 'moved' | 'by_hand' | 'over' | 'ferret-worked'> => {
    let answer: 'typed' | 'moved' | 'by_hand' | 'over' | undefined;
    let landed: () => void = () => undefined;
    const signal = new Promise<void>(resolve => {
      landed = resolve;
    });
    void run.step(at).then(
      said => {
        answer = said;
        landed();
      },
      () => {
        answer = 'over';
        landed();
      },
    );
    // An answer that is already there (a few turns of the queue) is taken without any wait or look.
    for (let turn = 0; turn < 10 && answer === undefined; turn += 1) await Promise.resolve();
    const key = keyOf(from);
    let candidate: string | undefined;
    for (;;) {
      if (answer !== undefined) return answer;
      await Promise.race([signal, ports.sleep(WATCH_MS)]);
      if (answer !== undefined) return answer;
      if (over) return 'over';
      if (ports.nowMs() - startedAt > WHOLE_MS) return 'moved';
      const now = await read();
      if (now === undefined) continue;
      // A ferret's act that is no press, made while the owner takes their time, ends the run here too.
      if (absorb(now)) return 'ferret-worked';
      const here = keyOf(now);
      if (here === key) candidate = undefined;
      else if (here === candidate) {
        // The page moved on while the step still waits. Take the call back and read ITS answer: a write that had begun is typed.
        await run.withdraw().catch(() => undefined);
        for (let turn = 0; turn < 10 && answer === undefined; turn += 1) await Promise.resolve();
        return answer ?? 'moved';
      } else candidate = here;
    }
  };

  /** Two looks, 2 seconds apart, both clear and on the same address. */
  const settledClear = async (first: RecoverySnapshot): Promise<RecoverySnapshot | 'not-clear'> => {
    let look = first;
    for (let n = 1; n < SETTLE_LOOKS; n += 1) {
      await ports.sleep(LOOK_GAP_MS);
      if (over) return 'not-clear';
      const next = await read();
      if (next === undefined || classify(next, NOTHING_BEFORE).kind !== 'clear' || originOf(next) !== originOf(look))
        return 'not-clear';
      look = next;
    }
    return look;
  };

  const oneSite = (): boolean => {
    const [first, ...rest] = [...typedOrigins];
    return first !== undefined && rest.every(other => sameSite(other, first));
  };

  const landing = async (look: RecoverySnapshot, origin: string): Promise<Ended | undefined> => {
    if (!typedAny) return await end('stopped', { why: DRIVE_WORDS.notAStep });
    if (spoiled !== undefined) return await end('unclear', { why: spoiled });
    // (2) a new document or a new address after the last value
    const moved = baseline !== undefined && (look.document !== baseline.document || look.facts.url !== baseline.url);
    // (4) the address the run began for, the one it came from, or the same site
    const there = origin === ports.began || origin === ports.opener || sameSite(origin, ports.began);
    if (!moved || !there) return undefined;
    // A ferret's act on this tab is still running: it may move the page, so nothing is judged until it is over.
    if (ports.busy?.() === true) return undefined;
    // (3) two looks, and (5) nobody but the Vault acted, up to the second look
    const second = await settledClear(look);
    if (over) return 'done';
    if (second === 'not-clear') return undefined;
    absorb(second);
    if (spoiled !== undefined) return await end('unclear', { why: spoiled });
    if (ports.busy?.() === true) return undefined;
    if (originOf(second) !== origin) return undefined;
    const detail: SignInEndDetail = {
      ...(pressedAfterTyped ? { pressed: pressedWords(pressedLabel) } : {}),
      ...(origin === ports.began ? {} : { landed: origin }),
      // One address counts as one site; two are one only when each is the same site as the first.
      ...(oneSite() ? { oneSite: true as const } : {}),
    };
    return await end('worked', Object.keys(detail).length === 0 ? undefined : detail);
  };

  /** A person's step: told to the Vault, the tab handed over, and read again when it comes back. `stop`: the run is over. */
  const toPerson = async (look: RecoverySnapshot, origin: string): Promise<'go-on' | 'stop'> => {
    personCalls += 1;
    if (personCalls > PERSON_MAX) {
      await end('unclear', { why: DRIVE_WORDS.notSure });
      return 'stop';
    }
    if ((await run.person({ kind: 'person', origin }).catch(() => 'over' as const)) === 'over') return 'stop';
    const handed = await tab.handOver(look).catch(() => undefined);
    if (over) return 'stop';
    if (typeof handed !== 'object' || handed === null || !('handedBack' in handed)) {
      await end('unclear', { why: DRIVE_WORDS.notSure });
      return 'stop';
    }
    const outcome = await handed.handedBack.catch(() => 'timeout' as const);
    if (over) return 'stop';
    if (outcome !== 'answered') {
      await end('unclear', { why: DRIVE_WORDS.notSure });
      return 'stop';
    }
    // The owner's own step, asked for and given back, is fine: the looks start from the hand-back.
    markNow();
    afterPerson = typedAny;
    return 'go-on';
  };

  const mainLoop = async (): Promise<void> => {
    try {
      for (;;) {
        if (over) return;
        if (!ports.turn()) {
          await end('stopped', { why: DRIVE_WORDS.turnLost });
          return;
        }
        if (ports.nowMs() - startedAt > WHOLE_MS) {
          await end('unclear', { why: DRIVE_WORDS.tooLong });
          return;
        }
        const look = await read();
        if (over) return;
        if (look === undefined) {
          if (tab.lifetimeId === undefined) {
            await end('stopped', { why: DRIVE_WORDS.tabGone });
            return;
          }
          unreadable += 1;
          if (unreadable >= UNREADABLE_MAX) {
            await end('unclear', { why: DRIVE_WORDS.unreadable });
            return;
          }
          await ports.sleep(POLL_MS);
          continue;
        }
        unreadable = 0;
        const ferretWorked = absorb(look);
        // The ferret has the tab and went on with its own work there: the run ends at once so that work goes on.
        if (ferretHas && ferretWorked) {
          await end(typedAny ? 'unclear' : 'stopped', { why: DRIVE_WORDS.ferretWorking });
          return;
        }
        const key = keyOf(look);
        if (key !== lastKey) {
          lastKey = key;
          changedAt = ports.nowMs();
        }
        const before: Context = { prevWasStep };
        const here = classify(look, before);
        // A lone code box follows a typed step through presses and a person's step, but not through a page of the site itself.
        if (here.kind === 'clear') prevWasStep = false;
        if (here.kind !== 'refused') lastOrigin = here.origin;
        // Only the pages a step was typed on, and the two the run began for, are this run's own addresses.
        if (here.kind === 'step') runOrigins.add(here.origin);
        // The owner took the tab over and may have finished by hand: nothing is typed or kept.
        if (typedAny && spoiled === DRIVE_WORDS.ownerTook) {
          await end('unclear', { why: spoiled });
          return;
        }

        if (here.kind === 'refused') {
          // Not safe to type into: if a value was already typed this is just an unreadable stretch, else it ends the run now.
          await end(typedAny ? 'unclear' : 'stopped', { why: here.why });
          return;
        }

        if (here.kind === 'step') {
          // After a value, a step in the SAME document counts as asked again only after 6 quiet seconds (the page may still be
          // working); a new document counts at once, once it stood still.
          if (typedAny) {
            const quiet =
              ports.nowMs() - (look.document === baseline?.document ? Math.max(changedAt, typedAt) : changedAt);
            if (quiet < (look.document === baseline?.document ? AGAIN_AFTER_MS : SETTLED_MS)) {
              await ports.sleep(POLL_MS);
              continue;
            }
          }
          // A press between the password and a code ("Text me a code") is the ferret's fair work; a password box AFTER one is not.
          if (pressedAfterTyped && (here.step.kind === 'password' || here.step.kind === 'login'))
            spoiled ??= DRIVE_WORDS.tainted;
          // A password box after a person's step the machine asked for is the site asking again: not certain.
          if (afterPerson && (here.step.kind === 'password' || here.step.kind === 'login'))
            spoiled ??= DRIVE_WORDS.notSure;
          if (stepCalls >= STEP_CALLS_MAX) {
            await end('unclear', { why: DRIVE_WORDS.tooMany });
            return;
          }
          // A ferret's act on this tab is still running: it may move the page, so nothing is typed until it is over.
          if (ports.busy?.() === true) {
            await ports.sleep(POLL_MS);
            continue;
          }
          stepCalls += 1;
          ferretHas = false;
          const answer = await stepAnswer(here.step, look);
          if (answer === 'over' || over) return;
          if (answer === 'ferret-worked') {
            await end(typedAny ? 'unclear' : 'stopped', { why: DRIVE_WORDS.ferretWorking });
            return;
          }
          if (answer === 'moved') {
            // A page that is still loading must not burn the steps: this call is not counted, but a page that never settles is given up.
            stepCalls -= 1;
            movedRow += 1;
            if (movedRow >= MOVED_MAX) {
              await end(typedAny ? 'unclear' : 'stopped', { why: DRIVE_WORDS.tooMany });
              return;
            }
            await ports.sleep(MOVED_WAIT_MS);
            continue;
          }
          movedRow = 0;
          // The Vault will not type here (a captcha, a box it cannot tell): the owner's, by hand, as a person's step.
          if (answer === 'by_hand') {
            if ((await toPerson(look, here.origin)) === 'stop') return;
            continue;
          }
          typedAny = true;
          typedOrigins.add(here.origin);
          afterPerson = false;
          prevWasStep = true;
          // From this value on, only the Vault has acted: what was done before it does not count.
          baseline = { document: look.document, url: look.facts.url };
          typedAt = ports.nowMs();
          // The press stays named while a code follows; a password typed after it is a new beginning.
          if (here.step.kind === 'password' || here.step.kind === 'login') {
            pressedAfterTyped = false;
            pressedLabel = undefined;
          }
          clearSince = undefined;
          markNow();
          await untilChanged(look);
          continue;
        }

        if (here.kind === 'clear') {
          const done = await landing(look, here.origin);
          if (done !== undefined) return;
          clearSince ??= ports.nowMs();
          if (ports.nowMs() - clearSince > CLEAR_WAIT_MS) {
            await end('unclear', { why: DRIVE_WORDS.notSure });
            return;
          }
          await ports.sleep(POLL_MS);
          continue;
        }

        // A provider's "approve on your phone" view has no box, so it reads as nothing a step is: the phone reader is asked before
        // the page is given to the owner or to the ferret.
        const phone = ports.phone === undefined ? undefined : await ports.phone(look).catch(() => undefined);
        if (phone !== undefined) {
          // The sign-in's own card shows the number: no separate phone card is raised, and the drive goes on when the tab moves on.
          if (phoneSince === undefined) {
            phoneSince = ports.nowMs();
            const said = {
              kind: 'phone' as const,
              origin: here.origin,
              ...(phone.number === undefined ? {} : { number: phone.number }),
            };
            if ((await run.person(said).catch(() => 'over' as const)) === 'over') return;
          }
          if (ports.nowMs() - phoneSince > PHONE_WAIT_MS) {
            await end('unclear', { why: DRIVE_WORDS.tooLong });
            return;
          }
          await ports.sleep(YOURS_POLL_MS);
          continue;
        }
        phoneSince = undefined;

        // The machine's own window has no ferret to give a press page to: before a value it is not a sign-in page the machine can start on;
        // after one ("Stay signed in?") it is the owner's, as a person's step, so the Save is not lost.
        const machinePress = here.kind === 'press' && !ports.ferretTab;
        if (machinePress && !typedAny) {
          await end('stopped', { why: DRIVE_WORDS.notAStep });
          return;
        }
        if (here.kind === 'person' || machinePress) {
          if ((await toPerson(look, here.origin)) === 'stop') return;
          continue;
        }

        // here.kind === 'press': a chooser, an error, "Continue with ...", "Stay signed in?": the ferret's to look at or press.
        if (ferretHas) {
          if (ports.nowMs() - openSince > YOURS_WAIT_MS) {
            await end(typedAny ? 'unclear' : 'stopped', { why: DRIVE_WORDS.tooLong });
            return;
          }
          await ports.sleep(YOURS_POLL_MS);
          continue;
        }
        // Let the page settle first: a page that is only slow is not one that needs a press.
        await ports.sleep(POLL_MS);
        const again = await read();
        if (over) return;
        if (again !== undefined && classify(again, before).kind !== 'press') continue;
        const given = await run.yours(DRIVE_WORDS.needsPress).catch(() => 'over' as const);
        if (given === 'over' || over) return;
        if (given === 'closed') {
          closed += 1;
          if (closed >= 2) {
            await end('unclear', { why: DRIVE_WORDS.notSure });
            return;
          }
          await ports.sleep(YOURS_POLL_MS);
          continue;
        }
        ferretHas = true;
        openSince = ports.nowMs();
        markNow();
      }
    } catch {
      await end('stopped', { why: DRIVE_WORDS.failed });
    }
  };
  await mainLoop();
  return { typed: typedAny };
}
