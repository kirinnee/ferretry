import type { CloseReason } from '@ferretry/core-asks/contract/v2';
import { placeWords, type SignInChain, type SignInId, type SignInTreeNode } from '../../../contract/routes/index.ts';
import { type SignInApprovalStrength } from '../../../contract/sign-in-strength.ts';
import { chainAsk } from '../identity-graph.ts';
import { type JustInTimeGrant, type JustInTimeLedger } from './ledger.ts';

/**
 * THE JUST-IN-TIME GRANT (W1-8, docs/input-requests.md "Just-in-time grant"): before a ferret signs in through a
 * chain in a browser profile it needs ONE yes for that chain, asked under the chain's ROOT (W1-6 `chainAsk`).
 *
 * - **One card per ferret, profile and root, and it is standing.** A second site on the same root, asked while the card
 *   is open, is MERGED into the card's `covers`; the yes binds to the listed nodes only. A yes closes the card, so a
 *   root that expires or a ferret that stops is a NEW card next time.
 * - **Strength** ({@link SignInApprovalStrength}): `app` takes the owner's yes; `passkey` also needs a passkey proof the
 *   caller verified; `off` raises no card and lets an Ask-first account be used.
 * - THE ASK APPROVES NOTHING: the owner's answer arrives through {@link JustInTimeGrants.answer}, not Asks' generic one.
 */

/** What the card says, in the daemon's words: places only, never an account or a value (agenda text is every ferret's). */
export interface JustInTimeCard {
  readonly profile: string;
  readonly root: SignInId;
  /** When this card was first opened (ms and a count): what makes a card raised after the last one closed a new request. */
  readonly episode: string;
  readonly subject: string;
  readonly context: string;
  readonly howToResolve: string;
}

type JustInTimeRaised = { ok: true; id: string } | { ok: false; message: string };

export interface JustInTimeAsksPort {
  raise(ferret: string, card: JustInTimeCard): Promise<JustInTimeRaised>;
  close(id: string, reason: CloseReason, note: string): Promise<void>;
}

export interface JustInTimeDeps {
  readonly ledger: JustInTimeLedger;
  readonly asks: JustInTimeAsksPort;
  /** The strength in effect now, read each time so a change applies at once. */
  readonly strength: () => SignInApprovalStrength;
  readonly nowMs: () => number;
}

/** What a ferret's sign-in may do next. */
export type JustInTimeVerdict =
  /** Go ahead: nothing to sign in, already granted, or the owner turned asks off. */
  | { readonly kind: 'clear'; readonly because: 'signed-in' | 'granted' | 'off' }
  /** Wait for the owner's yes on this card, which lists exactly these sign-ins. */
  | { readonly kind: 'asked'; readonly ask: string; readonly covers: readonly SignInId[] }
  | { readonly kind: 'unavailable'; readonly message: string };

export type JustInTimeAnswer =
  | { readonly kind: 'granted'; readonly grant: JustInTimeGrant }
  | { readonly kind: 'declined' }
  /** `passkey` strength and no verified proof: nothing was granted and the card stays open. */
  | { readonly kind: 'passkey-needed' }
  | { readonly kind: 'no-card' };

interface Card {
  readonly ferret: string;
  readonly profile: string;
  readonly root: SignInId;
  readonly ask: string;
  readonly episode: string;
  readonly covers: readonly SignInId[];
}

const cardKey = (ferret: string, profile: string, root: SignInId): string => JSON.stringify([ferret, profile, root]);

const placesOf = (nodes: readonly SignInTreeNode[], covers: readonly SignInId[]): string =>
  covers
    .map(id => nodes.find(node => node.signIn === id))
    .filter((node): node is SignInTreeNode => node !== undefined)
    .map(node => placeWords(node.place).replace(/^(?:on|for) /u, ''))
    .join(' → ');

export class JustInTimeGrants {
  /** The open cards. Memory only: a restart forgets them with the grants, and a raise finds the standing ask again. */
  readonly #open = new Map<string, Card>();
  /** What each open card says of the nodes it lists, kept so a merge can re-word the whole card. */
  /** Cards opened so far, so two opened in the same millisecond are still two episodes. */
  #opened = 0;
  readonly #nodes = new Map<string, readonly SignInTreeNode[]>();

  constructor(private readonly deps: JustInTimeDeps) {}

  /** What `ferret` may do about signing in through `chain` (a W1-6 chain) right now. */
  async need(ferret: string, chain: SignInChain): Promise<JustInTimeVerdict> {
    const ask = chainAsk(chain);
    if (ask === undefined) return { kind: 'clear', because: 'signed-in' };
    if (this.deps.strength() === 'off') return { kind: 'clear', because: 'off' };
    const now = this.deps.nowMs();
    const uncovered = ask.covers.filter(id => !this.deps.ledger.covers(ferret, chain.profile, id, now));
    if (uncovered.length === 0) return { kind: 'clear', because: 'granted' };
    const key = cardKey(ferret, chain.profile, chain.root);
    const known = this.#open.get(key);
    const episode = known?.episode ?? `${String(now)}-${String(this.#opened++)}`;
    const covers = [...(known?.covers ?? []), ...uncovered.filter(id => known?.covers.includes(id) !== true)];
    const nodes = [
      ...(this.#nodes.get(key) ?? []),
      ...chain.nodes.filter(n => this.#nodes.get(key)?.every(o => o.signIn !== n.signIn) ?? true),
    ];
    const raised = await this.deps.asks.raise(ferret, {
      profile: chain.profile,
      root: chain.root,
      episode,
      subject: 'A ferret needs your OK to sign in',
      context: `In browser profile ${chain.profile}, one yes for: ${placesOf(nodes, covers)}. The ferret can then use every site signed in there, until it stops or 8 hours pass.`,
      howToResolve: 'Open the request and answer yes or no.',
    });
    if (!raised.ok) return { kind: 'unavailable', message: raised.message };
    this.#open.set(key, { ferret, profile: chain.profile, root: chain.root, ask: raised.id, episode, covers });
    this.#nodes.set(key, nodes);
    return { kind: 'asked', ask: raised.id, covers };
  }

  /**
   * The owner's answer to one card. A yes grants EXACTLY the sign-ins the card lists; at `passkey` strength it needs
   * `passkeyProven` (the route checks the proof, never this class).
   */
  async answer(
    who: { readonly ferret: string; readonly profile: string; readonly root: SignInId },
    yes: boolean,
    passkeyProven: boolean,
  ): Promise<JustInTimeAnswer> {
    const key = cardKey(who.ferret, who.profile, who.root);
    const card = this.#open.get(key);
    if (card === undefined) return { kind: 'no-card' };
    if (yes && this.deps.strength() === 'passkey' && !passkeyProven) return { kind: 'passkey-needed' };
    this.#forget(key);
    await this.deps.asks.close(card.ask, yes ? 'withdrawn' : 'dismissed', yes ? 'Allowed.' : 'Not allowed.');
    if (!yes) return { kind: 'declined' };
    return { kind: 'granted', grant: this.deps.ledger.grant(who, card.covers, this.deps.nowMs()) };
  }

  /** The owner took a grant back (and withdraws a card waiting for the same chain). */
  async revoke(ferret: string, profile: string, root?: SignInId): Promise<number> {
    const gone = this.deps.ledger.revoke(ferret, profile, root);
    await this.#closeCards(
      card => card.ferret === ferret && card.profile === profile && (root === undefined || card.root === root),
      'withdrawn',
      'Taken back.',
    );
    return gone.length;
  }

  /** The ferret stopped or is gone: its grants end and its cards close. */
  async ferretEnded(ferret: string): Promise<void> {
    this.deps.ledger.ferretEnded(ferret);
    await this.#closeCards(card => card.ferret === ferret, 'source-gone', 'The ferret stopped.');
  }

  /** The grants that ran out their 8 hours are forgotten; the next sign-in asks again. */
  sweep(): readonly JustInTimeGrant[] {
    return this.deps.ledger.sweep(this.deps.nowMs());
  }

  #forget(key: string): void {
    this.#open.delete(key);
    this.#nodes.delete(key);
  }

  async #closeCards(match: (card: Card) => boolean, reason: CloseReason, note: string): Promise<void> {
    for (const [key, card] of [...this.#open]) {
      if (!match(card)) continue;
      this.#forget(key);
      await this.deps.asks.close(card.ask, reason, note);
    }
  }
}
