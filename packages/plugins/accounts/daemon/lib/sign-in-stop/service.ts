import type { BrowserStopAsk, BrowserStopChoice, BrowserStopRaised } from '@ferretry/plugin-browsers/contract';
import { type CloseReason, clipAtWord } from '@ferretry/core-asks/contract/v2';
import {
  type AccountRef,
  type SignInStopAnswer,
  type SignInStopCard,
  type SignInStopChoice,
  type SignInStopId,
  SignInIdSchema,
  SignInStopStepSchema,
  MAX_STOP_PICTURE_BASE64,
} from '../../../contract/routes/index.ts';

/**
 * A STOPPED SIGN-IN (W1-17, docs/input-requests.md "A stopped sign-in shows a picture"): when the machine's own window stops,
 * Browsers tells Accounts WHERE and WHY, with the machine's masked picture of the window, and Accounts raises ONE request.
 *
 * - ONE REQUEST PER STOP: one ask, one card, one answer. The words are the daemon's own (ferret, host, step, a fixed sentence
 *   the machine wrote), never page text and never an account's value.
 * - THE PICTURE LIVES HERE, IN MEMORY, AND NOWHERE ELSE: it is read by the owner's card while the request is open and dropped
 *   the moment the request settles (an answer, the clock, the ferret ending). It is never written, logged or sent to a ferret.
 * - TWO ANSWERS: "finish" settles the machine's wait with `finish` (Browsers hands the window to the owner and checks signed-in
 *   again afterwards); "stop" settles it with `stop` (Browsers closes the window) and the ferret is TOLD, once.
 * - There is no route that signs in, types or presses: this service only carries the owner's choice back to the machine.
 */

/** How long a stop waits for the owner before the window is closed and the ferret told (the machine's window must not stay open forever). */
export const STOP_WAIT_MS = 30 * 60_000;

/** The words of one stop's ask: the daemon's own (a fixed sentence, the ferret, the host, the step), never the page's. */
export interface SignInStopAskCard {
  readonly id: SignInStopId;
  /** What happened, to follow the ferret's name in the title ("'s sign-in stopped" reads as part of the name). */
  readonly ferretDoes: string;
  readonly why: string;
  readonly context: string;
  readonly howToResolve: string;
}

export interface SignInStopAsksPort {
  raise(
    ferret: string,
    card: SignInStopAskCard,
  ): Promise<{ readonly ok: true; readonly id: string } | { readonly ok: false; readonly message: string }>;
  close(id: string, reason: CloseReason, note: string): Promise<void>;
  /** The open stop requests Asks still holds (after a restart none is answerable). */
  openStops(): Promise<readonly { readonly id: string }[]>;
}

/** Tells the ferret something in its own terminal; one send per stop. Total. */
export interface SignInStopNotifier {
  tell(ferret: string, stopId: string, message: string): Promise<void>;
}

export interface SignInStopDeps {
  readonly asks: SignInStopAsksPort;
  readonly notifier: SignInStopNotifier;
  /** Which account a sign-in is for, by its non-secret listing. Total: unknown is nothing. */
  readonly accountOf: (signIn: string) => Promise<AccountRef | undefined>;
  readonly nowMs: () => number;
  readonly ids: () => SignInStopId;
}

interface Held {
  readonly card: Omit<SignInStopCard, 'picture'>;
  /** Dropped (set to `undefined`) the moment the request settles. */
  picture: string | undefined;
  readonly raisedMs: number;
  readonly settle: (choice: BrowserStopChoice) => void;
}

const WHAT = 'stopped signing in';
const HOW_TO = 'Open the request, look at the picture, and choose I’ll finish it or Stop.';
const STOPPED_WORDS =
  'The owner stopped this sign-in: the machine closed its window and nothing more was typed or pressed. Do not retry it on your own; ask the owner.';
const GONE_WORDS =
  'The owner did not answer the stopped sign-in in time: the machine closed its window and nothing more was typed or pressed. Ask the owner.';

export class SignInStops {
  readonly #held = new Map<SignInStopId, Held>();

  constructor(private readonly deps: SignInStopDeps) {}

  /** Raises the one request for a stop, or `undefined` when it cannot (Browsers then falls back to handing the window over). */
  async raise(ask: BrowserStopAsk): Promise<BrowserStopRaised | undefined> {
    const step = SignInStopStepSchema.safeParse(ask.step);
    if (!step.success) return undefined;
    const id = this.deps.ids();
    const why = clipAtWord(ask.why, 400);
    const raised = await this.deps.asks
      .raise(ask.ferret, {
        id,
        ferretDoes: WHAT,
        why: `It stopped signing in to ${clipAtWord(ask.host, 70)}. Look at the picture, then finish it or stop it.`,
        context: [
          `Site: ${ask.host}`,
          `Browser profile: ${ask.identity}`,
          `Stopped at: the ${step.data} step`,
          `Why: ${why}`,
        ].join('\n'),
        howToResolve: HOW_TO,
      })
      .catch(() => undefined);
    if (raised === undefined || !raised.ok) return undefined;
    const signIn = SignInIdSchema.safeParse(ask.signIn);
    const account = ask.signIn === undefined ? undefined : await this.deps.accountOf(ask.signIn).catch(() => undefined);
    const picture =
      ask.picture !== undefined && ask.picture.length > 0 && ask.picture.length <= MAX_STOP_PICTURE_BASE64
        ? ask.picture
        : undefined;
    let settle: (choice: BrowserStopChoice) => void = () => undefined;
    const choice = new Promise<BrowserStopChoice>(resolve => {
      settle = resolve;
    });
    this.#held.set(id, {
      card: {
        id,
        ask: raised.id as SignInStopCard['ask'],
        ferret: ask.ferret,
        profile: ask.identity,
        host: ask.host,
        ...(account === undefined ? {} : { account }),
        step: step.data,
        why,
        raisedAt: new Date(this.deps.nowMs()).toISOString(),
        ...(signIn.success ? { signIn: signIn.data } : {}),
      },
      picture,
      raisedMs: this.deps.nowMs(),
      settle,
    });
    return { request: raised.id, choice };
  }

  /** The open requests, each with its picture: for the owner's cards only. */
  cards(): readonly SignInStopCard[] {
    return [...this.#held.values()].map(held => ({
      ...held.card,
      ...(held.picture === undefined ? {} : { picture: held.picture }),
    }));
  }

  /** Whether a stop request is open for this ferret (the Warden counts it as waiting on the owner). */
  hasOpen(ferret: string): boolean {
    return [...this.#held.values()].some(held => held.card.ferret === ferret);
  }

  /** The owner's answer to the request they saw. A request that is gone (settled, expired, restarted) answers `no-request`. */
  async answer(id: SignInStopId, choice: SignInStopChoice): Promise<SignInStopAnswer> {
    const held = this.#held.get(id);
    if (held === undefined) return { kind: 'no-request' };
    await this.#settle(
      id,
      held,
      choice,
      'withdrawn',
      choice === 'stop' ? 'The owner stopped the sign-in.' : 'The owner is finishing the sign-in by hand.',
    );
    if (choice === 'stop') await this.deps.notifier.tell(held.card.ferret, id, STOPPED_WORDS).catch(() => undefined);
    return { kind: 'answered', choice };
  }

  /** A ferret ended: its requests settle as stopped (the window closes) and their cards go. Nobody is told: it is gone. */
  async ferretEnded(ferret: string): Promise<void> {
    for (const [id, held] of [...this.#held])
      if (held.card.ferret === ferret) await this.#settle(id, held, 'gone', 'source-gone', 'The ferret ended.');
  }

  /** Requests the owner left too long: the window closes, the ferret is told, the card goes. */
  async sweep(): Promise<void> {
    const now = this.deps.nowMs();
    for (const [id, held] of [...this.#held])
      if (now - held.raisedMs >= STOP_WAIT_MS) {
        await this.#settle(id, held, 'stop', 'expired', 'The owner did not answer in time.');
        await this.deps.notifier.tell(held.card.ferret, id, GONE_WORDS).catch(() => undefined);
      }
  }

  /** After a restart no stop can be answered (the machine's window died with it): any request still open is closed. */
  async closeOrphans(): Promise<void> {
    for (const open of await this.deps.asks.openStops().catch(() => []))
      await this.deps.asks.close(open.id, 'source-gone', 'The machine restarted before this was answered.');
  }

  async #settle(
    id: SignInStopId,
    held: Held,
    choice: BrowserStopChoice,
    reason: CloseReason,
    note: string,
  ): Promise<void> {
    this.#held.delete(id);
    held.picture = undefined;
    held.settle(choice);
    await this.deps.asks.close(held.card.ask, reason, note).catch(() => undefined);
  }
}
