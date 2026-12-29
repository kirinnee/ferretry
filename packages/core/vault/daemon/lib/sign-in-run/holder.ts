import { inspect } from 'node:util';
import {
  INPUT_MAX_REDACTION_SECONDS,
  SIGN_IN_APP_CODE_SECONDS,
  SIGN_IN_HOLD_SECONDS,
  isSignInOrigin,
  LOGIN_PASSWORD_MIN_LENGTH,
  LOGIN_USERNAME_MAX_LENGTH,
  type CodeSource,
} from '../../../contract/index.ts';
import type { EphemeralValues } from '../inputs/ephemeral-values.ts';
import type { InputClock, InputTimers } from '../inputs/ports.ts';

/**
 * WHAT THE OWNER TYPED FOR ONE SIGN-IN, kept in memory for that sign-in and nothing else (docs/input-requests.md, "A sign-in
 * is one request").
 *
 * The class is the whole of dominik's first point. It has NO function that returns a value: a value goes out only through
 * a callback the holder runs itself, {@link SignInHolder.use} (to type it into a checked field, once) or
 * {@link SignInHolder.keep} (to the daemon's own save, once). The value is in no error the holder throws, in no result it
 * answers, and prints as "[held values]" through `JSON.stringify`, `util.inspect` and template text. Its own text lives in
 * `#` fields, which nothing outside the class can reach, not even by a cast.
 *
 * A password and a code are masked from every read the moment they are taken, for the longest window there is, before
 * anything is typed, so a read that races the write already hides it. The MASK is `EphemeralValues`' and outlives the holder on
 * purpose: a typed password may still sit in a page's field after the sign-in ended. A USERNAME IS NOT MASKED, as no plain
 * value is today: `EphemeralValues` scrubs in every session, and a short username would blank out the middle of ordinary words
 * in every ferret for an hour.
 *
 * It is bound at birth to ONE ferret, ONE page and that page's lifetime, and ends on its own 15 minutes after the first
 * value arrived, by the injected clock (checked at every call, so a late timer cannot keep a value) and the injected timer.
 */

/** What a value is for. */
export type HeldRole = 'username' | 'password' | 'code';

/**
 * What {@link SignInHolder.use} came to. `elsewhere`: the page, its lifetime or its address is not the one the value was taken
 * for: nothing was typed and EVERY value not typed yet was let go, so the owner is asked again from the step the page is at.
 * `failed` is `write` throwing: its message is NOT passed on, it may hold the value, and the value is let go like a refused one. */
export type UseOutcome = 'typed' | 'nothing' | 'too_old' | 'failed' | 'elsewhere' | 'untouched';

/** Where a value is about to be typed, as the caller saw it a moment ago: the page, its lifetime and its exact address. */
export interface HolderAt {
  readonly page: string;
  readonly lifetime: string;
  readonly origin: string;
}

/** What {@link SignInHolder.keep} came to. `nothing`: no password was left to save. */
export type KeepOutcome = 'kept' | 'nothing' | 'failed';

/** What the holder is made of: the daemon's mask, its clock and its timer. */
export interface HolderDeps {
  readonly values: EphemeralValues;
  readonly clock: InputClock;
  readonly timers: InputTimers;
}

/** What a sign-in is bound to. None of it is secret. */
export interface HolderBinding {
  readonly ferret: string;
  /** The page's immutable id (never a selector or a title). */
  readonly page: string;
  /** The page's lifetime: the tag the target gives a page and changes when the page is replaced. */
  readonly lifetime: string;
}

/** A value handed to the daemon's save WITH the exact address it was typed at: a saved value is used only there. */
interface KeptValue {
  readonly value: string;
  readonly origin: string;
}

/** What the daemon's save is given: the one place a username and a password leave, other than a typed field. */
export interface KeptAccount {
  /** Only a username that was TYPED. */
  readonly username?: KeptValue;
  readonly password: KeptValue;
}

const SHOWN = '[held values]';
const SECOND = 1000;

interface Slot {
  text: string;
  /** Typed once already: still here for the Save, never typed again. A code never stays after use. */
  used: boolean;
  /** The site did not take it: gone, also for saving. Set only with `text` cleared. */
  readonly takenAt: number;
  /** The exact address it was taken for (the one on the card when the owner pressed Send): the only one it may be typed at or saved for. */
  readonly origin: string;
  readonly codeFrom?: CodeSource;
  /** Which taking made this slot: a counter, never a value. A later `take` of the same role is another slot. */
  readonly mark: number;
}

export class SignInHolder {
  readonly #deps: HolderDeps;
  readonly #binding: HolderBinding;
  /** `text` of a slot is cleared (set to '') when it is gone; the slot stays so `too_old` can be told from `nothing`. */
  readonly #slots = new Map<HeldRole, Slot>();
  readonly #tooOld = new Set<HeldRole>();
  #marks = 0;
  #firstAt: number | undefined;
  #ended = false;

  constructor(deps: HolderDeps, binding: HolderBinding) {
    this.#deps = deps;
    this.#binding = binding;
  }

  get ferret(): string {
    return this.#binding.ferret;
  }

  get page(): string {
    return this.#binding.page;
  }

  get lifetime(): string {
    return this.#binding.lifetime;
  }

  /**
   * Keeps `text` for `role`, for the exact address `origin` (the same string as `SignInOriginSchema` takes) and no other; a
   * password or a code is masked from every read at once (a username is not). A role that already holds a value
   * (the site refused the first, and a new one came) keeps only the new one. `codeFrom: 'app'` starts the code's 30 seconds.
   * `false`: nothing kept (the holder is over, or the text is empty).
   */
  take(role: HeldRole, origin: string, text: string, codeFrom?: CodeSource): boolean {
    this.#expire();
    if (this.#ended || text.length === 0 || !isSignInOrigin(origin)) return false;
    const now = this.#deps.clock.now();
    // The mask first: from here a read of the page already hides it, and the longest window is the sign-in's own end and more.
    // A username is a plain value and stays unmasked: the mask works in every session and would eat ordinary words.
    if (role !== 'username')
      this.#deps.values.hold(this.#binding.ferret, text, `sign-in ${role}`, INPUT_MAX_REDACTION_SECONDS);
    this.#tooOld.delete(role);
    this.#marks += 1;
    this.#slots.set(role, {
      text,
      used: false,
      takenAt: now,
      origin,
      mark: this.#marks,
      ...(codeFrom === undefined ? {} : { codeFrom }),
    });
    if (this.#firstAt === undefined) {
      this.#firstAt = now;
      this.#deps.timers
        .after(SIGN_IN_HOLD_SECONDS * SECOND)
        .then(() => this.drop())
        .catch(() => undefined);
    }
    return true;
  }

  /**
   * Hands the text to `write`, ONCE. See {@link SignInHolder.spendAll}: this is the same for one role.
   */
  async use(role: HeldRole, at: HolderAt, write: (text: string) => Promise<void> | void): Promise<UseOutcome> {
    return await this.spendAll([role], at, async texts => {
      await write(texts.get(role) as string);
      return true;
    });
  }

  /**
   * Hands the text of every role in `roles` to ONE `write`, and only where it was taken for: `at` must be this holder's own
   * page and lifetime and the very address each value was taken for (the same string: not a subdomain, another port, another
   * scheme). Any difference types nothing, lets go of every value not typed yet and answers `elsewhere`; a role with nothing
   * held answers `nothing` and none is used. Each value is marked used BEFORE `write` runs, so a write that throws, hangs or
   * is raced by a second `use` still types nothing twice. A used username or password stays for saving; a code is gone once
   * typed. Whatever `write` throws is not passed on, and what it may have half typed is let go like a refused value.
   *
   * `write` answers `true` when it typed, or may have, and `false` ONLY when it knows that nothing reached the page (the target refused before the first key): the
   * values are then held and unused again and the outcome is `untouched`. Anything else, a throw included, counts as typed or lost.
   */
  async spendAll(
    roles: readonly HeldRole[],
    at: HolderAt,
    write: (texts: ReadonlyMap<HeldRole, string>) => Promise<boolean> | boolean,
  ): Promise<UseOutcome> {
    this.#expire();
    if (this.#ended) return roles.some(role => this.#tooOld.has(role)) ? 'too_old' : 'nothing';
    const slots: Slot[] = [];
    for (const role of roles) {
      const slot = this.#slots.get(role);
      if (slot === undefined) return this.#tooOld.has(role) ? 'too_old' : 'nothing';
      if (this.#codeIsOld(role, slot)) return 'too_old';
      slots.push(slot);
    }
    if (slots.some(slot => slot.used || slot.text === '')) return 'nothing';
    if (
      at.page !== this.#binding.page ||
      at.lifetime !== this.#binding.lifetime ||
      slots.some(slot => at.origin !== slot.origin)
    ) {
      this.#dropUnused();
      return 'elsewhere';
    }
    const texts = new Map(roles.map((role, index) => [role, (slots[index] as Slot).text] as const));
    for (const slot of slots) slot.used = true;
    let typed: boolean;
    try {
      typed = await write(texts);
    } catch {
      // The values may stand anywhere now (half typed, in a field, in a log of the page): they are let go like refused ones.
      for (const [index, role] of roles.entries()) if (this.#slots.get(role) === slots[index]) this.refused(role);
      return 'failed';
    }
    for (const [index, role] of roles.entries()) {
      const slot = slots[index] as Slot;
      if (this.#slots.get(role) !== slot) continue;
      // A code is never kept, not for saving either: its text is let go once it is typed.
      if (typed && role === 'code') slot.text = '';
      if (!typed && slot.text !== '') slot.used = false;
    }
    return typed ? 'typed' : 'untouched';
  }

  /** The site did not take `role`: it is gone, for typing and for saving. */
  refused(role: HeldRole): void {
    const slot = this.#slots.get(role);
    if (slot === undefined) return;
    slot.text = '';
    slot.used = true;
    this.#slots.delete(role);
  }

  /**
   * Hands the username and the password to the daemon's save, ONCE, then everything is gone, saved or not: a second `keep`
   * has nothing. Needs a password that was typed and not refused; a username is optional.
   */
  async keep(save: (account: KeptAccount) => Promise<void> | void): Promise<KeepOutcome> {
    this.#expire();
    const password = this.#slots.get('password');
    const username = this.#slots.get('username');
    const typedName = username?.used === true && username.text !== '' ? username : undefined;
    if (this.#ended || password === undefined || !password.used || password.text === '') {
      this.drop();
      return 'nothing';
    }
    const account: KeptAccount = {
      password: { value: password.text, origin: password.origin },
      ...(typedName === undefined ? {} : { username: { value: typedName.text, origin: typedName.origin } }),
    };
    this.drop();
    try {
      await save(account);
      return 'kept';
    } catch {
      return 'failed';
    }
  }

  /** Everything is gone and the holder takes nothing more. */
  drop(): void {
    this.#ended = true;
    for (const slot of this.#slots.values()) slot.text = '';
    this.#slots.clear();
    this.#tooOld.clear();
  }

  /** Lets go of every value that was not typed yet (the page is not what they were taken for); what was typed stays for saving only. */
  letGoUnused(): void {
    this.#dropUnused();
  }

  /** Lets go of every value that was not typed yet; what was typed stays for saving only. */
  #dropUnused(): void {
    for (const [role, slot] of this.#slots) {
      if (slot.used) continue;
      slot.text = '';
      this.#slots.delete(role);
    }
  }

  /** Whether a value for `role` is held that can still be typed: not used, not refused, not too old. A yes or no, never the value. */
  has(role: HeldRole): boolean {
    this.#expire();
    const slot = this.#slots.get(role);
    return !this.#ended && slot !== undefined && !slot.used && slot.text !== '' && !this.#codeIsOld(role, slot);
  }

  /** Which taking made the value held for `role` now (a counter, never the value); `undefined` when none is held. */
  markOf(role: HeldRole): number | undefined {
    return this.#slots.get(role)?.mark;
  }

  /** Lets go of the value of `role` only if it is still the one made by that taking: a newer one is never touched. */
  letGoMarked(role: HeldRole, mark: number): void {
    if (this.#slots.get(role)?.mark === mark) this.refused(role);
  }

  /** Whether the code held for `role` was let go because it waited too long for its page: a yes or no, never the value. */
  wasTooOld(role: HeldRole): boolean {
    return this.#tooOld.has(role);
  }

  /**
   * Whether a password was typed and could still be saved, by the rules every save holds to: a password of at least the
   * minimum length (so it can be masked safely) and a typed username that is one line of a sane length. Anything less is
   * never offered, and nothing of it is kept.
   */
  canKeep(): boolean {
    this.#expire();
    const slot = this.#slots.get('password');
    if (this.#ended || slot === undefined || !slot.used || slot.text === '') return false;
    if ([...slot.text].length < LOGIN_PASSWORD_MIN_LENGTH) return false;
    const name = this.#slots.get('username');
    if (name === undefined || !name.used || name.text === '') return true;
    return name.text.trim() !== '' && name.text.length <= LOGIN_USERNAME_MAX_LENGTH && !/\p{Cc}/u.test(name.text);
  }

  /** Whether the holder is over (dropped, kept or timed out). */
  get over(): boolean {
    this.#expire();
    return this.#ended;
  }

  /** When everything is gone (epoch milliseconds), once a first value came: 15 minutes after it. */
  deadline(): number | undefined {
    return this.#firstAt === undefined ? undefined : this.#firstAt + SIGN_IN_HOLD_SECONDS * SECOND;
  }

  toString(): string {
    return SHOWN;
  }

  toJSON(): string {
    return SHOWN;
  }

  [inspect.custom](): string {
    return SHOWN;
  }

  [Symbol.toPrimitive](): string {
    return SHOWN;
  }

  /** The 15 minutes, by the injected clock. Called at the start of every member, so no timer's lateness keeps a value. */
  #expire(): void {
    const deadline = this.deadline();
    if (!this.#ended && deadline !== undefined && this.#deps.clock.now() >= deadline) this.drop();
  }

  /** A code from an app is typed within 30 seconds of arriving: an older one is let go and the field is asked again. */
  #codeIsOld(role: HeldRole, slot: Slot): boolean {
    if (role !== 'code' || slot.codeFrom !== 'app') return false;
    if (this.#deps.clock.now() - slot.takenAt < SIGN_IN_APP_CODE_SECONDS * SECOND) return false;
    slot.text = '';
    this.#slots.delete(role);
    this.#tooOld.add(role);
    return true;
  }
}
