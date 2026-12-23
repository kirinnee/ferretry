/**
 * THE ASK-FIRST YES FOR AN SSH KEY (W3-3b): one yes from the owner lets one ferret use one account's key on one server, until the
 * ferret stops or {@link SSH_GRANT_CAP_MS}. The account switch is read BEFORE this (Never refuses without asking), and the yes is
 * remembered in memory only: a restart forgets it and the ferret asks again, never the other way round.
 *
 * - One card per (ferret, server). It says who and where (`deploy@box`) and never the account or the key; agenda text is every ferret's.
 * - THE ASK APPROVES NOTHING: the owner's answer arrives through {@link SshGrants.answer} (an owner route), which closes the card only
 *   if it is still open at the revision the owner saw, and grants only then. A card edited or closed elsewhere grants nothing.
 */
import { type CloseReason, clipAtWord } from '@ferretry/core-asks/contract/v2';
import { randomUUID } from 'node:crypto';

/** A yes lasts at most this long, whatever the ferret does (the same bound as a sign-in grant). */
export const SSH_GRANT_CAP_MS = 8 * 3_600_000;

export interface SshGrantCard {
  readonly key: string;
  /** What the ferret wants, to follow its name in the title. */
  readonly ferretDoes: string;
  /** One sentence: what a yes does. */
  readonly why: string;
  readonly context: string;
  readonly howToResolve: string;
}

type Raised = { ok: true; id: string } | { ok: false; message: string };

export interface SshGrantAsksPort {
  raise(ferret: string, card: SshGrantCard): Promise<Raised>;
  close(id: string, reason: CloseReason, note: string): Promise<void>;
  closeIfRevision(id: string, revision: number, reason: CloseReason, note: string): Promise<boolean>;
  read(id: string): Promise<{ readonly revision: number; readonly raisedAt: string } | undefined>;
}

export interface SshGrantDeps {
  readonly asks: SshGrantAsksPort;
  readonly nowMs: () => number;
  /** A reload starts refusing grants before it reads or stages any changed policy. */
  readonly allowed?: (account: string) => boolean;
}

/** Who asks to use which server of which account. `target` is `user@host[:port]`. */
export interface SshGrantNeed {
  readonly ferret: string;
  readonly account: string;
  readonly server: string;
  readonly target: string;
}

/** An unguessable generation: two ferrets, or two successive approvals, never share an agent. */
export interface SshGrantLease extends Omit<SshGrantNeed, 'target'> {
  readonly id: string;
  readonly expiresAt: number;
}

export type SshGrantVerdict =
  | { readonly kind: 'clear' }
  | { readonly kind: 'asked'; readonly ask: string }
  | { readonly kind: 'unavailable'; readonly message: string };

export type SshGrantAnswer = 'granted' | 'declined' | 'changed' | 'no-card';

/** One open card as the owner's list draws it. */
export interface SshGrantCardView {
  readonly ask: string;
  readonly revision: number;
  readonly raisedAt: string;
  readonly ferret: string;
  readonly target: string;
}

interface Card extends SshGrantNeed {
  readonly ask: string;
}

const keyOf = (need: Pick<SshGrantNeed, 'ferret' | 'account' | 'server'>): string =>
  JSON.stringify([need.ferret, need.account, need.server]);

export class SshGrants {
  readonly #cards = new Map<string, Card>();
  /** Granted until (ms). */
  readonly #granted = new Map<string, SshGrantLease>();
  /** One raise at a time per card, so two quick `ssh`es raise one card. */
  readonly #raising = new Map<string, Promise<SshGrantVerdict>>();
  /** A stop bumps its ferret's generation: whatever began before it can never publish a card or a grant. */
  readonly #epoch = new Map<string, number>();
  readonly #accountEpoch = new Map<string, number>();

  constructor(private readonly deps: SshGrantDeps) {}

  /** Whether `need` may go ahead now: a standing yes, or one card raised (and found again on a repeat). */
  need(need: SshGrantNeed): Promise<SshGrantVerdict> {
    if (this.deps.allowed?.(need.account) === false)
      return Promise.resolve({
        kind: 'unavailable',
        message: 'SSH grants are unavailable while account policy changes.',
      });
    const key = keyOf(need);
    if ((this.#granted.get(key)?.expiresAt ?? 0) > this.deps.nowMs()) return Promise.resolve({ kind: 'clear' });
    this.#granted.delete(key);
    const pending = this.#raising.get(key);
    if (pending !== undefined) return pending;
    const run = this.#raise(key, need).finally(() => this.#raising.delete(key));
    this.#raising.set(key, run);
    return run;
  }

  async #raise(key: string, need: SshGrantNeed): Promise<SshGrantVerdict> {
    const generation = this.#epoch.get(need.ferret) ?? 0;
    const accountGeneration = this.#accountEpoch.get(need.account) ?? 0;
    const known = this.#cards.get(key);
    if (known !== undefined && (await this.deps.asks.read(known.ask)) !== undefined)
      return { kind: 'asked', ask: known.ask };
    const raised = await this.deps.asks.raise(need.ferret, {
      key: `accounts.ssh-grant:${need.ferret}:${need.server}:${String(generation)}`,
      ferretDoes: 'wants to use an SSH key',
      why: `A yes lets it ssh to ${clipAtWord(need.target, 80)}, for up to 8 hours.`,
      context: [
        `Server: ${need.target}`,
        'The key is used for that server only, until the ferret stops or 8 hours pass.',
      ].join('\n'),
      howToResolve: 'Open the request and answer yes or no.',
    });
    if (!raised.ok) return { kind: 'unavailable', message: raised.message };
    if (
      (this.#epoch.get(need.ferret) ?? 0) !== generation ||
      (this.#accountEpoch.get(need.account) ?? 0) !== accountGeneration ||
      this.deps.allowed?.(need.account) === false
    ) {
      await this.deps.asks.close(raised.id, 'source-gone', 'The ferret stopped.');
      return { kind: 'unavailable', message: 'The ferret stopped, so nothing was asked.' };
    }
    this.#cards.set(key, { ...need, ask: raised.id });
    return { kind: 'asked', ask: raised.id };
  }

  /** The open cards, each with the revision Asks holds now. A card Asks no longer shows as open is dropped. */
  async cards(): Promise<readonly SshGrantCardView[]> {
    const views: SshGrantCardView[] = [];
    for (const [key, card] of [...this.#cards]) {
      const read = await this.deps.asks.read(card.ask);
      if (read === undefined) {
        if (this.#cards.get(key) === card) this.#cards.delete(key);
        continue;
      }
      views.push({ ask: card.ask, ferret: card.ferret, target: card.target, ...read });
    }
    return views.toSorted((a, b) => a.raisedAt.localeCompare(b.raisedAt) || a.ask.localeCompare(b.ask));
  }

  /**
   * The owner's answer to the card they SAW (`ask` and its `revision`). A yes grants only while Asks says THIS call consumed that
   * revision, and only while the card is still the one standing for its ferret.
   */
  async answer(ask: string, revision: number, yes: boolean): Promise<SshGrantAnswer> {
    const found = [...this.#cards].find(([, card]) => card.ask === ask);
    if (found === undefined) return 'no-card';
    const [key, card] = found;
    if (this.deps.allowed?.(card.account) === false) return 'no-card';
    const generation = this.#epoch.get(card.ferret) ?? 0;
    const accountGeneration = this.#accountEpoch.get(card.account) ?? 0;
    const consumed = await this.deps.asks.closeIfRevision(
      ask,
      revision,
      yes ? 'withdrawn' : 'dismissed',
      yes ? 'Answered: you said yes.' : 'Answered: you said no.',
    );
    if (!consumed) return (await this.deps.asks.read(ask)) === undefined ? 'no-card' : 'changed';
    if (this.#cards.get(key) === card) this.#cards.delete(key);
    // A stop ran while the close was in flight: no grant.
    if (
      (this.#epoch.get(card.ferret) ?? 0) !== generation ||
      (this.#accountEpoch.get(card.account) ?? 0) !== accountGeneration ||
      this.deps.allowed?.(card.account) === false
    )
      return 'no-card';
    if (!yes) return 'declined';
    this.#granted.set(key, {
      id: randomUUID(),
      ferret: card.ferret,
      account: card.account,
      server: card.server,
      expiresAt: this.deps.nowMs() + SSH_GRANT_CAP_MS,
    });
    return 'granted';
  }

  /** Rechecked at the point where an agent is requested; a yes remembered before a stop or expiry grants nothing. */
  lease(need: SshGrantNeed): SshGrantLease | undefined {
    if (this.deps.allowed?.(need.account) === false) return undefined;
    const lease = this.#granted.get(keyOf(need));
    return lease !== undefined && lease.expiresAt > this.deps.nowMs() ? lease : undefined;
  }

  /** Archive, key replacement or deletion invalidates both standing approvals and pending requests. */
  async accountEnded(account: string): Promise<void> {
    this.#accountEpoch.set(account, (this.#accountEpoch.get(account) ?? 0) + 1);
    for (const [key, lease] of [...this.#granted]) if (lease.account === account) this.#granted.delete(key);
    const closing: Promise<unknown>[] = [];
    for (const [key, card] of [...this.#cards]) {
      if (card.account !== account) continue;
      this.#cards.delete(key);
      closing.push(
        Promise.resolve().then(() =>
          this.deps.asks.close(card.ask, 'source-gone', 'The SSH account changed or was archived.'),
        ),
      );
    }
    await Promise.allSettled(closing);
  }

  isLive(lease: SshGrantLease): boolean {
    return this.lease({ ...lease, target: '' }) === lease;
  }

  /** A failed or ended agent spends only its own generation, never a newer approval for the same target. */
  invalidate(lease: SshGrantLease): void {
    const key = keyOf(lease);
    if (this.#granted.get(key) === lease) this.#granted.delete(key);
  }

  /** The ferret stopped or is gone: its yeses end and its cards close. */
  async ferretEnded(ferret: string): Promise<void> {
    this.#epoch.set(ferret, (this.#epoch.get(ferret) ?? 0) + 1);
    for (const [key, lease] of [...this.#granted]) if (lease.ferret === ferret) this.#granted.delete(key);
    const closing: Promise<unknown>[] = [];
    for (const [key, card] of [...this.#cards]) {
      if (card.ferret !== ferret) continue;
      this.#cards.delete(key);
      closing.push(Promise.resolve().then(() => this.deps.asks.close(card.ask, 'source-gone', 'The ferret stopped.')));
    }
    await Promise.allSettled(closing);
  }
}
