/**
 * ONE COPY, FROM THE FIRST PRESS TO THE LAST ANSWER (docs/secrets.md › Copying secrets to another machine).
 *
 * TWO SEPARATE PRESSES, so no browser blocks the second passkey prompt (a prompt needs the person's own tap, and a browser lets
 * one tap raise one):
 *
 *   1. {@link CopyRun.send}: the picked machine opens an offer; THIS machine checks it and seals the ticked things to it, behind
 *      this machine's passkey. The sealed copy is held in this object's memory.
 *   2. {@link CopyRun.save}: the picked machine opens the sealed copy once and files it, behind its own passkey when it wants one.
 *
 * THE OFFER AND THE BUNDLE LIVE HERE, IN MEMORY, AND NOWHERE ELSE: not in storage, an address, a log, an error text or an attribute
 * of the page. {@link CopyRun.drop} forgets them, and leaving the panel calls it. They are never part of {@link RunState}, which
 * is what the page draws.
 *
 * NO REQUEST IS EVER SENT AGAIN BY ITSELF. A press that ends on a dropped connection is NOT KNOWN, and says so; it is neither
 * "failed" nor "done". Only the person's own next press sends anything, and only when the answer so far makes that safe.
 *
 * WHAT A CANCELLED PASSKEY SPENDS: nothing. Both routes refuse a missing passkey before they seal or file anything, so a cancelled
 * prompt leaves the offer (and the sealed copy) usable until it runs out, and the words say exactly that and the time.
 */
import {
  type CopyIncompleteFacts,
  CopyIncompleteFactsSchema,
  type SealedSecretBundle,
  type SecretImportOffer,
  type SecretImportResult,
} from '../../../contract/index.ts';
import type { VaultClient } from '../../shell.tsx';
import { listSecrets } from '../secrets/secrets-api.ts';
import {
  checkBundle,
  checkOffer,
  type CopyAsk,
  type CopyEnds,
  fileImport,
  openImport,
  sealExport,
} from './copy-wire.ts';

/** What the page draws. Names, sentences and instants only: never the offer, the bundle or a value. */
export type RunState =
  | { readonly phase: 'ready'; readonly notice?: string; readonly openUntil?: number }
  | { readonly phase: 'sending' }
  | { readonly phase: 'sealed'; readonly openUntil: number; readonly notice?: string }
  | { readonly phase: 'saving'; readonly openUntil: number }
  | { readonly phase: 'done'; readonly result: SecretImportResult }
  /** `copy_incomplete`: the daemon's own sentence, and its facts when it sent them (names only). */
  | { readonly phase: 'partway'; readonly says: string; readonly facts?: CopyIncompleteFacts }
  /** The answer to the second press never arrived: what is there now is read from the other machine's lists. */
  | { readonly phase: 'unknown'; readonly here: ReadBack | undefined }
  /** The offer ran out (or the daemon says it did) at `at`. */
  | { readonly phase: 'expired'; readonly at: number }
  /** The copy ended without saving: the sentence says why and what was or was not sent. */
  | { readonly phase: 'stopped'; readonly says: string };

/** What the other machine holds NOW of what was ticked, read after a lost answer. `undefined`: that read failed too. */
export interface ReadBack {
  readonly secrets: readonly string[] | undefined;
  readonly accounts: readonly string[] | undefined;
}

/** An account as this machine listed it at Next: kept with the run, so a later step never needs this machine's list again to name it. */
export interface ListedAccount {
  readonly id: string;
  readonly title: string;
  readonly seed: boolean;
}

/** What the run needs from outside: the two machines' clients, how to press on the other one, and the clock. */
export interface RunPorts {
  readonly here: VaultClient;
  readonly target: VaultClient;
  /** The picked row's own press: it asks for the unlock first when the machine wants one, and gives `undefined` when that is dismissed. */
  readonly press: <T>(act: () => Promise<T>) => Promise<T | undefined>;
  readonly ends: CopyEnds;
  readonly now: () => number;
  /** The titles of the accounts the other machine lists now (its own Accounts, through the hook); absent where Accounts is off. */
  readonly targetAccounts?: () => Promise<readonly string[]>;
}

type Failure =
  | { readonly kind: 'cancelled' }
  | { readonly kind: 'lost' }
  | {
      readonly kind: 'refused';
      readonly status: number;
      readonly code: string;
      readonly says: string;
      readonly body?: unknown;
    }
  | { readonly kind: 'odd' };

/** A daemon's own refusal answers with a status of 400 or higher; a status below that (0: a device refused mid-request) is not an answer. */
const DAEMON_ANSWERED = 400;

/** A refusal the daemon answered has a status and a machine code; a dropped connection is marked `carrier`; nothing else is read. */
function failureOf(error: unknown): Failure {
  if (typeof error !== 'object' || error === null) return { kind: 'odd' };
  const { status, code, message, carrier, body } = error as Record<string, unknown>;
  if (carrier === true) return { kind: 'lost' };
  if (typeof status !== 'number' || typeof code !== 'string') return { kind: 'odd' };
  if ((status === 403 && code === 'grant_step_up_required') || (status === 401 && code === 'unlock_required'))
    return { kind: 'cancelled' };
  return {
    kind: 'refused',
    status,
    code,
    says: typeof message === 'string' && message !== '' ? message : 'It was refused.',
    ...(body === undefined ? {} : { body }),
  };
}

/** A zod or program error is never shown: its message can echo what it failed to read. */
const ODD = 'Something unexpected happened in this app. Nothing was saved. Start again.';

/** The facts a part-way answer carries beside its sentence: only when they have the shape, else the sentence stands alone. */
function factsOf(body: unknown): { readonly facts: CopyIncompleteFacts } | Record<string, never> {
  const parsed = CopyIncompleteFactsSchema.safeParse((body as { incomplete?: unknown } | undefined)?.incomplete);
  return parsed.success ? { facts: parsed.data } : {};
}

export class CopyRun {
  readonly #ports: RunPorts;
  readonly #ask: CopyAsk;
  readonly #listeners = new Set<() => void>();
  #state: RunState = { phase: 'ready' };
  #offer: SecretImportOffer | undefined;
  #bundle: SealedSecretBundle | undefined;
  #busy = false;
  /** Set by {@link drop}: from then on nothing is sent, prompted, stored or drawn by this run. */
  #gone = false;

  constructor(
    ports: RunPorts,
    ask: CopyAsk,
    /** This machine's accounts by title, as they were at Next. */
    readonly accounts: readonly ListedAccount[] = [],
  ) {
    this.#ports = ports;
    this.#ask = ask;
  }

  get state(): RunState {
    return this.#state;
  }

  /** What was ticked: names and handles, the same the page already shows. */
  get ask(): CopyAsk {
    return this.#ask;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => void this.#listeners.delete(listener);
  };

  #set(next: RunState): void {
    this.#state = next;
    for (const listener of [...this.#listeners]) listener();
  }

  /**
   * Leaves the copy for good: forgets the offer and the sealed copy, and from then on this run sends nothing, asks for no unlock,
   * stores nothing and says nothing. A request already on its way cannot be called back, but its answer is dropped unread, and
   * every step checks this after each wait. Idempotent.
   */
  drop(): void {
    this.#gone = true;
    this.#forget();
  }

  #forget(): void {
    this.#offer = undefined;
    this.#bundle = undefined;
  }

  #end(next: RunState): void {
    this.#forget();
    this.#set(next);
  }

  #openUntil(): number | undefined {
    return this.#offer === undefined ? undefined : Date.parse(this.#offer.expiresAt);
  }

  /** Called by the page's own timer as well as by each press: an offer that ran out is said so, and forgotten. */
  checkExpiry(): boolean {
    const until = this.#openUntil();
    if (until === undefined || this.#ports.now() < until) return false;
    if (this.#state.phase !== 'ready' && this.#state.phase !== 'sealed') return false;
    this.#end({ phase: 'expired', at: until });
    return true;
  }

  /** PRESS 1. */
  async send(): Promise<void> {
    if (this.#gone || this.#busy || (this.#state.phase !== 'ready' && this.#state.phase !== 'sealed')) return;
    if (this.checkExpiry()) return;
    this.#busy = true;
    try {
      await this.#send();
    } finally {
      this.#busy = false;
    }
  }

  async #send(): Promise<void> {
    const { ends } = this.#ports;
    this.#set({ phase: 'sending' });
    if (this.#offer === undefined) {
      let offer: SecretImportOffer | undefined;
      try {
        offer = await this.#ports.press(async () =>
          // The unlock can outlive the panel: a run dropped meanwhile sends nothing.
          this.#gone ? undefined : await openImport(this.#ports.target, ends.here, this.#ask.names),
        );
      } catch (error) {
        if (this.#gone) return;
        const failure = failureOf(error);
        if (failure.kind === 'cancelled')
          return this.#set({ phase: 'ready', notice: `Not unlocked. Nothing was sent.` });
        if (failure.kind === 'lost')
          return this.#end({
            phase: 'stopped',
            says: `The connection to ${ends.pickedName} dropped. Nothing was sent and nothing was copied. Start again.`,
          });
        if (failure.kind === 'refused')
          return this.#end({ phase: 'stopped', says: `${ends.pickedName} said: ${failure.says} Nothing was sent.` });
        return this.#end({ phase: 'stopped', says: ODD });
      }
      if (this.#gone) return;
      if (offer === undefined)
        return this.#set({ phase: 'ready', notice: `${ends.pickedName} was not unlocked. Nothing was sent.` });
      const mismatch = checkOffer(offer, ends, this.#ask);
      if (mismatch !== undefined) return this.#end({ phase: 'stopped', says: mismatch });
      this.#offer = offer;
    }
    const offer = this.#offer;
    if (offer === undefined) return;
    const until = Date.parse(offer.expiresAt);
    try {
      const response = await sealExport(this.#ports.here, offer, this.#ask);
      if (this.#gone) return;
      const mismatch = checkBundle(response, offer, ends, this.#ask);
      if (mismatch !== undefined) return this.#end({ phase: 'stopped', says: mismatch });
      this.#bundle = response.bundle;
      this.#set({ phase: 'sealed', openUntil: until });
      this.checkExpiry();
    } catch (error) {
      if (this.#gone) return;
      const failure = failureOf(error);
      if (failure.kind === 'cancelled')
        return this.#set({
          phase: 'ready',
          openUntil: until,
          notice: 'Passkey cancelled. Nothing was sent.',
        });
      if (failure.kind === 'lost')
        return this.#end({
          phase: 'stopped',
          says: `The connection dropped while this machine was sealing the copy. Nothing was saved on ${ends.pickedName}. Start again.`,
        });
      if (failure.kind === 'refused') {
        if (failure.code === 'offer_expired') return this.#end({ phase: 'expired', at: until });
        return this.#end({ phase: 'stopped', says: `${failure.says} Nothing was saved on ${ends.pickedName}.` });
      }
      return this.#end({ phase: 'stopped', says: ODD });
    }
  }

  /** PRESS 2. */
  async save(): Promise<void> {
    if (this.#gone || this.#busy || this.#state.phase !== 'sealed') return;
    if (this.checkExpiry()) return;
    const bundle = this.#bundle;
    const until = this.#openUntil();
    if (bundle === undefined || until === undefined) return;
    this.#busy = true;
    const { ends } = this.#ports;
    try {
      this.#set({ phase: 'saving', openUntil: until });
      let result: SecretImportResult | undefined;
      try {
        result = await this.#ports.press(async () =>
          this.#gone ? undefined : await fileImport(this.#ports.target, bundle),
        );
      } catch (error) {
        if (this.#gone) return;
        const failure = failureOf(error);
        if (failure.kind === 'cancelled')
          return this.#set({
            phase: 'sealed',
            openUntil: until,
            notice: `Passkey cancelled. Nothing was saved on ${ends.pickedName}.`,
          });
        // AFTER PRESS 2 ONLY A REAL ANSWER FROM THE DAEMON (status 400 or higher) IS A REFUSAL. Anything else (a dropped
        // connection, an answer this app cannot read, a session error, a device refused mid-request) may have come after the
        // other machine filed the copy, so it is NOT KNOWN: never "nothing was saved".
        if (failure.kind !== 'refused' || failure.status < DAEMON_ANSWERED) return await this.#unknown();
        if (failure.code === 'copy_incomplete')
          return this.#end({ phase: 'partway', says: failure.says, ...factsOf(failure.body) });
        if (failure.code === 'offer_expired') return this.#end({ phase: 'expired', at: until });
        return this.#end({ phase: 'stopped', says: failure.says });
      }
      if (this.#gone) return;
      if (result === undefined)
        return this.#set({
          phase: 'sealed',
          openUntil: until,
          notice: `${ends.pickedName} was not unlocked. Nothing was saved.`,
        });
      this.#end({ phase: 'done', result });
    } finally {
      this.#busy = false;
    }
  }

  /** "Check again": reads the other machine's lists once more. It only reads; it sends no copy. */
  async recheck(): Promise<void> {
    if (this.#gone || this.#busy || this.#state.phase !== 'unknown') return;
    this.#busy = true;
    try {
      this.#set({ phase: 'unknown', here: undefined });
      const here = await this.#readBack();
      if (!this.#gone) this.#set({ phase: 'unknown', here });
    } finally {
      this.#busy = false;
    }
  }

  /** The second press got no answer: read what the other machine holds now, and say it is not known. */
  async #unknown(): Promise<void> {
    this.#forget();
    this.#set({ phase: 'unknown', here: undefined });
    const here = await this.#readBack();
    if (!this.#gone) this.#set({ phase: 'unknown', here });
  }

  /** Re-reads the other machine's lists. Only reads; it sends no copy. */
  async #readBack(): Promise<ReadBack> {
    const { target, targetAccounts } = this.#ports;
    let held: readonly string[] | undefined;
    try {
      const list = await listSecrets(target);
      held = this.#ask.names.filter(name =>
        list.secrets.some(secret => secret.scope === undefined && secret.name === name),
      );
    } catch {
      held = undefined;
    }
    let accounts: readonly string[] | undefined;
    if (!this.#gone && this.#ask.accounts !== undefined && targetAccounts !== undefined) {
      try {
        accounts = await targetAccounts();
      } catch {
        accounts = undefined;
      }
    }
    return { secrets: held, accounts };
  }
}
