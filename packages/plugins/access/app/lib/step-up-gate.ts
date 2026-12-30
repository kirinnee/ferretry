/**
 * WHEN A REQUEST NEEDS A PASSKEY, ASK ONCE AND RETRY IT (`docs/design/zero-trust.md` B1).
 *
 * The daemon refuses an act that needs a step-up with `403 grant_step_up_required`. The router then
 * asks this gate, which shows ONE prompt — however many requests are waiting on that machine — and
 * resolves every one of them when the person has confirmed, so each is sent again exactly once. A
 * dismissed prompt resolves them `false`, and each request returns the daemon's refusal unchanged.
 *
 * THE CEREMONY STARTS ON A TAP, NEVER ON ITS OWN. Safari refuses WebAuthn without a user gesture, and a
 * passkey sheet nobody asked for is precisely the prompt a person must learn to refuse — so the gate
 * only opens a prompt; `confirm` (the button) runs the ceremony.
 *
 * A PROMPT COMES FROM THE MACHINE ON SCREEN. With two machines paired, every page reads both in the
 * background, so a locked second machine used to raise its prompt over the first machine's pages, named
 * by a host both share. A background request for any other machine now WAITS: it is listed by
 * `waitingDaemons()` — which the machine list shows as locked — and its prompt opens when that machine
 * comes on screen (`focus`). A request a person started (`explicit`) still asks wherever it came from.
 *
 * A CANCEL STAYS CANCELLED. A dismissed prompt would otherwise be raised again by the very next background read of
 * the machine on screen (a page that polls), covering the page and blocking its clicks. So a dismissed machine
 * answers its further BACKGROUND requests `false` at once, raising nothing, until a person presses something that asks
 * (`explicit`), the machine leaves the screen and comes back, or a confirmation succeeds.
 *
 * A PROMPT NOBODY WAITS FOR CLOSES. A request may carry its caller's signal: when the caller leaves (a page that goes, a step
 * the person skipped) the request is dropped from the prompt and told `false`, and the prompt's acts are named again from the
 * requests left. When none is left the prompt closes by itself, also while the passkey sheet runs (its late yes then sends
 * nothing and a late failure does not bring the prompt back). An abort is NOT a dismissal: the machine's later background
 * requests are not refused for it.
 *
 * NOTHING HERE HOLDS A CREDENTIAL. A verified step-up is a fact the DAEMON remembers about this copy of
 * the app; the browser holds nothing it could lose, replay or leak.
 */

import { type StepUpAct, stepUpRidesMinute, stepUpSkippableAtMachine } from '@ferretry/core-gate/contract';
import type { StepUpOptionsRequest } from '../../contract/index.ts';
import type { DaemonConnection, DaemonId } from '../shell-grants.ts';
import { STEP_UP_FALLBACK_ACT } from './grants.ts';

/** The staged thing a bound passkey is for: a 2FA seed (`add-2fa-key`), a standing rule or a paste rule. */
export type StepUpSubject = NonNullable<StepUpOptionsRequest['subject']>;

/**
 * What a bound passkey for a standing sign-in rule shows, as STRUCTURE: the daemon's one plain line, its label/value
 * rows, and the red warnings the structured flags give. Nothing here is split out of text, so a row can never land in
 * the warnings (secrev-1320 L1).
 */
export interface StepUpWords {
  readonly does: string;
  readonly rows: readonly { readonly label: string; readonly value: string }[];
  readonly warnings: readonly string[];
  /** The amber lines (an auto-applied recipe), drawn apart from the red block; absent when there are none. */
  readonly cautions?: readonly string[];
}

/** What the prompt shows: which machine is asking, which acts, and whether the last attempt failed and why. */
export interface StepUpPrompt {
  readonly daemon: DaemonConnection;
  /** The acts waiting on this machine, distinct and in the order they asked; never empty. */
  readonly acts: readonly string[];
  readonly busy: boolean;
  /** The confirmation is bound to one staged thing (a seed, a rule) and nothing else waits on it: it covers exactly that. */
  readonly bound?: true;
  /** A bound request is waiting WITH other requests: the one proof is stamped for none of them, so a bound approval asks again. */
  readonly shared?: true;
  /** The structured words of the one bound request, when it brought them (a standing sign-in rule): only while `bound`. */
  readonly words?: StepUpWords;
  /**
   * The confirmation is stamped for ONE act that takes its own passkey once (an import's `loosen-config`, adding a
   * device): the daemon spends that proof on this act, so the next act like it asks again (docs/grants.md "one proof
   * is one act"). Only while that one named request is all that waits; the prompt then never promises a window.
   */
  readonly once?: true;
  /**
   * With `once`: that one act is an ordinary change that rides the minute, so its passkey starts the minute and the prompt says so
   * (`ridesScope`) rather than promising that the next change asks again. An act on the always-ask list keeps the once words.
   */
  readonly rides?: true;
  /** One plain sentence for the person, or nothing. */
  readonly failure?: string;
  /** What this confirmation buys, once the machine has said; until then the prompt's own words stand. */
  readonly scope?: string;
  /** What a confirmation buys for an act that rides the minute (read with {@link scope}); until the machine says, neutral words. */
  readonly ridesScope?: string;
  /**
   * This device has no passkey for the machine yet and may add its first one right now (its window is
   * open). The prompt then leads with setting one up, which its button does before it unlocks.
   */
  readonly firstPasskey?: boolean;
  /**
   * This device has no passkey and no window to add one, so only the owner at the machine can get it in: the exact
   * command they run there, with this device's own name in it. Read once when the prompt opens.
   */
  readonly ownerCommand?: string;
}

/**
 * Who started the request that needs a passkey: a person pressing something (`explicit`), a page reading in
 * the background (`background`), or a read nobody caused (`unasked`, A555 r7). Only the first may raise a
 * prompt for a machine that is not on screen; the last never raises one, and waits for a press to.
 */
export type PromptOrigin = 'explicit' | 'background' | 'unasked';

/** One machine may run one browser WebAuthn operation at a time. Network prerequisites hold no reservation. */
export class PasskeyCeremonies {
  readonly #running = new Set<string>();

  async run<T>(daemonId: string, ceremony: () => Promise<T>): Promise<T> {
    if (this.#running.has(daemonId))
      throw new Error('A passkey confirmation is already running for this machine. Finish it, then try again.');
    this.#running.add(daemonId);
    try {
      return await ceremony();
    } finally {
      this.#running.delete(daemonId);
    }
  }
}

export interface StepUpGateDependencies {
  /** Runs the whole ceremony for one machine: options, the passkey sheet, and the daemon's verdict. */
  readonly ceremony: (
    daemon: DaemonConnection,
    act?: StepUpAct,
    subject?: StepUpSubject,
    /** Aborts when every request waiting for this confirmation has gone: the sheet ends and nothing more is posted. */
    signal?: AbortSignal,
  ) => Promise<void>;
  /**
   * The sentence a person is shown for a ceremony that failed. Never a raw exception. `hints` carries what the prompt
   * already shows, so a sentence never contradicts or repeats the screen it lands on.
   */
  readonly describe: (reason: unknown, hints?: { readonly ownerCommand?: string }) => string;
  /**
   * What a confirmation on this machine buys, read ONCE when its prompt opens. A read that fails says
   * nothing: the prompt keeps the words it already has, and a confirmation never waits on it.
   */
  readonly scope?: (daemon: DaemonConnection) => Promise<string>;
  /** The same read, for the one ordinary change whose passkey starts the minute; read when the prompt opens, a failed read says nothing. */
  readonly ridesScope?: (daemon: DaemonConnection) => Promise<string>;
  /**
   * Whether this device can only get in by adding its FIRST passkey, which it may do now. Read once when
   * the prompt opens, like {@link scope}; a read that fails says nothing.
   */
  readonly firstPasskey?: (daemon: DaemonConnection) => Promise<boolean>;
  /** The owner's command when this device cannot add a passkey by itself, else nothing. Read once, like {@link firstPasskey}. */
  readonly ownerCommand?: (daemon: DaemonConnection) => Promise<string | undefined>;
  /**
   * Whether a screen is offering this machine's first passkey in place right now (`inline-passkey-offer.ts`): then
   * nothing a person did not press raises this gate's prompt for it, until {@link StepUpGate.recheck} says it let go.
   */
  readonly held?: (daemonId: DaemonId) => boolean;
  /** How long a failed read of this device's passkeys waits before it is tried again (tests shorten it). */
  readonly retryMs?: number;
}

/** One request waiting on a prompt: what it said about itself, kept apart so it can leave alone. */
interface Asker {
  readonly resolve: (stepped: boolean) => void;
  readonly act: string;
  readonly actId: StepUpAct | undefined;
  readonly subject: StepUpSubject | undefined;
  readonly words: StepUpWords | undefined;
  readonly explicit: boolean;
  readonly background: boolean;
  /** Stops listening for the caller's abort. */
  readonly release: () => void;
}

/** A press of a prompt's button: the signal that ends its ceremony, and the ceremony run THIS press started (a press that joined a running one has none). */
interface Pressed {
  readonly controller: AbortController;
  started: Promise<void> | undefined;
}

interface Waiting {
  readonly daemon: DaemonConnection;
  readonly acts: string[];
  readonly askers: Asker[];
  /** The ids of the acts the daemon named, and whether any waiting request named none. */
  readonly actIds: Set<StepUpAct>;
  /** The staged seeds waiting requests named (`add-2fa-key` is bound to one). */
  readonly subjects: Set<StepUpSubject>;
  unnamed: boolean;
  /** The structured words the first request brought, if any. */
  words: StepUpWords | undefined;
  /** A person started at least one of these requests, so it may ask from off screen. */
  explicit: boolean;
  /** A page read at least one of them (`background`), so it may ask once its machine is on screen; `unasked` never asks. */
  background: boolean;
}

const NOTHING_WAITING: readonly DaemonId[] = Object.freeze([]);

export class StepUpGate {
  readonly #listeners = new Set<() => void>();
  /** Machines with requests waiting, in the order they first asked. */
  readonly #waiting = new Map<DaemonId, Waiting>();
  #prompt: StepUpPrompt | null = null;
  readonly #ceremonies = new Map<DaemonId, Promise<void>>();
  /** The running ceremony of a PROMPT's press, per machine, ended when the last request waiting on it leaves. An inline press has none. */
  readonly #cancelling = new Map<DaemonId, Pressed>();
  /** The machine on screen, whose background requests may ask. `null` until the shell says. */
  #focus: DaemonId | null = null;
  #waitingIds: readonly DaemonId[] = NOTHING_WAITING;
  /** Machines whose prompt the person cancelled: their background asks are refused quietly until one of the ways out above. */
  readonly #dismissed = new Set<DaemonId>();

  constructor(private readonly deps: StepUpGateDependencies) {}

  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /** The prompt on screen, or nothing. A stable object between changes, for `useSyncExternalStore`. */
  snapshot(): StepUpPrompt | null {
    return this.#prompt;
  }

  /**
   * Every machine with a request waiting on this gate, in the order it first asked — the machines the
   * list shows as locked. A stable array between changes, for `useSyncExternalStore`.
   */
  waitingDaemons(): readonly DaemonId[] {
    return this.#waitingIds;
  }

  /**
   * Waits for a step-up on this machine. `true` when the person confirmed and the daemon accepted it;
   * `false` when they dismissed the prompt.
   *
   * `act` is the phrase for what is being approved ("open a terminal"). Absent, the prompt says
   * {@link STEP_UP_FALLBACK_ACT} rather than leave a blank. Requests waiting on one machine share ONE
   * prompt, which names every distinct act in it.
   *
   * A `background` request for a machine that is not on screen raises nothing: it waits until that
   * machine is {@link focus}ed. Absent, the request is a person's own and asks wherever it came from.
   *
   * `subject` is the staged 2FA seed a save of it (`add-2fa-key`) is for: the passkey is bound to it, so the proof
   * can be spent on that one save and no other.
   *
   * `signal` is the caller's own: when it aborts, this request leaves the prompt and resolves `false` (see the head of this file).
   */
  require(
    daemon: DaemonConnection,
    act: string = STEP_UP_FALLBACK_ACT,
    origin: PromptOrigin = 'explicit',
    actId?: StepUpAct,
    subject?: StepUpSubject,
    words?: StepUpWords,
    signal?: AbortSignal,
  ): Promise<boolean> {
    return new Promise(resolve => {
      // A caller that has already left asks for nothing: no prompt, no waiting entry, and no cancel remembered.
      if (signal?.aborted === true) {
        resolve(false);
        return;
      }
      const explicit = origin === 'explicit';
      const background = origin === 'background';
      if (explicit) this.#dismissed.delete(daemon.daemonId);
      else if (this.#dismissed.has(daemon.daemonId)) {
        resolve(false);
        return;
      }
      const waiting = this.#waiting.get(daemon.daemonId);
      const leave = (): void => this.#leave(daemon.daemonId, asker);
      const asker: Asker = {
        resolve,
        act,
        actId,
        subject,
        words,
        explicit,
        background,
        release: () => signal?.removeEventListener('abort', leave),
      };
      signal?.addEventListener('abort', leave, { once: true });
      if (waiting !== undefined) {
        waiting.askers.push(asker);
        waiting.explicit ||= explicit;
        waiting.background ||= background;
        waiting.words ??= words;
        const covered = this.#boundWords(waiting);
        if (actId === undefined) waiting.unnamed = true;
        else waiting.actIds.add(actId);
        if (subject !== undefined) waiting.subjects.add(subject);
        const named = !waiting.acts.includes(act);
        if (named) waiting.acts.push(act);
        // Every join re-checks what the prompt covers: the same words with a second stage is no longer one bound act,
        // and an unnamed request joining a stamped one leaves a proof stamped for nothing.
        const now = this.#boundWords(waiting);
        if (
          named ||
          now.bound !== covered.bound ||
          now.shared !== covered.shared ||
          now.once !== covered.once ||
          now.rides !== covered.rides
        )
          this.#refreshActs(daemon.daemonId);
        if (this.#prompt === null && this.#mayShow(waiting)) this.#show(waiting);
        return;
      }
      const entry: Waiting = {
        daemon,
        acts: [act],
        askers: [asker],
        actIds: new Set(actId === undefined ? [] : [actId]),
        subjects: new Set(subject === undefined ? [] : [subject]),
        unnamed: actId === undefined,
        words,
        explicit,
        background,
      };
      this.#waiting.set(daemon.daemonId, entry);
      if (this.#prompt === null && this.#mayShow(entry)) this.#show(entry);
      else this.#set(this.#prompt);
    });
  }

  /**
   * The machine now on screen, or `null` for a page that shows none. Its waiting background requests
   * open their prompt; a background prompt for the machine just left goes back to waiting, unless the
   * person is already answering it.
   */
  focus(daemonId: DaemonId | null): void {
    if (daemonId === this.#focus) return;
    this.#focus = daemonId;
    if (daemonId !== null) this.#dismissed.delete(daemonId);
    const prompt = this.#prompt;
    const shown = prompt === null ? undefined : this.#waiting.get(prompt.daemon.daemonId);
    if (prompt !== null && !prompt.busy && shown !== undefined && !this.#mayShow(shown)) this.#prompt = null;
    if (this.#prompt === null) this.#showNext();
  }

  /**
   * What may show changed outside the gate (a screen held or let go of a machine): a prompt nobody pressed for that may
   * no longer show goes back to waiting, unless the person is already answering it, and the next one that may, shows.
   */
  recheck(): void {
    const prompt = this.#prompt;
    const shown = prompt === null ? undefined : this.#waiting.get(prompt.daemon.daemonId);
    if (prompt !== null && !prompt.busy && shown !== undefined && !this.#mayShow(shown)) this.#prompt = null;
    if (this.#prompt === null) this.#showNext();
  }

  /** The prompt's button: runs the ceremony for the machine on screen. */
  async confirm(): Promise<void> {
    const prompt = this.#prompt;
    if (prompt === null || prompt.busy) return;
    const { failure: _cleared, ...kept } = prompt;
    this.#set({ ...kept, busy: true });
    // What the person read when they pressed: only these requests are answered by this yes. A request that came behind it asks anew.
    const covered = new Set(this.#waiting.get(prompt.daemon.daemonId)?.askers);
    const pressed: Pressed = { controller: new AbortController(), started: undefined };
    this.#cancelling.set(prompt.daemon.daemonId, pressed);
    try {
      const proof = this.#soleProof(prompt.daemon.daemonId);
      await this.#ceremony(prompt.daemon, proof?.act, proof?.subject, pressed.controller.signal, run => {
        pressed.started = run;
      });
    } catch (reason) {
      // A press whose last asker left was ended and taken out (see #leave): whatever it ends with — a late failure, a late yes — belongs
      // to a prompt that is gone, and must not write over the prompt of a LATER press on the same machine, which may be showing other acts.
      if (this.#cancelling.get(prompt.daemon.daemonId) !== pressed) return;
      this.#cancelling.delete(prompt.daemon.daemonId);
      const now = this.#prompt;
      if (now === null || now.daemon.daemonId !== prompt.daemon.daemonId || !now.busy) return;
      // Only `busy` and `failure` change, on the prompt AS IT STANDS NOW: its acts and words were kept in step with who waits (one that
      // joined while the sheet ran is named, one that left is not), and the next press covers all who wait, so it must say all of them.
      this.#set({
        ...now,
        busy: false,
        failure: this.deps.describe(reason, now.ownerCommand === undefined ? {} : { ownerCommand: now.ownerCommand }),
      });
      return;
    }
    if (this.#cancelling.get(prompt.daemon.daemonId) !== pressed) return;
    this.#cancelling.delete(prompt.daemon.daemonId);
    this.#settle(prompt.daemon.daemonId, true, covered);
  }

  /**
   * The ceremony for a machine, run from a card the person is already pressing on (the "Unlock" that follows "Passkey
   * added"), with no prompt: every request waiting on this machine is answered when it succeeds. Resolves to the sentence
   * to show when it did not finish, or nothing when it did.
   */
  async confirmInline(daemon: DaemonConnection): Promise<string | undefined> {
    try {
      await this.#ceremony(daemon);
    } catch (reason) {
      return this.deps.describe(reason);
    }
    this.#settle(daemon.daemonId, true);
    return undefined;
  }

  /** Modal and inline presses on one machine share its in-flight result, including refusal. */
  async #ceremony(
    daemon: DaemonConnection,
    act?: StepUpAct,
    subject?: StepUpSubject,
    signal?: AbortSignal,
    started?: (running: Promise<void>) => void,
  ): Promise<void> {
    const existing = this.#ceremonies.get(daemon.daemonId);
    if (existing !== undefined) return await existing;
    const running = this.deps.ceremony(daemon, act, subject, signal);
    this.#ceremonies.set(daemon.daemonId, running);
    started?.(running);
    try {
      await running;
    } finally {
      // Only its own entry: an ended run that finishes late must not remove the run a later press started.
      if (this.#ceremonies.get(daemon.daemonId) === running) this.#ceremonies.delete(daemon.daemonId);
    }
  }

  /** The prompt's cancel: every request waiting on this machine returns its refusal. */
  dismiss(): void {
    const prompt = this.#prompt;
    if (prompt === null || prompt.busy) return;
    this.#settle(prompt.daemon.daemonId, false);
  }

  /**
   * The ONE act this confirmation is for (and, for a save of a staged 2FA seed, the ONE stage), or nothing. A prompt
   * that several different acts share proves none of them in particular, so the proof is unstamped and an act that
   * wants its own asks again. An act bound to a subject is stamped only with exactly one subject: a request that
   * named none (the router's answer to a refusal) or two different ones is left unstamped, which the save refuses.
   */
  #soleProof(
    daemonId: DaemonId,
    waiting: Waiting | undefined = this.#waiting.get(daemonId),
  ): { readonly act: StepUpAct; readonly subject?: StepUpSubject } | undefined {
    if (waiting === undefined || waiting.unnamed || waiting.actIds.size !== 1) return undefined;
    const act = [...waiting.actIds][0];
    if (act === undefined) return undefined;
    if (stepUpSkippableAtMachine(act) && waiting.subjects.size === 0) return { act };
    const subject = waiting.subjects.size === 1 ? [...waiting.subjects][0] : undefined;
    return subject === undefined ? undefined : { act, subject };
  }

  #mayShow(waiting: Waiting): boolean {
    if (waiting.explicit) return true;
    // A read nobody caused (`unasked`) waits silently: only a person's press, or a page read of its own, shows it.
    return (
      waiting.background &&
      waiting.daemon.daemonId === this.#focus &&
      this.deps.held?.(waiting.daemon.daemonId) !== true
    );
  }

  /**
   * A machine's prompt ended. `covered` (a confirmation, not a dismissal): the requests the person had read when they pressed; any
   * other request waiting on the machine was not part of that yes and stays, asking again with a prompt of its own.
   */
  #settle(daemonId: DaemonId, stepped: boolean, covered?: ReadonlySet<Asker>): void {
    const waiting = this.#waiting.get(daemonId);
    if (stepped) this.#dismissed.delete(daemonId);
    else this.#dismissed.add(daemonId);
    if (waiting === undefined) return;
    const later = covered === undefined ? [] : waiting.askers.filter(asker => !covered.has(asker));
    for (const asker of waiting.askers) {
      if (later.includes(asker)) continue;
      asker.release();
      asker.resolve(stepped);
    }
    if (later.length > 0) {
      waiting.askers.splice(0, waiting.askers.length, ...later);
      this.#regather(waiting);
    } else this.#waiting.delete(daemonId);
    if (this.#prompt?.daemon.daemonId === daemonId) this.#prompt = null;
    if (this.#prompt === null) this.#showNext();
    else this.#set(this.#prompt);
  }

  /**
   * One request's caller left. It is dropped from its machine's prompt and told `false` — never remembered as a cancel — and the
   * prompt is made again from the requests left; with none left the prompt closes, busy or not.
   */
  #leave(daemonId: DaemonId, asker: Asker): void {
    const waiting = this.#waiting.get(daemonId);
    const at = waiting === undefined ? -1 : waiting.askers.indexOf(asker);
    if (waiting === undefined || at < 0) return;
    waiting.askers.splice(at, 1);
    asker.release();
    asker.resolve(false);
    const onScreen = this.#prompt?.daemon.daemonId === daemonId;
    if (waiting.askers.length === 0) {
      this.#waiting.delete(daemonId);
      // The sheet the person was answering ends with its last asker: a yes that comes in the same moment is not posted.
      // …and the ended run is taken out, so the next press on this machine starts a ceremony of its own, never one that is ending.
      const pressed = this.#cancelling.get(daemonId);
      if (pressed !== undefined) {
        pressed.controller.abort();
        this.#cancelling.delete(daemonId);
        if (pressed.started !== undefined && this.#ceremonies.get(daemonId) === pressed.started)
          this.#ceremonies.delete(daemonId);
      }
      if (onScreen) this.#prompt = null;
      if (this.#prompt === null) this.#showNext();
      else this.#set(this.#prompt);
      return;
    }
    this.#regather(waiting);
    const prompt = this.#prompt;
    if (!onScreen || prompt === null) {
      this.#set(prompt);
      return;
    }
    // What is left may no longer ask from here (only background reads of a machine off screen): back to waiting, unless it is being answered.
    if (!prompt.busy && !this.#mayShow(waiting)) {
      this.#prompt = null;
      this.#showNext();
      return;
    }
    this.#refreshActs(daemonId);
  }

  /** The machine's acts, ids, stages, words and who started it, read again from the requests still waiting. */
  #regather(waiting: Waiting): void {
    waiting.acts.length = 0;
    waiting.actIds.clear();
    waiting.subjects.clear();
    waiting.unnamed = false;
    waiting.words = undefined;
    waiting.explicit = false;
    waiting.background = false;
    for (const asker of waiting.askers) {
      if (!waiting.acts.includes(asker.act)) waiting.acts.push(asker.act);
      if (asker.actId === undefined) waiting.unnamed = true;
      else waiting.actIds.add(asker.actId);
      if (asker.subject !== undefined) waiting.subjects.add(asker.subject);
      waiting.words ??= asker.words;
      waiting.explicit ||= asker.explicit;
      waiting.background ||= asker.background;
    }
  }

  /** The first waiting machine allowed to ask, or nothing on screen. */
  #showNext(): void {
    for (const waiting of this.#waiting.values())
      if (this.#mayShow(waiting)) {
        this.#show(waiting);
        return;
      }
    this.#set(null);
  }

  #show(waiting: Waiting): void {
    this.#set({ daemon: waiting.daemon, acts: [...waiting.acts], busy: false, ...this.#boundWords(waiting) });
    const read = this.deps.scope;
    if (read !== undefined)
      void read(waiting.daemon).then(
        scope => this.#adopt(waiting, { scope }),
        () => undefined,
      );
    const readRides = this.deps.ridesScope;
    if (readRides !== undefined)
      void readRides(waiting.daemon).then(
        ridesScope => this.#adopt(waiting, { ridesScope }),
        () => undefined,
      );
    // A device with no passkey must read "Add a passkey", never "Unlock" (A555 r7, kasen (c)): a read of its passkeys
    // that failed (the machine a moment out of reach) is tried again while this prompt is the one on screen.
    const first = this.deps.firstPasskey;
    if (first !== undefined)
      void this.#whileShown(waiting, () => first(waiting.daemon)).then(firstPasskey =>
        firstPasskey === undefined ? undefined : this.#adopt(waiting, { firstPasskey }),
      );
    const owner = this.deps.ownerCommand;
    if (owner !== undefined)
      void this.#whileShown(waiting, () => owner(waiting.daemon)).then(ownerCommand =>
        ownerCommand === undefined ? undefined : this.#adopt(waiting, { ownerCommand }),
      );
  }

  /** `read`, tried up to three times a second apart while `waiting`'s prompt is on screen; `undefined` if none answered. */
  async #whileShown<T>(waiting: Waiting, read: () => Promise<T>): Promise<T | undefined> {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      if (attempt > 0) await new Promise(resolve => setTimeout(resolve, this.deps.retryMs ?? 1_000));
      if (
        this.#prompt?.daemon.daemonId !== waiting.daemon.daemonId ||
        this.#waiting.get(waiting.daemon.daemonId) !== waiting
      )
        return undefined;
      try {
        return await read();
      } catch {
        // Tried again below, while the prompt is still this one.
      }
    }
    return undefined;
  }

  /** What the machine said about this prompt, if its prompt is still the one on screen. */
  #adopt(waiting: Waiting, said: Pick<StepUpPrompt, 'scope' | 'ridesScope' | 'firstPasskey' | 'ownerCommand'>): void {
    const prompt = this.#prompt;
    if (prompt?.daemon.daemonId !== waiting.daemon.daemonId || this.#waiting.get(waiting.daemon.daemonId) !== waiting)
      return;
    this.#set({ ...prompt, ...said });
  }

  /** A later request on the machine already on screen adds its act to the one prompt, keeping its state. */
  #refreshActs(daemonId: DaemonId): void {
    const prompt = this.#prompt;
    if (prompt === null || prompt.daemon.daemonId !== daemonId) return;
    const waiting = this.#waiting.get(daemonId);
    const { bound: _bound, shared: _shared, words: _words, once: _once, rides: _rides, ...rest } = prompt;
    this.#set({
      ...rest,
      acts: [...(waiting?.acts ?? [])],
      ...(waiting === undefined ? {} : this.#boundWords(waiting)),
    });
  }

  /** `bound` only while exactly one bound request is waiting; `shared` once anything else has joined it. */
  #boundness(waiting: Waiting): Pick<StepUpPrompt, 'bound' | 'shared'> {
    if (waiting.subjects.size === 0) return {};
    const sole =
      !waiting.unnamed && waiting.actIds.size === 1 && waiting.subjects.size === 1 && waiting.acts.length === 1;
    return sole ? { bound: true } : { shared: true };
  }

  /**
   * The boundness, plus the structured words only while exactly one bound request is waiting, plus `once` while the
   * proof will be stamped for one act the machine may skip (the sole proof, with no stage): that act takes it once.
   */
  #boundWords(waiting: Waiting): Pick<StepUpPrompt, 'bound' | 'shared' | 'words' | 'once' | 'rides'> {
    const boundness = this.#boundness(waiting);
    const words = boundness.bound === true && waiting.words !== undefined ? { words: waiting.words } : {};
    const sole = this.#soleProof(waiting.daemon.daemonId, waiting);
    const once = sole !== undefined && sole.subject === undefined ? { once: true as const } : {};
    const rides =
      sole !== undefined && sole.subject === undefined && stepUpRidesMinute(sole.act) ? { rides: true as const } : {};
    return { ...boundness, ...words, ...once, ...rides };
  }

  #set(prompt: StepUpPrompt | null): void {
    this.#prompt = prompt;
    const ids = [...this.#waiting.keys()];
    if (ids.length !== this.#waitingIds.length || ids.some((id, index) => id !== this.#waitingIds[index]))
      this.#waitingIds = ids.length === 0 ? NOTHING_WAITING : Object.freeze(ids);
    for (const listener of this.#listeners) listener();
  }
}
