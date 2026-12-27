import {
  isSignInOrigin,
  SIGN_IN_PRESSED_MAX_LENGTH,
  type SignInEndDetail,
  type SignInPageStep,
  type SignInRun,
} from '@ferretry/core-vault/contract';
import { loginAddress } from '../challenges/recognise.ts';
import type { RecoverySnapshot, Settled } from './recovery-page.ts';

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
 *  4. the tab is on the origin the run began for, or, for a provider's sign-in, back on the origin that opened it;
 *  5. nobody but the Vault acted on the tab since the last typed value. The one exception is a ferret that ONLY pressed buttons on
 *     this run's own addresses ("Stay signed in?"): the looks then count from its last press, and the end says so (`pressed`).
 *
 * A page that needs a PERSON (a passkey, "is it you", a consent screen, a phone number, a box the reader cannot tell) is the
 * owner's: the Vault says so on the card and the tab is handed over, never pressed. A page that needs a PRESS or a LOOK (an
 * account chooser, an error, "Continue with ...") goes back to the ferret through `run.yours`, and only once no typed secret
 * stands in it; the next readable step takes it again.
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
 * pressed button's accessible name, as the page says it: a claim, never trusted.
 */
export type TabAct =
  | { readonly by: 'ferret'; readonly what: 'click'; readonly label?: string }
  | { readonly by: 'ferret'; readonly what: 'other' }
  | { readonly by: 'owner' };

export interface SignInDrivePorts {
  readonly tab: DriveTab;
  readonly run: SignInRun;
  /** The origin the run began for, and the origin of the page that opened it (the same one unless a provider is signed in to). */
  readonly began: string;
  readonly opener: string;
  /** The tab is a ferret's page: a page that needs a press can go back to it. The machine's own window has no ferret to give it to. */
  readonly ferretTab: boolean;
  /** The account names the reader marks on a chooser; none for a sign-in without a saved account. */
  readonly names: readonly string[];
  /** Everything done to the tab by anyone but the Vault since the run began, in order; only ever grows. */
  readonly acts: () => readonly TabAct[];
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
  frames:
    'A frame from another site is on the sign-in page, so nothing was typed. The owner can sign in by hand, or ask for the sign-in again.',
  address: 'The sign-in page is not on an address a value may go to, so nothing was typed.',
  ownerTook: 'The owner took the tab over, so the machine cannot tell whether the sign-in worked.',
  tainted:
    'Something else acted on the tab after the last value, so the machine cannot tell whether the sign-in worked.',
  notSure: 'The machine could not tell that the sign-in worked.',
  tooLong: 'The sign-in took too long, so the machine stopped.',
  tooMany: 'The site kept asking for the same step, so the machine stopped.',
  /** What the ferret is told when the tab is given back to it (`run.yours`). */
  needsPress:
    'This page needs a press. If it asks to stay signed in or to trust this browser, choose No or Not now unless the owner said otherwise. Then wait again with input_wait.',
} as const;

const LOOK_GAP_MS = 2_000;
const POLL_MS = 500;
const CHANGE_WAIT_MS = 20_000;
const YOURS_POLL_MS = 2_000;
const UNREADABLE_MAX = 4;
const STEP_CALLS_MAX = 24;
const PERSON_MAX = 3;
const SETTLE_LOOKS = 2;
/** The whole drive, a little over the Vault's 15 minutes: the Vault ends first, this is the floor under it. */
const WHOLE_MS = 16 * 60_000;
const PHONE_WAIT_MS = 5 * 60_000;
const YOURS_WAIT_MS = 10 * 60_000;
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

/** Every frame of the page is on the page's own host: a box in a frame from elsewhere is never typed into. */
const framesOwn = (look: RecoverySnapshot, origin: string): boolean => {
  const own = new URL(origin).host.toLowerCase();
  return look.hosts !== undefined && look.hosts.every(host => host.toLowerCase() === own);
};

function classify(look: RecoverySnapshot): Look {
  const origin = originOf(look);
  if (origin === undefined) return { kind: 'refused', why: DRIVE_WORDS.unreadable };
  const reading = look.facts.step;
  if (reading === undefined) return { kind: 'refused', why: DRIVE_WORDS.unreadable };
  switch (reading.kind) {
    case 'username':
    case 'password':
    case 'login':
    case 'code': {
      if (!isSignInOrigin(origin)) return { kind: 'refused', why: DRIVE_WORDS.address };
      if (!framesOwn(look, origin)) return { kind: 'refused', why: DRIVE_WORDS.frames };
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
  const here = classify(look);
  return here.kind === 'step' ? { step: here.step, origin: here.origin } : undefined;
}

type Ended = 'done';

/** Runs one sign-in to its end. It resolves when the run is over; it never throws, and it ends the run exactly once. */
export async function driveSignIn(ports: SignInDrivePorts): Promise<void> {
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
  let seen = ports.acts().length;
  let typedAny = false;
  /** The page as it was when the last value went in: what "a new document or a new address" is measured against. */
  let baseline: { readonly document: string; readonly url: string } | undefined;
  let stepCalls = 0;
  let personCalls = 0;
  let unreadable = 0;
  let closed = 0;
  let ferretHas = false;
  let openSince = 0;
  let phoneSince: number | undefined;
  let lastOrigin: string = ports.began;
  /** Why this run can no longer end as `worked`. */
  let spoiled: string | undefined;
  let pressedLabel: string | undefined;
  let clearSince: number | undefined;
  let pressedAfterTyped = false;

  const markNow = (): void => {
    seen = ports.acts().length;
  };

  /** What was done to the tab since the last mark, judged against "nobody but the Vault since the last typed value". */
  const absorb = (look: RecoverySnapshot): void => {
    const all = ports.acts();
    const fresh = all.slice(seen);
    seen = all.length;
    if (!typedAny) return;
    const origin = originOf(look);
    for (const act of fresh) {
      if (act.by === 'owner') spoiled ??= DRIVE_WORDS.ownerTook;
      else if (act.what === 'other') spoiled ??= DRIVE_WORDS.tainted;
      else {
        // A press is allowed only while the tab is on an address of this run, before and after it.
        if (!runOrigins.has(lastOrigin) || origin === undefined || !runOrigins.has(origin))
          spoiled ??= DRIVE_WORDS.tainted;
        pressedAfterTyped = true;
        pressedLabel = act.label;
      }
    }
  };

  const read = async (): Promise<RecoverySnapshot | undefined> => await tab.read(ports.names).catch(() => undefined);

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

  /** Two looks, 2 seconds apart, both clear and on one of the origins a landing may be on. */
  const settledClear = async (first: RecoverySnapshot): Promise<RecoverySnapshot | 'not-clear'> => {
    let look = first;
    for (let n = 1; n < SETTLE_LOOKS; n += 1) {
      await ports.sleep(LOOK_GAP_MS);
      if (over) return 'not-clear';
      const next = await read();
      if (next === undefined || !clearPage(next) || originOf(next) !== originOf(look)) return 'not-clear';
      look = next;
    }
    return look;
  };

  const landing = async (look: RecoverySnapshot, origin: string): Promise<Ended | undefined> => {
    if (!typedAny) return await end('stopped', { why: DRIVE_WORDS.notAStep });
    if (spoiled !== undefined) return await end('unclear', { why: spoiled });
    // (2) a new document or a new address after the last value
    const moved = baseline !== undefined && (look.document !== baseline.document || look.facts.url !== baseline.url);
    // (4) the origin the run began for, or the one that opened it
    const there = origin === ports.began || origin === ports.opener;
    if (!moved || !there) return undefined;
    // (3) two looks, and (5) nobody but the Vault acted, up to the second look
    const second = await settledClear(look);
    if (over) return 'done';
    if (second === 'not-clear') return undefined;
    absorb(second);
    if (spoiled !== undefined) return await end('unclear', { why: spoiled });
    if (originOf(second) !== origin) return undefined;
    return await end('worked', pressedAfterTyped ? { pressed: pressedWords(pressedLabel) } : undefined);
  };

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
      absorb(look);
      const here = classify(look);
      if (here.kind !== 'refused') lastOrigin = here.origin;
      // Only the pages a step was typed on, and the two the run began for, are this run's own addresses.
      if (here.kind === 'step') runOrigins.add(here.origin);
      // The owner took the tab over and may have finished by hand: nothing is typed or kept (a person step below resets this).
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
        if (pressedAfterTyped) spoiled ??= DRIVE_WORDS.tainted;
        if (stepCalls >= STEP_CALLS_MAX) {
          await end('unclear', { why: DRIVE_WORDS.tooMany });
          return;
        }
        stepCalls += 1;
        ferretHas = false;
        const answer = await run.step(here.step).catch(() => 'over' as const);
        if (answer === 'over' || over) return;
        typedAny = true;
        // From this value on, only the Vault has acted: what was done before it does not count.
        baseline = { document: look.document, url: look.facts.url };
        pressedAfterTyped = false;
        pressedLabel = undefined;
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

      if (here.kind === 'person' || here.kind === 'press') {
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
      }

      if (here.kind === 'person') {
        personCalls += 1;
        if (personCalls > PERSON_MAX) {
          await end('unclear', { why: DRIVE_WORDS.notSure });
          return;
        }
        if ((await run.person({ kind: 'person', origin: here.origin }).catch(() => 'over' as const)) === 'over') return;
        const handed = await tab.handOver(look).catch(() => undefined);
        if (over) return;
        if (handed !== undefined && handed !== null && typeof handed === 'object' && 'handedBack' in handed) {
          const outcome = await handed.handedBack.catch(() => 'timeout' as const);
          if (over) return;
          if (outcome !== 'answered') {
            await end('unclear', { why: DRIVE_WORDS.notSure });
            return;
          }
        } else {
          await end('unclear', { why: DRIVE_WORDS.notSure });
          return;
        }
        // The owner's own step is fine: the facts after it count.
        markNow();
        continue;
      }

      // here.kind === 'press': a chooser, an error, "Continue with ...", "Stay signed in?": the ferret's to look at or press.
      if (!ports.ferretTab) {
        await end(typedAny ? 'unclear' : 'stopped', { why: typedAny ? DRIVE_WORDS.notSure : DRIVE_WORDS.notAStep });
        return;
      }
      if (ferretHas) {
        if (ports.nowMs() - openSince > YOURS_WAIT_MS) {
          await end('unclear', { why: DRIVE_WORDS.tooLong });
          return;
        }
        await ports.sleep(YOURS_POLL_MS);
        continue;
      }
      // Let the page settle first: a page that is only slow is not one that needs a press.
      await ports.sleep(POLL_MS);
      const again = await read();
      if (over) return;
      if (again !== undefined && classify(again).kind !== 'press') continue;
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
}
